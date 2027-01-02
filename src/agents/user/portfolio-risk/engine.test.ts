import assert from "node:assert/strict";
import test from "node:test";
import type { SnapTradeFetchedPortfolio } from "../../../foundation/brokerage/index.ts";
import { normalizePersonalPortfolio } from "./engine.ts";
import {
  computePortfolioMacroStressTests,
  computePortfolioStressAttribution,
  computeStressTests,
  type AttributedStressScenarioId,
} from "./reader.ts";

function normalizeMixedPortfolio() {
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

  return normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1, CAD: 0.7 },
  });
}

test("normalizePersonalPortfolio handles multi-currency accounts, option multipliers, cash equivalents, stale detection, and stress directions", () => {
  const result = normalizeMixedPortfolio();
  assert.equal(result.accounts.length, 2);
  const acct1 = result.accounts[0]!;
  assert.equal(acct1.isStale, true);
  assert.deepEqual(acct1.reportedNetValue, { currency: "CAD", amount: 50000 });
  assert.equal(acct1.estimatedBaseNetValue, 35000);
  assert.equal(acct1.baseCash, 9000);
  assert.equal(acct1.baseMarginDebt, 5000);
  assert.equal(acct1.baseNetValueUnavailable, false);
  assert.equal(acct1.cashBalances.length, 2);
  assert.equal(acct1.buyingPower, null);
  assert.deepEqual(acct1.marginLoans, [{ currency: "USD", amount: 5000 }]);

  assert.equal(result.accounts[1]!.isStale, false);
  assert.equal(result.accounts[1]!.positionsCount, 0);

  const snap = result.snapshot!;
  assert.equal(snap.status, "ready");
  assert.equal(snap.exposure.netEquity, 35000);
  assert.equal(snap.exposure.grossExposure, 11600);
  assert.equal(snap.exposure.cashTotal, 9000);
  assert.equal(snap.exposure.optionNotional, 30000);
  assert.equal(snap.margin?.basis, "estimated_reg_t");
  assert.equal(snap.margin?.marginDebt, 5000);

  const callPos = snap.positions.find((p) => p.optionDetails?.optionType === "call")!;
  const putPos = snap.positions.find((p) => p.optionDetails?.optionType === "put")!;
  assert.equal(callPos.marketValue, 1000);
  assert.equal(putPos.marketValue, 600);
  assert.equal(snap.stressTests.length, 4);
  const crash = snap.stressTests.find((s) => s.scenarioId === "systemic_crash_30")!;
  assert.ok(crash.estimatedPnl > -3500 && crash.estimatedPnl < -1000);

  assert.equal(result.recentOrders.length, 1);
  assert.equal(result.recentOrders[0]!.symbol, "NVDA");
  assert.equal(result.transactions.length, 1);
  assert.equal(result.transactionsTotalCount, 1);
});

test("stress attribution matches the portfolio scenarios and keeps separate equity, call and put legs", () => {
  const snapshot = normalizeMixedPortfolio().snapshot!;
  const original = structuredClone(snapshot);
  const macro = computePortfolioMacroStressTests(snapshot);
  assert.equal(snapshot.stressTests.length, 4);
  assert.equal(macro.length, 2);
  const cases: [AttributedStressScenarioId, number[]][] = [
    ["market_pullback_15", [-1575, -1000, 843.75]],
    ["rates_up_vol_spike", [-840, 120, 72]],
    ["yield_curve_inversion_recession", [-2100, -1000, 1250]],
    ["credit_spread_widening_repricing", [-1470, -1000, 787.5]],
  ];
  for (const [scenarioId, expectedLegs] of cases) {
    const attribution = computePortfolioStressAttribution(snapshot, scenarioId);
    assert.ok(attribution);
    const scenario = [...snapshot.stressTests, ...macro].find((s) => s.scenarioId === scenarioId);
    assert.deepEqual(attribution.result, scenario);
    assert.deepEqual(attribution.positions.map((p) => p.position), snapshot.positions.filter((p) => !p.cashEquivalent));
    assert.deepEqual(attribution.positions.map((p) => p.pnl), expectedLegs);
    assert.equal(attribution.result.estimatedPnl, expectedLegs.reduce((sum, pnl) => sum + pnl, 0));
  }
  assert.deepEqual(snapshot, original);
});

test("equal long and short contracts offset when the option premium increases 12%", () => {
  const snapshot = normalizeMixedPortfolio().snapshot!;
  const long = snapshot.positions.find((p) => p.optionDetails?.optionType === "put")!;
  assert.equal(long.quantity, 1);
  const short = {
    ...long,
    positionId: "short-put",
    quantity: -1,
    marketValue: -long.marketValue,
    estimatedBaseMarketValue: -long.estimatedBaseMarketValue,
    optionDetails: { ...long.optionDetails!, notionalValue: -long.optionDetails!.notionalValue },
  };
  const hedged = { ...snapshot, margin: snapshot.margin!, positions: [long, short] };
  const attribution = computePortfolioStressAttribution(hedged, "rates_up_vol_spike")!;
  assert.deepEqual(attribution.positions.map((p) => p.pnl), [72, -72]);
  assert.equal(attribution.result.estimatedPnl, 0);
  assert.equal(attribution.result.estimatedDrawdownPct, 0);
  assert.deepEqual(attribution.result, computeStressTests(hedged)[3]);
});

test("stress attribution reconciles fractional cents in base currency and ignores cash", () => {
  const snapshot = normalizeMixedPortfolio().snapshot!;
  const leg = { ...snapshot.positions[0]!, estimatedBaseMarketValue: 100.03, beta: null };
  snapshot.positions = [leg, { ...leg, positionId: "second" }, { ...leg, positionId: "cash", assetType: "cash" }];
  const baseline = computeStressTests({ ...snapshot, margin: snapshot.margin! });
  const attribution = computePortfolioStressAttribution(snapshot, "market_pullback_15")!;
  assert.deepEqual(attribution.result, baseline[0]);
  assert.equal(attribution.positions.length, 2);
  assert.equal(attribution.result.estimatedPnl, -30.01);
  assert.equal(attribution.positions.reduce((sum, p) => sum + Math.round(p.pnl * 100), 0), -3001);

  const withoutMargin = computePortfolioStressAttribution({ ...snapshot, margin: null }, "market_pullback_15")!;
  assert.equal(withoutMargin.result.estimatedDrawdownPct, baseline[0]!.estimatedDrawdownPct);
  assert.equal(withoutMargin.result.marginUtilizationAfterShock, null);
});

test("stress attribution skips unavailable inputs without changing empty dashboard scenarios", () => {
  const snapshot = normalizeMixedPortfolio().snapshot!;
  const cashOnly = snapshot.positions.filter((p) => p.cashEquivalent);
  assert.equal(computePortfolioStressAttribution({ ...snapshot, status: "unavailable" }, "rates_up_vol_spike"), null);
  assert.equal(computePortfolioStressAttribution({ ...snapshot, positions: cashOnly }, "rates_up_vol_spike"), null);
  const invalidEquity = { ...snapshot, margin: { ...snapshot.margin!, equity: 0 } };
  for (const input of [invalidEquity, { ...snapshot, margin: snapshot.margin!, positions: [] }]) {
    assert.equal(computePortfolioStressAttribution(input, "credit_spread_widening_repricing"), null);
    assert.equal(computeStressTests(input).length, 4);
    assert.equal(computePortfolioMacroStressTests(input).length, 2);
    for (const scenario of [...computeStressTests(input), ...computePortfolioMacroStressTests(input)]) {
      assert.equal(scenario.estimatedPnl, 0);
      assert.equal(scenario.estimatedDrawdownPct, 0);
      assert.equal(scenario.marginUtilizationAfterShock, null);
    }
  }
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

test("normalizePersonalPortfolio computes daily P&L and portfolio daily change pct from dailyQuotes", () => {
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

  const withoutQuotes = normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1 },
  });
  assert.equal(withoutQuotes.snapshot?.exposure.dayPnl, null);
  assert.equal(withoutQuotes.snapshot?.exposure.dayChangePct, null);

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
  assert.equal(snap.exposure.dayPnl, 789.47);
  assert.equal(snap.exposure.dayChangePct, 4.11);
});

test("normalizePersonalPortfolio handles multi-currency cash, cash_equivalent fallback equity, netEquity<=0 guard, and cash_only leverageRatio", () => {
  const fetched: SnapTradeFetchedPortfolio = {
    retrievedAt: "2026-12-10T16:00:00.000Z",
    connections: [{ id: "c1", brokerage: { slug: "BRK", name: "BRK", display_name: "BRK" }, type: "read", disabled: false }],
    partialFailures: [],
    accounts: [
      {
        account: { kind: "investment", id: "acct-cash", connection_id: "c1", display_name: "Cash", masked_account_number: "****2222", is_paper: false } as never,
        balances: {
          account_id: "acct-cash",
          cash_or_margin: "cash",
          net_value: null as never,
          cash: [
            { currency: "USD", amount: "1000" },
            { currency: "CAD", amount: "1000" },
          ],
          buying_power: null,
          margin: null,
          data_freshness: { as_of: "2026-12-10T15:59:00.000Z" },
        },
        positionsAsOf: "2026-12-10T15:59:00.000Z",
        recentOrdersAsOf: "2026-12-10T15:59:00.000Z",
        positions: [
          {
            instrument: { kind: "stock", id: "s-a", symbol: "ALPHA", raw_symbol: "ALPHA", currency: "USD" },
            units: "50",
            price: "100",
            cost_basis: "90",
            currency: "USD",
          },
          {
            instrument: { kind: "mutualfund", id: "m-1", symbol: "MMF1", raw_symbol: "MMF1", currency: "USD" },
            units: "3000",
            price: "1",
            cost_basis: "1",
            currency: "USD",
            cash_equivalent: true,
          },
        ],
        recentOrders: [],
        transactions: null,
      },
    ],
  };

  const normal = normalizePersonalPortfolio({
    fetched,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1, CAD: 0.7 },
  });
  const snap = normal.snapshot!;
  assert.equal(snap.exposure.cashTotal, 1700);
  assert.equal(snap.exposure.netEquity, 9700);
  assert.equal(snap.margin?.basis, "cash_only");
  assert.equal(snap.margin?.leverageRatio, 0.52);

  const underwater: SnapTradeFetchedPortfolio = {
    ...fetched,
    accounts: [
      {
        ...fetched.accounts[0]!,
        balances: {
          ...fetched.accounts[0]!.balances!,
          cash_or_margin: "margin",
          net_value: { amount: "-500", currency: "USD" },
          margin: { loan_balances: [{ currency: "USD", amount: "12000" }] },
        },
      },
    ],
  };
  const guarded = normalizePersonalPortfolio({
    fetched: underwater,
    baseCurrency: "USD",
    fxRatesToBase: { USD: 1, CAD: 0.7 },
  });
  assert.ok((guarded.snapshot?.exposure.cashWeightPct ?? -1) > 0 && (guarded.snapshot?.exposure.cashWeightPct ?? 999) <= 100);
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

  const pullback = computePortfolioStressAttribution(snap, "market_pullback_15")!;
  assert.deepEqual(Object.fromEntries(pullback.positions.map(({ position, pnl }) => [position.ticker, pnl])), {
    ORCL: -3000, MSFT: 2000, NVDA: -3037.5,
  });
  const volatility = computePortfolioStressAttribution(snap, "rates_up_vol_spike")!;
  assert.deepEqual(Object.fromEntries(volatility.positions.map(({ position, pnl }) => [position.ticker, pnl])), {
    ORCL: 360, MSFT: -240, NVDA: -180,
  });
  assert.equal(volatility.result.estimatedPnl, -60);
  assert.deepEqual(volatility.result, snap.stressTests[3]);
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

test("classifies trust-named and directory-flagged ETFs and ETF options without misclassifying operating companies", () => {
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
          id: "acct-mixed",
          connection_id: "conn-1",
          display_name: "Mixed Main",
          masked_account_number: "****4444",
          is_paper: false,
        } as never,
        balances: {
          account_id: "acct-mixed",
          cash_or_margin: "cash",
          net_value: { amount: "50000.00", currency: "USD" },
          cash: [{ currency: "USD", amount: "10000.00" }],
          buying_power: null,
          margin: null,
          data_freshness: { as_of: "2026-12-10T15:59:00.000Z" },
        },
        positionsAsOf: "2026-12-10T15:59:00.000Z",
        recentOrdersAsOf: "2026-12-10T15:59:00.000Z",
        positions: [
          {
            units: "100",
            price: "30",
            cost_basis: "28",
            currency: "USD",
            instrument: {
              kind: "stock",
              id: "etf-slv",
              symbol: "SLV",
              raw_symbol: "SLV",
              description: "iShares Silver Trust",
              currency: "USD",
            },
          },
          {
            units: "50",
            price: "100",
            cost_basis: "99",
            currency: "USD",
            instrument: {
              kind: "stock",
              id: "etf-flagged",
              symbol: "FUNDA",
              raw_symbol: "FUNDA",
              description: "Custom Commodity Basket",
              currency: "USD",
            },
          },
          {
            units: "2",
            price: "5",
            cost_basis: "4",
            currency: "USD",
            instrument: {
              kind: "option",
              id: "opt-funda",
              symbol: "FUNDA 270115C110",
              raw_symbol: "FUNDA 270115C110",
              option_type: "call",
              strike_price: "110",
              expiration_date: "2027-01-15",
              multiplier: "100",
              currency: "USD",
              underlying: { kind: "stock", symbol: "FUNDA", raw_symbol: "FUNDA" },
            } as never,
          },
          {
            units: "40",
            price: "150",
            cost_basis: "140",
            currency: "USD",
            instrument: {
              kind: "stock",
              id: "eq-reit",
              symbol: "DLR",
              raw_symbol: "DLR",
              description: "Digital Realty Trust, Inc.",
              currency: "USD",
            },
          },
          {
            units: "100",
            price: "20",
            cost_basis: "18",
            currency: "USD",
            instrument: {
              kind: "stock",
              id: "eq-ivz",
              symbol: "IVZ",
              raw_symbol: "IVZ",
              description: "Invesco Ltd.",
              currency: "USD",
            },
          },
          {
            units: "10",
            price: "15",
            cost_basis: "14",
            currency: "USD",
            instrument: {
              kind: "cef",
              id: "cef-pdi",
              symbol: "PDI",
              raw_symbol: "PDI",
              description: "PIMCO Dynamic Income Fund",
              currency: "USD",
            },
          },
          {
            units: "5",
            price: "100",
            cost_basis: "95",
            currency: "USD",
            instrument: {
              kind: "tokenized_asset",
              id: "tok-etf",
              symbol: "SGOV",
              description: "iShares 0-3 Month Treasury Bond",
              underlying_instrument: {
                kind: "etf",
                id: "u-sgov",
                symbol: "SGOV",
                raw_symbol: "SGOV",
              },
            } as never,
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
    enrichments: {
      FUNDA: { ticker: "FUNDA", sector: null, beta: null, researchLink: null, isEtf: true },
    },
  });

  const snap = result.snapshot!;
  const byId = new Map(snap.positions.map((p) => [p.displaySymbol, p]));

  assert.equal(byId.get("SLV")?.assetType, "etf");
  assert.equal(byId.get("SLV")?.sector, "指数与 ETF");
  assert.equal(byId.get("FUNDA")?.assetType, "etf");
  assert.equal(byId.get("FUNDA")?.sector, "指数与 ETF");
  assert.equal(byId.get("FUNDA 270115C110")?.assetType, "option");
  assert.equal(byId.get("FUNDA 270115C110")?.sector, "指数与 ETF");
  assert.equal(byId.get("DLR")?.assetType, "equity");
  assert.equal(byId.get("IVZ")?.assetType, "equity");
  assert.equal(byId.get("PDI")?.assetType, "etf");
  assert.equal(byId.get("SGOV")?.assetType, "etf");
});

test("stress scenario labels state shock assumptions without interpretive wording", () => {
  const snapshot = normalizeMixedPortfolio().snapshot!;
  const labels = [
    ...computeStressTests(snapshot),
    ...computePortfolioMacroStressTests(snapshot),
  ].map((item) => item.label);
  assert.ok(labels.length >= 6);
  for (const label of labels) {
    assert.doesNotMatch(label, /高弹性成长回撤|系统性流动性冲击|温和回调|波动率飙升|衰退传导|风险溢价跳升/);
  }
  assert.ok(labels.includes("高 Beta 股 −25%"));
  assert.ok(labels.includes("大盘 −30%"));
});

