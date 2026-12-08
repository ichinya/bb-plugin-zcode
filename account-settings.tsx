import { useCallback, useEffect, useRef, useState } from "react";
import { useRpc } from "@get-bb/plugin-sdk/app";
import { acpRpcContract, type accountStatus } from "./acp-contract.js";
import type { z } from "zod";

const copy = {
  ru: {
    title: "Аккаунты и вход", expiredProfile: "Авторизация истекла — войдите заново", unavailableProfile: "Не удалось прочитать сохранённый вход", validUntil: "Авторизация действует до", refresh: "Обновить состояние", loading: "Загрузка…", active: "Используется", none: "Аккаунт не подключён", desktop: "Профиль машины", desktopNote: "Используется вход из папки профиля ZCode на этой машине.", desktopMissing: "В папке профиля ZCode не найден доступный вход.",
    login: "Войти", add: "Войти в другой аккаунт", use: "Использовать", again: "Войти заново", remove: "Удалить профиль", disconnect: "Отключить в BB", label: "Название профиля (необязательно)", family: "Сервис аккаунта", open: "Открыть страницу входа", pending: "Завершите вход в браузере на телефоне или компьютере. Эта страница сама получит результат.", starting: "Создаётся ссылка…", waiting: "Ожидание входа…", ready: "Вход сохранён", cancelled: "Вход отменён", expired: "Срок ссылки истёк. Создайте новую.", cancel: "Отменить вход", until: "Ссылка действует до", failed: "Не удалось войти. Создайте новую ссылку и повторите.", error: "Действие не выполнено. Проверьте подключение выбранной машины и повторите.",
    note: "Профили хранятся зашифрованно на выбранной машине. Смена аккаунта применяется к новым чатам, моделям и квотам. Уже запущенные чаты перезапустите. Удаление профиля удаляет его сохранённый вход из плагина.",
  },
  en: {
    title: "Accounts and sign-in", expiredProfile: "Authorization expired — sign in again", unavailableProfile: "Could not read the saved sign-in", validUntil: "Authorization expires at", refresh: "Refresh status", loading: "Loading…", active: "In use", none: "No account connected", desktop: "Machine profile", desktopNote: "Uses the saved sign-in from this computer’s ZCode profile directory.", desktopMissing: "No saved sign-in is available in the ZCode profile directory.",
    login: "Sign in", add: "Sign in to another account", use: "Use account", again: "Sign in again", remove: "Delete profile", disconnect: "Disconnect from BB", label: "Profile name (optional)", family: "Account service", open: "Open sign-in page", pending: "Complete sign-in in your phone or computer browser. This page will receive the result automatically.", starting: "Creating sign-in link…", waiting: "Waiting for sign-in…", ready: "Sign-in saved", cancelled: "Sign-in cancelled", expired: "Link expired. Create a new link.", cancel: "Cancel sign-in", until: "Link expires at", failed: "Could not sign in. Create a new link and try again.", error: "The action failed. Check the selected computer's connection and retry.",
    note: "Encrypted profiles are stored on the selected computer. Account changes apply to new chats, model discovery and quotas. Restart already running chats. Deleting a profile removes its saved sign-in from the plugin.",
  },
};
type Status = z.infer<typeof accountStatus>;
const pendingFlow = (data: Status | null) => Boolean(data?.flow && ["starting", "pending"].includes(data.flow.phase));

export function AccountSettings({ hostId, language, acpCommand, nativeEntry, onChange }: { hostId: string; language: "ru" | "en"; acpCommand: unknown; nativeEntry: unknown; onChange: () => void }) {
  const rpc = useRpc<typeof acpRpcContract>();
  const text = copy[language];
  const [data, setData] = useState<Status | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(false);
  const [family, setFamily] = useState<"zai" | "bigmodel">("zai");
  const [label, setLabel] = useState("");
  const sequence = useRef(0), seenFlow = useRef<string | null>(null);
  const changed = useRef(onChange); changed.current = onChange;
  const refresh = useCallback(async () => {
    if (!hostId) return;
    const request = sequence.current;
    try { const value = await rpc.call("auth.status", { hostId }); if (request === sequence.current) { setData(value); setError(false); } }
    catch { if (request === sequence.current) setError(true); }
  }, [hostId, rpc]);

  useEffect(() => {
    sequence.current++; seenFlow.current = null; setData(null); setBusy(false); setError(false); setLabel("");
    void refresh();
    return () => { sequence.current++; };
  }, [refresh, acpCommand, nativeEntry]);

  const waiting = pendingFlow(data);
  useEffect(() => {
    if (!waiting) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() { await refresh(); if (!stopped) timer = setTimeout(() => void poll(), 2000); }
    timer = setTimeout(() => void poll(), 1000);
    return () => { stopped = true; clearTimeout(timer); };
  }, [waiting, refresh]);
  useEffect(() => {
    if (data?.flow?.phase === "starting" || data?.flow?.phase === "pending") seenFlow.current = data.flow.id;
    if (data?.flow?.phase === "ready" && seenFlow.current === data.flow.id) { seenFlow.current = null; changed.current(); }
  }, [data?.flow?.id, data?.flow?.phase]);

  async function action(run: () => Promise<Status>, notify = true) {
    const request = ++sequence.current;
    setBusy(true); setError(false);
    try {
      const result = await run();
      if (request === sequence.current) { setData(result); if (notify) changed.current(); }
    } catch { if (request === sequence.current) setError(true); }
    finally { if (request === sequence.current) setBusy(false); }
  }
  const button = "rounded-md border px-3 py-1.5 disabled:opacity-50";
  const disabled = busy || waiting || !hostId || !data;
  const selected = data?.profiles.find(p => p.id === data.active);
  const connected = Boolean((selected && selected.authorization === "saved") || (data?.active === "desktop" && data.desktop === "connected"));
  return <section className="flex min-w-0 flex-col gap-3 rounded-md border p-3" aria-label={text.title} aria-busy={busy}>
    <h3 className="font-semibold">{text.title}</h3>
    {!data && !error && <p>{text.loading}</p>}
    {data && <p role="status">{selected?.authorization === "expired" ? text.expiredProfile : selected?.authorization === "unavailable" ? text.unavailableProfile : connected ? `${text.active}: ${selected ? selected.label || selected.email || selected.family : text.desktop}` : text.none}</p>}
    {data && (data.desktop === "connected" || data.profiles.length > 0) && <details>
      <summary className="cursor-pointer">{language === "ru" ? "Управление аккаунтами" : "Manage accounts"}</summary>
      <div className="mt-2 flex flex-col gap-2">
        {data?.desktop === "connected" && <div className="flex min-w-0 flex-col gap-2">
          <strong>{text.desktop}</strong><p className="text-muted-foreground">{text.desktopNote}</p>
          {data.active !== "desktop" && <button className={`${button} self-start`} disabled={disabled} onClick={() => void action(() => rpc.call("auth.activate", { hostId, accountId: "desktop" }))}>{text.use}</button>}
        </div>}
        {data?.profiles.map(profile => <div key={profile.id} className="flex min-w-0 flex-col gap-2 border-t pt-2">
          <strong className="break-words">{profile.label || profile.email || profile.name} · {profile.family === "zai" ? "Z.ai" : "BigModel"}{data.active === profile.id ? ` · ${text.active}` : ""}</strong>
          {profile.authorization === "expired" && <p role="status" className="text-destructive">{text.expiredProfile}</p>}{profile.authorization === "saved" && profile.expiresAt && <p className="text-muted-foreground">{text.validUntil} {new Date(profile.expiresAt).toLocaleString(language)}</p>}{profile.email && profile.email !== profile.label && <p className="break-all text-muted-foreground">{profile.email}</p>}
          <div className="flex flex-wrap gap-2">
            {data.active !== profile.id && <button className={button} disabled={disabled} onClick={() => void action(() => rpc.call("auth.activate", { hostId, accountId: profile.id }))}>{text.use}</button>}
            <button className={button} disabled={disabled} onClick={() => void action(() => rpc.call("auth.start", { hostId, family: profile.family, accountId: profile.id, label: profile.label }), false)}>{text.again}</button>
            <button className={button} disabled={disabled} onClick={() => void action(() => rpc.call("auth.delete", { hostId, accountId: profile.id }))}>{text.remove}</button>
          </div>
        </div>)}
        {connected && <button className={`${button} self-start`} disabled={disabled} onClick={() => void action(() => rpc.call("auth.activate", { hostId, accountId: null }))}>{text.disconnect}</button>}
      <p className="text-muted-foreground">{text.note}</p>
      </div>
    </details>}
    <div className="flex flex-col gap-2 border-t pt-2">
      <details>
        <summary className="cursor-pointer text-muted-foreground">{language === "ru" ? "Параметры входа" : "Sign-in options"} · {family === "zai" ? "Z.ai" : "BigModel"}</summary>
        <div className="mt-2 flex flex-col gap-2">
          <label className="flex flex-wrap items-center gap-2">{text.family}<select aria-label={text.family} className="rounded border bg-background px-2 py-1" disabled={disabled} value={family} onChange={event => setFamily(event.target.value as "zai" | "bigmodel")}><option value="zai">Z.ai</option><option value="bigmodel">BigModel</option></select></label>
          <label className="flex flex-col gap-1">{text.label}<input className="min-w-0 rounded border bg-background px-2 py-1" maxLength={80} value={label} disabled={disabled} onChange={event => setLabel(event.target.value)} /></label>
        </div>
      </details>
      <button className={`${button} self-start`} disabled={disabled || (data?.profiles.length ?? 0) >= 20} onClick={() => void action(() => rpc.call("auth.start", { hostId, family, label }), false)}>{waiting ? data?.flow?.phase === "pending" ? text.waiting : text.starting : connected || Boolean(data?.profiles.length) ? text.add : text.login}</button>
    </div>
    {data?.flow && <div className="flex min-w-0 flex-col gap-2" aria-live="polite">
      {data.flow.phase === "starting" && <p>{text.starting}</p>}
      {data.flow.phase === "pending" && data.flow.url && <>
        <a className="self-start rounded-md border px-3 py-2 underline" href={data.flow.url} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">{text.open}</a>
        <p>{text.pending}</p>
        {data.flow.expiresAt && <p className="text-muted-foreground">{text.until} {new Date(data.flow.expiresAt).toLocaleTimeString(language)}</p>}
      </>}
      {waiting && <button className={`${button} self-start`} disabled={busy} onClick={() => void action(() => rpc.call("auth.cancel", { hostId, flowId: data.flow!.id }), false)}>{text.cancel}</button>}
      {data.flow.phase === "ready" && <p>{text.ready}</p>}
      {data.flow.phase === "expired" && <p>{text.expired}</p>}
      {data.flow.phase === "cancelled" && <p>{text.cancelled}</p>}
      {data.flow.phase === "failed" && <p role="alert" className="text-destructive">{text.failed}</p>}
    </div>}
    {error && <p role="alert" className="text-destructive">{text.error}</p>}
    <button className={`${button} self-start`} disabled={busy || !hostId} onClick={() => void refresh()}>{text.refresh}</button>

  </section>;
}
