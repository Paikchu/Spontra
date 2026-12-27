import type { PortfolioNewsItem, PortfolioPosition } from "./contract.ts";
import { newsSymbol, type readNewsCoverage } from "./news-coverage.ts";

type Coverage = NonNullable<Awaited<ReturnType<typeof readNewsCoverage>>>;

export function isNewsUpdate(item: PortfolioNewsItem): boolean {
  return ["confirmed", "clarified", "reported"].includes(item.research?.verdict);
}

// The current SnapTrade integration maps one owner to one private agent.
// Never choose between two active identities by their last login time.
export async function newsSubscriber(db: D1Database, email: string, coverage?: Coverage) {
  const { results } = await db.prepare(
    `SELECT user_sub, email, display_name FROM user_agent_subscribers
     WHERE has_portfolio_access = 1 AND lower(trim(email)) = ?
       AND (? IS NULL OR EXISTS (
         SELECT 1 FROM portfolio_news_watch w JOIN portfolio_cache p ON p.portfolio_key = 'owner'
         WHERE w.enabled = 1 AND w.owner_key = ? AND p.payload_hash = ? AND p.last_sync_error IS NULL
       ))
     LIMIT 2`,
  ).bind(email.trim().toLowerCase(), coverage?.owner ?? null, coverage?.owner ?? null, coverage?.payloadHash ?? null)
    .all<{ user_sub: string; email: string; display_name: string }>();
  return results.length === 1 ? results[0] : null;
}

function optionContext(options: PortfolioPosition[]): string {
  const legs = new Set<string>();
  const expiries: string[] = [];
  for (const position of options) {
    const details = position.optionDetails;
    if (!details) continue;
    const side = position.quantity > 0 ? "买方" : "卖方";
    legs.add((details.optionType === "call" ? "看涨" : "看跌") + side);
    if (/^\d{4}-\d{2}-\d{2}$/.test(details.expirationDate)) expiries.push(details.expirationDate);
  }
  const side = legs.size ? `（${[...legs].join("、")}）` : "";
  const expiry = expiries.length === options.length ? `，最近到期日为 ${expiries.sort()[0]}` : "";
  return `你持有相关期权${side}${expiry}。还需关注隐含波动率和剩余期限，不能按股票涨跌幅直接估算期权盈亏。`;
}

function shareContext(shares: PortfolioPosition[], complete: boolean): string {
  const asset = shares[0].assetType === "etf" ? "基金" : "股票";
  const long = shares.some(p => p.quantity > 0);
  const short = shares.some(p => p.quantity < 0);
  const side = long && short ? "多空双向仓位" : short ? "空头" : "多头";
  const weight = shares.reduce((sum, p) => sum + p.weightPct, 0);
  const base = `你持有该${asset}${side}`;
  if (!complete || !Number.isFinite(weight) || !weight) return base + "。";
  const percentage = Number(Math.abs(weight).toFixed(2));
  const net = long && short ? `净${weight > 0 ? "多头" : "空头"}` : "";
  return `${base}，${net}权重约为 ${percentage}%。`;
}

// Only this private message uses positions. No weights or contracts flow back into shared research.
export function newsHoldingContext(coverage: Coverage, ticker: string): string | null {
  const matches = coverage.positions.filter(p => newsSymbol(p) === ticker);
  const shares = matches.filter(p => p.assetType === "equity" || p.assetType === "etf");
  const options = matches.filter(p => p.assetType === "option");
  const temporary = coverage.temporary.has(ticker);
  if (!shares.length && !options.length) return temporary
    ? "此标的来自临时核对的新闻名单，券商连接恢复前无法确认当前仓位和方向。"
    : null;
  const complete = !coverage.alerts.length && !coverage.notes.length && !temporary;
  return [
    shares.length ? shareContext(shares, complete) : "",
    options.length ? optionContext(options) : "",
    temporary ? "临时名单也包含该标的，以上仅说明已同步账户的持仓。" : "",
  ].filter(Boolean).join("");
}
