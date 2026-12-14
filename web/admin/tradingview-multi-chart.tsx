import { useId, useMemo, useRef, useState } from "react";
import type { MacroSeriesPointsRange, MacroSeriesRow } from "@/src/agents/market/macro/contract";
import { Switch } from "@/web/shared/ui/switch";
import { deltaDirectionClass, fmtMacroMetric, fmtMacroSignedDelta, frequencyShortCode } from "./macro-monitor-charts";

export type TvChartScaleMode = "raw" | "pct" | "zscore";
export type MacroChartCategoryId =
  | "rates"
  | "liquidity"
  | "positioning"
  | "credit_vol"
  | "growth_inflation"
  | "fx_commodities";

export type MacroChartSeriesEntry = {
  seriesId: string;
  shortLabel: string;
  kind?: "line" | "bar";
  axis?: "left" | "right";
};

export type MacroChartGroupSpec = {
  id: string;
  category: MacroChartCategoryId;
  title: string;
  subtitle: string;
  defaultScale: TvChartScaleMode;
  series: MacroChartSeriesEntry[];
};

export const TV_LINE_COLORS = [
  "var(--tv-line-1)",
  "var(--tv-line-2)",
  "var(--tv-line-3)",
  "var(--tv-line-4)",
  "var(--tv-line-5)",
  "var(--tv-line-6)",
  "var(--tv-line-7)",
  "var(--tv-line-8)",
] as const;

export const MACRO_CHART_CATEGORIES: ReadonlyArray<{ id: MacroChartCategoryId; label: string }> = [
  { id: "rates", label: "利率与曲线" },
  { id: "liquidity", label: "美元流动性" },
  { id: "positioning", label: "机构杠杆与仓位" },
  { id: "credit_vol", label: "信用与波动" },
  { id: "growth_inflation", label: "增长与通胀" },
  { id: "fx_commodities", label: "外汇与大宗" },
];

export const MACRO_CHART_GROUPS: ReadonlyArray<MacroChartGroupSpec> = [
  {
    id: "ust_yields",
    category: "rates",
    title: "美债全期限收益率走势 (3M–30Y)",
    subtitle: "8 个基准期限同图叠加 · 纵轴 %",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_ust_3m", shortLabel: "3M 美债" },
      { seriesId: "macro_us_ust_6m", shortLabel: "6M 美债" },
      { seriesId: "macro_us_ust_1y", shortLabel: "1Y 美债" },
      { seriesId: "macro_us_ust_2y", shortLabel: "2Y 美债" },
      { seriesId: "macro_us_ust_5y", shortLabel: "5Y 美债" },
      { seriesId: "macro_us_ust_10y", shortLabel: "10Y 美债" },
      { seriesId: "macro_us_ust_20y", shortLabel: "20Y 美债" },
      { seriesId: "macro_us_ust_30y", shortLabel: "30Y 美债" },
    ],
  },
  {
    id: "ust_spreads",
    category: "rates",
    title: "美债期限利差走势",
    subtitle: "4 组关键跨期限斜率 · bps",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_curve_10y_2y", shortLabel: "10Y-2Y 利差" },
      { seriesId: "macro_us_curve_10y_3m", shortLabel: "10Y-3M 利差" },
      { seriesId: "macro_us_curve_30y_2y", shortLabel: "30Y-2Y 利差" },
      { seriesId: "macro_us_curve_2y_3m", shortLabel: "2Y-3M 利差" },
    ],
  },
  {
    id: "real_breakeven",
    category: "rates",
    title: "实际利率、通胀预期与期限溢价",
    subtitle: "10Y TIPS 实际 · 10Y 盈亏平衡 · 5Y5Y 远期 · Kim-Wright 期限溢价 (%)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_tips_10y_real", shortLabel: "10Y TIPS 实际" },
      { seriesId: "macro_us_breakeven_10y", shortLabel: "10Y 盈亏平衡" },
      { seriesId: "macro_us_inflation_5y5y", shortLabel: "5Y5Y 远期通胀" },
      { seriesId: "macro_us_term_premium_10y", shortLabel: "10Y 期限溢价" },
    ],
  },
  {
    id: "ust_auction_demand",
    category: "rates",
    title: "10Y 美债拍卖需求 (投标倍数与间接占比)",
    subtitle: "右轴投标倍数 Bid-to-Cover (x) · 左轴间接/海外投标占比 (%)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_ust_10y_btc", shortLabel: "10Y 投标倍数 (右)", axis: "right" },
      { seriesId: "macro_us_ust_10y_indirect_pct", shortLabel: "间接投标占比 (左)", axis: "left" },
    ],
  },
  {
    id: "global_sovereign_10y",
    category: "rates",
    title: "全球 10Y 主权债与美日/美德利差",
    subtitle: "右轴德/日 10Y 收益率 (%) · 左轴美日与美德 10Y 利差 (bps)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_rates_de_10y", shortLabel: "德国 10Y (右)", axis: "right" },
      { seriesId: "macro_rates_jp_10y", shortLabel: "日本 10Y (右)", axis: "right" },
      { seriesId: "macro_rates_us_jp_10y_spread", shortLabel: "美日 10Y 利差 (左)", axis: "left" },
      { seriesId: "macro_rates_us_de_10y_spread", shortLabel: "美德 10Y 利差 (左)", axis: "left" },
    ],
  },
  {
    id: "policy_corridor",
    category: "liquidity",
    title: "政策利率走廊与回购货币利率",
    subtitle: "右轴 EFFR / SOFR / BGCR / IORB (%) · 左轴 SOFR-IORB 柱状 (bps)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_policy_effr", shortLabel: "EFFR 联邦基金", axis: "right" },
      { seriesId: "macro_policy_sofr", shortLabel: "SOFR 担保隔夜", axis: "right" },
      { seriesId: "macro_policy_bgcr", shortLabel: "BGCR 一般抵押", axis: "right" },
      { seriesId: "macro_liq_iorb", shortLabel: "IORB 准备金利率", axis: "right" },
      { seriesId: "macro_liq_sofr_iorb_spread", shortLabel: "SOFR-IORB (左轴)", kind: "bar", axis: "left" },
    ],
  },
  {
    id: "usd_liquidity_plumbing",
    category: "liquidity",
    title: "美元流动性管道核心规模",
    subtitle: "净流动性 · 银行准备金 · TGA · ON RRP · 抽水合集 (USD Bn)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_liq_net_liquidity", shortLabel: "净流动性" },
      { seriesId: "macro_liq_bank_reserves", shortLabel: "银行准备金" },
      { seriesId: "macro_liq_tga_balance", shortLabel: "财政部 TGA" },
      { seriesId: "macro_liq_on_rrp", shortLabel: "隔夜逆回购 RRP" },
      { seriesId: "macro_liq_tga_rrp_drain", shortLabel: "TGA+RRP 合集" },
    ],
  },
  {
    id: "global_g3_liquidity",
    category: "liquidity",
    title: "G3 全球央行流动性资产规模 (Fed/ECB/BOJ)",
    subtitle: "G3 折算美元合集 · 欧央行总资产 · 日本央行总资产（默认涨跌幅 % 同屏对比）",
    defaultScale: "pct",
    series: [
      { seriesId: "macro_liq_g3_cb_assets_usd", shortLabel: "G3 总资产美元计" },
      { seriesId: "macro_liq_ecb_assets", shortLabel: "欧央行资产 (EUR)" },
      { seriesId: "macro_liq_boj_assets", shortLabel: "日本央行资产 (JPY)" },
    ],
  },
  {
    id: "fed_mmf_assets",
    category: "liquidity",
    title: "美联储总资产与货币市场基金",
    subtitle: "右轴美联储总资产 (T USD) · 左轴零售货基规模 (USD Bn)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_policy_fed_assets", shortLabel: "美联储总资产 (右)", axis: "right" },
      { seriesId: "macro_liq_mmf_assets", shortLabel: "零售货币基金 (左)", axis: "left" },
    ],
  },
  {
    id: "stablecoin_supply",
    category: "liquidity",
    title: "离岸美元稳定币市值与 7D 净铸造",
    subtitle: "右轴总市值 ($Bn) · 左轴 7D 净变化 ($Bn)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_liq_stablecoin_mcap", shortLabel: "稳定币总市值 (右)", axis: "right" },
      { seriesId: "macro_liq_stablecoin_mint_7d", shortLabel: "7D 净铸造 (左)", kind: "bar", axis: "left" },
    ],
  },
  {
    id: "ofr_repo_leverage",
    category: "positioning",
    title: "回购融资、券商融资与对冲基金杠杆",
    subtitle: "右轴 FICC/一级商美债回购与券商融资余额 ($Bn) · 左轴对冲基金杠杆 (x)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_pos_ofr_sponsored_repo", shortLabel: "FICC 担保回购 (右)", axis: "right" },
      { seriesId: "macro_pos_ofr_pd_repo", shortLabel: "一级商美债回购 (右)", axis: "right" },
      { seriesId: "macro_pos_broker_margin_debt", shortLabel: "券商融资余额 (右)", axis: "right" },
      { seriesId: "macro_pos_ofr_hf_leverage", shortLabel: "对冲基金杠杆 (左)", axis: "left" },
    ],
  },
  {
    id: "cftc_equity_rates",
    category: "positioning",
    title: "CFTC 机构期货净头寸 · 股指与美债",
    subtitle: "杠杆基金净多空合约张数 (contracts)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_pos_cftc_es_net", shortLabel: "标普 500 期货" },
      { seriesId: "macro_pos_cftc_nq_net", shortLabel: "纳指 100 期货" },
      { seriesId: "macro_pos_cftc_2y_net", shortLabel: "2Y 美债期货" },
      { seriesId: "macro_pos_cftc_10y_net", shortLabel: "10Y 美债期货" },
    ],
  },
  {
    id: "cftc_fx_metals",
    category: "positioning",
    title: "CFTC 机构期货净头寸 · 美元与金属",
    subtitle: "美元指数与商品管理基金净头寸 (contracts)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_pos_cftc_dxy_net", shortLabel: "美元指数期货" },
      { seriesId: "macro_pos_cftc_gold_net", shortLabel: "黄金期货净头寸" },
      { seriesId: "macro_pos_cftc_copper_net", shortLabel: "铜期货净头寸" },
    ],
  },
  {
    id: "credit_oas_erp",
    category: "credit_vol",
    title: "信用利差阶梯 (IG/BBB/HY/CCC) 与隐含 ERP",
    subtitle: "右轴 IG / BBB / HY / CCC OAS (bps) · 左轴隐含 ERP (%)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_ig_oas", shortLabel: "投资级 IG OAS (右)", axis: "right" },
      { seriesId: "macro_us_bbb_oas", shortLabel: "BBB 级 OAS (右)", axis: "right" },
      { seriesId: "macro_us_hy_oas", shortLabel: "高收益 HY OAS (右)", axis: "right" },
      { seriesId: "macro_us_ccc_oas", shortLabel: "垃圾级 CCC OAS (右)", axis: "right" },
      { seriesId: "macro_us_implied_erp", shortLabel: "隐含 ERP % (左)", axis: "left" },
    ],
  },
  {
    id: "credit_conditions",
    category: "credit_vol",
    title: "金融条件、压力指数与信贷收紧调查",
    subtitle: "右轴银行 SLOOS 与对冲基金 SCOOS (%) · 左轴 NFCI / STLFSI4 压力指数",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_sloos_tightening", shortLabel: "SLOOS 银行收紧 (右)", axis: "right" },
      { seriesId: "macro_pos_ofr_scoos_tightening", shortLabel: "SCOOS 融资条款 (右)", axis: "right" },
      { seriesId: "macro_us_nfci", shortLabel: "芝加哥联储 NFCI (左)", axis: "left" },
      { seriesId: "macro_us_stlfsi", shortLabel: "圣路易斯 STLFSI4 (左)", axis: "left" },
    ],
  },
  {
    id: "us_corp_credit_pulse",
    category: "credit_vol",
    title: "企业税后利润、工商业贷款与信用卡违约",
    subtitle: "右轴企业利润与 C&I 贷款 (T USD) · 左轴信用卡违约率 (%)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_corp_profits", shortLabel: "企业税后利润 (右)", axis: "right" },
      { seriesId: "macro_us_ci_loans", shortLabel: "银行工商业贷款 (右)", axis: "right" },
      { seriesId: "macro_us_cc_delinquency", shortLabel: "信用卡违约率 (左)", axis: "left" },
    ],
  },
  {
    id: "vol_breadth",
    category: "credit_vol",
    title: "股市波动率、尾部偏度 (SKEW) 与广度动量",
    subtitle: "VIX · SKEW · SPX 20D RV · 期限比 · RSP/SPY · 200D 均线偏离（默认涨跌幅 %）",
    defaultScale: "pct",
    series: [
      { seriesId: "macro_us_vix_proxy", shortLabel: "VIX 恐慌指数" },
      { seriesId: "macro_pos_cboe_skew", shortLabel: "CBOE SKEW 尾部" },
      { seriesId: "macro_pos_spx_rv_20d", shortLabel: "标普 20D 波动" },
      { seriesId: "macro_pos_vix_term_ratio", shortLabel: "VIX 期限结构比" },
      { seriesId: "macro_pos_breadth_rsp_spy", shortLabel: "RSP/SPY 等权广度" },
      { seriesId: "macro_pos_spy_ma200_dist", shortLabel: "200日均线偏离" },
    ],
  },
  {
    id: "us_highfreq_nowcast",
    category: "growth_inflation",
    title: "美国高频增长预测与核心 CapEx 订单",
    subtitle: "右轴亚特兰大 GDPNow 与纽约联储 WEI (%) · 左轴核心资本品订单 (USD Bn)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_gdpnow", shortLabel: "亚特兰大 GDPNow (右)", axis: "right" },
      { seriesId: "macro_us_wei", shortLabel: "纽约联储 WEI (右)", axis: "right" },
      { seriesId: "macro_us_core_capex_orders", shortLabel: "核心资本品订单 (左)", axis: "left" },
    ],
  },
  {
    id: "us_housing_consumer",
    category: "growth_inflation",
    title: "美国地产周期、30Y 房贷利率与消费信心",
    subtitle: "30Y 房贷利率 · 新建营建许可 · 密歇根消费者信心（默认涨跌幅 % 同屏对比）",
    defaultScale: "pct",
    series: [
      { seriesId: "macro_us_mortgage_30y", shortLabel: "30Y 房贷利率" },
      { seriesId: "macro_us_building_permits", shortLabel: "新建住宅许可" },
      { seriesId: "macro_us_consumer_sentiment", shortLabel: "密歇根消费信心" },
    ],
  },
  {
    id: "us_inflation_yoy",
    category: "growth_inflation",
    title: "美国核心与名义通胀同比 (YoY)",
    subtitle: "Core PCE · 名义 CPI · 核心 CPI (%)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_core_pce_yoy", shortLabel: "核心 PCE 同比" },
      { seriesId: "macro_us_cpi_yoy", shortLabel: "名义 CPI 同比" },
      { seriesId: "macro_us_core_cpi_yoy", shortLabel: "核心 CPI 同比" },
    ],
  },
  {
    id: "us_growth_fiscal",
    category: "growth_inflation",
    title: "实体经济增长与联邦财政赤字",
    subtitle: "实际 GDP · 潜在增长 · 工业产出 · 零售 · 赤字占 GDP (%)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_real_gdp_qoq", shortLabel: "实际 GDP 环比" },
      { seriesId: "macro_us_potential_real_gdp_yoy", shortLabel: "潜在 GDP 同比" },
      { seriesId: "macro_us_indpro_yoy", shortLabel: "工业产出同比" },
      { seriesId: "macro_us_retail_sales_yoy", shortLabel: "零售销售同比" },
      { seriesId: "macro_policy_deficit_pct_gdp", shortLabel: "赤字占 GDP%" },
    ],
  },
  {
    id: "us_labor_sahm",
    category: "growth_inflation",
    title: "失业率、初请/续请失业金与萨姆指标",
    subtitle: "右轴失业率 (%) 与萨姆指标 (pp) · 左轴初请与续请人数 (k)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_unemployment_rate", shortLabel: "失业率 % (右)", axis: "right" },
      { seriesId: "macro_us_sahm_indicator", shortLabel: "萨姆指标 pp (右)", axis: "right" },
      { seriesId: "macro_us_initial_claims", shortLabel: "初请失业金 k (左)", axis: "left" },
      { seriesId: "macro_us_continuing_claims", shortLabel: "续请失业金 k (左)", axis: "left" },
    ],
  },
  {
    id: "us_labor_wages",
    category: "growth_inflation",
    title: "劳动力松紧 (JOLTS) 与薪资通胀",
    subtitle: "右轴 JOLTS 离职率 / 平均时薪同比 / ECI 薪资 (%) · 左轴职位空缺数 (k)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_us_jolts_quits", shortLabel: "JOLTS 离职率 (右)", axis: "right" },
      { seriesId: "macro_us_avg_hourly_earnings_yoy", shortLabel: "平均时薪同比 (右)", axis: "right" },
      { seriesId: "macro_us_eci_wages_yoy", shortLabel: "ECI 薪资同比 (右)", axis: "right" },
      { seriesId: "macro_us_jolts_openings", shortLabel: "JOLTS 空缺数 (左)", axis: "left" },
    ],
  },
  {
    id: "fx_rates",
    category: "fx_commodities",
    title: "美元指数、USD/JPY 与 EUR/USD 汇率",
    subtitle: "DXY 美元指数 · USD/JPY 套息 · EUR/USD 欧元（默认涨跌幅 % 同屏对比）",
    defaultScale: "pct",
    series: [
      { seriesId: "macro_fx_broad_usd", shortLabel: "美元指数 DXY" },
      { seriesId: "macro_fx_usdjpy", shortLabel: "美元兑日元" },
      { seriesId: "macro_fx_eurusd", shortLabel: "欧元兑美元" },
    ],
  },
  {
    id: "commodities_cu_au",
    category: "fx_commodities",
    title: "能源金属大宗商品与铜金比",
    subtitle: "WTI 原油 · Henry Hub 天然气 · 黄金 · 铜 · 铜金比（默认涨跌幅 %）",
    defaultScale: "pct",
    series: [
      { seriesId: "macro_cmd_wti_oil", shortLabel: "WTI 原油" },
      { seriesId: "macro_cmd_natgas", shortLabel: "Henry Hub 天然气" },
      { seriesId: "macro_cmd_gold", shortLabel: "黄金期货" },
      { seriesId: "macro_cmd_copper", shortLabel: "铜期货" },
      { seriesId: "macro_cmd_copper_gold_ratio", shortLabel: "铜金比" },
    ],
  },
];

const SVG_W = 680;
const PAD_LEFT_BASE = 14;
const PAD_LEFT_AXIS = 52;
const PAD_RIGHT = 64;
const PAD_TOP = 14;
const PAD_BOTTOM = 24;

type ZoomSlice = { start: number; end: number };

type ResolvedSeriesLine = {
  entry: MacroChartSeriesEntry;
  row: MacroSeriesRow | null;
  color: string;
  axis: "left" | "right";
  rawValues: Array<number | null>;
  plotValues: Array<number | null>;
  latestRaw: number | null;
  lastValidIdx: number;
};

function fmtAxisTick(value: number, scale: TvChartScaleMode, unit: string): string {
  if (!Number.isFinite(value)) return "";
  if (scale === "pct") return `${value >= 0 ? "+" : ""}${value.toFixed(1)}%`;
  if (scale === "zscore") return `${value >= 0 ? "+" : ""}${value.toFixed(1)}σ`;
  if (unit === "%") return `${value.toFixed(2)}%`;
  if (unit === "bps") return `${Math.round(value)}`;
  if (unit === "USD Bn") return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(2)}T` : `${value.toFixed(0)}B`;
  if (unit === "T EUR") return `€${value.toFixed(2)}T`;
  if (unit === "T JPY") return `¥${value.toFixed(0)}T`;
  if (unit === "contracts") {
    return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(0)}k` : `${Math.round(value)}`;
  }
  return Math.abs(value) >= 1000 ? `${(value / 1000).toFixed(1)}k` : `${Number(value.toFixed(2))}`;
}

function fmtScaleValue(value: number | null | undefined, scale: TvChartScaleMode, unit: string): string {
  if (value == null || !Number.isFinite(value)) return "—";
  if (scale === "pct") return `${value >= 0 ? "+" : ""}${value.toFixed(2)}%`;
  if (scale === "zscore") return `${value >= 0 ? "+" : ""}${value.toFixed(2)}σ`;
  return fmtMacroMetric(value, unit);
}

/** TradingView-style interactive multi-line chart with right/left scales, legend toggling, magnetic crosshair, and pan/zoom. */
export function TradingViewMultiChart({
  groupId,
  title,
  subtitle,
  seriesEntries,
  defaultScale = "raw",
  seriesById,
  pointsBySeries,
  chartRange,
  effectiveRangeBySeries,
  chartHeight = 252,
  togglingSeriesId,
  compSeriesIds,
  onToggleSeries,
  onToggleCompSeries,
  onInspectSeries,
  onPinToStage,
  isPinned = false,
  headerExtra,
}: {
  groupId: string;
  title: string;
  subtitle?: string;
  seriesEntries: ReadonlyArray<MacroChartSeriesEntry>;
  defaultScale?: TvChartScaleMode;
  seriesById: Map<string, MacroSeriesRow>;
  pointsBySeries: Record<string, Array<{ date: string; value: number }>>;
  chartRange: MacroSeriesPointsRange;
  effectiveRangeBySeries?: Record<string, MacroSeriesPointsRange>;
  chartHeight?: number;
  togglingSeriesId?: string | null;
  compSeriesIds?: string[];
  onToggleSeries?: (seriesId: string, enabled: boolean) => void;
  onToggleCompSeries?: (seriesId: string) => void;
  onInspectSeries: (seriesId: string, title: string) => void;
  onPinToStage?: () => void;
  isPinned?: boolean;
  headerExtra?: React.ReactNode;
}) {
  const clipId = useId().replace(/:/g, "_");
  const svgRef = useRef<SVGSVGElement | null>(null);
  const dragStateRef = useRef<{ startX: number; initialSlice: ZoomSlice } | null>(null);

  const stateKey = `${groupId}:${chartRange}:${seriesEntries.map(s => s.seriesId).join(",")}`;
  const [localViewState, setLocalViewState] = useState<{
    key: string;
    scale: TvChartScaleMode;
    hiddenIds: string[];
    zoom: ZoomSlice | null;
  } | null>(null);

  const activeState = localViewState && localViewState.key === stateKey ? localViewState : null;
  const scaleMode: TvChartScaleMode = activeState ? activeState.scale : defaultScale;
  const hiddenIds = useMemo(() => new Set(activeState?.hiddenIds ?? []), [activeState?.hiddenIds]);

  const [hoverIdx, setHoverIdx] = useState<number | null>(null);
  const [hoverLegendId, setHoverLegendId] = useState<string | null>(null);

  const setScaleMode = (nextScale: TvChartScaleMode) => {
    setLocalViewState({
      key: stateKey,
      scale: nextScale,
      hiddenIds: activeState?.hiddenIds ?? [],
      zoom: activeState?.zoom ?? null,
    });
  };

  const toggleLineHidden = (seriesId: string) => {
    const cur = activeState?.hiddenIds ?? [];
    const next = cur.includes(seriesId) ? cur.filter(id => id !== seriesId) : [...cur, seriesId];
    setLocalViewState({
      key: stateKey,
      scale: scaleMode,
      hiddenIds: next,
      zoom: activeState?.zoom ?? null,
    });
  };

  const showAllLines = () => {
    setLocalViewState({
      key: stateKey,
      scale: scaleMode,
      hiddenIds: [],
      zoom: activeState?.zoom ?? null,
    });
  };

  // Merge date grid & align observations across all series in this panel
  const aligned = useMemo(() => {
    const dateSet = new Set<string>();
    const rawSeriesList = seriesEntries.map((entry, idx) => {
      const pts = pointsBySeries[entry.seriesId] ?? [];
      for (const p of pts) dateSet.add(p.date);
      return {
        entry,
        row: seriesById.get(entry.seriesId) ?? null,
        pts,
        color: TV_LINE_COLORS[idx % TV_LINE_COLORS.length]!,
      };
    });

    const dates = [...dateSet].sort();
    const ptrs = rawSeriesList.map(() => -1);
    const rawMatrix: Array<Array<number | null>> = rawSeriesList.map(() => []);

    for (const date of dates) {
      rawSeriesList.forEach((s, idx) => {
        if (!s.pts.length) {
          rawMatrix[idx]!.push(null);
          return;
        }
        let ptr = ptrs[idx]!;
        while (ptr + 1 < s.pts.length && s.pts[ptr + 1]!.date <= date) {
          ptr += 1;
        }
        ptrs[idx] = ptr;
        const inSpan = ptr >= 0 && date <= s.pts[s.pts.length - 1]!.date;
        rawMatrix[idx]!.push(inSpan ? s.pts[ptr]!.value : null);
      });
    }

    return { dates, rawSeriesList, rawMatrix };
  }, [seriesEntries, pointsBySeries, seriesById]);

  const totalDates = aligned.dates.length;
  const zoomStart = activeState?.zoom ? Math.max(0, Math.min(activeState.zoom.start, Math.max(0, totalDates - 4))) : 0;
  const zoomEnd = activeState?.zoom ? Math.max(zoomStart + 3, Math.min(activeState.zoom.end, totalDates - 1)) : Math.max(0, totalDates - 1);
  const isZoomed = totalDates > 6 && (zoomStart > 0 || zoomEnd < totalDates - 1);

  const updateZoom = (next: ZoomSlice | null) => {
    setLocalViewState({
      key: stateKey,
      scale: scaleMode,
      hiddenIds: activeState?.hiddenIds ?? [],
      zoom: next,
    });
  };

  const handleZoomIn = () => {
    if (totalDates <= 6) return;
    const curLen = zoomEnd - zoomStart + 1;
    const targetLen = Math.max(6, Math.round(curLen * 0.65));
    const nextStart = Math.max(0, zoomEnd - targetLen + 1);
    updateZoom({ start: nextStart, end: zoomEnd });
  };

  const handleZoomOut = () => {
    if (!isZoomed) return;
    const curLen = zoomEnd - zoomStart + 1;
    const nextStart = Math.max(0, zoomStart - Math.round(curLen * 0.45));
    const nextEnd = Math.min(totalDates - 1, zoomEnd + Math.round(curLen * 0.15));
    if (nextStart === 0 && nextEnd === totalDates - 1) updateZoom(null);
    else updateZoom({ start: nextStart, end: nextEnd });
  };

  // Compute plot coordinates inside the visible [zoomStart..zoomEnd] slice
  const chartGeom = useMemo(() => {
    if (totalDates === 0) return null;
    const visDates = aligned.dates.slice(zoomStart, zoomEnd + 1);
    const nPts = visDates.length;

    const lines: ResolvedSeriesLine[] = aligned.rawSeriesList.map((s, idx) => {
      const slicedRaw = aligned.rawMatrix[idx]!.slice(zoomStart, zoomEnd + 1);
      const validNums = slicedRaw.filter((v): v is number => v !== null && Number.isFinite(v));
      const firstValid = validNums.find(v => Math.abs(v) > 1e-6) ?? validNums[0] ?? null;
      const mean = validNums.length ? validNums.reduce((a, b) => a + b, 0) / validNums.length : 0;
      const variance = validNums.length ? validNums.reduce((a, b) => a + (b - mean) ** 2, 0) / validNums.length : 0;
      const std = Math.sqrt(variance);

      const plotValues = slicedRaw.map(v => {
        if (v === null) return null;
        if (scaleMode === "raw") return v;
        if (scaleMode === "pct") {
          if (firstValid === null || Math.abs(firstValid) < 1e-6) return 0;
          return ((v - firstValid) / Math.abs(firstValid)) * 100;
        }
        return std > 1e-9 ? (v - mean) / std : 0;
      });

      let lastValidIdx = -1;
      for (let i = slicedRaw.length - 1; i >= 0; i -= 1) {
        if (slicedRaw[i] !== null) {
          lastValidIdx = i;
          break;
        }
      }

      return {
        entry: s.entry,
        row: s.row,
        color: s.color,
        axis: scaleMode === "raw" ? (s.entry.axis ?? "right") : "right",
        rawValues: slicedRaw,
        plotValues,
        latestRaw: lastValidIdx >= 0 ? slicedRaw[lastValidIdx]! : (s.row?.latestValue ?? null),
        lastValidIdx,
      };
    });

    const visibleLines = lines.filter(l => !hiddenIds.has(l.entry.seriesId));
    const hasLeftAxis = scaleMode === "raw" && visibleLines.some(l => l.axis === "left") && visibleLines.some(l => l.axis === "right");
    const padLeft = hasLeftAxis ? PAD_LEFT_AXIS : PAD_LEFT_BASE;
    const plotW = SVG_W - padLeft - PAD_RIGHT;
    const svgH = chartHeight;
    const plotH = svgH - PAD_TOP - PAD_BOTTOM;

    const computeDomain = (axisSide: "left" | "right") => {
      const targetLines = hasLeftAxis ? visibleLines.filter(l => l.axis === axisSide) : visibleLines;
      const vals = targetLines.flatMap(l => l.plotValues.filter((v): v is number => v !== null && Number.isFinite(v)));
      if (!vals.length) return { min: 0, max: 1, showZero: false };
      let dMin = Math.min(...vals);
      let dMax = Math.max(...vals);
      const hasBars = targetLines.some(l => l.entry.kind === "bar");
      const crossesZero = (dMin < 0 && dMax > 0) || hasBars || scaleMode === "pct" || scaleMode === "zscore";
      if (hasBars) {
        dMin = Math.min(dMin, 0);
        dMax = Math.max(dMax, 0);
      }
      const span = Math.max(dMax - dMin, Math.abs(dMax) * 0.02, 1e-4);
      const yMin = dMin - span * 0.08;
      const yMax = dMax + span * 0.08;
      return { min: yMin, max: yMax, showZero: crossesZero && yMin <= 0 && yMax >= 0 };
    };

    const rightDomain = computeDomain("right");
    const leftDomain = hasLeftAxis ? computeDomain("left") : rightDomain;

    const xOf = (idx: number) => (nPts <= 1 ? padLeft + plotW / 2 : padLeft + (idx / (nPts - 1)) * plotW);
    const yOf = (val: number, axisSide: "left" | "right") => {
      const dom = axisSide === "left" && hasLeftAxis ? leftDomain : rightDomain;
      return PAD_TOP + (1 - (val - dom.min) / Math.max(dom.max - dom.min, 1e-9)) * plotH;
    };

    const rightUnit = visibleLines.find(l => l.axis === "right")?.row?.unit ?? visibleLines[0]?.row?.unit ?? "";
    const leftUnit = visibleLines.find(l => l.axis === "left")?.row?.unit ?? "";

    const gridFractions = [0, 0.25, 0.5, 0.75, 1];
    const yTicks = gridFractions.map(f => ({
      y: PAD_TOP + f * plotH,
      rightVal: rightDomain.max - f * (rightDomain.max - rightDomain.min),
      leftVal: leftDomain.max - f * (leftDomain.max - leftDomain.min),
    }));

    const xTickIndices = nPts <= 1
      ? [0]
      : [...new Set([0, Math.floor((nPts - 1) * 0.25), Math.floor((nPts - 1) * 0.5), Math.floor((nPts - 1) * 0.75), nPts - 1])];

    return {
      visDates,
      nPts,
      lines,
      visibleLines,
      hasLeftAxis,
      padLeft,
      plotW,
      svgH,
      plotH,
      rightDomain,
      leftDomain,
      rightUnit,
      leftUnit,
      yTicks,
      xTickIndices,
      xOf,
      yOf,
    };
  }, [totalDates, aligned, zoomStart, zoomEnd, scaleMode, hiddenIds, chartHeight]);

  const activeHoverIdx =
    chartGeom && hoverIdx !== null && hoverIdx >= 0 && hoverIdx < chartGeom.nPts
      ? hoverIdx
      : null;

  // Build collision-free right-axis tags for visible right/single-axis lines
  const rightAxisTags = useMemo(() => {
    if (!chartGeom) return [];
    const idxToRead = activeHoverIdx;
    const rawTags = chartGeom.visibleLines
      .filter(l => !chartGeom.hasLeftAxis || l.axis === "right")
      .map(line => {
        const readIdx = idxToRead !== null ? idxToRead : line.lastValidIdx;
        const plotVal = readIdx >= 0 ? line.plotValues[readIdx] : null;
        if (plotVal == null || !Number.isFinite(plotVal)) return null;
        const rawY = chartGeom.yOf(plotVal, line.axis);
        const labelText = fmtAxisTick(plotVal, scaleMode, line.row?.unit ?? "");
        return { seriesId: line.entry.seriesId, color: line.color, y: rawY, labelText };
      })
      .filter((t): t is NonNullable<typeof t> => t !== null)
      .sort((a, b) => a.y - b.y);

    // Separate vertically by >= 14px so stacked tenors stay legible
    const minGap = 14;
    const maxY = chartGeom.svgH - PAD_BOTTOM - 7;
    const adjusted: typeof rawTags = [];
    for (const tag of rawTags) {
      const prev = adjusted[adjusted.length - 1];
      const clampedY = Math.max(PAD_TOP + 7, Math.min(maxY, prev ? Math.max(tag.y, prev.y + minGap) : tag.y));
      adjusted.push({ ...tag, y: clampedY });
    }
    return adjusted;
  }, [chartGeom, activeHoverIdx, scaleMode]);

  const groupRows = useMemo(
    () => seriesEntries.map(e => ({ entry: e, row: seriesById.get(e.seriesId) ?? null })),
    [seriesEntries, seriesById],
  );

  const healthMeta = useMemo(() => {
    let okCount = 0;
    let errCount = 0;
    let disabledCount = 0;
    let latestDate: string | null = null;
    for (const { row } of groupRows) {
      if (!row) continue;
      if (!row.enabled) disabledCount += 1;
      if (row.lastError || row.status === "error") errCount += 1;
      else if (row.status === "ok") okCount += 1;
      if (row.latestDate && (!latestDate || row.latestDate > latestDate)) latestDate = row.latestDate;
    }
    return { okCount, errCount, disabledCount, latestDate };
  }, [groupRows]);

  const barWidth = chartGeom ? Math.max(2, Math.min(9, chartGeom.plotW / Math.max(chartGeom.nPts, 1) - 1)) : 4;
  const hoverX = chartGeom && activeHoverIdx !== null ? chartGeom.xOf(activeHoverIdx) : null;
  const hoverDate = chartGeom && activeHoverIdx !== null ? chartGeom.visDates[activeHoverIdx] : null;

  return (
    <article className="bbg-panel flex flex-col gap-2.5 p-3.5" data-chart-group={groupId}>
      {/* Header Row */}
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0 space-y-0.5">
          <div className="flex flex-wrap items-center gap-2">
            <h4 className="text-[14px] font-semibold text-[var(--bbg-ink)]">{title}</h4>
            <span className="bbg-mono text-[11px] text-[var(--bbg-muted)]">
              {seriesEntries.length} 线
              {healthMeta.errCount > 0 && (
                <span className="ml-1.5 text-[var(--bbg-down)]">· ERR {healthMeta.errCount}</span>
              )}
              {healthMeta.disabledCount > 0 && (
                <span className="ml-1.5 text-[var(--bbg-muted)]">· 停用 {healthMeta.disabledCount}</span>
              )}
            </span>
          </div>
          {subtitle && <p className="text-[11px] text-[var(--bbg-muted)]">{subtitle}</p>}
        </div>

        <div className="flex flex-wrap items-center gap-1">
          {headerExtra}
          {onPinToStage && (
            <button
              type="button"
              className="bbg-btn"
              data-active={isPinned}
              onClick={onPinToStage}
            >
              {isPinned ? "已在主图" : "置顶主图"}
            </button>
          )}
          <div className="flex items-center gap-0.5 rounded-[3px] border border-[var(--bbg-border)] bg-[var(--bbg-well)] p-0.5">
            {([
              ["raw", "原始值"],
              ["pct", "涨跌幅 %"],
              ["zscore", "Z-SCORE"],
            ] as const).map(([id, label]) => (
              <button
                key={id}
                type="button"
                className="bbg-btn bbg-mono border-0"
                data-active={scaleMode === id}
                onClick={() => setScaleMode(id)}
              >
                {label}
              </button>
            ))}
          </div>
          {totalDates > 8 && (
            <div className="flex items-center gap-0.5">
              <button type="button" className="bbg-btn bbg-mono" aria-label={`放大 ${title}`} onClick={handleZoomIn}>
                +
              </button>
              <button type="button" className="bbg-btn bbg-mono" aria-label={`缩小 ${title}`} disabled={!isZoomed} onClick={handleZoomOut}>
                -
              </button>
              {isZoomed && (
                <button type="button" className="bbg-btn" onClick={() => updateZoom(null)}>
                  重置
                </button>
              )}
            </div>
          )}
        </div>
      </div>

      {/* Interactive TradingView Multi-Line Legend */}
      <div className="flex flex-wrap items-center gap-1.5">
        {(chartGeom?.lines ?? seriesEntries.map((entry, idx) => ({
          entry,
          row: seriesById.get(entry.seriesId) ?? null,
          color: TV_LINE_COLORS[idx % TV_LINE_COLORS.length]!,
          plotValues: [],
          rawValues: [],
          latestRaw: seriesById.get(entry.seriesId)?.latestValue ?? null,
          lastValidIdx: -1,
          axis: "right" as const,
        }))).map(line => {
          const isHidden = hiddenIds.has(line.entry.seriesId);
          const readIdx = activeHoverIdx !== null ? activeHoverIdx : line.lastValidIdx;
          const valRaw = readIdx >= 0 ? line.rawValues[readIdx] : line.latestRaw;
          const valPlot = readIdx >= 0 ? line.plotValues[readIdx] : null;
          const displayVal = scaleMode === "raw"
            ? fmtMacroMetric(valRaw, line.row?.unit ?? "")
            : fmtScaleValue(valPlot, scaleMode, line.row?.unit ?? "");
          return (
            <button
              key={line.entry.seriesId}
              type="button"
              data-hidden={isHidden}
              onClick={() => toggleLineHidden(line.entry.seriesId)}
              onMouseEnter={() => setHoverLegendId(line.entry.seriesId)}
              onMouseLeave={() => setHoverLegendId(null)}
              className="tv-legend-chip bbg-mono"
            >
              <span className="inline-block size-2 shrink-0 rounded-[1px]" style={{ backgroundColor: line.color }} />
              <span className="font-medium text-[var(--bbg-ink)]">{line.entry.shortLabel}</span>
              <span className="font-semibold text-[var(--bbg-amber)]">
                {scaleMode === "raw" ? fmtMacroMetric(valRaw, line.row?.unit ?? "") : displayVal}
              </span>
            </button>
          );
        })}
        {hiddenIds.size > 0 && (
          <button type="button" className="bbg-btn" onClick={showAllLines}>
            全显
          </button>
        )}
      </div>

      {/* TradingView SVG Canvas */}
      <div className="bbg-well relative min-w-0 p-1.5">
        {!chartGeom || chartGeom.nPts === 0 ? (
          <div className="flex items-center justify-center text-xs text-[var(--bbg-muted)]" style={{ height: chartHeight }}>
            暂无历史数据点位（同步上游数据源后自动绘制）
          </div>
        ) : (
          <svg
            ref={svgRef}
            viewBox={`0 0 ${SVG_W} ${chartGeom.svgH}`}
            style={{ height: chartHeight }}
            className="w-full select-none touch-pan-y cursor-crosshair"
            role="img"
            aria-label={`${title} 叠加走势图，共 ${chartGeom.nPts} 个观察点`}
            onDoubleClick={() => updateZoom(null)}
            onPointerDown={e => {
              if (!isZoomed) return;
              dragStateRef.current = { startX: e.clientX, initialSlice: { start: zoomStart, end: zoomEnd } };
            }}
            onPointerMove={e => {
              const svgEl = svgRef.current;
              if (!svgEl) return;
              const rect = svgEl.getBoundingClientRect();
              if (rect.width <= 0) return;

              if (dragStateRef.current && isZoomed) {
                const dxPx = e.clientX - dragStateRef.current.startX;
                const span = dragStateRef.current.initialSlice.end - dragStateRef.current.initialSlice.start + 1;
                const plotPx = (chartGeom.plotW / SVG_W) * rect.width;
                const shiftPts = Math.round((-dxPx / Math.max(plotPx, 1)) * span);
                if (shiftPts !== 0) {
                  const clampedStart = Math.max(0, Math.min(totalDates - span, dragStateRef.current.initialSlice.start + shiftPts));
                  updateZoom({ start: clampedStart, end: clampedStart + span - 1 });
                }
                return;
              }

              const relSvgX = ((e.clientX - rect.left) / rect.width) * SVG_W;
              const norm = Math.max(0, Math.min(1, (relSvgX - chartGeom.padLeft) / Math.max(chartGeom.plotW, 1)));
              const nextIdx = Math.round(norm * (chartGeom.nPts - 1));
              setHoverIdx(nextIdx);
            }}
            onPointerUp={() => {
              dragStateRef.current = null;
            }}
            onPointerLeave={() => {
              dragStateRef.current = null;
              setHoverIdx(null);
            }}
          >
            <defs>
              <clipPath id={clipId}>
                <rect x={chartGeom.padLeft} y={PAD_TOP - 2} width={chartGeom.plotW} height={chartGeom.plotH + 4} />
              </clipPath>
            </defs>

            {/* Horizontal Gridlines & Axis Ticks */}
            {chartGeom.yTicks.map((tick, idx) => (
              <g key={idx}>
                <line
                  x1={chartGeom.padLeft}
                  y1={tick.y}
                  x2={SVG_W - PAD_RIGHT}
                  y2={tick.y}
                  stroke="var(--bbg-grid)"
                  strokeWidth="0.8"
                />
                <text
                  x={SVG_W - PAD_RIGHT + 5}
                  y={tick.y + 3.5}
                  fontSize="10"
                  fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                  fill="var(--bbg-muted)"
                >
                  {fmtAxisTick(tick.rightVal, scaleMode, chartGeom.rightUnit)}
                </text>
                {chartGeom.hasLeftAxis && (
                  <text
                    x={chartGeom.padLeft - 5}
                    y={tick.y + 3.5}
                    textAnchor="end"
                    fontSize="10"
                    fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                    fill="var(--bbg-muted)"
                  >
                    {fmtAxisTick(tick.leftVal, scaleMode, chartGeom.leftUnit)}
                  </text>
                )}
              </g>
            ))}

            {/* Neutral Zero Reference Line */}
            {chartGeom.rightDomain.showZero && (
              <line
                x1={chartGeom.padLeft}
                y1={chartGeom.yOf(0, "right")}
                x2={SVG_W - PAD_RIGHT}
                y2={chartGeom.yOf(0, "right")}
                stroke="var(--bbg-border-strong)"
                strokeWidth="1"
                strokeDasharray="3 3"
              />
            )}

            {/* Vertical Date Axis Labels */}
            {chartGeom.xTickIndices.map(idx => {
              const x = chartGeom.xOf(idx);
              const dateStr = chartGeom.visDates[idx] ?? "";
              return (
                <text
                  key={idx}
                  x={x}
                  y={chartGeom.svgH - 6}
                  textAnchor={idx === 0 ? "start" : idx === chartGeom.nPts - 1 ? "end" : "middle"}
                  fontSize="10"
                  fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                  fill="var(--bbg-muted)"
                >
                  {dateStr}
                </text>
              );
            })}

            {/* Plotted Series Lines & Bars */}
            <g clipPath={`url(#${clipId})`}>
              {chartGeom.visibleLines.map(line => {
                const dimmed = hoverLegendId !== null && hoverLegendId !== line.entry.seriesId;
                const opacity = dimmed ? 0.22 : 1;

                if (line.entry.kind === "bar") {
                  const zeroY = chartGeom.yOf(0, line.axis);
                  return (
                    <g key={line.entry.seriesId} opacity={opacity}>
                      {line.plotValues.map((val, idx) => {
                        if (val === null) return null;
                        const y = chartGeom.yOf(val, line.axis);
                        const top = Math.min(y, zeroY);
                        const h = Math.max(1.2, Math.abs(y - zeroY));
                        return (
                          <rect
                            key={idx}
                            x={chartGeom.xOf(idx) - barWidth / 2}
                            y={top}
                            width={barWidth}
                            height={h}
                            rx="0.6"
                            fill={val >= 0 ? "var(--bbg-up)" : "var(--bbg-down)"}
                            fillOpacity={activeHoverIdx === idx ? 0.95 : 0.65}
                          />
                        );
                      })}
                    </g>
                  );
                }

                // Split continuous segments across null boundaries
                const segments: string[] = [];
                let activeCmds: string[] = [];
                line.plotValues.forEach((val, idx) => {
                  if (val === null) {
                    if (activeCmds.length) {
                      segments.push(activeCmds.join(" "));
                      activeCmds = [];
                    }
                    return;
                  }
                  const cmd = `${activeCmds.length === 0 ? "M" : "L"}${chartGeom.xOf(idx).toFixed(1)},${chartGeom.yOf(val, line.axis).toFixed(1)}`;
                  activeCmds.push(cmd);
                });
                if (activeCmds.length) segments.push(activeCmds.join(" "));

                return (
                  <g key={line.entry.seriesId} opacity={opacity}>
                    {segments.map((d, sIdx) => (
                      <path
                        key={sIdx}
                        d={d}
                        fill="none"
                        stroke={line.color}
                        strokeWidth={hoverLegendId === line.entry.seriesId ? "2.4" : "1.75"}
                        strokeLinecap="round"
                        strokeLinejoin="round"
                      />
                    ))}
                    {chartGeom.nPts === 1 && line.plotValues[0] !== null && (
                      <circle cx={chartGeom.xOf(0)} cy={chartGeom.yOf(line.plotValues[0]!, line.axis)} r="3.5" fill={line.color} />
                    )}
                  </g>
                );
              })}

              {/* Crosshair Lines & Active Dots */}
              {hoverX !== null && activeHoverIdx !== null && (
                <g>
                  <line
                    x1={hoverX}
                    y1={PAD_TOP}
                    x2={hoverX}
                    y2={chartGeom.svgH - PAD_BOTTOM}
                    stroke="var(--bbg-amber)"
                    strokeOpacity="0.65"
                    strokeWidth="1"
                    strokeDasharray="3 3"
                  />
                  {chartGeom.visibleLines.map(line => {
                    const val = line.plotValues[activeHoverIdx];
                    if (val === null || !Number.isFinite(val)) return null;
                    return (
                      <circle
                        key={line.entry.seriesId}
                        cx={hoverX}
                        cy={chartGeom.yOf(val, line.axis)}
                        r="3.2"
                        fill={line.color}
                        stroke="var(--bbg-panel)"
                        strokeWidth="1.2"
                      />
                    );
                  })}
                </g>
              )}
            </g>

            {/* Right-Axis Colored Latest/Hover Price Tags */}
            {rightAxisTags.map(tag => (
              <g key={tag.seriesId}>
                <rect
                  x={SVG_W - PAD_RIGHT + 2}
                  y={tag.y - 6.5}
                  width={PAD_RIGHT - 4}
                  height={13}
                  rx="2"
                  fill={tag.color}
                />
                <text
                  x={SVG_W - PAD_RIGHT + 6}
                  y={tag.y + 3.2}
                  fontSize="9.5"
                  fontWeight="700"
                  fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                  fill="var(--bbg-tag-ink)"
                >
                  {tag.labelText}
                </text>
              </g>
            ))}

            {/* Floating Crosshair X-Axis Date Pill */}
            {hoverX !== null && hoverDate && (
              <g>
                <rect
                  x={Math.max(chartGeom.padLeft, Math.min(SVG_W - PAD_RIGHT - 68, hoverX - 34))}
                  y={chartGeom.svgH - PAD_BOTTOM + 2}
                  width="68"
                  height="16"
                  rx="2"
                  fill="var(--bbg-amber)"
                />
                <text
                  x={Math.max(chartGeom.padLeft + 34, Math.min(SVG_W - PAD_RIGHT - 34, hoverX))}
                  y={chartGeom.svgH - PAD_BOTTOM + 13}
                  textAnchor="middle"
                  fontSize="9.5"
                  fontWeight="700"
                  fontFamily="ui-monospace, SF Mono, Menlo, monospace"
                  fill="#0b0e14"
                >
                  {hoverDate}
                </text>
              </g>
            )}
          </svg>
        )}
      </div>

      {/* Collapsible Series Controls & Audit Drawer */}
      <details className="bbg-well px-2.5 py-1.5 text-xs">
        <summary className="bbg-mono flex cursor-pointer items-center justify-between gap-2 select-none text-[11px] text-[var(--bbg-muted)]">
          <span>
            序列明细与开关 ({groupRows.length} 项) · 正常 {healthMeta.okCount}/{groupRows.length}
            {healthMeta.latestDate ? ` · 最新 ${healthMeta.latestDate}` : ""}
          </span>
          <span className="text-[10px] text-[var(--bbg-amber)]">展开启停 / GP 详情</span>
        </summary>
        <div className="mt-2 overflow-x-auto">
          <table className="bbg-mono w-full text-left text-[11px]">
            <thead>
              <tr className="border-b border-[var(--bbg-border)] text-[var(--bbg-muted)]">
                <th className="py-1 pr-2 font-medium">启用</th>
                <th className="py-1 pr-2 font-medium">代码 / 指标</th>
                <th className="py-1 pr-2 font-medium text-right">最新值</th>
                <th className="py-1 pr-2 font-medium text-right">单期 Δ</th>
                <th className="py-1 pr-2 font-medium text-right">3Y Z / 分位</th>
                <th className="py-1 pr-2 font-medium">日期 · 状态</th>
                <th className="py-1 font-medium text-right">操作</th>
              </tr>
            </thead>
            <tbody>
              {groupRows.map(({ entry, row }, idx) => {
                const color = TV_LINE_COLORS[idx % TV_LINE_COLORS.length]!;
                const inComp = compSeriesIds?.includes(entry.seriesId) ?? false;
                const effectiveRange = effectiveRangeBySeries?.[entry.seriesId];
                const autoWidened = effectiveRange === "3y" && chartRange !== "3y";
                return (
                  <tr key={entry.seriesId} className="border-b border-[var(--bbg-border)]/50 last:border-b-0">
                    <td className="py-1.5 pr-2">
                      {row && onToggleSeries ? (
                        <Switch
                          checked={row.enabled}
                          disabled={togglingSeriesId === row.seriesId}
                          aria-label={`启用 ${row.titleZh}`}
                          onCheckedChange={v => onToggleSeries(row.seriesId, v)}
                        />
                      ) : "—"}
                    </td>
                    <td className="py-1.5 pr-2">
                      <div className="flex items-center gap-1.5">
                        <span className="inline-block size-2 shrink-0 rounded-[1px]" style={{ backgroundColor: color }} />
                        <span className="font-semibold text-[var(--bbg-amber)]">{row?.sourceSeriesCode ?? entry.seriesId}</span>
                        <span className="font-sans text-[var(--bbg-ink)]">{row?.titleZh ?? entry.shortLabel}</span>
                        {row && (
                          <span className="rounded-[2px] border border-[var(--bbg-border)] px-1 text-[9px] text-[var(--bbg-muted)]">
                            {frequencyShortCode(row.frequency)}
                          </span>
                        )}
                        {autoWidened && (
                          <span className="rounded-[2px] border border-[var(--bbg-border)] px-1 text-[9px] text-[var(--bbg-cyan)]">
                            3Y
                          </span>
                        )}
                      </div>
                      {row?.lastError && (
                        <div className="mt-0.5 text-[10px] text-[var(--bbg-down)]">ERR: {row.lastError}</div>
                      )}
                    </td>
                    <td className="py-1.5 pr-2 text-right font-semibold text-[var(--bbg-ink)]">
                      {row ? fmtMacroMetric(row.latestValue, row.unit) : "—"}
                    </td>
                    <td className={`py-1.5 pr-2 text-right ${deltaDirectionClass(row?.deltaAbs)}`}>
                      {row ? fmtMacroSignedDelta(row.deltaAbs, row.unit) : "—"}
                    </td>
                    <td className="py-1.5 pr-2 text-right text-[var(--bbg-muted)]">
                      {row?.zScore3y != null ? `${row.zScore3y.toFixed(2)}σ` : "—"} · {row?.pctRank3y != null ? `${Math.round(row.pctRank3y)}%` : "—"}
                    </td>
                    <td className="py-1.5 pr-2 text-[var(--bbg-muted)]">
                      <span>{row?.latestDate ?? "PENDING"}</span> ·{" "}
                      <span className={row?.lastError || row?.status === "error" ? "text-[var(--bbg-down)]" : row?.status === "ok" ? "text-[var(--bbg-up)]" : ""}>
                        {row ? (row.lastError ? "ERR" : row.status.toUpperCase()) : "—"}
                      </span>
                    </td>
                    <td className="py-1.5 text-right">
                      <div className="inline-flex items-center gap-1">
                        {onToggleCompSeries && (
                          <button
                            type="button"
                            className="bbg-btn"
                            data-active={inComp}
                            onClick={() => onToggleCompSeries(entry.seriesId)}
                          >
                            {inComp ? "已叠加" : "+ 叠加"}
                          </button>
                        )}
                        <button
                          type="button"
                          className="bbg-btn"
                          onClick={() => onInspectSeries(entry.seriesId, row?.titleZh ?? entry.shortLabel)}
                        >
                          GP
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </details>
    </article>
  );
}
