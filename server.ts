import type { BbPluginApi, JsonValue } from "@get-bb/plugin-sdk";
import registerUsageSource from "./usage/server.js";
import { acpRpcContract } from "./acp-contract.js";
import { hostContract } from "./contract.js";
import { registerQuotaRetry } from "./quota-retry.js";
export { rpcContract } from "./contract.js";
export { registerUsageSource };
export const ZCODE_CLI_PROVIDER_ID = "acp-zcode-cli";

export function launchSpec(values: Readonly<Record<string, unknown>>) {
  const command = String(values.acpCommand ?? "").trim() || "zcode-acp";
  const native = String(values.nativeEntry ?? "").trim();
  const remote = values.remote === true;
  const project = String(values.remoteProject ?? "").trim();
  const tokenFile = String(values.remoteTokenFile ?? "").trim();
  // A pasted token must never become part of the command line.
  const validPath = !tokenFile || /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(tokenFile);
  let endpoint = "";
  if (remote) {
    try {
      const url = new URL(String(values.remoteUrl ?? "").trim());
      if (["ws:", "wss:"].includes(url.protocol) && !url.username && !url.password && !url.search && !url.hash) endpoint = url.href;
    } catch { /* An empty URL fails closed in the bridge. */ }
  }
  return {
    displayName: "ZCode CLI", command,
    args: remote ? ["connect", "--url", endpoint, ...(tokenFile ? ["--token-file", validPath ? tokenFile : ""] : []), ...(project ? ["--project", project] : [])] : [],
    env: remote ? {} : {
      ...(native && { ZCODE_NATIVE_ENTRY: native }),
      ZCODE_NATIVE_USER_MCP: values.userMcp === true ? "1" : "0",
    },
    permissionCli: { full: ["--bb-permission=full"], workspaceWrite: ["--bb-permission=accept-edits"] },
  };
}
export default async function plugin(bb: BbPluginApi): Promise<void> {
  const settings = bb.settings.define({
    acpCommand: {
      type: "string",
      label: "ACP executable / Исполняемый файл ACP",
      description: "Optional for all computers. Leave empty for automatic setup. / Для всех компьютеров. Оставьте пустым для автоматической настройки.",
      default: "",
    },
    nativeEntry: {
      type: "string",
      label: "ZCode CLI path / Путь к CLI ZCode",
      description: "Optional for all computers. Set only for a custom resources/glm/zcode.cjs. / Для всех компьютеров. Укажите только при нестандартном пути к resources/glm/zcode.cjs.",
      default: "",
    },
    remote: {
      type: "boolean", default: false,
      label: "Remote ACP / Удалённый ACP",
      description: "Off runs locally. On uses the server project for all new chats. / Выключено — локально. Включено — все новые чаты работают с проектом на сервере.",
    },
    remoteUrl: {
      type: "string", default: "",
      label: "Server URL / Адрес сервера",
      description: "wss://zcode.example.com:8080/ · ws://127.0.0.1:8080/ for a tunnel / для туннеля. No credentials / Без паролей и токенов.",
    },
    remoteTokenFile: {
      type: "string", default: "",
      label: "Remote token file / Файл токена",
      description: "Absolute path on the BB machine, never the token itself. / Полный путь на машине BB. Сам токен не вводите. По умолчанию ZCODE_ACP_TOKEN или ~/.zcode-bridge/remote.token.",
    },
    remoteProject: {
      type: "string", default: "",
      label: "Remote project ID / ID удалённого проекта",
      description: "Server project ID for new chats, e.g. api. Empty uses the default. Requires ACP 0.4.1+ on both sides. / ID из настроек сервера, например api. Пусто — проект по умолчанию. Нужен ACP 0.4.1+ на обеих машинах.",
    },
    userMcp: {
      type: "boolean",
      label: "Include ZCode MCP servers / Подключать MCP-серверы ZCode",
      description: "In local mode, new chats on all computers can start servers from each ZCode profile alongside BB tools. Requires ACP 0.3.9+. / В локальном режиме в новых чатах на всех компьютерах будут запускаться серверы из профиля ZCode вместе с инструментами BB. Требуется ACP 0.3.9+.",
      default: false,
    },
  });
  let registered: { dispose(): void } | undefined;
  const register = (values: Readonly<Record<string, unknown>>) => {
    registered?.dispose();
    registered = bb.providers.register({
      id: ZCODE_CLI_PROVIDER_ID, displayName: "ZCode CLI", icon: "./icons/zcode.svg", family: "acp",
      strings: {
        signInHint: values.remote ? "Sign in to ZCode on the remote server." : "Open Accounts and sign-in in ZCode plugin settings for the agent machine.",
        expiredHint: values.remote ? "Refresh your sign-in on the remote server." : "Sign in again under Accounts and sign-in, then retry.",
        installUrl: "https://github.com/ichinya/zcode-acp",
      },
      experimental_visibility: "installed",
      experimental_bridgeOptions: { acpLaunchSpec: launchSpec(values) as JsonValue, zcodeUseManagedAcp: !String(values.acpCommand ?? "").trim() },
      deriveProviderOptions: context => ({ acpLaunchSpec: launchSpec(context.settings) as JsonValue, zcodeUseManagedAcp: !String(context.settings.acpCommand ?? "").trim() }),
      models: { scope: "host" },
      maintenance: { health: true, usage: false, installation: true },
      capabilities: {
        supportsServiceTier: false, supportsNativeUserQuestion: false,
        supportsManualCompaction: false, supportsThreadArchive: false, supportsThreadRename: false,
        fork: "none", permissionModes: ["accept-edits", "full"], reasoningLevels: ["low", "high", "max"],
      },
      reasoningLevels: [{ id: "low", label: "Low" }, { id: "high", label: "High" }, { id: "max", label: "Max" }],
      composerActions: [],
    });
  };
  register(await settings.get());
  registerQuotaRetry(bb, ZCODE_CLI_PROVIDER_ID, () => settings.get());
  settings.onChange(values => register(values));
  bb.onDispose(() => registered?.dispose());
  const host = bb.hosts.experimental_client({ contract: hostContract });
  const connectedHost = async (hostId: string) => {
    const machine = (await bb.sdk.hosts.list()).find(item => item.id === hostId && item.type !== "ephemeral");
    if (!machine || machine.status !== "connected") throw new Error("Select a connected computer / Выберите подключённый компьютер");
  };
  bb.rpc.register(acpRpcContract, {
    "auth.status": async ({ hostId }) => {
      await connectedHost(hostId);
      const values = await settings.get();
      return host.call("accountStatus", { acpCommand: String(values.acpCommand ?? "").trim(), nativeEntry: String(values.nativeEntry ?? "").trim() }, { hostId, timeoutMs: 15_000 });
    },
    "auth.start": async ({ hostId, ...input }) => { await connectedHost(hostId); return host.call("accountLogin", input, { hostId, timeoutMs: 15_000 }); },
    "auth.cancel": async ({ hostId, ...input }) => { await connectedHost(hostId); return host.call("accountCancel", input, { hostId, timeoutMs: 15_000 }); },
    "auth.activate": async ({ hostId, ...input }) => { await connectedHost(hostId); return host.call("accountActivate", input, { hostId, timeoutMs: 15_000 }); },
    "auth.delete": async ({ hostId, ...input }) => { await connectedHost(hostId); return host.call("accountDelete", input, { hostId, timeoutMs: 15_000 }); },
    "zcode.getProfile": async ({ hostId }) => {
      await connectedHost(hostId);
      return host.call("getProfile", {}, { hostId });
    },
    "zcode.setProfile": async ({ hostId, profilePath }) => {
      await connectedHost(hostId);
      return host.call("setProfile", { profilePath }, { hostId });
    },
    "zcode.install": async ({ hostId, upgrade, preview }) => {
      await connectedHost(hostId);
      return host.call("desktopInstall", { nativeEntry: String((await settings.get()).nativeEntry ?? "").trim(), ...(upgrade && { upgrade }), ...(preview && { preview }) }, { hostId, timeoutMs: 15_000 });
    },
    "zcode.installStatus": async ({ hostId, refresh }) => {
      await connectedHost(hostId);
      return host.call("desktopInstallStatus", { nativeEntry: String((await settings.get()).nativeEntry ?? "").trim(), ...(refresh && { refresh }) }, { hostId, timeoutMs: 15_000 });
    },
    "zcode.checkModels": async ({ hostId }) => {
      await connectedHost(hostId);
      const values = await settings.get();
      const nativeEntry = String(values.nativeEntry ?? "").trim();
      const catalog = values.remote ? null : await host.call("catalogInfo", { nativeEntry }, { hostId, timeoutMs: 10_000 });
      const result = await bb.sdk.providers.models({ hostId, providerId: ZCODE_CLI_PROVIDER_ID,
        preferCached: false, signal: AbortSignal.timeout(30_000) }).catch(() => null);
      return { catalog, modelCount: result && !result.modelLoadError ? result.models.length : null };
    },
    "zcode.refreshModels": async ({ hostId }) => {
      await connectedHost(hostId);
      await bb.sdk.providers.models({ hostId, providerId: ZCODE_CLI_PROVIDER_ID, preferCached: false, signal: AbortSignal.timeout(30_000) });
      return { ok: true as const };
    },
    "acp.hosts": async () => ({ hosts: (await bb.sdk.hosts.list()).filter(item => item.type !== "ephemeral").map(item => ({ id: item.id, name: item.name, connected: item.status === "connected" })) }),
    "acp.status": async ({ hostId, refresh }) => {
      await connectedHost(hostId);
      return host.call("acpStatus", { acpCommand: String((await settings.get()).acpCommand ?? "").trim(), refresh }, { hostId, timeoutMs: 45_000 });
    },
    "acp.install": async ({ hostId }) => {
      await connectedHost(hostId);
      return host.call("acpInstall", {}, { hostId, timeoutMs: 180_000 });
    },
    "acp.useManaged": async ({ hostId }) => {
      await connectedHost(hostId);
      const result = await host.call("acpStatus", { acpCommand: "", refresh: false }, { hostId, timeoutMs: 45_000 });
      if (result.current?.source !== "managed") throw new Error("Install ACP on this computer first");
      await settings.experimental_set({ acpCommand: "" });
      return { ok: true as const };
    },
  }, { experimental_discoverable: true });
  registerUsageSource(bb,
    async () => String((await settings.get()).nativeEntry ?? "").trim(),
    async () => String((await settings.get()).acpCommand ?? "").trim(),
    async () => (await settings.get()).remote === true);
}
