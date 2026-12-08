import assert from "node:assert/strict";
import test from "node:test";
import {
  fetchPersonalPortfolio,
  resolveSnapTradePersonalConfig,
  type SnapTradePersonalSdk,
} from "./index.ts";

test("resolveSnapTradePersonalConfig requires both clientId and consumerKey", () => {
  assert.equal(resolveSnapTradePersonalConfig({}), null);
  assert.equal(resolveSnapTradePersonalConfig({ SNAPTRADE_CLIENT_ID: "cid" }), null);
  assert.deepEqual(
    resolveSnapTradePersonalConfig({
      SNAPTRADE_CLIENT_ID: "cid",
      SNAPTRADE_CONSUMER_KEY: "ckey",
    }),
    { clientId: "cid", consumerKey: "ckey" },
  );
});

test("fetchPersonalPortfolio only queries positions and recent orders on investment accounts and retains partial successes", async () => {
  const calls: Array<{ method: string; accountId?: string }> = [];

  const fakeSdk: SnapTradePersonalSdk = {
    connections: {
      async listBrokerageAuthorizations() {
        calls.push({ method: "listBrokerageAuthorizations" });
        return {
          data: [
            {
              id: "conn-1",
              brokerage: { slug: "QUESTRADE", name: "Questrade", display_name: "Questrade" },
              type: "read",
              disabled: false,
            },
          ],
        };
      },
    },
    accountInformation: {
      async listAllUserAccounts() {
        calls.push({ method: "listAllUserAccounts" });
        return {
          data: {
            results: [
              {
                kind: "investment",
                id: "acct-inv-1",
                connection_id: "conn-1",
                display_name: "Margin Account",
                masked_account_number: "****1001",
                is_paper: false,
                sync_status: { transactions: { initial_sync_completed: true }, holdings: { initial_sync_completed: true } },
              } as never,
              {
                kind: "deposit",
                id: "acct-dep-1",
                connection_id: "conn-1",
                display_name: "Checking",
                masked_account_number: "****2002",
                is_paper: false,
                sync_status: { transactions: { initial_sync_completed: true }, holdings: { initial_sync_completed: true } },
              } as never,
              {
                kind: "investment",
                id: "acct-inv-2",
                connection_id: "conn-1",
                display_name: "TFSA",
                masked_account_number: "****3003",
                is_paper: false,
                sync_status: { transactions: { initial_sync_completed: true }, holdings: { initial_sync_completed: true } },
              } as never,
            ],
          },
        };
      },
      async getAccountBalancesV2({ accountId }) {
        calls.push({ method: "getAccountBalancesV2", accountId });
        return {
          data: {
            account_id: accountId,
            cash_or_margin: accountId === "acct-inv-1" ? "margin" : "cash",
            net_value: { amount: "10000.00", currency: "USD" },
            cash: [{ currency: "USD", amount: "2000.00" }],
            buying_power: null,
            margin: null,
            data_freshness: { as_of: "2026-12-08T12:00:00Z" },
          },
        };
      },
      async getAllAccountPositions({ accountId }) {
        calls.push({ method: "getAllAccountPositions", accountId });
        if (accountId === "acct-inv-2") {
          throw new Error("Upstream timeout with secret-consumer-key");
        }
        return {
          data: {
            results: [
              {
                instrument: { kind: "stock", id: "sym-1", symbol: "AAPL", raw_symbol: "AAPL", currency: "USD" },
                units: "10",
                price: "200",
                cost_basis: "150",
                currency: "USD",
              },
            ],
            data_freshness: { as_of: "2026-12-08T12:00:00Z" },
          },
        };
      },
      async getAllAccountRecentOrders({ accountId }) {
        calls.push({ method: "getAllAccountRecentOrders", accountId });
        return {
          data: {
            results: [],
            data_freshness: { as_of: "2026-12-08T12:00:00Z" },
          },
        };
      },
      async getAccountTransactions({ accountId }) {
        calls.push({ method: "getAccountTransactions", accountId });
        return {
          data: {
            data: [],
            pagination: { offset: 0, limit: 50, total: 0 },
          },
        };
      },
    },
  };

  const result = await fetchPersonalPortfolio(
    { clientId: "cid-1", consumerKey: "secret-consumer-key" },
    { sdk: fakeSdk, now: new Date("2026-12-08T14:00:00Z") },
  );

  // Deposit account must NEVER call positions or recent orders
  assert.equal(calls.some((c) => c.accountId === "acct-dep-1" && c.method === "getAllAccountPositions"), false);
  assert.equal(calls.some((c) => c.accountId === "acct-dep-1" && c.method === "getAllAccountRecentOrders"), false);

  // All 3 accounts still returned
  assert.equal(result.accounts.length, 3);
  assert.equal(result.accounts[0]!.positions.length, 1);
  assert.equal(result.accounts[2]!.positions.length, 0);

  // Partial failure recorded and consumerKey redacted
  assert.equal(result.partialFailures.length, 1);
  assert.equal(result.partialFailures[0]!.scope, "positions");
  assert.equal(result.partialFailures[0]!.accountId, "acct-inv-2");
  assert.equal(result.partialFailures[0]!.message.includes("secret-consumer-key"), false);
  assert.equal(result.partialFailures[0]!.message.includes("[redacted]"), true);
});
