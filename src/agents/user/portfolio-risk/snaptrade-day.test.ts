import assert from "node:assert/strict";
import test from "node:test";
import type { SnapTradeFetchedPortfolio } from "../../../foundation/brokerage/index.ts";
import { snapTradeDay } from "./snaptrade-day.ts";

const yesterday = "2026-12-09T21:03:00Z";
const today = "2026-12-10T17:00:00Z";
function fixture(asOf = today, amount = 1050, rows: string[] = [], total = rows.length, currency = "USD") {
  return {
    retrievedAt: asOf, connections: [], partialFailures: [],
    accounts: [{
      account: { id: "a" },
      balances: { net_value: { amount: String(amount), currency }, data_freshness: { as_of: asOf } },
      positions: [{ instrument: { kind: "option" }, units: "-2", price: "7" }],
      transactions: {
        pagination: { total, offset: 0 },
        data: rows.map((type, i) => ({
          transaction_id: String(i), type, date: "2026-12-10T16:00:00Z",
          amount: type === "WITHDRAWAL" ? "-20" : "100", priced_in: { kind: "cash", code: "USD" },
        })),
      },
    }],
  } as unknown as SnapTradeFetchedPortfolio;
}
const saved = snapTradeDay(fixture(yesterday, 1000), "USD").closeMarks;

test("use reported NAV once, including options, trades and fees", () => {
  const result = snapTradeDay(fixture(today, 1050, ["SELL_TO_CLOSE", "BUY", "FEE"]), "USD", saved);
  assert.deepEqual(result.dayEstimate, {
    basis: "snaptrade_net_value", pnlBase: 50, changePct: 5, coveredAccounts: 1, totalAccounts: 1,
  });
  assert.equal(snapTradeDay(fixture(today, 1000), "USD", saved).dayEstimate.pnlBase, 0);
});

test("subtract net cash flows, never infer a return across transfers", () => {
  const { dayEstimate } = snapTradeDay(fixture(today, 1050, ["CONTRIBUTION", "WITHDRAWAL"]), "USD", saved);
  assert.equal(dayEstimate.pnlBase, -30);
  assert.equal(dayEstimate.changePct, null);
});

test("missing marks, stale NAV, incomplete pages and ambiguous transfers stay unknown", () => {
  assert.equal(snapTradeDay(fixture(), "USD").dayEstimate.pnlBase, null);
  const stale = fixture();
  stale.retrievedAt = "2026-12-10T19:00:00Z";
  for (const f of [stale, fixture(today, 1050, [], 51), fixture(today, 1050, ["TRANSFER"]),
    fixture(today, 1050, [], 0, "CAD"), fixture("2026-12-11T16:00:00Z")]) {
    assert.equal(snapTradeDay(f, "USD", saved).dayEstimate.pnlBase, null);
  }
});

test("partial accounts never create a portfolio total", () => {
  const f = fixture();
  const second = fixture().accounts[0]!;
  f.accounts.push({ ...second, account: { ...second.account, id: "b" } });
  const { dayEstimate } = snapTradeDay(f, "USD", saved);
  assert.equal(dayEstimate.coveredAccounts, 1);
  assert.equal(dayEstimate.totalAccounts, 2);
  assert.equal(dayEstimate.pnlBase, null);
});

test("retain prior close across refreshes and roll Friday into Monday", () => {
  const friday = snapTradeDay(fixture("2026-12-11T21:05:00Z", 1000), "USD", saved);
  const later = snapTradeDay(fixture("2026-12-11T21:20:00Z", 1100), "USD", friday.closeMarks);
  const weekend = snapTradeDay(fixture("2026-12-12T21:00:00Z"), "USD", later.closeMarks);
  assert.equal(weekend.dayEstimate.pnlBase, null);
  assert.equal(snapTradeDay(fixture("2026-12-14T16:00:00Z"), "USD", weekend.closeMarks).dayEstimate.pnlBase, 50);
});
