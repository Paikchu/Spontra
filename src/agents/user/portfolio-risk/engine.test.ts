import assert from "node:assert/strict";
import test from "node:test";
import type { SnapTradeFetchedPortfolio } from "../../../foundation/brokerage/index.ts";
import { normalizePersonalPortfolio } from "./engine.ts";

test("normalizePersonalPortfolio handles multi-currency accounts, option multipliers, cash equivalents, stale detection, and stress directions", () => {
  const fetched: SnapTradeFetchedPortfolio = {
    retrievedAt: "2026-12-08T14:00:00.000Z",
    connections: [
      {
        id: "conn-1",
        brokerage: { slug: "IBKR", name: "Interactive Brokers", display_name: "IBKR" },
        type: "read",
        disabled: false,
      },
    ],
    partialFailures: [],
    accounts: [
      {
        account: {
          kind: "investment",
          id: "acct-1",
          connection_id: "conn-1",
          display_name: "IBKR Margin",
          masked_account_number: "****8888",
          is_paper: false,
          sync_status: { transactions: { initial_sync_completed: true }, holdings: { initial_sync_completed: true } },
        } as never,
        balances: {
          account_id: "acct-1",
          cash_or_margin: "margin",
          net_value: { amount: "50000.00", currency: "CAD" },
          cash: [
            { currency: "CAD", amount: "10000.00" },
            { currency: "USD", amount: "2000.00" },
          ],
          buying_power: null,
          margin: { loan_balances: [{ currency: "USD", amount: "5000.00" }] },
          data_freshness: { as_of: "2026-12-06T10:00:00.000Z" },
        },
        positionsAsOf: "2026-12-06T10:00:00.000Z",
        recentOrdersAsOf: "2026-12-08T13:55:00.000Z",
        positions: [
          {
            instrument: { kind: "stock", id: "s-1", symbol: "NVDA", raw_symbol: "NVDA", currency: "USD" },
            units: "100",
            price: "100",
            cost_basis: "80",
            currency: "USD",
          },
          {
            // Long 2 call contracts @ $5.00, 100 multiplier => $1,000 market value, +$20,000 notional
            instrument: {
              kind: "option",
              id: "o-1",
              symbol: "NVDA  261218C00110000",
              option_type: "CALL",
              strike_price: "110",
              expiration_date: "2026-12-18",
              multiplier: "100",
              underlying: { kind: "stock", id: "s-1", symbol: "NVDA", raw_symbol: "NVDA", currency: "USD" },
            },
            units: "2",
            price: "5",
            cost_basis: "4",
            currency: "USD",
          },
          {
            // Long 1 put contract @ $6.00, 100 multiplier => $600 market value, -$10,000 notional (profits when market drops)
            instrument: {
              kind: "option",
              id: "o-2",
              symbol: "NVDA  261218P00095000",
              option_type: "PUT",
              strike_price: "95",
              expiration_date: "2026-12-18",
              multiplier: "100",
              underlying: { kind: "stock", id: "s-1", symbol: "NVDA", raw_symbol: "NVDA", currency: "USD" },
            },
            units: "1",
            price: "6",
            cost_basis: "5",
            currency: "USD",
          },
          {
            instrument: { kind: "mutualfund", id: "mm-1", symbol: "SPAXX", raw_symbol: "SPAXX", currency: "USD" },
            units: "2000",
            price: "1",
            cost_basis: "1",
            currency: "USD",
            cash_equivalent: true,
          },
        ],
        recentOrders: [
          {
            brokerage_order_id: "ord-1",
            status: "EXECUTED",
            order_type: { kind: "limit", limit_price: "100" },
            time_in_force: "DAY",
            price_effect: null,
            total_quantity: "100",
            filled_quantity: "100",
            time_placed: "2026-12-08T13:30:00Z",
            legs: [
              {
                instrument: { kind: "stock", id: "s-1", symbol: "NVDA", raw_symbol: "NVDA", currency: "USD" },
                action: "BUY",
              },
            ],
          } as never,
        ],
        transactions: {
          data: [
            {
              transaction_id: "tx-1",
              type: "BUY",
              date: "2026-12-08T13:30:00Z",
              description: "Bought 100 NVDA",
              instrument: { kind: "stock", id: "s-1", symbol: "NVDA", raw_symbol: "NVDA", currency: "USD" },
              priced_in: { kind: "cash", code: "USD" },
              amount: "-10000",
              price: "100",
              units: "100",
              fee: "1",
              fx_rate: null,
            },
          ],
          pagination: { offset: 0, limit: 50, total: 1 },
        },
      },
      {
        // Empty account should succeed cleanly
        account: {
          kind: "investment",
          id: "acct-2",
          connection_id: "conn-1",
          display_name: "Empty IRA",
          masked_account_number: "****9999",
          is_paper: false,
          sync_status: { transactions: { initial_sync_completed: true }, holdings: { initial_sync_completed: true } },
        } as never,
        balances: {
          account_id: "acct-2",
          cash_or_margin: "cash",
          net_value: { amount: "0", currency: "USD" },
          cash: [],
          buying_power: [],
          margin: null,
          data_freshness: { as_of: "2026-12-08T13:50:00.000Z" },
        },
        positionsAsOf: "2026-12-08T13:50:00.000Z",
        recentOrdersAsOf: null,
        positions: [],
        recentOrders: [],
        transactions: null,
      },
    ],
  };

  const result = normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1, CAD: 0.7 },
  });

  // 2 accounts, first stale (>24h), preserves CAD reportedNetValue and multi-currency cash
  assert.equal(result.accounts.length, 2);
  const acct1 = result.accounts[0]!;
  assert.equal(acct1.isStale, true);
  assert.deepEqual(acct1.reportedNetValue, { currency: "CAD", amount: 50000 });
  assert.equal(acct1.estimatedBaseNetValue, 35000);
  assert.equal(acct1.cashBalances.length, 2);
  assert.equal(acct1.buyingPower, null);
  assert.deepEqual(acct1.marginLoans, [{ currency: "USD", amount: 5000 }]);

  // Empty account is not marked stale or errored
  assert.equal(result.accounts[1]!.isStale, false);
  assert.equal(result.accounts[1]!.positionsCount, 0);

  // Snapshot checks
  const snap = result.snapshot!;
  assert.equal(snap.status, "ready");
  assert.equal(snap.exposure.netEquity, 35000);
  // Gross exposure excludes cash_equivalent ($2000): 10000 stock + 1000 call + 600 put = 11600
  assert.equal(snap.exposure.grossExposure, 11600);
  // Cash = 10000*0.7 + 2000 = 9000
  assert.equal(snap.exposure.cashTotal, 9000);
  // Call notional +20000, Put notional -10000 => sum of abs = 30000
  assert.equal(snap.exposure.optionNotional, 30000);
  assert.equal(snap.margin?.basis, "estimated_reg_t");
  assert.equal(snap.margin?.marginDebt, 5000);

  // Verify Long Put reduces drawdown in market crash (vs Long Call losing)
  const callPos = snap.positions.find((p) => p.optionDetails?.optionType === "call")!;
  const putPos = snap.positions.find((p) => p.optionDetails?.optionType === "put")!;
  assert.equal(callPos.marketValue, 1000);
  assert.equal(putPos.marketValue, 600);
  assert.equal(snap.stressTests.length, 4);
  const crash = snap.stressTests.find((s) => s.scenarioId === "systemic_crash_30")!;
  // Equity loses ~3000, call capped at -1000, put gains +1650 => net loss around -2350
  assert.ok(crash.estimatedPnl > -3500 && crash.estimatedPnl < -1000);

  // Recent orders & transactions normalized
  assert.equal(result.recentOrders.length, 1);
  assert.equal(result.recentOrders[0]!.symbol, "NVDA");
  assert.equal(result.transactions.length, 1);
  assert.equal(result.transactionsTotalCount, 1);
});

test("normalizePersonalPortfolio falls back to non-null strings when order id, tx date/description, or account kind are missing", () => {
  const fetched: SnapTradeFetchedPortfolio = {
    retrievedAt: "2026-12-09T14:00:00.000Z",
    connections: [],
    partialFailures: [],
    accounts: [
      {
        account: {
          kind: undefined,
          id: "acct-nulls",
          connection_id: undefined,
          display_name: "Fallback Test",
          masked_account_number: null,
          is_paper: false,
        } as never,
        balances: null,
        positionsAsOf: null,
        recentOrdersAsOf: null,
        positions: [],
        recentOrders: [
          {
            brokerage_order_id: null,
            status: "OPEN",
            order_type: { kind: "market" },
            time_in_force: "DAY",
            price_effect: null,
            legs: [{ instrument: { kind: "stock", symbol: "AAPL" }, action: "BUY" }],
          } as never,
        ],
        transactions: {
          data: [
            {
              transaction_id: null,
              type: "DIVIDEND",
              date: null,
              description: null,
              instrument: null,
              priced_in: null,
              amount: "12.50",
              price: null,
              units: "0",
              fee: "0",
              fx_rate: null,
            } as never,
          ],
          pagination: { offset: 0, limit: 50, total: 1 },
        },
      },
    ],
  };

  const result = normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1 },
  });

  assert.equal(result.accounts[0]!.kind, "unknown");
  assert.equal(result.accounts[0]!.connectionId, "");
  assert.equal(result.recentOrders[0]!.orderId, "acct-nulls:order:0");
  assert.equal(result.transactions[0]!.date, "");
  assert.equal(result.transactions[0]!.description, "");
  assert.equal(result.transactions[0]!.transactionId, "acct-nulls::0");
});

function dailyFixture() {
  const fetched: SnapTradeFetchedPortfolio = {
    retrievedAt: "2026-12-10T16:00:00.000Z",
    connections: [
      { id: "conn-1", brokerage: { slug: "IBKR", name: "IBKR", display_name: "IBKR" }, type: "read", disabled: false },
    ],
    partialFailures: [],
    accounts: [
      {
        account: {
          kind: "investment",
          id: "acct-daily",
          connection_id: "conn-1",
          display_name: "Main",
          masked_account_number: "****1111",
          is_paper: false,
        } as never,
        balances: {
          account_id: "acct-daily",
          cash_or_margin: "cash",
          net_value: { amount: "20000.00", currency: "USD" },
          cash: [{ currency: "USD", amount: "5000.00" }],
          buying_power: null,
          margin: null,
          data_freshness: { as_of: "2026-12-10T15:59:00.000Z" },
        },
        positionsAsOf: "2026-12-10T15:59:00.000Z",
        recentOrdersAsOf: "2026-12-10T15:59:00.000Z",
        positions: [
          {
            // $11,000 today after +10% gain => yesterday was $10,000 => +$1,000 dayPnl
            instrument: { kind: "stock", id: "s-1", symbol: "NVDA", raw_symbol: "NVDA", currency: "USD" },
            units: "100",
            price: "110",
            cost_basis: "80",
            currency: "USD",
          },
          {
            instrument: { kind: "etf", id: "e-1", symbol: "QQQ", raw_symbol: "QQQ", currency: "USD" },
            units: "10",
            price: "400",
            cost_basis: "350",
            currency: "USD",
          },
        ],
        recentOrders: [],
        transactions: null,
      },
    ],
  };

  return fetched;
}

test("complete prices give a current-position estimate only", () => {
  const fetched = dailyFixture();
  // Without dailyQuotes, dayPnl/dayChangePct remain null
  const withoutQuotes = normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1 },
  });
  assert.equal(withoutQuotes.snapshot?.exposure.dayPnl, null);
  assert.equal(withoutQuotes.snapshot?.exposure.dayChangePct, null);

  // With mixed positive + negative moves (+10% on $11k and -5% on $4k):
  // NVDA dayPnl = +1000; QQQ dayPnl = 4000 * (-0.05 / 0.95) = -210.53; net = +789.47
  assert.equal(withoutQuotes.snapshot?.exposure.dayEstimate?.pnlBase, null);
  const withQuotes = normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1 },
    dailyQuotes: {
      NVDA: { currency: "USD", livePrice: 110, previousClose: 100, change: 10, changePct: 10 },
      QQQ: { currency: "USD", livePrice: 400, previousClose: 421.0526, change: -21.0526, changePct: -5 },
    },
  });
  const snap = withQuotes.snapshot!;
  assert.equal(snap.positions[0]!.dayPnl, 1000);
  assert.equal(snap.positions[0]!.dayChangePct, 10);
  assert.equal(snap.positions[1]!.dayPnl, -210.53);
  assert.equal(snap.positions[1]!.dayChangePct, -5);
  assert.equal(snap.exposure.dayPnl, null);
  assert.equal(snap.exposure.dayChangePct, null);
  assert.deepEqual(snap.exposure.dayEstimate, {
    basis: "current_positions_constant_fx", pnlBase: 789.47,
    coveredPositions: 2, totalPositions: 2, coveredOptions: 0, totalOptions: 0,
  });
});

test("option positions support compact OCC symbols and signed buy/sell weights", () => {
  const fetched: SnapTradeFetchedPortfolio = {
    retrievedAt: "2026-12-10T16:00:00.000Z",
    connections: [
      { id: "conn-1", brokerage: { slug: "IBKR", name: "IBKR", display_name: "IBKR" }, type: "read", disabled: false },
    ],
    partialFailures: [],
    accounts: [
      {
        account: {
          kind: "investment",
          id: "acct-opt",
          connection_id: "conn-1",
          display_name: "Options",
          masked_account_number: "****2222",
          is_paper: false,
        } as never,
        balances: {
          account_id: "acct-opt",
          cash_or_margin: "margin",
          net_value: { amount: "10000.00", currency: "USD" },
          cash: [{ currency: "USD", amount: "10500.00" }],
          buying_power: null,
          margin: null,
          data_freshness: { as_of: "2026-12-10T15:59:00.000Z" },
        },
        positionsAsOf: "2026-12-10T15:59:00.000Z",
        recentOrdersAsOf: "2026-12-10T15:59:00.000Z",
        positions: [
          {
            units: "2",
            price: "15",
            cost_basis: "10",
            currency: "USD",
            instrument: {
              kind: "option",
              symbol: "ORCL270115C00180000",
              raw_symbol: "ORCL270115C00180000",
              currency: "USD",
              option_type: "CALL",
              strike_price: "180",
              expiration_date: "2027-01-15",
              multiplier: "0",
            } as never,
          },
          {
            units: "-2",
            price: "10",
            cost_basis: "15",
            currency: "USD",
            instrument: {
              kind: "option",
              id: "opt-msft",
              symbol: "MSFT  270115C00460000",
              option_type: "CALL",
              strike_price: "460",
              expiration_date: "2027-01-15",
              multiplier: "100",
              underlying: {
                kind: "stock",
                id: "s-msft",
                symbol: "MSFT",
                raw_symbol: "MSFT",
                currency: "USD",
              },
            },
          },
          {
            units: "-3",
            price: "5",
            cost_basis: "4",
            currency: "USD",
            instrument: {
              kind: "option",
              id: "opt-nvda",
              symbol: "NVDA  270115P00120000",
              option_type: "PUT",
              strike_price: "120",
              expiration_date: "2027-01-15",
              multiplier: "100",
              underlying: {
                kind: "stock",
                id: "s-nvda",
                symbol: "NVDA",
                raw_symbol: "NVDA",
                currency: "USD",
              },
            },
          },
        ],
        recentOrders: [],
        transactions: null,
      },
    ],
  };

  const result = normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1 },
  });

  const snap = result.snapshot!;
  const orcl = snap.positions.find((p) => p.ticker === "ORCL")!;
  const msft = snap.positions.find((p) => p.ticker === "MSFT")!;
  const nvda = snap.positions.find((p) => p.ticker === "NVDA")!;

  assert.ok(orcl);
  assert.equal(orcl.assetType, "option");
  assert.equal(orcl.optionDetails?.underlyingTicker, "ORCL");
  assert.equal(orcl.optionDetails?.multiplier, 100);
  assert.equal(orcl.marketValue, 3000);
  assert.ok(orcl.weightPct > 0);

  assert.ok(msft);
  assert.equal(msft.marketValue, -2000);
  assert.equal(msft.unrealizedPnl, 1000);
  assert.ok(msft.weightPct < 0);

  assert.ok(nvda);
  assert.equal(nvda.marketValue, -1500);
  assert.equal(nvda.unrealizedPnl, -300);
  assert.ok(nvda.weightPct < 0);
});


test("normalizes QQQ and DRAM ETFs across etf/other/stock instrument kinds with signed weights and daily P&L", () => {
  const fetched: SnapTradeFetchedPortfolio = {
    retrievedAt: "2026-12-10T16:00:00.000Z",
    connections: [
      { id: "conn-1", brokerage: { slug: "IBKR", name: "IBKR", display_name: "IBKR" }, type: "read", disabled: false },
    ],
    partialFailures: [],
    accounts: [
      {
        account: {
          kind: "investment",
          id: "acct-etf",
          connection_id: "conn-1",
          display_name: "ETF Main",
          masked_account_number: "****3333",
          is_paper: false,
        } as never,
        balances: {
          account_id: "acct-etf",
          cash_or_margin: "cash",
          net_value: { amount: "20000.00", currency: "USD" },
          cash: [{ currency: "USD", amount: "4000.00" }],
          buying_power: null,
          margin: null,
          data_freshness: { as_of: "2026-12-10T15:59:00.000Z" },
        },
        positionsAsOf: "2026-12-10T15:59:00.000Z",
        recentOrdersAsOf: "2026-12-10T15:59:00.000Z",
        positions: [
          {
            units: "20",
            price: "500",
            cost_basis: "450",
            currency: "USD",
            instrument: {
              kind: "etf",
              id: "etf-qqq",
              symbol: "QQQ",
              raw_symbol: "QQQ",
              description: "Invesco QQQ Trust",
              currency: "USD",
            },
          },
          {
            units: "100",
            price: "40",
            cost_basis: "35",
            currency: "USD",
            instrument: {
              kind: "other",
              id: "etf-dram-other",
              symbol: "DRAM",
              raw_symbol: "DRAM",
              description: "Roundhill Memory ETF",
              currency: "USD",
            },
          },
          {
            units: "-40",
            price: "50",
            cost_basis: "55",
            currency: "USD",
            instrument: {
              kind: "stock",
              id: "etf-dram-stock",
              symbol: "DRAM",
              raw_symbol: "DRAM",
              description: "Roundhill Memory ETF",
              currency: "USD",
            },
          },
        ],
        recentOrders: [],
        transactions: null,
      },
    ],
  };

  const result = normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1 },
    dailyQuotes: {
      QQQ: { currency: "USD", livePrice: 500, previousClose: 495, change: 5, changePct: 1.01 },
      DRAM: { currency: "USD", livePrice: 40, previousClose: 38.46, change: 1.54, changePct: 4 },
    },
  });

  const snap = result.snapshot!;
  const qqq = snap.positions.find((p) => p.ticker === "QQQ")!;
  const dramLegs = snap.positions.filter((p) => p.ticker === "DRAM");

  assert.equal(qqq.assetType, "etf");
  assert.equal(qqq.description, "Invesco QQQ Trust");
  assert.equal(qqq.weightPct, 50);
  assert.equal(qqq.dayChangePct, 1.01);
  assert.ok(qqq.dayPnl != null && qqq.dayPnl > 0);

  assert.equal(dramLegs.length, 2);
  assert.equal(dramLegs[0]!.assetType, "etf");
  assert.equal(dramLegs[0]!.description, "Roundhill Memory ETF");
  assert.equal(dramLegs[0]!.weightPct, 20);
  assert.equal(dramLegs[0]!.dayChangePct, 4);
  assert.ok(dramLegs[0]!.dayPnl != null && dramLegs[0]!.dayPnl > 0);

  assert.equal(dramLegs[1]!.assetType, "etf");
  assert.equal(dramLegs[1]!.weightPct, -10);
});

const spot = {
  date: "2026-12-10", previousDate: "2026-12-09", currency: "USD",
  livePrice: 110, previousClose: 100, change: 10, changePct: 10,
};

test("signed OCC contracts need their own aligned quote and explicit multiplier", () => {
  const fetched = dailyFixture();
  const account = fetched.accounts[0]!;
  const key = "NVDA270115P00100000";
  const contract = { ...spot, livePrice: 3, previousClose: 2, change: 1, changePct: 50 };
  const run = (quote?: typeof contract, multiplier = "50", units = "-2") => {
    account.positions[1] = {
      instrument: { kind: "option", symbol: "NVDA  270115P00100000", multiplier, option_type: "PUT" },
      currency: "USD", units, price: "3",
    } as never;
    return normalizePersonalPortfolio({
      fetched, baseCurrency: "USD", fxRatesToBase: {},
      dailyQuotes: { NVDA: spot, ...(quote ? { [key]: quote } : {}) },
    }).snapshot!.exposure;
  };
  assert.deepEqual(run().dayEstimate, {
    basis: "current_positions_constant_fx", pnlBase: 1000,
    totalPositions: 2, coveredPositions: 1, totalOptions: 1, coveredOptions: 0,
  });
  assert.equal(run().dayChangePct, null);
  assert.equal(run(contract).dayEstimate?.pnlBase, 900);
  assert.equal(run(contract).dayEstimate?.coveredOptions, 1);
  assert.equal(run(contract, "50", "2").dayEstimate?.pnlBase, 1100);
  assert.equal(run(contract, "0").dayEstimate?.coveredOptions, 0);
  assert.equal(run({ ...contract, previousDate: "2026-12-08" }).dayEstimate?.coveredOptions, 0);
});

test("constant FX requires matching currencies and a usable rate, zero is covered", () => {
  const fetched = dailyFixture();
  fetched.accounts[0]!.positions[0]!.currency = "CAD";
  const run = (rate: number, currency = "CAD", fallback = false, livePrice = 110) =>
    normalizePersonalPortfolio({
      fetched, baseCurrency: "USD", fxRatesToBase: { CAD: rate },
      fallbackCurrencies: new Set(fallback ? ["CAD"] : []),
      dailyQuotes: { NVDA: { ...spot, currency, livePrice } },
    }).snapshot!.exposure.dayEstimate;
  assert.equal(run(0.7)?.pnlBase, 700);
  assert.equal(run(0.7, "USD")?.pnlBase, null);
  assert.equal(run(0.7, "CAD", true)?.pnlBase, null);
  assert.equal(run(NaN)?.pnlBase, null);
  assert.equal(run(0.7, "CAD", false, 100)?.pnlBase, 0);
  assert.equal(run(0.7, "CAD", false, Infinity)?.coveredPositions, 0);
});

test("paged trades and transfers cannot turn current units into account returns", () => {
  const fetched = dailyFixture();
  fetched.accounts[0]!.transactions = {
    data: ["BUY", "SELL", "DEPOSIT", "WITHDRAWAL"].map(type => ({ type, date: spot.date })),
    pagination: { total: 20, offset: 0, limit: 4 },
  } as never;
  const { snapshot } = normalizePersonalPortfolio({
    fetched, baseCurrency: "USD", fxRatesToBase: {}, dailyQuotes: { NVDA: spot, QQQ: spot },
  });
  assert.equal(snapshot!.exposure.dayEstimate?.coveredPositions, 2);
  assert.equal(snapshot!.exposure.dayPnl, null);
  assert.equal(snapshot!.exposure.dayChangePct, null);
});
