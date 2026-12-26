// The wire log is in dispatch order, but concurrent review rows arrive in completion order.
// Match only review slots. Do not rearrange author calls or accept a partial ledger.
export function orderedLedger(record) {
  const ledger = record.usage.filter((r) => r.model !== "search-fetch-api");
  const reviews = ledger.filter((r) => r.kind === "research-business-review");
  if (reviews.length <= 1) return ledger;
  return ledger.map((row, i) => {
    if (row.kind !== "research-business-review") return row;
    const c = record.calls[i];
    if (!c || c.tools || c.n === 1) throw new Error("Unexpected review slot " + i);
    const matches = reviews.filter(
      (r) =>
        r.ticker === record.ticker &&
        r.run_id === record.run.run_id &&
        r.model === c.actualModel &&
        Math.abs(Date.parse(r.at) - c.at) < 2000,
    );
    const exact = matches.filter(
      (r) =>
        r.input_tokens === c.usage?.prompt_tokens &&
        r.output_tokens === c.usage?.completion_tokens &&
        r.cached_tokens === (c.usage?.prompt_tokens_details?.cached_tokens ?? 0),
    );
    const candidates = exact.length
      ? exact
      : matches.filter(
          (r) => r.outcome === "timeout" && r.input_tokens === 0 && r.output_tokens === 0 && c.ms >= r.duration_ms,
        );
    const best = candidates.sort((a, b) => Math.abs(Date.parse(a.at) - c.at) - Math.abs(Date.parse(b.at) - c.at))[0];
    if (!best) throw new Error("Unmatched review request " + c.n);
    reviews.splice(reviews.indexOf(best), 1);
    return best;
  });
}
