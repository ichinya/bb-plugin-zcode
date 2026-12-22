import { useCallback, useEffect, useRef, useState } from "react";
import { definePluginApp, useRpc, useSettings } from "@get-bb/plugin-sdk/app";
import { AccountSettings } from "./account-settings.js";
import { DesktopInstall } from "./desktop-install.js";
import { acpRpcContract } from "./acp-contract.js";
import type { z } from "zod";
import type { acpStatus, modelCheck } from "./acp-contract.js";

const labels = {
  ru: { computer: "Компьютер", current: "Используется", latest: "Последняя версия", managed: "Установлен плагином", missing: "Не установлен", noRelease: "Релиз ещё не опубликован", pending: "Бинарники ещё собираются", install: "Установить", update: "Обновить", check: "Проверить обновления", use: "Использовать установленный ACP", working: "Выполняется…", loading: "Загрузка…", empty: "Нет подключённых компьютеров", offline: "не в сети", ready: "Установлена версия", target: "Платформа", link: "Релизы", custom: "Указанный путь имеет приоритет. Чтобы использовать скачанный ACP, нажмите «Использовать установленный ACP» — поле ACP executable будет очищено для всех компьютеров.", sources: { custom: "указанный путь", managed: "установлен плагином", path: "из PATH" } },
  en: { computer: "Computer", current: "In use", latest: "Latest version", managed: "Installed by plugin", missing: "Not installed", noRelease: "No published release yet", pending: "Binaries are still building", install: "Install", update: "Update", check: "Check for updates", use: "Use installed ACP", working: "Working…", loading: "Loading…", empty: "No connected computers", offline: "offline", ready: "Installed version", target: "Platform", link: "Releases", custom: "The custom path has priority. To use the downloaded ACP, click “Use installed ACP”; this clears ACP executable for all computers.", sources: { custom: "custom path", managed: "installed by plugin", path: "from PATH" } },
};

function ModelAccess({ hostId, language, remote }: { hostId: string; language: "ru" | "en"; remote: boolean }) {
  const rpc = useRpc<typeof acpRpcContract>();
  const [result, setResult] = useState<z.infer<typeof modelCheck> | null>(null);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  const ru = language === "ru";
  const sources = ru ? { custom: "указанный файл", desktop: "ZCode Desktop", cache: "кеш плагина", bundle: "из установки ZCode" }
    : { custom: "custom file", desktop: "ZCode Desktop", cache: "plugin cache", bundle: "bundled" };
  async function check() {
    setBusy(true); setFailed(false); setResult(null);
    try { setResult(await rpc.call("zcode.checkModels", { hostId })); }
    catch { setFailed(true); }
    finally { setBusy(false); }
  }
  return <section className="flex flex-col items-start gap-2 rounded-md border p-3" aria-busy={busy}>
    <h3 className="font-semibold">{ru ? "Модели в BB" : "Models in BB"}</h3>
    <p className="text-muted-foreground">{remote ? (ru ? "Проверьте подключение к серверу и его модели." : "Check the server connection and models.") : ru ? "Проверьте доступ к моделям для выбранного компьютера и аккаунта." : "Check model access for this computer and account."}</p>
    <button className="rounded-md border px-3 py-1.5 disabled:opacity-50" disabled={busy} onClick={() => void check()}>
      {ru ? "Проверить доступ к моделям" : "Check model access"}
    </button>
    {result && <div role="status">
      {!remote && <p>{ru ? "Каталог моделей" : "Model catalog"} · {result.catalog ? sources[result.catalog.source] : (ru ? "не найден" : "unavailable")}
        {result.catalog?.revision != null && <> · {ru ? "ревизия" : "revision"} {result.catalog.revision}</>}</p>}
      <p>{result.modelCount == null ? (ru ? "BB не удалось загрузить модели" : "BB could not load models")
        : (ru ? "Доступно моделей в BB" : "Models available in BB") + " · " + result.modelCount}</p>
      <p>{remote ? (result.modelCount ? (ru ? "Выберите модель в новом чате." : "Choose a model in a new chat.") : (ru ? "Проверьте адрес, токен, сертификат и вход на сервере." : "Check the URL, token, certificate and server sign-in.")) : result.modelCount ? (ru ? "В новом чате выберите ZCode CLI, затем план и модель. Квоты видны в боковой панели BB." : "In a new chat, select ZCode CLI, then choose a plan and model. Your quotas appear in the BB sidebar.")
        : (ru ? "Проверьте установку ZCode, выбранный аккаунт и доступные планы. Затем повторите проверку." : "Check your ZCode installation, selected account and available plans, then try again.")}</p>
    </div>}
    {failed && <p role="alert">{ru ? "Не удалось проверить доступ на этой машине" : "Could not check access on this computer"}</p>}
  </section>;
}

function MachineProfile({ hostId, language, onSaved }: { hostId: string; language: "ru" | "en"; onSaved: () => void }) {
  const rpc = useRpc<typeof acpRpcContract>();
  const ru = language === "ru";
  const [saved, setSaved] = useState<string | null>(null);
  const [path, setPath] = useState("");
  const [saving, setSaving] = useState(false);
  const [message, setMessage] = useState("");
  useEffect(() => {
    let active = true;
    rpc.call("zcode.getProfile", { hostId }).then(({ profilePath }) => {
      if (active) { setSaved(profilePath); setPath(profilePath); }
    }).catch(() => { if (active) setMessage(ru ? "Не удалось прочитать настройку" : "Could not read the profile setting"); });
    return () => { active = false; };
  }, [hostId, rpc, ru]);
  async function save() {
    setSaving(true); setMessage("");
    try {
      const { profilePath } = await rpc.call("zcode.setProfile", { hostId, profilePath: path });
      setSaved(profilePath); setPath(profilePath);
      onSaved(); setMessage(ru ? "Профиль сохранён" : "Profile saved");
      await rpc.call("zcode.refreshModels", { hostId }).catch(() =>
        setMessage(ru ? "Профиль сохранён. Проверьте доступ к моделям." : "Profile saved. Check model access."));
    } catch {
      setMessage(ru ? "Не удалось сохранить путь. Проверьте, что на выбранной машине в этой папке есть .zcode/v2." : "Could not save the path. Check that the directory contains .zcode/v2 on this computer.");
    } finally { setSaving(false); }
  }
  return <section className="flex flex-col items-start gap-2">
    <label className="w-full">{ru ? "Папка профиля ZCode" : "ZCode profile directory"}
      <input className="mt-1 w-full rounded border bg-background px-2 py-1" value={path} disabled={saved === null || saving}
        onChange={event => { setPath(event.target.value); setMessage(""); }} />
    </label>
    <p>{ru ? "Укажите полный путь к папке с .zcode/v2 на выбранной машине. Пустое поле включает стандартный профиль." : "Enter the absolute path to the directory containing .zcode/v2 on this computer. Leave empty to use the default profile."}</p>
    <button className="rounded-md border px-3 py-1.5 disabled:opacity-50" onClick={() => void save()} disabled={saved === null || saved === path.trim() || saving}>{ru ? "Сохранить профиль" : "Save profile"}</button>
    {message && <p role="status">{message}</p>}
  </section>;
}

function AcpSettings() {
  const rpc = useRpc<typeof acpRpcContract>();
  const settings = useSettings();
  const remote = settings.values?.remote === true;
  const [language, setLanguage] = useState<"ru" | "en">(() => {
    try {
      const saved = localStorage.getItem("bb.zcode-acp.language");
      if (saved === "ru" || saved === "en") return saved;
    } catch { /* Browser storage is optional. */ }
    return typeof navigator !== "undefined" && navigator.language.startsWith("ru") ? "ru" : "en";
  });
  useEffect(() => {
    try { localStorage.setItem("bb.zcode-acp.language", language); } catch { /* Storage is optional. */ }
  }, [language]);
  const ru = language === "ru";
  const text = labels[language];
  const [revision, setRevision] = useState(0);
  const [findingHosts, setFindingHosts] = useState(true);
  const [hosts, setHosts] = useState<{ id: string; name: string; connected: boolean }[]>([]);
  const [hostId, setHostId] = useState("");
  const [data, setData] = useState<z.infer<typeof acpStatus> | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const generation = useRef(0);
  const connected = hosts.some(host => host.id === hostId && host.connected);

  async function check() {
    if (connected) { await load(true); return; }
    setBusy(true); setError("");
    try {
      const result = await rpc.call("acp.hosts", {});
      setHosts(result.hosts);
      setHostId(result.hosts.find(host => host.connected)?.id ?? "");
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  useEffect(() => {
    let cancelled = false;
    rpc.call("acp.hosts", {}).then(result => {
      if (cancelled) return;
      setHosts(result.hosts);
      setHostId(result.hosts.find(host => host.connected)?.id ?? "");
    }).catch(err => { if (!cancelled) setError(String(err.message || err)); })
      .finally(() => { if (!cancelled) setFindingHosts(false); });
    return () => { cancelled = true; generation.current++; };
  }, [rpc]);

  const load = useCallback(async (refresh = false) => {
    if (!hostId || !connected) return;
    const request = ++generation.current;
    setBusy(true); setError("");
    try {
      const result = await rpc.call("acp.status", { hostId, refresh });
      if (request === generation.current) setData(result);
    } catch (err) { if (request === generation.current) setError(err instanceof Error ? err.message : String(err)); }
    finally { if (request === generation.current) setBusy(false); }
  }, [rpc, hostId, connected]);

  useEffect(() => { setData(null); setNotice(""); void load(); return () => { generation.current++; }; }, [load, settings.values?.acpCommand]);

  async function install() {
    setBusy(true); setError(""); setNotice("");
    try {
      const result = await rpc.call("acp.install", { hostId });
      setNotice(`${text.ready} ${result.version}`);
      await load();
    } catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  async function useManaged() {
    setBusy(true); setError("");
    try { await rpc.call("acp.useManaged", { hostId }); await load(); }
    catch (err) { setError(err instanceof Error ? err.message : String(err)); }
    finally { setBusy(false); }
  }

  function refreshModels() {
    setRevision(n => n + 1);
    void rpc.call("zcode.refreshModels", { hostId }).catch(() => {});
  }

  const upToDate = Boolean(data?.managed && data.latest?.version === data.managed.version);
  const button = "rounded-md border px-3 py-1.5 text-sm hover:bg-muted disabled:opacity-50 disabled:cursor-not-allowed";
  return (
    <div className="flex min-w-0 flex-col gap-3 text-sm" lang={language}>
      <div className="flex items-center justify-between gap-3">
        <strong>{ru ? "Подключение к BB" : "Connect to BB"}</strong>
        <select aria-label={ru ? "Язык настроек" : "Settings language"} value={language} onChange={event => setLanguage(event.target.value as "ru" | "en")} className="rounded border bg-background px-2 py-1"><option value="ru">Русский</option><option value="en">English</option></select>
      </div>
      <label className="flex flex-wrap items-center gap-2">{text.computer}
        <select aria-label={text.computer} className="min-w-0 max-w-full rounded border bg-background px-2 py-1" value={hostId} onChange={event => setHostId(event.target.value)} disabled={busy}>
          {!connected && <option value="">{findingHosts ? text.loading : text.empty}</option>}
          {hosts.map(host => <option key={host.id} value={host.id} disabled={!host.connected}>{host.name}{host.connected ? "" : ` (${text.offline})`}</option>)}
        </select>
      </label>
      {remote ? <section className="rounded-md border p-3">
        <h3 className="font-semibold">{ru ? "Удалённый проект" : "Remote workspace"} · {String(settings.values?.remoteProject ?? "").trim() || (ru ? "по умолчанию" : "default")}</h3>
        <p>{ru ? "На выбранном компьютере нужен клиент ACP и файл токена. Файлы, команды, аккаунт и MCP остаются на сервере. Локальные вложения и квоты недоступны." : "The selected machine needs the ACP client and token file. Files, commands, sign-in and MCP stay on the server. Local attachments and quota reporting are unavailable."}</p>
      </section> : <p className="text-muted-foreground">{ru ? "Выберите компьютер, на котором запускаются ваши чаты ZCode. Установка и вход выполняются для него." : "Choose the computer that runs your ZCode chats. Installation and sign-in apply to that computer."}</p>}
      {!connected && !findingHosts && <button className={button + " self-start"} disabled={busy} onClick={() => void check()}>{ru ? "Обновить список компьютеров" : "Refresh computers"}</button>}
      {error && <p role="alert" className="break-words text-destructive">{error}</p>}
      {connected && !remote && <DesktopInstall key={hostId} hostId={hostId} language={language} onInstalled={refreshModels} />}
      {connected && <section className="flex min-w-0 flex-col gap-2 rounded-md border p-3" aria-busy={busy}>
        <h3 className="font-semibold">{ru ? "Адаптер BB (zcode-acp)" : "BB adapter (zcode-acp)"}</h3>
        <p className="text-muted-foreground">{remote ? (ru ? "Соединяет BB с удалённым сервером." : "Connects BB to the remote server.") : ru ? "Соединяет BB с приложением ZCode." : "Connects BB to the ZCode application."}</p>
        <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-2">
          <dt>{text.current}</dt><dd>{data?.current ? `${data.current.version} (${text.sources[data.current.source]})` : busy ? text.loading : data ? text.missing : "—"}</dd>
          <dt>{text.latest}</dt><dd>{data?.releaseError ? "—" : data?.latest ? `${data.latest.version}${data.latest.ready ? "" : ` · ${text.pending}`}` : busy ? text.loading : data ? text.noRelease : "—"}</dd>
        </dl>
        {data?.currentError && <p className="break-words text-muted-foreground">{data.currentError}</p>}
        {data && !data.target && <p role="status">{language === "ru" ? "Для этой платформы пока нет готового бинарника." : "No binary is available for this platform yet."}</p>}
        {data?.releaseError && <p role="alert" className="break-words text-destructive">{data.releaseError}</p>}
        {notice && <p role="status">{notice}</p>}
        <div className="flex flex-wrap gap-2">
          <button className={button} disabled={busy} onClick={() => void check()}>{busy ? text.working : text.check}</button>
          {data?.target && data.latest?.ready && !upToDate && <button className={button} disabled={busy} onClick={() => void install()}>{data.managed ? text.update : text.install} ACP</button>}
          {data?.managed && settings.values?.acpCommand && <button className={button} disabled={busy} onClick={() => void useManaged()}>{text.use}</button>}
        </div>
        {data?.managed && settings.values?.acpCommand && <p className="text-muted-foreground">{text.custom}</p>}
        <details>
          <summary className="cursor-pointer">{ru ? "Сведения об адаптере" : "Adapter details"}</summary>
          <dl className="mt-2 grid grid-cols-[auto_1fr] gap-x-3">
            {data?.managed && <><dt>{text.managed}</dt><dd>{data.managed.version}</dd></>}
          {data?.target && <><dt>{text.target}</dt><dd className="break-all">{data.target}</dd></>}
        </dl>
        {data?.current && <code className="break-all text-xs text-muted-foreground">{data.current.executable}</code>}
        <a className="block underline" href="https://github.com/ichinya/zcode-acp/releases" target="_blank" rel="noopener noreferrer">{text.link}</a>
        </details>
      </section>}
      {connected && !remote && <AccountSettings key={`account-${hostId}`} hostId={hostId} language={language} acpCommand={settings.values?.acpCommand} nativeEntry={settings.values?.nativeEntry} onChange={refreshModels} />}
      {connected && <ModelAccess remote={remote} key={JSON.stringify([revision, hostId, remote, settings.values?.remoteUrl, settings.values?.remoteProject, settings.values?.remoteTokenFile, settings.values?.nativeEntry, settings.values?.acpCommand])} hostId={hostId} language={language} />}
      {connected && !remote && <details key={`profile-${hostId}`} className="rounded-md border p-3"><summary className="cursor-pointer font-medium">{ru ? "Другой путь к профилю ZCode" : "Custom ZCode profile directory"}</summary>
        <div className="mt-2"><MachineProfile key={hostId} hostId={hostId} language={language} onSaved={() => setRevision(n => n + 1)} /></div>
      </details>}
      <a className="self-start underline" href={`https://ichinya.github.io/bb-plugin-zcode/${language}/configuration.html`} target="_blank" rel="noreferrer">{ru ? "Документация ZCode для BB" : "ZCode for BB documentation"}</a>
    </div>
  );
}

export default definePluginApp((app) => {
  app.slots.settingsSection({
    id: "zcode-guide",
    title: "ZCode CLI",
    component: AcpSettings,
  });
});
