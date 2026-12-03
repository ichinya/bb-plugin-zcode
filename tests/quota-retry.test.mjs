import assert from "node:assert/strict";
import test from "node:test";
import plugin, { ZCODE_CLI_PROVIDER_ID } from "../dist/server.js";

const failure = { threadId: "thread", turnId: "turn", requestId: "request", attemptNumber: 1 };
const scope = { kind: "turn", turnId: "turn" };
const message = "Исчерпан пятичасовой лимит ZCode. Повторите запрос после сброса квоты.";
const row = { type: "provider/error", scope, data: { message } };

async function fixture({ rows = [row], provider = ZCODE_CLI_PROVIDER_ID, percent = 100, reset = Date.now() + 300_000, weekly } = {}) {
  let failed;
  const reads = [], retries = [];
  await plugin({
    events: { on(name, handler) { if (name === "turn.failed") failed = handler; } },
    settings: { define: () => ({ get: async () => ({ acpCommand: "custom" }), onChange() {} }) },
    providers: { register: () => ({ dispose() {} }) }, onDispose() {}, rpc: { register() {} },
    hosts: { experimental_client: () => ({ call: async (method, args, options) => {
      reads.push([method, args, options.hostId]);
      return { usage: { status: "ok", windows: [
        { id: "model-5h", usedPercent: percent, resetsAt: reset && new Date(reset).toISOString() },
        ...(weekly ? [{ id: "model-week", usedPercent: 100, resetsAt: weekly }] : []),
        { id: "tools-month", usedPercent: 100, resetsAt: null },
      ] } };
    } }) },
    sdk: {
      environments: { get: async ({ environmentId }) => { assert.equal(environmentId, "environment"); return { hostId: "machine" }; } },
      threads: {
        get: async () => ({ providerId: provider, environmentId: "environment" }),
        events: { list: async query => {
          if (query.types[0] === "client/turn/requested") {
            return [{ type: "client/turn/requested", seq: 31, data: { requestId: "request" } }];
          }
          assert.equal(query.afterSeq, "31");
          return rows;
        } }, retry: async args => retries.push(args),
      },
    },
  });
  return { failed, reads, retries, reset };
}

test("queues the failed request by reference shortly after the model window resets", async () => {
  for (const record of [row,
    { type: "turn/completed", scope, data: { status: "failed", error: { message } } },
    { type: "client/turn/rejected", scope: { kind: "thread" }, data: { requestId: "request", message } },
  ]) {
    const f = await fixture({ rows: [record] });
    await f.failed(failure);
    assert.deepEqual(f.reads, [["collect", { plan: "coding", refresh: true, acpCommand: "custom" }, "machine"]]);
    assert.equal(f.retries.length, 1);
    const [queued] = f.retries;
    assert.equal(queued.threadId, failure.threadId);
    assert.equal(queued.turnRequestId, failure.requestId);
    assert.ok(queued.sendAt >= f.reset + 5000 && queued.sendAt < f.reset + 15000);
  }
});

test("waits for both exhausted model windows and handles a thread-scoped weekly error", async () => {
  const weeklyReset = Date.now() + 7 * 86_400_000;
  const f = await fixture({
    weekly: new Date(weeklyReset).toISOString(),
    rows: [{ ...row, scope: { kind: "thread" }, data: { message: "Исчерпан недельный лимит ZCode." } }],
  });
  await f.failed({ ...failure, turnId: null });
  assert.equal(f.retries.length, 1);
  assert.ok(f.retries[0].sendAt >= weeklyReset + 5000);
});

test("unrelated failures, exhausted attempts and unconfirmed resets do not queue a turn", async () => {
  for (const options of [
    { provider: "codex" }, { rows: [{ ...row, scope: { kind: "turn", turnId: "old" } }] },
    { rows: [{ ...row, data: { message: "429" } }] }, { rows: [{ ...row, data: { message, willRetry: true } }] },
    { percent: 20 }, { reset: null }, { reset: Date.now() - 1000 },
  ]) {
    const f = await fixture(options);
    await f.failed(failure);
    assert.equal(f.retries.length, 0);
  }
  const f = await fixture();
  await f.failed({ ...failure, requestId: "obsolete" });
  await f.failed({ ...failure, attemptNumber: 5 });
  assert.equal(f.reads.length, 0);
});
