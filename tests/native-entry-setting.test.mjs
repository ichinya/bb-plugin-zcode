import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import plugin, { registerUsageSource } from "../dist/server.js";
import host from "../dist/host.js";
import { readProfilePath, saveProfilePath } from "../scripts/profile-path.mjs";
import { nativeEnvironment } from "../scripts/zcode-installation.mjs";
import { resolveBridgeLine } from "../scripts/managed-acp.mjs";

test("profile selection is host-local and reaches both ACP and quota commands", t => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-profile-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const hostA = path.join(tmp, "host-a"), hostB = path.join(tmp, "host-b");
  const profile = path.join(tmp, "old profile");
  fs.mkdirSync(path.join(profile, ".zcode/v2"), { recursive: true });
  fs.writeFileSync(path.join(profile, "credential-secret"), "fixture");
  saveProfilePath(hostA, profile);
  assert.throws(() => saveProfilePath(hostA, path.join(tmp, "missing")));
  assert.equal(readProfilePath(hostA), profile);
  const launch = { params: { options: { providerOptions: { acpLaunchSpec: { env: {} } } } } };
  const env = JSON.parse(resolveBridgeLine(JSON.stringify(launch), hostA)).params.options.providerOptions.acpLaunchSpec.env;
  assert.equal(env.ZCODE_STORAGE_DIR, path.join(profile, ".zcode"));
  assert.equal(env.ZCODE_CREDENTIAL_SECRET_FILE, path.join(profile, "credential-secret"));
  assert.equal(nativeEnvironment(hostA).ZCODE_STORAGE_DIR, env.ZCODE_STORAGE_DIR);
  assert.equal(nativeEnvironment(hostB).ZCODE_STORAGE_DIR, undefined);
  saveProfilePath(hostA, "");
  assert.equal(nativeEnvironment(hostA).ZCODE_STORAGE_DIR, undefined);
});

test("the plugin forwards its current path to the CLI provider, including model discovery, without freezing registration", async () => {
  let value = "", acp = "", schema, change, declaration, disposed = 0;
  await plugin({
    events: { on() {} },
    settings: { define: definitions => { schema = definitions; return { get: async () => ({ nativeEntry: value, acpCommand: acp }), onChange: fn => { change = fn; } }; } },
    providers: { register(d) { declaration = d; return { dispose() { disposed++; } }; } },
    hosts: { experimental_client: () => ({ call: () => { throw new Error("No host discovery at plugin load"); } }) },
    rpc: { register() {} }, onDispose() {},
  });
  assert.deepEqual(Object.keys(schema), ["acpCommand", "nativeEntry", "remote", "remoteUrl", "remoteTokenFile", "remoteProject", "userMcp"]);
  assert.equal(schema.userMcp.default, false);
  assert.equal(schema.remote.default, false);
  const remoteSettings = { remote: true, remoteUrl: "wss://example.test/acp", remoteTokenFile: "/secret file", userMcp: true, nativeEntry: "/unused" };
  const remote = declaration.deriveProviderOptions({ settings: remoteSettings });
  for (const params of [{providerOptions: remote}, {options: {providerOptions: remote}}]) {
    const p = JSON.parse(resolveBridgeLine(JSON.stringify({params}))).params;
    const spec = (p.options ?? p).providerOptions.acpLaunchSpec;
    assert.deepEqual(spec.args, ["connect", "--url", "wss://example.test/acp", "--token-file", "/secret file"]);
    assert.deepEqual(spec.env, {});
  }
  const pinned = declaration.deriveProviderOptions({ settings: {...remoteSettings, remoteProject: " api "} });
  assert.deepEqual(pinned.acpLaunchSpec.args.slice(-2), ["--project", "api"]);
  assert.deepEqual(declaration.deriveProviderOptions({settings:{remoteProject:"api"}}).acpLaunchSpec.args, []);
  const invalidPath = declaration.deriveProviderOptions({ settings: {...remoteSettings, remoteTokenFile: "pasted-secret"} });
  assert.deepEqual(invalidPath.acpLaunchSpec.args.slice(-2), ["--token-file", ""]);
  for (const remoteUrl of ["", "http://example.test", "wss://example.test/?token=secret", "wss://u:p@example.test"]) {
    const options = declaration.deriveProviderOptions({settings: {remote: true, remoteUrl}});
    assert.deepEqual(options.acpLaunchSpec.args, ["connect", "--url", ""]);
  }
  assert.equal(declaration.id, "acp-zcode-cli");
  assert.deepEqual(declaration.experimental_bridgeOptions.acpLaunchSpec.env, { ZCODE_NATIVE_USER_MCP: "0" });
  assert.equal(declaration.experimental_bridgeOptions.acpLaunchSpec.command, "zcode-acp");
  value = "  D:\\Custom ZCode\\resources\\glm\\zcode.cjs  ";
  acp = "  D:\\My Tools\\zcode-acp.exe  ";
  change({ acpCommand: acp, nativeEntry: value, userMcp: true });
  assert.equal(disposed, 1);
  assert.equal(declaration.experimental_bridgeOptions.acpLaunchSpec.command, acp.trim());
  assert.deepEqual(declaration.experimental_bridgeOptions.acpLaunchSpec.env, { ZCODE_NATIVE_ENTRY: value.trim(), ZCODE_NATIVE_USER_MCP: "1" });
  const options = declaration.deriveProviderOptions({ settings: { userMcp: true } });
  const request = JSON.stringify({ params: { options: { providerOptions: options } } });
  const launch = JSON.parse(resolveBridgeLine(request)).params.options.providerOptions.acpLaunchSpec;
  assert.equal(launch.env.ZCODE_NATIVE_USER_MCP, "1");
  assert.equal(declaration.deriveProviderOptions({ settings: { acpCommand: "next.exe", nativeEntry: value } }).acpLaunchSpec.command, "next.exe");
  acp = "";
  value = " ";
  change({ acpCommand: acp, nativeEntry: value });
  assert.equal(declaration.experimental_bridgeOptions.acpLaunchSpec.command, "zcode-acp");
  assert.deepEqual(declaration.experimental_bridgeOptions.acpLaunchSpec.env, { ZCODE_NATIVE_USER_MCP: "0" });
});

test("inventory and quota requests use the latest configured path on the target host", async () => {
  let value = "/Custom ZCode/resources/glm/zcode.cjs", handlers;
  const calls = [];
  registerUsageSource({
    hosts: { experimental_client: ({ contract }) => ({ call: async (method, input, options) => {
      contract[method].input.parse(input);
      calls.push({ method, input, hostId: options.hostId });
      return method === "inventory" ? { installed: true } : { accountKey: null, observedAt: 1, usage: { status: "ok", accountEmail: null, planLabel: null, windows: [] } };
    } }) },
    sdk: { hosts: { list: async () => [{ id: "host-one", name: "Desktop", type: "local", status: "connected" }] } },
    rpc: { register: (_, callbacks) => { handlers = callbacks; } }, onDispose() {},
  }, async () => value);
  const resources = (await handlers["provider-usage.v1.listResources"]({})).resources;
  assert.equal(calls[0].input.nativeEntry, value);
  value = "/Other ZCode/resources/glm/zcode.cjs";
  await handlers["provider-usage.v1.getResource"]({ resourceId: resources[1].id, refresh: true });
  assert.deepEqual(calls[1], { method: "collect", input: { plan: "start", refresh: true, nativeEntry: value }, hostId: "host-one" });
  value = "";
  await handlers["provider-usage.v1.getResource"]({ resourceId: resources[0].id, refresh: false });
  assert.deepEqual(calls[2].input, { plan: "coding", refresh: false });
});

test("host inventory honors the configured path without changing its process environment", async t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "zcode-entry-setting-"));
  assert.equal(path.dirname(path.resolve(root)), path.resolve(os.tmpdir()));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const entry = path.join(root, "custom install", "zcode.cjs");
  fs.mkdirSync(path.dirname(entry)); fs.writeFileSync(entry, "");
  const original = process.env.ZCODE_NATIVE_ENTRY;
  const acpCommand = process.env.ZCODE_ACP_BIN || "zcode-acp";
  assert.deepEqual(await host.handlers.inventory({ nativeEntry: entry, acpCommand }), { installed: true });
  assert.deepEqual(await host.handlers.inventory({ nativeEntry: path.join(root, "missing"), acpCommand }), { installed: false });
  assert.equal(process.env.ZCODE_NATIVE_ENTRY, original);
  await assert.rejects(host.handlers.inventory({ nativeEntry: entry, acpCommand: path.join(root, "missing-acp.exe") }), /executable not found/);
});

test("ACP settings target the selected host and activate a managed binary only on request", async () => {
  let values = { acpCommand: "custom-acp", nativeEntry: "" }, callbacks = {}, changed, writes = 0;
  const calls = [];
  await plugin({
    events: { on() {} },
    settings: { define: () => ({ get: async () => values, onChange: cb => { changed = cb; }, experimental_set: async patch => { writes++; values = { ...values, ...patch }; changed(values); return values; } }) },
    providers: { register: () => ({ dispose() {} }) },
    hosts: { experimental_client: ({ contract }) => ({ call: async (method, input, options) => {
      contract[method].input.parse(input);
      calls.push({ method, input, hostId: options.hostId, timeoutMs: options.timeoutMs });
      return method === "acpStatus" ? { current: { source: "managed" } } : { version: "0.3.1", executable: "/plugin/acp/zcode-acp" };
    } }) },
    sdk: { hosts: { list: async () => [{ id: "host-one", name: "Computer", type: "local", status: "connected" }, { id: "offline", name: "Offline", type: "ssh", status: "disconnected" }] } },
    rpc: { register: (_, handlers) => { Object.assign(callbacks, handlers); } }, onDispose() {},
  });
  assert.equal(calls.length, 0);
  assert.equal((await callbacks["acp.hosts"]({})).hosts.length, 2);
  await callbacks["acp.status"]({ hostId: "host-one", refresh: true });
  assert.deepEqual(calls[0], { method: "acpStatus", input: { acpCommand: "custom-acp", refresh: true }, hostId: "host-one", timeoutMs: 45000 });
  await callbacks["acp.install"]({ hostId: "host-one" });
  assert.equal(calls[1].method, "acpInstall"); assert.equal(calls[1].hostId, "host-one");
  assert.equal(writes, 0);
  assert.equal(values.acpCommand, "custom-acp");
  await callbacks["acp.useManaged"]({ hostId: "host-one" });
  assert.equal(values.acpCommand, ""); assert.equal(writes, 1);
  values.remote = true;
  const before = calls.length;
  assert.deepEqual(await callbacks["provider-usage.v1.listResources"]({}), {resources:[]});
  assert.equal(calls.length, before);
  await assert.rejects(callbacks["acp.install"]({ hostId: "offline" }), /connected computer/);
});
