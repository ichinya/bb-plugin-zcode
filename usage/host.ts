import { experimental_defineHostEntry } from "@get-bb/plugin-sdk/host";
import { hostContract } from "../contract.js";
import { usageSchema } from "./contract.js";
import { selectAcp } from "../scripts/managed-acp.mjs";
import { createAcpInstaller } from "../scripts/acp-installer.mjs";
import { runJson } from "../scripts/native-cli.mjs";
import { PlanUsageCache } from "./usage-cache.mjs";
import { acpHostContract, desktopInstallation, desktopStatus, accountStatus } from "../acp-contract.js";
import { resolveModelCatalog, withModelCatalog } from "../scripts/model-catalog.mjs";
import { compareDesktopVersions } from "../scripts/zcode-installation.mjs";
import { createDesktopInstaller } from "../scripts/zcode-installer.mjs";
import { nativeEnvironment, desktopProfileEnvironment } from "../scripts/zcode-installation.mjs";
import { readProfilePath, saveProfilePath } from "../scripts/profile-path.mjs";
const cache = new PlanUsageCache();
const installers = new Map<string, ReturnType<typeof createAcpInstaller>>();
function installer(dataDir: string) {
  let value = installers.get(dataDir);
  if (!value) { value = createAcpInstaller({ dataDir }); installers.set(dataDir, value); }
  return value;
}
import { createAccountAuth } from "../scripts/account-auth.mjs";
const accounts = new Map<string, ReturnType<typeof createAccountAuth>>();
const desktopAccess = new Map<string, { until: number; state: "connected" | "signed-out" | "unavailable" }>();
function account(dataDir: string) {
  let value = accounts.get(dataDir);
  if (!value) { value = createAccountAuth({ dataDir }); accounts.set(dataDir, value); }
  return value;
}
function accountView(dataDir: string) {
  return accountStatus.parse({ ...account(dataDir).status(), desktop: desktopAccess.get(dataDir)?.state ?? "unavailable" });
}
const desktops = new Map<string, ReturnType<typeof createDesktopInstaller>>();
function desktop(dataDir: string) {
  let value = desktops.get(dataDir);
  if (!value) { value = createDesktopInstaller({ dataDir }); desktops.set(dataDir, value); }
  return value;
}
export default experimental_defineHostEntry({
  contract: hostContract,
  handlers: {
    accountStatus: async (input, context) => {
      const dataDir = context.experimental_paths.dataDir;
      const saved = desktopAccess.get(dataDir);
      if (!saved || saved.until < Date.now()) {
        let state: "connected" | "signed-out" | "unavailable" = "unavailable";
        try {
          const result = await runJson(["account-scope"], { acpCommand: selectAcp(dataDir, input.acpCommand).executable, nativeEnv: desktopProfileEnvironment(dataDir, input.nativeEntry), signal: context.signal, timeout: 8_000 }) as { scope?: string };
          state = result.scope === "signed-out" ? "signed-out" : result.scope && /^[a-f0-9]{64}$/.test(result.scope) ? "connected" : "unavailable";
        } catch { /* Only a fixed state leaves the host. */ }
        desktopAccess.set(dataDir, { state, until: Date.now() + 15_000 });
      }
      return accountView(dataDir);
    },
    accountLogin: (input, context) => {
      const dataDir = context.experimental_paths.dataDir, instance = account(dataDir);
      const lease = context.experimental_retainWorker();
      try {
        instance.start({ ...input, signal: context.lifecycle.signal });
        void instance.wait().finally(() => lease.dispose()).catch(() => {});
        return accountView(dataDir);
      } catch { void lease.dispose(); throw new Error("Could not start ZCode sign-in / Не удалось начать вход в ZCode"); }
    },
    accountCancel: async ({ flowId }, context) => {
      const dataDir = context.experimental_paths.dataDir, instance = account(dataDir);
      instance.cancel(flowId); await instance.wait(); return accountView(dataDir);
    },
    accountActivate: ({ accountId }, context) => {
      const dataDir = context.experimental_paths.dataDir;
      account(dataDir).activate(accountId); cache.clear(); return accountView(dataDir);
    },
    accountDelete: ({ accountId }, context) => {
      const dataDir = context.experimental_paths.dataDir;
      account(dataDir).remove(accountId); cache.clear(); return accountView(dataDir);
    },
    getProfile: (_input, context) => ({ profilePath: readProfilePath(context.experimental_paths.dataDir) }),
    setProfile: ({ profilePath }, context) => saveProfilePath(context.experimental_paths.dataDir, profilePath),
    desktopInstallStatus: async ({ nativeEntry, refresh }, context) => {
      const installer = desktop(context.experimental_paths.dataDir);
      const [stable, preview] = await Promise.all([installer.check(nativeEntry, refresh), installer.check(nativeEntry, refresh, true, true)]);
      const version = preview.latestVersion;
      const newer = version && (!stable.latestVersion || compareDesktopVersions(version, stable.latestVersion) > 0)
        && (!stable.currentVersion || compareDesktopVersions(version, stable.currentVersion) > 0);
      return desktopStatus.parse({ ...stable, previewVersion: newer && !preview.releaseError ? version : null, previewError: Boolean(preview.releaseError) });
    },
    desktopInstall: (input, context) => {
      const instance = desktop(context.experimental_paths.dataDir);
      const lease = context.experimental_retainWorker();
      try {
        const result = instance.start({ ...input, signal: AbortSignal.any([context.lifecycle.signal, AbortSignal.timeout(15 * 60_000)]) });
        void instance.wait().finally(() => lease.dispose()).catch(() => {});
        return desktopInstallation.parse(result);
      } catch (error) { void lease.dispose(); throw error; }
    },
    acpStatus: async (input, context) => installer(context.experimental_paths.dataDir).status({ ...input, signal: AbortSignal.any([context.signal, context.lifecycle.signal, AbortSignal.timeout(40_000)]) }),
    acpInstall: async (_input, context) => installer(context.experimental_paths.dataDir).install({ signal: AbortSignal.any([context.signal, context.lifecycle.signal, AbortSignal.timeout(170_000)]) }),
    catalogInfo: async ({ nativeEntry }, context) => {
      const dir = context.experimental_paths.dataDir;
      const result = await resolveModelCatalog(dir, nativeEnvironment(dir, nativeEntry));
      return acpHostContract.catalogInfo.output.parse(result);
    },
    inventory: async (input, context) => {
      const acpCommand = selectAcp(context?.experimental_paths?.dataDir, input.acpCommand).executable;
      const result = await runJson(["inventory"], { ...input, acpCommand, nativeEnv: nativeEnvironment(context?.experimental_paths?.dataDir, input.nativeEntry), timeout: 8_000 }) as { schemaVersion?: number; installed?: boolean };
      if (result.schemaVersion !== 1 || typeof result.installed !== "boolean") throw new Error("Unsupported zcode-acp inventory response");
      return { installed: result.installed };
    },
    collect: async ({ plan, refresh, ...input }, context) => {
      const signal = AbortSignal.any([context.signal, context.lifecycle.signal]);
      const dataDir = context.experimental_paths.dataDir;
      const nativeEnv = await withModelCatalog(dataDir, nativeEnvironment(dataDir, input.nativeEntry));
      const options = { ...input, acpCommand: selectAcp(dataDir, input.acpCommand).executable, nativeEnv, signal };
      const account = await runJson(["account-scope"], { ...options, timeout: 8_000 }) as { schemaVersion?: number; scope?: string };
      if (account.schemaVersion !== 1 || typeof account.scope !== "string") throw new Error("Unsupported zcode-acp account response");
      const scope = JSON.stringify([options.acpCommand, options.nativeEnv.ZCODE_NATIVE_ENTRY || "", options.nativeEnv.ZCODE_STORAGE_DIR || "", account.scope]);
      return cache.get(plan, scope, refresh, async () => usageSchema.parse(await runJson(["usage", "--plan", plan], { ...options, timeout: 55_000 })));
    },
  },
  dispose: async () => { cache.clear(); installers.clear(); desktops.clear(); accounts.clear(); desktopAccess.clear(); },
});
