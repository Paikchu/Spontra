import {
  Snaptrade,
  SnaptradeAuth,
  type AccountBalancesV2Response,
  type AccountTransactionsResponse,
  type AllAccountOrdersResponse,
  type AllAccountPositionsResponse,
  type AllUserAccountsResponse,
  type BrokerageAuthorization,
} from "snaptrade-typescript-sdk";
import type {
  SnapTradeFetchFailure,
  SnapTradeFetchedAccountBundle,
  SnapTradeFetchedPortfolio,
  SnapTradePersonalConfig,
} from "./snaptrade-contract.ts";

export interface SnapTradePersonalSdk {
  connections: {
    listBrokerageAuthorizations(): Promise<{ data: BrokerageAuthorization[] }>;
  };
  accountInformation: {
    listAllUserAccounts(): Promise<{ data: AllUserAccountsResponse }>;
    getAccountBalancesV2(params: { accountId: string }): Promise<{ data: AccountBalancesV2Response }>;
    getAllAccountPositions(params: { accountId: string }): Promise<{ data: AllAccountPositionsResponse }>;
    getAllAccountRecentOrders(params: {
      accountId: string;
      onlyExecuted?: boolean;
    }): Promise<{ data: AllAccountOrdersResponse }>;
    getAccountTransactions(params: {
      accountId: string;
      startDate?: string;
      endDate?: string;
      offset?: number;
      limit?: number;
    }): Promise<{ data: AccountTransactionsResponse }>;
  };
}

export function resolveSnapTradePersonalConfig(env: {
  SNAPTRADE_CLIENT_ID?: string;
  SNAPTRADE_CONSUMER_KEY?: string;
}): SnapTradePersonalConfig | null {
  const clientId = env.SNAPTRADE_CLIENT_ID?.trim();
  const consumerKey = env.SNAPTRADE_CONSUMER_KEY?.trim();
  if (!clientId || !consumerKey) return null;
  return { clientId, consumerKey };
}

export function createSnapTradePersonalSdk(config: SnapTradePersonalConfig): SnapTradePersonalSdk {
  return new Snaptrade({
    auth: SnaptradeAuth.personalApiKey({
      clientId: config.clientId,
      consumerKey: config.consumerKey,
    }),
    baseOptions: {
      adapter: "fetch",
      timeout: 15_000,
    },
  });
}

function sanitizeErrorMessage(error: unknown, secrets: Array<string | undefined>): string {
  let msg = "SnapTrade request failed";
  if (error && typeof error === "object") {
    const err = error as { status?: number; code?: string; message?: string; responseBody?: unknown };
    const statusPart = typeof err.status === "number" ? `HTTP ${err.status}` : "";
    const detail = typeof err.message === "string" ? err.message : "";
    msg = [statusPart, detail].filter(Boolean).join(": ") || msg;
  } else if (typeof error === "string" && error.trim()) {
    msg = error;
  }
  for (const secret of secrets) {
    if (secret && secret.length >= 4) {
      msg = msg.replaceAll(secret, "[redacted]");
    }
  }
  return msg.slice(0, 240);
}

function isoDateDaysAgo(days: number, now: Date): string {
  const date = new Date(now.getTime() - days * 86_400_000);
  return date.toISOString().slice(0, 10);
}

export async function fetchPersonalPortfolio(
  config: SnapTradePersonalConfig,
  options: {
    sdk?: SnapTradePersonalSdk;
    transactionLookbackDays?: number;
    transactionLimit?: number;
    now?: Date;
  } = {},
): Promise<SnapTradeFetchedPortfolio> {
  const now = options.now ?? new Date();
  const retrievedAt = now.toISOString();
  const sdk = options.sdk ?? createSnapTradePersonalSdk(config);
  const secrets = [config.consumerKey, config.clientId];
  const partialFailures: SnapTradeFetchFailure[] = [];

  const [connectionsRes, accountsRes] = await Promise.allSettled([
    sdk.connections.listBrokerageAuthorizations(),
    sdk.accountInformation.listAllUserAccounts(),
  ]);

  let connections: BrokerageAuthorization[] = [];
  if (connectionsRes.status === "fulfilled") {
    connections = Array.isArray(connectionsRes.value.data) ? connectionsRes.value.data : [];
  } else {
    partialFailures.push({
      scope: "connections",
      accountId: null,
      accountName: null,
      message: sanitizeErrorMessage(connectionsRes.reason, secrets),
    });
  }

  let rawAccounts: SnapTradeFetchedAccountBundle["account"][] = [];
  if (accountsRes.status === "fulfilled") {
    rawAccounts = Array.isArray(accountsRes.value.data?.results) ? accountsRes.value.data.results : [];
  } else {
    partialFailures.push({
      scope: "accounts",
      accountId: null,
      accountName: null,
      message: sanitizeErrorMessage(accountsRes.reason, secrets),
    });
  }

  const startDate = isoDateDaysAgo(options.transactionLookbackDays ?? 30, now);
  const limit = options.transactionLimit ?? 50;

  const accountResults = await Promise.allSettled(
    rawAccounts.map(async (account): Promise<SnapTradeFetchedAccountBundle> => {
      const accountId = account.id;
      const accountName = account.display_name || account.masked_account_number || accountId;
      const isInvestment = account.kind === "investment";

      const [balancesRes, txRes, positionsRes, ordersRes] = await Promise.allSettled([
        sdk.accountInformation.getAccountBalancesV2({ accountId }),
        sdk.accountInformation.getAccountTransactions({
          accountId,
          startDate,
          endDate: now.toISOString().slice(0, 10),
          limit,
        }),
        isInvestment ? sdk.accountInformation.getAllAccountPositions({ accountId }) : Promise.resolve(null),
        isInvestment
          ? sdk.accountInformation.getAllAccountRecentOrders({ accountId, onlyExecuted: false })
          : Promise.resolve(null),
      ]);

      let balances: AccountBalancesV2Response | null = null;
      if (balancesRes.status === "fulfilled") {
        balances = balancesRes.value.data;
      } else {
        partialFailures.push({
          scope: "balances",
          accountId,
          accountName,
          message: sanitizeErrorMessage(balancesRes.reason, secrets),
        });
      }

      let transactions: AccountTransactionsResponse | null = null;
      if (txRes.status === "fulfilled") {
        transactions = txRes.value.data;
      } else {
        partialFailures.push({
          scope: "transactions",
          accountId,
          accountName,
          message: sanitizeErrorMessage(txRes.reason, secrets),
        });
      }

      let positions: SnapTradeFetchedAccountBundle["positions"] = [];
      let positionsAsOf: string | null = null;
      if (isInvestment) {
        if (positionsRes.status === "fulfilled" && positionsRes.value) {
          positions = Array.isArray(positionsRes.value.data?.results) ? positionsRes.value.data.results : [];
          positionsAsOf = positionsRes.value.data?.data_freshness?.as_of ?? null;
        } else if (positionsRes.status === "rejected") {
          partialFailures.push({
            scope: "positions",
            accountId,
            accountName,
            message: sanitizeErrorMessage(positionsRes.reason, secrets),
          });
        }
      }

      let recentOrders: SnapTradeFetchedAccountBundle["recentOrders"] = [];
      let recentOrdersAsOf: string | null = null;
      if (isInvestment) {
        if (ordersRes.status === "fulfilled" && ordersRes.value) {
          recentOrders = Array.isArray(ordersRes.value.data?.results) ? ordersRes.value.data.results : [];
          recentOrdersAsOf = ordersRes.value.data?.data_freshness?.as_of ?? null;
        } else if (ordersRes.status === "rejected") {
          partialFailures.push({
            scope: "orders",
            accountId,
            accountName,
            message: sanitizeErrorMessage(ordersRes.reason, secrets),
          });
        }
      }

      return {
        account,
        balances,
        positions,
        positionsAsOf,
        recentOrders,
        recentOrdersAsOf,
        transactions,
      };
    }),
  );

  const accounts: SnapTradeFetchedAccountBundle[] = [];
  for (let i = 0; i < accountResults.length; i++) {
    const res = accountResults[i]!;
    if (res.status === "fulfilled") {
      accounts.push(res.value);
    } else {
      const fallbackAcc = rawAccounts[i];
      partialFailures.push({
        scope: "accounts",
        accountId: fallbackAcc?.id ?? null,
        accountName: fallbackAcc?.display_name ?? null,
        message: sanitizeErrorMessage(res.reason, secrets),
      });
    }
  }

  return {
    retrievedAt,
    connections,
    accounts,
    partialFailures,
  };
}
