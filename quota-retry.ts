import type { BbPluginApi } from "@get-bb/plugin-sdk";
import { hostContract } from "./contract.js";

// These are the sanitized window-specific failures emitted by zcode-acp.
function quotaWindow(message: string) {
  if (message.includes("Исчерпан пятичасовой лимит ZCode.")) return "model-5h";
  if (message.includes("Исчерпан недельный лимит ZCode.")) return "model-week";
}

export function registerQuotaRetry(bb: BbPluginApi, providerId: string,
  readSettings: () => Promise<Readonly<Record<string, unknown>>>) {
  const host = bb.hosts.experimental_client({ contract: hostContract });
  bb.events.on("turn.failed", async failure => {
    if (failure.attemptNumber >= 5) return;
    const { threadId, requestId, turnId } = failure;
    const thread = await bb.sdk.threads.get({ threadId });
    if (thread.providerId !== providerId || !thread.environmentId || thread.archivedAt || thread.deletedAt) return;

    // The failure notification only carries a category. Read provider errors
    // from the failed turn itself, never agent output or an earlier turn.
    const [request] = await bb.sdk.threads.events.list({
      threadId, order: "desc", limit: "1", types: ["client/turn/requested"],
    });
    if (request?.type !== "client/turn/requested" || request.data.requestId !== requestId) return;
    const rows = await bb.sdk.threads.events.list({
      threadId, afterSeq: String(request.seq), order: "desc", limit: "20",
      types: ["turn/completed", "provider/error", "client/turn/rejected"],
    });
    let windowId;
    for (const row of rows) {
      if (row.type === "client/turn/rejected") {
        if (row.data.requestId === requestId) windowId = quotaWindow(row.data.message);
      } else if (row.scope.kind === "thread" || !turnId || row.scope.turnId === turnId) {
        if (row.type === "provider/error" && !row.data.willRetry) windowId = quotaWindow(row.data.message);
        if (row.type === "turn/completed" && row.data.status === "failed") windowId = quotaWindow(row.data.error?.message ?? "");
      }
      if (windowId) break;
    }
    if (!windowId) return;

    const { hostId } = await bb.sdk.environments.get({ environmentId: thread.environmentId });
    const settings = await readSettings();
    if (settings.remote === true) return;
    const nativeEntry = String(settings.nativeEntry ?? "").trim();
    const acpCommand = String(settings.acpCommand ?? "").trim();
    const { usage } = await host.call("collect", {
      plan: "coding", refresh: true, ...(nativeEntry && { nativeEntry }), ...(acpCommand && { acpCommand }),
    }, { hostId, timeoutMs: 60_000 });
    if (usage.status !== "ok") return;
    const exhausted = usage.windows.filter(w => (w.id === "model-5h" || w.id === "model-week") && w.usedPercent >= 100);
    if (!exhausted.some(w => w.id === windowId)) return;
    const resets = exhausted.map(w => Date.parse(w.resetsAt ?? ""));
    if (!resets.every(Number.isFinite)) return;
    const reset = Math.max(...resets);
    if (reset <= Date.now()) return;
    // BB persists the queue entry and resumes accepted input by reference.
    await bb.sdk.threads.retry({ threadId, turnRequestId: requestId,
      sendAt: reset + 5_000 + Math.floor(Math.random() * 10_000),
      reason: "Продолжить после сброса лимита ZCode",
    });
  });
}
