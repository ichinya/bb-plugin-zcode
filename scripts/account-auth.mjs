import { randomBytes, randomUUID } from "node:crypto";
import { setTimeout as sleep } from "node:timers/promises";
import { readProfiles, saveProfile, activateProfile, deleteProfile, profileTokenStatus, PROFILE_ID } from "./account-profiles.mjs";

const API = "https://zcode.z.ai/api/v1/oauth/cli";
const LIMIT = 65536;
const active = flow => flow && ["starting", "pending"].includes(flow.phase);
export function validAuthorizeUrl(value, family) {
  try {
    const u = new URL(value);
    const origins = family === "bigmodel" ? ["https://bigmodel.cn", "https://open.bigmodel.cn", "https://zcode.z.ai"] : ["https://chat.z.ai", "https://z.ai", "https://zcode.z.ai"];
    return u.protocol === "https:" && !u.username && !u.password && origins.includes(u.origin) && value.length <= 8192 ? u.href : null;
  } catch { return null; }
}
const text = value => typeof value === "string" && value.trim().length > 0 && value.length <= 16384 ? value : null;

export function createAccountAuth({ dataDir, fetchImpl = fetch, now = Date.now, delay = sleep }) {
  let flow = null, pending = null, controller = null;
  // Public flow data deliberately excludes poll tokens and OAuth result tokens.
  const view = () => flow ? { ...flow } : null;
  const status = () => {
    const index = readProfiles(dataDir);
    return { active: index.active, profiles: index.profiles.map(profile => { const { revision, accessExpiresAt, ...publicProfile } = profile; return { ...publicProfile, ...profileTokenStatus(dataDir, profile, now()) }; }), flow: view() };
  };
  async function request(route, pollToken, signal, body) {
    let result;
    try { result = await fetchImpl(`${API}/${route}`, { method: body ? "POST" : "GET", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), headers: { Authorization: `Bearer ${pollToken}`, ...(body ? { "Content-Type": "application/json" } : {}) }, ...(body ? { body: JSON.stringify(body) } : {}) }); }
    catch { signal.throwIfAborted(); throw new Error("network_failed"); }
    if (!result.ok || !result.body) throw new Error(result.status === 401 || result.status === 403 ? "auth_rejected" : "network_failed");
    const chunks = []; let size = 0;
    for await (const chunk of result.body) { size += chunk.length; if (size > LIMIT) throw new Error("invalid_response"); chunks.push(chunk); }
    let envelope;
    try { envelope = JSON.parse(Buffer.concat(chunks).toString("utf8")); } catch { throw new Error("invalid_response"); }
    if (envelope?.code !== 0 || !envelope.data || typeof envelope.data !== "object") throw new Error("auth_rejected");
    return envelope.data;
  }
  async function perform(operation, { family, accountId, label }, signal) {
    const pollToken = randomBytes(32).toString("hex");
    try {
      const result = await request("init", pollToken, signal, { provider: family });
      const url = validAuthorizeUrl(result.authorize_url, family);
      const expiresAt = Math.min(now() + 300_000, Number(result.expires_at) * 1000);
      if (!url || !text(result.flow_id) || !Number.isFinite(expiresAt) || expiresAt <= now() || !Number.isFinite(result.poll_interval_sec) || result.poll_interval_sec < 1 || result.poll_interval_sec > 60) throw new Error("invalid_response");
      signal.throwIfAborted();
      if (flow?.id !== operation) return;
      flow = { ...flow, phase: "pending", url, expiresAt };
      while (now() < expiresAt) {
        signal.throwIfAborted();
        let value;
        try { value = await request(`poll/${encodeURIComponent(result.flow_id)}`, pollToken, signal); }
        catch (error) { if (signal.aborted || error.message !== "network_failed") throw error; }
        signal.throwIfAborted();
        if (flow?.id !== operation || now() >= expiresAt) break;
        if (value?.status === "failed") throw new Error("auth_rejected");
        if (value?.status === "ready") {
          let accessToken = text(value[family]?.access_token) || text(value[family]?.accessToken);
          const jwt = text(value.token), user = value.user;
          if (!accessToken || !jwt || !text(user?.user_id)) throw new Error("invalid_response");
          // ZCode Desktop's ZaiProviderAdapter.normalizePolledTokenSet does this
          // before saving: the OAuth token lasts only one hour and is not the
          // durable business login consumed by Coding Plan.
          let accessExpiresAt = null;
          if (family === "zai") {
            const normalized = await normalizeZaiLogin(accessToken, signal);
            accessToken = normalized.token; accessExpiresAt = normalized.expiresAt;
          }
          signal.throwIfAborted();
          if (flow?.id !== operation || flow.phase === "cancelled") return;
          const profile = saveProfile(dataDir, { id: accountId || randomUUID(), family, label, user, accessToken, jwt, accessExpiresAt, refreshToken: text(value[family]?.refresh_token) || text(value[family]?.refreshToken) }, signal);
          flow = { ...flow, accountId: profile.id, phase: "ready", url: null, error: null };
          return;
        }
        if (value && value.status !== "pending") throw new Error("invalid_response");
        await delay(Math.min(result.poll_interval_sec * 1000, Math.max(0, expiresAt - now())), undefined, { signal });
      }
      if (flow?.id === operation) flow = { ...flow, phase: "expired", url: null, error: "expired" };
    } catch (error) {
      if (flow?.id !== operation || flow.phase === "cancelled") return;
      const allowed = ["network_failed", "auth_rejected", "invalid_response", "profile_limit", "invalid_profile", "business_login_failed"];
      flow = { ...flow, phase: signal.aborted ? "cancelled" : "failed", url: null, error: signal.aborted ? "cancelled" : allowed.includes(error?.message) ? error.message : "save_failed" };
    }
  }
  async function normalizeZaiLogin(token, signal) {
    try {
      const response = await fetchImpl("https://api.z.ai/api/auth/z/login", { method: "POST", redirect: "error", signal: AbortSignal.any([signal, AbortSignal.timeout(15_000)]), headers: { "Content-Type": "application/json" }, body: JSON.stringify({ token }) });
      if (!response.ok || !response.body) throw new Error();
      const chunks = []; let size = 0;
      for await (const chunk of response.body) { size += chunk.length; if (size > LIMIT) throw new Error(); chunks.push(chunk); }
      const result = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      const businessToken = text(result.data?.access_token) || text(result.data?.accessToken);
      if (![0, 200, "0", "200"].includes(result.code) || result.success === false || !businessToken) throw new Error();
      const seconds = result.data?.expires_in;
      return { token: businessToken, expiresAt: Number.isFinite(seconds) && seconds > 0 ? now() + seconds * 1000 : null };
    } catch { signal.throwIfAborted(); throw new Error("business_login_failed"); }
  }
  return {
    status,
    /** @param {{family: "zai" | "bigmodel", accountId?: string | null, label?: string, signal: AbortSignal}} input */
    start({ family, accountId = null, label = "", signal }) {
      if (active(flow) || pending) throw new Error("auth_in_progress");
      const index = readProfiles(dataDir);
      if (!["zai", "bigmodel"].includes(family)) throw new Error("invalid_profile");
      if (accountId && (!PROFILE_ID.test(accountId) || !index.profiles.some(p => p.id === accountId && p.family === family))) throw new Error("invalid_profile");
      if (!accountId && index.profiles.length >= 20) throw new Error("profile_limit");
      controller = new AbortController();
      const linked = AbortSignal.any([signal, controller.signal]);
      const id = randomUUID();
      flow = { id, family, accountId, phase: "starting", url: null, expiresAt: null, error: null };
      pending = perform(id, { family, accountId, label: label.trim().slice(0, 80) }, linked).finally(() => { pending = null; controller = null; });
      return status();
    },
    cancel(flowId) {
      if (flow?.id !== flowId) throw new Error("flow_not_found");
      if (active(flow)) { flow = { ...flow, phase: "cancelled", url: null, error: null }; controller?.abort(); }
      return status();
    },
    activate(id) { if (active(flow)) throw new Error("auth_in_progress"); activateProfile(dataDir, id); return status(); },
    remove(id) { if (active(flow)) throw new Error("auth_in_progress"); deleteProfile(dataDir, id); return status(); },
    async wait() { await pending; },
  };
}
