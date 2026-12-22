export { default } from "./usage/host.js";
import { experimental_acpProviderBridge as acp } from "@get-bb/plugin-sdk/provider-bridge/acp";
import {
  experimental_defineProviderBridge,
  providerInstallationRunParamsSchema, providerInstallationRunResultSchema,
  providerInstallationStatusParamsSchema, providerInstallationStatusSchema,
} from "@get-bb/plugin-sdk/provider-bridge";
import { resolveBridgeLine, bridgeInstallationDataDir } from "./scripts/managed-acp.mjs";
import { withModelCatalog } from "./scripts/model-catalog.mjs";
import { createDesktopInstaller } from "./scripts/zcode-installer.mjs";
import { compareDesktopVersions } from "./scripts/zcode-installation.mjs";
import { AcpSetupError, createAcpGuard, createAcpInstaller } from "./scripts/acp-installer.mjs";

let dataDir = "";
let desktop: ReturnType<typeof createDesktopInstaller>;
let ensureRustAcp: ReturnType<typeof createAcpGuard>;
const remoteMinimum = "0.4.0";
const projectMinimum = "0.4.1";
let ensureProjectAcp: ReturnType<typeof createAcpGuard>;
let ensureRemoteAcp: ReturnType<typeof createAcpGuard>;
function remoteSpec(options?: Record<string, unknown>) {
  const spec = options?.acpLaunchSpec as { command: string; args?: string[] } | undefined;
  return spec?.args?.[0] === "connect" ? spec : undefined;
}
const catalogMethods = new Set(["model/list", "thread/start", "thread/resume", "thread/fork", "turn/start"]);

function nativeEntry(options: Record<string, unknown> | undefined) {
  const spec = options?.acpLaunchSpec as { env?: { ZCODE_NATIVE_ENTRY?: unknown } } | undefined;
  return typeof spec?.env?.ZCODE_NATIVE_ENTRY === "string" ? spec.env.ZCODE_NATIVE_ENTRY : "";
}

// BB runs the returned argv on the provider's machine. Reuse the same
// installer and persistent lock as the plugin settings action.
export async function runDesktopMaintenance(directory: string, action: string, entry: string) {
  const installer = createDesktopInstaller({ dataDir: directory });
  installer.start({ signal: AbortSignal.timeout(15 * 60_000), nativeEntry: entry, upgrade: action === "update" });
  const result = await installer.wait();
  if (result.phase !== "installed") throw new Error(`ZCode installation did not complete (${result.error ?? result.phase}).`);
}

async function installationStatus(params: ReturnType<typeof providerInstallationStatusParamsSchema.parse>) {
  const remote = remoteSpec(params.providerOptions);
  if (remote) {
    const { current, latest } = await createAcpInstaller({ dataDir }).status({
      acpCommand: params.providerOptions?.zcodeUseManagedAcp ? "" : remote.command,
      checkUpdates: !!params.checkUpdates,
      signal: AbortSignal.timeout(12_000),
    });
    const minimum = remote.args?.includes("--project") ? projectMinimum : remoteMinimum;
    const unsupported = !!current && compareDesktopVersions(current.version, minimum) < 0;
    return providerInstallationStatusSchema.parse({
      currentVersion: current?.version ?? null, latestVersion: latest?.version ?? null,
      executableName: "zcode-acp", executablePath: current?.executable ?? null,
      installed: !!current, installSource: current ? "external" : "notInstalled",
      minimumSupportedVersion: minimum, versionUnsupported: unsupported,
      needsUpdate: unsupported, installAction: null, npmGlobalPackageVersion: null, npmPackageName: null,
    });
  }
  const status = await desktop.check(nativeEntry(params.providerOptions), false, params.checkUpdates && !params.requirement);
  const installed = Boolean(status.currentEntry);
  const installAction = params.requirement ? null
    : status.updateAvailable && status.canUpdate ? { kind: "update", label: "Update", command: "Update ZCode" }
    : !installed && !status.customPath && status.latestVersion ? { kind: "install", label: "Install", command: "Install ZCode" }
    : null;
  return providerInstallationStatusSchema.parse({
    currentVersion: status.currentVersion,
    latestVersion: status.latestVersion,
    executableName: "ZCode",
    executablePath: status.currentEntry,
    installAction,
    installSource: installed ? "external" : "notInstalled",
    installed,
    needsUpdate: !params.requirement && status.updateAvailable,
    minimumSupportedVersion: null,
    npmGlobalPackageVersion: null,
    npmPackageName: null,
    versionUnsupported: false,
  });
}

async function installationRun(rawParams: unknown) {
  const params = providerInstallationRunParamsSchema.parse(rawParams);
  const status = await installationStatus({ ...params, checkUpdates: true });
  if (status.installAction?.kind !== params.action) {
    const unavailable = { available: false, message: "No ZCode installation action is available on this machine. Check the ZCode plugin settings." };
    return providerInstallationRunResultSchema.parse(unavailable);
  }
  return providerInstallationRunResultSchema.parse({
    available: true,
    command: {
      command: process.execPath,
      args: ["--input-type=module", "-e",
        "const { runDesktopMaintenance } = await import(process.argv[1]); await runDesktopMaintenance(...process.argv.slice(2));",
        import.meta.url, dataDir, params.action, nativeEntry(params.providerOptions)],
      displayCommand: status.installAction.command,
    },
    verification: status.latestVersion ? { kind: "version_at_least", version: status.latestVersion } : { kind: "installed" },
  });
}

function reply(id: unknown, payload: { result: unknown } | { error: { code: number; message: string } }) {
  if (id !== undefined) process.stdout.write(JSON.stringify({ jsonrpc: "2.0", id, ...payload }) + "\n");
}

export const experimental_providerBridge = experimental_defineProviderBridge({
  start(context) {
    dataDir = bridgeInstallationDataDir(context.dataDir);
    desktop = createDesktopInstaller({ dataDir });
    ensureRustAcp = createAcpGuard({ dataDir });
    ensureProjectAcp = createAcpGuard({ dataDir, minVersion: projectMinimum });
    ensureRemoteAcp = createAcpGuard({ dataDir, minVersion: remoteMinimum });
    acp.start?.(context);
  },
  async handleLine(line) {
    let request;
    try { request = JSON.parse(line); }
    catch { acp.handleLine(line); return; }
    try {
      if (request?.method === "provider/installation/status") {
        reply(request.id, { result: await installationStatus(providerInstallationStatusParamsSchema.parse(request.params)) });
        return;
      }
      if (request?.method === "provider/installation/run") {
        reply(request.id, { result: await installationRun(request.params) });
        return;
      }
      const options = request.params?.providerOptions ?? request.params?.options?.providerOptions;
      const remote = remoteSpec(options);
      if (remote && !remote.args?.[2]) throw new AcpSetupError("Set a valid Remote ACP server URL in ZCode settings.");
      if (remote?.args?.[3] === "--token-file" && !remote.args[4]) throw new AcpSetupError("Set the absolute path to the remote token file on the BB machine.");
      const projectIndex = remote?.args?.indexOf("--project") ?? -1;
      if (projectIndex >= 0 && !/^[a-zA-Z0-9_-]{1,64}$/.test(remote?.args?.[projectIndex + 1] ?? "")) {
        throw new AcpSetupError("Use a remote project ID containing letters, digits, hyphens or underscores.");
      }
      const ensure = projectIndex >= 0 ? ensureProjectAcp : remote ? ensureRemoteAcp : ensureRustAcp;
      if (catalogMethods.has(request?.method)) await ensure(options);
      const resolvedLine = resolveBridgeLine(line, dataDir);
      if (!catalogMethods.has(request?.method) && request?.method !== "provider/health") { acp.handleLine(resolvedLine); return; }
      const resolved = JSON.parse(resolvedLine);
      const spec = (resolved.params?.providerOptions ?? resolved.params?.options?.providerOptions)?.acpLaunchSpec;
      if (spec?.env && !remote) spec.env = await withModelCatalog(dataDir, spec.env);
      acp.handleLine(JSON.stringify(resolved));
    } catch (error) {
      const message = error instanceof AcpSetupError ? error.message : "ZCode provider request failed. Check installation and access in the plugin settings.";
      reply(request?.id, { error: { code: -32000, message } });
    }
  },
  onClose: () => acp.onClose?.(),
  onSigterm: () => acp.onSigterm?.(),
  onSigint: () => acp.onSigint?.(),
});
