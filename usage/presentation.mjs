// Both plans are accounts under one usage tab. Keep resource IDs separate so
// refreshing one plan never fetches its sibling.
export const USAGE_PROVIDER = "ZCode";

function hasAvailableTokens(window) {
  // Rust 0.3.x exposes the exact available count in this stable label, whereas
  // usedPercent is rounded (100% can still leave spendable tokens). Unknown
  // formats remain visible; never infer a zero balance from a parse failure.
  const match = /^([\d\s\u00a0\u202f]+)\s*\/\s*[\d\s\u00a0\u202f]+\s+\u0442\u043e\u043a\u0435\u043d\u043e\u0432(?:\s|$)/u.exec(window.label);
  if (!match) return true;
  return /[1-9]/.test(match[1]);
}

export function presentUsage(plan, measurement) {
  const usage = measurement.usage;
  if (plan !== "start" || usage.status !== "ok" || usage.windows.some(hasAvailableTokens)) return measurement;
  // BB's usage panel hides not_installed resources, but keeps discovering and
  // collecting them on refresh. This is a presentation-only absence marker for
  // this plan; the native CLI and access diagnostics retain the actual state.
  const { windows, ...fields } = usage;
  return { ...measurement, accountKey: null, usage: { ...fields, status: "not_installed" } };
}
