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

type AdapterRequestConfig = {
  url?: string;
  baseURL?: string;
  method?: string;
  headers?: { toJSON?: () => Record<string, unknown> } | Record<string, unknown>;
  data?: unknown;
  params?: unknown;
  timeout?: number;
  signal?: AbortSignal;
  validateStatus?: (status: number) => boolean;
};

function buildAdapterTargetUrl(rawUrl: string | undefined, baseURL: string | undefined, params: unknown): string {
  const input = rawUrl ?? "";
  const resolved = baseURL && !/^https?:\/\//i.test(input)
    ? new URL(input.replace(/^\/+/, ""), baseURL.endsWith("/") ? baseURL : `${baseURL}/`)
    : new URL(input);

  if (params && typeof params === "object" && !Array.isArray(params)) {
    for (const [key, value] of Object.entries(params as Record<string, unknown>)) {
      if (value == null) continue;
      if (Array.isArray(value)) {
        for (const item of value) {
          if (item != null) resolved.searchParams.append(key, String(item));
        }
      } else {
        resolved.searchParams.append(key, String(value));
      }
    }
  }
  return resolved.toString();
}

function normalizeAdapterHeaders(
  headers: AdapterRequestConfig["headers"],
): Record<string, string> {
  const out: Record<string, string> = {};
  if (!headers || typeof headers !== "object") return out;
  const rawEntries = typeof (headers as { toJSON?: () => Record<string, unknown> }).toJSON === "function"
    ? Object.entries((headers as { toJSON: () => Record<string, unknown> }).toJSON())
    : Object.entries(headers as Record<string, unknown>);

  for (const [key, value] of rawEntries) {
    if (value == null || value === false) continue;
    const lower = key.toLowerCase();
    if (lower === "content-length" || lower === "host") continue;
    out[key] = Array.isArray(value) ? value.map(String).join(", ") : String(value);
  }
  return out;
}

/**
 * Custom Axios adapter using global `fetch` without browser-only `RequestInit` defaults
 * (`cache: "default"`, `mode`, `priority`, etc.) that Cloudflare Workers rejects.
 */
function createWorkersFetchAdapter(fetcher: typeof fetch = fetch) {
  return async (config: AdapterRequestConfig) => {
    const targetUrl = buildAdapterTargetUrl(config.url, config.baseURL, config.params);
    const method = (config.method || "GET").toUpperCase();
    const headers = normalizeAdapterHeaders(config.headers);
    const timeout = typeof config.timeout === "number" && config.timeout > 0 ? config.timeout : 0;
    const needsController = timeout > 0 || Boolean(config.signal);

    let controller: AbortController | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let timedOut = false;
    let onUpstreamAbort: (() => void) | undefined;

    if (needsController) {
      controller = new AbortController();
      if (config.signal) {
        if (config.signal.aborted) {
          controller.abort(config.signal.reason);
        } else {
          onUpstreamAbort = () => controller?.abort(config.signal?.reason);
          config.signal.addEventListener("abort", onUpstreamAbort, { once: true });
        }
      }
      if (timeout > 0) {
        timer = setTimeout(() => {
          timedOut = true;
          controller?.abort(new Error("SnapTrade request timed out"));
        }, timeout);
      }
    }

    const init: RequestInit = { method, headers };
    if (controller) init.signal = controller.signal;
    if (method !== "GET" && method !== "HEAD" && config.data != null) {
      init.body = typeof config.data === "string" || config.data instanceof Uint8Array || config.data instanceof ArrayBuffer
        ? (config.data as BodyInit)
        : JSON.stringify(config.data);
    }

    let res: Response;
    try {
      res = await fetcher(targetUrl, init);
    } catch (error) {
      const msg = error instanceof Error ? error.message : String(error);
      throw Object.assign(new Error(msg || "SnapTrade network request failed"), {
        isAxiosError: true,
        code: timedOut ? "ECONNABORTED" : "ERR_NETWORK",
        config,
        cause: error,
      });
    } finally {
      if (timer !== undefined) clearTimeout(timer);
      if (config.signal && onUpstreamAbort) {
        config.signal.removeEventListener("abort", onUpstreamAbort);
      }
    }

    const rawText = await res.text();
    const responseHeaders: Record<string, string> = {};
    res.headers.forEach((value, key) => {
      responseHeaders[key] = value;
    });

    const response = {
      data: rawText,
      status: res.status,
      statusText: res.statusText,
      headers: responseHeaders,
      config,
      request: null,
    };

    const isValid = typeof config.validateStatus === "function"
      ? config.validateStatus(res.status)
      : res.status >= 200 && res.status < 300;
    if (!isValid) {
      throw Object.assign(new Error(`Request failed with status code ${res.status}`), {
        isAxiosError: true,
        code: res.status >= 500 ? "ERR_BAD_RESPONSE" : "ERR_BAD_REQUEST",
        config,
        response,
        status: res.status,
      });
    }

    return response;
  };
}

export function createSnapTradePersonalSdk(
  config: SnapTradePersonalConfig,
  options: { fetcher?: typeof fetch } = {},
): SnapTradePersonalSdk {
  return new Snaptrade({
    auth: SnaptradeAuth.personalApiKey({
      clientId: config.clientId,
      consumerKey: config.consumerKey,
    }),
    baseOptions: {
      adapter: createWorkersFetchAdapter(options.fetcher ?? fetch) as never,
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
  if (connectionsRes.status === "fulfilled" && Array.isArray(connectionsRes.value.data)) {
    connections = connectionsRes.value.data;
  } else {
    partialFailures.push({
      scope: "connections",
      accountId: null,
      accountName: null,
      message: connectionsRes.status === "rejected"
        ? sanitizeErrorMessage(connectionsRes.reason, secrets)
        : "Invalid SnapTrade connections response",
    });
  }

  let rawAccounts: SnapTradeFetchedAccountBundle["account"][] = [];
  if (accountsRes.status === "fulfilled" && Array.isArray(accountsRes.value.data?.results)) {
    rawAccounts = accountsRes.value.data.results;
  } else {
    partialFailures.push({
      scope: "accounts",
      accountId: null,
      accountName: null,
      message: accountsRes.status === "rejected"
        ? sanitizeErrorMessage(accountsRes.reason, secrets)
        : "Invalid SnapTrade accounts response",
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
        if (positionsRes.status === "fulfilled" && Array.isArray(positionsRes.value?.data?.results)) {
          positions = positionsRes.value.data.results;
          positionsAsOf = positionsRes.value.data?.data_freshness?.as_of ?? null;
        } else {
          partialFailures.push({
            scope: "positions",
            accountId,
            accountName,
            message: positionsRes.status === "rejected"
              ? sanitizeErrorMessage(positionsRes.reason, secrets)
              : "Invalid SnapTrade positions response",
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
