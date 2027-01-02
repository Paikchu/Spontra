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

type MacroChartGroupSpec = {
  id: string;
  category: MacroChartCategoryId;
  title: string;
  subtitle: string;
  defaultScale: TvChartScaleMode;
  series: MacroChartSeriesEntry[];
};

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
    subtitle: "净流动性 · 银行准备金 · TGA · ON RRP · TGA+RRP 合计 (USD Bn)",
    defaultScale: "raw",
    series: [
      { seriesId: "macro_liq_net_liquidity", shortLabel: "净流动性" },
      { seriesId: "macro_liq_bank_reserves", shortLabel: "银行准备金" },
      { seriesId: "macro_liq_tga_balance", shortLabel: "财政部 TGA" },
      { seriesId: "macro_liq_on_rrp", shortLabel: "隔夜逆回购 RRP" },
      { seriesId: "macro_liq_tga_rrp_drain", shortLabel: "TGA+RRP 合计" },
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
    title: "美元稳定币总市值与 7D 净铸造",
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
      { seriesId: "macro_us_ccc_oas", shortLabel: "CCC 及以下 OAS (右)", axis: "right" },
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
    title: "股市波动率、偏度 (SKEW) 与市场广度",
    subtitle: "VIX · SKEW · SPX 20D RV · 期限比 · RSP/SPY · 200D 均线偏离（默认涨跌幅 %）",
    defaultScale: "pct",
    series: [
      { seriesId: "macro_us_vix_proxy", shortLabel: "VIX 波动率指数" },
      { seriesId: "macro_pos_cboe_skew", shortLabel: "CBOE SKEW 偏度" },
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
    subtitle: "DXY 美元指数 · USD/JPY 美元兑日元 · EUR/USD 欧元兑美元（默认涨跌幅 % 同屏对比）",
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
