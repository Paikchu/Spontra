import type {
  AccountBalancesV2Response,
  AccountOrder,
  AccountPosition,
  AccountTransactionsResponse,
  BrokerageAuthorization,
  ConnectionAccount,
} from "snaptrade-typescript-sdk";

export type SnapTradePersonalConfig = {
  clientId: string;
  consumerKey: string;
};

export type SnapTradeFailureScope =
  | "connections"
  | "accounts"
  | "balances"
  | "positions"
  | "orders"
  | "transactions";

export type SnapTradeFetchFailure = {
  scope: SnapTradeFailureScope;
  accountId: string | null;
  accountName: string | null;
  message: string;
};

export type SnapTradeFetchedAccountBundle = {
  account: ConnectionAccount;
  balances: AccountBalancesV2Response | null;
  positions: AccountPosition[];
  positionsAsOf: string | null;
  recentOrders: AccountOrder[];
  recentOrdersAsOf: string | null;
  transactions: AccountTransactionsResponse | null;
};

export type SnapTradeFetchedPortfolio = {
  retrievedAt: string;
  connections: BrokerageAuthorization[];
  accounts: SnapTradeFetchedAccountBundle[];
  partialFailures: SnapTradeFetchFailure[];
};
