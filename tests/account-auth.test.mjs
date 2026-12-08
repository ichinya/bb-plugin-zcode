import assert from "node:assert/strict";
import test from "node:test";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createAccountAuth, validAuthorizeUrl } from "../scripts/account-auth.mjs";
import { activateProfile, deleteProfile, readProfiles, saveProfile, selectedAccountEnvironment } from "../scripts/account-profiles.mjs";
import { saveProfilePath } from "../scripts/profile-path.mjs";
import { nativeEnvironment } from "../scripts/zcode-installation.mjs";
import { runJson } from "../scripts/native-cli.mjs";
import { resolveBridgeLine } from "../scripts/managed-acp.mjs";
import plugin from "../dist/server.js";

const signal = () => new AbortController().signal;
function fixture(t, opts = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-auth-"));
  t.after(() => { assert.equal(path.dirname(root), path.resolve(os.tmpdir())); fs.rmSync(root, { recursive: true, force: true }); });
  const calls = [];
  let clock = 1_700_000_000_000, family = "zai", state = "ready", mode = "ok";
  const tokens = { access: "private-access-fixture", business: "private-business-fixture", jwt: "private-jwt-fixture", refresh: "private-refresh-fixture" };
  const fetchImpl = async (url, input) => {
    calls.push({ url, input });
    if (mode === "network") throw new Error(tokens.access);
    if (url === "https://api.z.ai/api/auth/z/login") return Response.json(mode === "business-failure" ? { code: 500, msg: tokens.access } : { code: 200, data: { access_token: tokens.business, expires_in: 30 * 86400 } });
    if (url.endsWith("/init")) {
      family = JSON.parse(input.body).provider;
      return Response.json({ code: 0, data: { flow_id: "server-private-flow", poll_token: "not-returned-to-ui", authorize_url: mode === "unsafe-url" ? "https://evil.example/login" : family === "zai" ? "https://chat.z.ai/api/oauth/authorize?state=public-flow" : "https://bigmodel.cn/login?state=public-flow", expires_at: clock / 1000 + 60, poll_interval_sec: 1 } });
    }
    if (mode === "malformed") return Response.json({ code: 0, data: { status: "ready", token: tokens.jwt, user: { name: "Wrong" } } });
    return Response.json({ code: 0, data: state === "ready" ? { status: "ready", token: tokens.jwt, user: { user_id: "user-one", name: "Alice", email: "alice@example.test", private: tokens.access }, [family]: { access_token: tokens.access, refresh_token: tokens.refresh } } : { status: state } });
  };
  const delay = async (_ms, _value, { signal }) => { signal.throwIfAborted(); clock += 61_000; };
  const auth = createAccountAuth({ dataDir: root, fetchImpl, now: () => clock, delay, ...opts });
  return { root, auth, calls, tokens, advance: seconds => { clock += seconds * 1000; }, now: () => clock, setMode: value => { mode = value; }, setState: value => { state = value; } };
}

test("OAuth init/poll use the official service; only a safe browser link and public metadata reach the UI", async t => {
  const f = fixture(t);
  f.auth.start({ family: "zai", label: "Work", signal: signal() }); await f.auth.wait();
  const publicView = f.auth.status();
  assert.equal(publicView.flow.phase, "ready"); assert.equal(publicView.profiles[0].label, "Work");
  assert.equal(publicView.active, publicView.profiles[0].id);
  assert.equal(f.calls.length, 3); assert.match(f.calls[0].url, /^https:\/\/zcode\.z\.ai\/api\/v1\/oauth\/cli\/init$/);
  assert.equal(f.calls[0].input.headers.Authorization, f.calls[1].input.headers.Authorization);
  assert.equal(f.calls[2].url, "https://api.z.ai/api/auth/z/login");
  assert.equal(JSON.parse(f.calls[2].input.body).token, f.tokens.access);
  assert.equal(f.calls[2].input.headers.Authorization, undefined);
  const serialized = JSON.stringify(publicView);
  for (const token of Object.values(f.tokens)) assert.ok(!serialized.includes(token));
  assert.ok(!serialized.includes("server-private-flow")); assert.ok(!serialized.includes("not-returned-to-ui"));
  const native = selectedAccountEnvironment(f.root);
  const credentials = fs.readFileSync(path.join(native.ZCODE_STORAGE_DIR, "v2/credentials.json"), "utf8");
  for (const token of Object.values(f.tokens)) assert.ok(!credentials.includes(token));
  assert.match(credentials, /enc:v2:env:/);
});

test("profile encryption is readable by the actual Rust ACP without a model call or Desktop writes", async t => {
  const f = fixture(t); f.auth.start({ family: "zai", signal: signal() }); await f.auth.wait();
  const entry = path.join(f.root, "fixture-zcode.cjs"); fs.writeFileSync(entry, "");
  const env = { ...selectedAccountEnvironment(f.root), ZCODE_NATIVE_ENTRY: entry };
  const result = await runJson(["account-scope"], { nativeEnv: env });
  assert.match(result.scope, /^[a-f0-9]{64}$/);
  const first = result.scope;
  f.auth.start({ family: "bigmodel", signal: signal() }); await f.auth.wait();
  const other = await runJson(["account-scope"], { nativeEnv: { ...selectedAccountEnvironment(f.root), ZCODE_NATIVE_ENTRY: entry } });
  assert.notEqual(other.scope, first);
});

test("multiple accounts are isolated; renewal creates a new revision and preserves existing chat paths", async t => {
  const f = fixture(t); f.auth.start({ family: "zai", signal: signal() }); await f.auth.wait();
  const firstId = f.auth.status().active, firstEnv = selectedAccountEnvironment(f.root);
  f.auth.start({ family: "bigmodel", signal: signal() }); await f.auth.wait();
  const secondId = f.auth.status().active;
  assert.notEqual(firstId, secondId); assert.equal(f.auth.status().profiles.length, 2);
  f.auth.activate(firstId); assert.deepEqual(selectedAccountEnvironment(f.root), firstEnv);
  f.auth.start({ family: "zai", accountId: firstId, signal: signal() }); await f.auth.wait();
  assert.equal(f.auth.status().profiles.length, 2);
  assert.notEqual(selectedAccountEnvironment(f.root).ZCODE_STORAGE_DIR, firstEnv.ZCODE_STORAGE_DIR);
  assert.ok(fs.existsSync(path.join(firstEnv.ZCODE_STORAGE_DIR, "v2/credentials.json")));
});

test("disconnect/delete never fall back to Desktop; deleting a profile leaves other accounts intact", async t => {
  const f = fixture(t); f.auth.start({ family: "zai", signal: signal() }); await f.auth.wait();
  const first = f.auth.status().active;
  f.auth.start({ family: "bigmodel", signal: signal() }); await f.auth.wait(); const second = f.auth.status().active;
  f.auth.remove(second); assert.equal(f.auth.status().active, null);
  assert.match(selectedAccountEnvironment(f.root).ZCODE_STORAGE_DIR, /signed-out/);
  assert.equal(f.auth.status().profiles[0].id, first);
  assert.ok(!fs.existsSync(path.join(f.root, "accounts/profiles", second)));
  f.auth.activate("desktop"); assert.deepEqual(selectedAccountEnvironment(f.root), {});
  f.auth.activate(first); f.auth.activate(null); assert.equal(f.auth.status().active, null);
});

test("cancelled, expired, malformed and rejected flows cannot overwrite the current account", async t => {
  const f = fixture(t); f.auth.start({ family: "zai", signal: signal() }); await f.auth.wait(); const saved = f.auth.status().active;
  for (const mode of ["unsafe-url", "malformed", "network", "business-failure"]) {
    f.setMode(mode); f.auth.start({ family: mode === "business-failure" ? "zai" : "bigmodel", signal: signal() }); await f.auth.wait();
    assert.equal(f.auth.status().flow.phase, "failed"); assert.equal(f.auth.status().active, saved);
    assert.ok(!JSON.stringify(f.auth.status()).includes(f.tokens.access));
  }
  f.setMode("ok"); f.setState("pending"); f.auth.start({ family: "bigmodel", signal: signal() }); await f.auth.wait();
  assert.equal(f.auth.status().flow.phase, "expired"); assert.equal(f.auth.status().flow.url, null);
  f.auth.start({ family: "zai", signal: signal() }); const id = f.auth.status().flow.id;
  assert.throws(() => f.auth.start({ family: "zai", signal: signal() }), /auth_in_progress/);
  f.auth.cancel(id); await f.auth.wait(); assert.equal(f.auth.status().flow.phase, "cancelled"); assert.equal(f.auth.status().active, saved);
});

test("Z.ai sign-in remains saved past the one-hour OAuth lifetime after Desktop-compatible normalization", async t => {
  const f = fixture(t);
  f.tokens.access = `e30.${Buffer.from(JSON.stringify({ exp: f.now() / 1000 + 3600 })).toString("base64url")}.fixture`;
  f.auth.start({ family: "zai", signal: signal() }); await f.auth.wait();
  assert.equal(f.auth.status().profiles[0].authorization, "saved");
  f.advance(7200);
  assert.equal(f.auth.status().profiles[0].authorization, "saved");
  assert.ok(f.auth.status().profiles[0].expiresAt > f.now());
});

test("legacy hour-long tokens are reported as expired without deleting the profile or falling back to Desktop", async t => {
  const f = fixture(t);
  const oauth = `e30.${Buffer.from(JSON.stringify({ exp: f.now() / 1000 + 3600 })).toString("base64url")}.fixture`;
  const id = "11111111-1111-4111-8111-111111111111";
  saveProfile(f.root, { id, family: "zai", user: { user_id: "legacy" }, accessToken: oauth, jwt: "opaque-zcode-session" });
  assert.equal(f.auth.status().profiles[0].authorization, "saved");
  f.advance(3601);
  const status = f.auth.status();
  assert.equal(status.profiles[0].authorization, "expired");
  assert.equal(status.active, id);
  assert.ok(fs.existsSync(path.join(selectedAccountEnvironment(f.root).ZCODE_STORAGE_DIR, "v2/credentials.json")));
});

test("cancellation during business-token normalization cannot publish a profile", async t => {
  let release, announce;
  const started = new Promise(resolve => { announce = resolve; });
  const response = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { fetchImpl: async url => {
    if (url.endsWith("/init")) return Response.json({ code: 0, data: { flow_id: "cancel-normalization", authorize_url: "https://chat.z.ai/api/oauth/authorize", expires_at: 1_700_000_060, poll_interval_sec: 1 } });
    if (url === "https://api.z.ai/api/auth/z/login") { announce(); return response; }
    return Response.json({ code: 0, data: { status: "ready", token: "private-jwt", user: { user_id: "one" }, zai: { access_token: "private-oauth" } } });
  } });
  f.auth.start({ family: "zai", signal: signal() }); await started;
  f.auth.cancel(f.auth.status().flow.id);
  release(Response.json({ code: 200, data: { access_token: "private-business" } }));
  await f.auth.wait();
  assert.equal(f.auth.status().flow.phase, "cancelled");
  assert.equal(f.auth.status().profiles.length, 0);
  assert.equal(f.auth.status().active, "desktop");
});

test("host shutdown aborts a pending flow and never publishes credentials", async t => {
  const f = fixture(t); const controller = new AbortController();
  f.auth.start({ family: "zai", signal: controller.signal }); controller.abort(); await f.auth.wait();
  assert.equal(f.auth.status().flow.phase, "cancelled"); assert.equal(f.auth.status().profiles.length, 0);
});

test("a ready response arriving after cancellation cannot save credentials or replace the active account", async t => {
  let release, pollStarted;
  const started = new Promise(resolve => { pollStarted = resolve; });
  const late = new Promise(resolve => { release = resolve; });
  const f = fixture(t, { fetchImpl: async url => {
    if (url.endsWith("/init")) return Response.json({ code: 0, data: { flow_id: "late", authorize_url: "https://chat.z.ai/api/oauth/authorize", expires_at: 1_700_000_060, poll_interval_sec: 1 } });
    pollStarted(); return late;
  } });
  f.auth.start({ family: "zai", signal: signal() });
  await started;
  const id = f.auth.status().flow.id;
  assert.equal(f.auth.status().flow.phase, "pending");
  f.auth.cancel(id);
  release(Response.json({ code: 0, data: { status: "ready", token: "late-jwt", user: { user_id: "late-user" }, zai: { access_token: "late-token" } } }));
  await f.auth.wait();
  assert.equal(f.auth.status().flow.phase, "cancelled"); assert.equal(f.auth.status().profiles.length, 0);
  assert.equal(f.auth.status().active, "desktop");
});

test("unsafe account IDs, corrupt pointers and unauthorized browser origins fail closed", async t => {
  const f = fixture(t);
  assert.throws(() => deleteProfile(f.root, "../../desktop"), /invalid_profile/);
  assert.throws(() => activateProfile(f.root, "../../desktop"), /invalid_profile/);
  assert.equal(validAuthorizeUrl("javascript:alert(1)", "zai"), null);
  assert.equal(validAuthorizeUrl("https://chat.z.ai.evil.example/login", "zai"), null);
  assert.equal(validAuthorizeUrl("https://user:pass@chat.z.ai/login", "zai"), null);
  assert.equal(validAuthorizeUrl("https://bigmodel.cn/login", "zai"), null);
  fs.mkdirSync(path.join(f.root, "accounts")); fs.writeFileSync(path.join(f.root, "accounts/index.json"), "invalid");
  assert.throws(() => readProfiles(f.root), /invalid_profile/);
  assert.throws(() => selectedAccountEnvironment(f.root), /invalid_profile/);
});

test("chat/model/usage/diagnostics receive the selected profile; Desktop defaults remain unchanged", async t => {
  const f = fixture(t);
  assert.deepEqual(selectedAccountEnvironment(f.root), {});
  const external = path.join(f.root, "external");
  const storage = path.join(external, ".zcode");
  fs.mkdirSync(path.join(storage, "v2"), { recursive: true });
  saveProfilePath(f.root, external);
  assert.equal(nativeEnvironment(f.root).ZCODE_STORAGE_DIR, storage);
  f.auth.start({ family: "zai", signal: signal() }); await f.auth.wait();
  const expected = selectedAccountEnvironment(f.root);
  const options = nativeEnvironment(f.root, "custom.cjs");
  assert.equal(options.ZCODE_STORAGE_DIR, expected.ZCODE_STORAGE_DIR);
  for (const method of ["thread/start", "turn/start", "model/list", "provider/health"]) {
    const providerOptions = { zcodeUseManagedAcp: false, acpLaunchSpec: { command: "custom-acp", env: {} } };
    const params = method.includes("start") ? { options: { providerOptions } } : { providerOptions };
    const r = JSON.parse(resolveBridgeLine(JSON.stringify({ method, params }), f.root));
    const spec = (r.params.options?.providerOptions || r.params.providerOptions).acpLaunchSpec;
    assert.equal(spec.env.ZCODE_STORAGE_DIR, expected.ZCODE_STORAGE_DIR); assert.equal(spec.command, "custom-acp");
    assert.ok(!Object.values(f.tokens).some(token => JSON.stringify(spec).includes(token)));
  }
  f.auth.activate(null);
  assert.equal(nativeEnvironment(f.root).ZCODE_STORAGE_DIR, path.join(f.root, "accounts", "signed-out", ".zcode"));
  f.auth.activate("desktop");
  assert.equal(nativeEnvironment(f.root).ZCODE_STORAGE_DIR, storage);
});

test("settings auth actions route to the selected connected computer and reject Desktop deletion", async () => {
  let handlers; const calls = [];
  await plugin({
    events: { on() {} },
    settings: { define: () => ({ get: async () => ({ acpCommand: "chosen-acp", nativeEntry: "chosen-entry" }), onChange() {} }) },
    providers: { register: () => ({ dispose() {} }) }, onDispose() {},
    sdk: { hosts: { list: async () => [{ id: "chosen", type: "persistent", status: "connected" }, { id: "offline", type: "persistent", status: "disconnected" }] } },
    hosts: { experimental_client: ({ contract }) => ({ call: async (method, input, options) => { contract[method].input.parse(input); calls.push({ method, input, hostId: options.hostId }); return {}; } }) },
    rpc: { register: (_contract, callbacks) => { if (callbacks["auth.start"]) handlers = callbacks; } },
  });
  await handlers["auth.start"]({ hostId: "chosen", family: "zai", label: "Test" });
  await handlers["auth.status"]({ hostId: "chosen" });
  await handlers["auth.activate"]({ hostId: "chosen", accountId: null });
  assert.deepEqual(calls, [{ method: "accountLogin", input: { family: "zai", label: "Test" }, hostId: "chosen" }, { method: "accountStatus", input: { acpCommand: "chosen-acp", nativeEntry: "chosen-entry" }, hostId: "chosen" }, { method: "accountActivate", input: { accountId: null }, hostId: "chosen" }]);
  await assert.rejects(handlers["auth.start"]({ hostId: "offline", family: "zai" }), /connected computer/);
  await assert.rejects(handlers["auth.delete"]({ hostId: "chosen", accountId: "desktop" }));
});
