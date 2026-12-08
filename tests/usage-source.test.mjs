import assert from "node:assert/strict";
import test from "node:test";
import { registerUsageSource as plugin } from "../dist/server.js";
import { presentUsage } from "../usage/presentation.mjs";
test("BB source inventory is local-only and fetching one resource collects only that plan", async () => {
  let handlers, contract; const calls = [];
  const bb = {
    hosts: { experimental_client: () => ({ call: async (method, input) => { calls.push({ method, input }); return method === "inventory" ? { installed: true } : { accountKey: null, observedAt: 1, usage: { status: "ok", plan: null, accountEmail: null, planLabel: "Test", windows: [] } }; } }) },
    sdk: { hosts: { list: async () => [{ id: "host-one", name: "Desktop", type: "local", status: "connected" }] } },
    rpc: { register: (c, h, options) => { contract = c; handlers = h; assert.equal(options.experimental_discoverable, true); } }, onDispose() {},
  };
  plugin(bb);
  const listed = await handlers["provider-usage.v1.listResources"]({});
  contract["provider-usage.v1.listResources"].output.parse(listed);
  assert.equal(listed.resources.length, 2); assert.equal(calls.length, 1); assert.equal(calls[0].method, "inventory");
  assert.equal(listed.resources[0].providerId, "ZCode");
  assert.equal(listed.resources[1].providerId, "ZCode");
  assert.notEqual(listed.resources[0].id, listed.resources[1].id);
  const result = await handlers["provider-usage.v1.getResource"]({ resourceId: listed.resources[1].id, refresh: true });
  contract["provider-usage.v1.getResource"].output.parse(result);
  assert.equal(result.usage.status, "not_installed");
  assert.deepEqual(calls[1], { method: "collect", input: { plan: "start", refresh: true } });
  await assert.rejects(handlers["provider-usage.v1.getResource"]({ resourceId: '["other","coding"]', refresh: true }), /no longer exists/);
});

const observation = windows => ({ accountKey: null, observedAt: 42, usage: { status: "ok", plan: null, planLabel: "Start Plan", accountEmail: null, windows } });

test("Start without active or spendable balance is hidden; Coding remains visible", () => {
  for (const windows of [[], [{ label: "0 / 500\u00a0000\u00a0000 токенов · glm-5.3-flash", usedPercent: 100 }]]) {
    const raw = observation(windows);
    assert.equal(presentUsage("start", raw).usage.status, "not_installed");
    assert.equal(presentUsage("start", raw).observedAt, 42);
    assert.equal(raw.usage.status, "ok");
    assert.equal(presentUsage("coding", raw), raw);
  }
});

test("positive Start balances survive rounded 100%, unknown formats and failed checks stay visible", () => {
  for (const windows of [
    [{ label: "1 / 500\u00a0000\u00a0000 токенов · glm-5.3-flash", usedPercent: 100 }],
    [{ label: "0 / 100 токенов", usedPercent: 100 }, { label: "2\u202f500 / 500 000 токенов", usedPercent: 99.5 }],
    [{ label: "Future native format", usedPercent: 100 }],
  ]) { const raw = observation(windows); assert.equal(presentUsage("start", raw), raw); }
  for (const status of ["error", "expired", "unauthenticated"]) {
    const raw = { accountKey: null, observedAt: null, usage: { status } };
    assert.equal(presentUsage("start", raw), raw);
  }
});

test("a later grant makes Start visible again without changing resource identity", () => {
  assert.equal(presentUsage("start", observation([])).usage.status, "not_installed");
  assert.equal(presentUsage("start", observation([{ label: "500 000 / 500 000 токенов", usedPercent: 0 }])).usage.status, "ok");
});
