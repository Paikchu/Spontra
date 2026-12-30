import SwiftUI

struct TechnicalStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    let ticker: String

    private var symbol: String { ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() }

    var body: some View {
        let status = store.marketDailyStatusByTicker[symbol]
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: DesignTokens.Layout.cardSpacing) {
                if let market = store.marketDailyByTicker[symbol], let analysis = TechnicalAnalysis(market) {
                    if status == .failed {
                        AdaptiveRow(spacing: 8, horizontalAlignment: .center) {
                            Label("刷新失败，当前为缓存行情", systemImage: "clock.arrow.circlepath")
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.financialShift)
                            Spacer(minLength: 0)
                            Button("重试") { Task { await store.loadMarketDaily(ticker: symbol, force: true) } }
                                .font(DesignTokens.Typography.ctaLabel)
                                .foregroundStyle(DesignTokens.Colors.techCyan)
                                .frame(minWidth: 44, minHeight: 44)
                                .accessibilityIdentifier("technical.retry")
                        }
                    }
                    TechnicalPriceChart(analysis: analysis, currency: market.currency ?? "USD")
                    TechnicalIndicators(
                        symbol: symbol,
                        analysis: analysis,
                        currency: market.currency ?? "USD",
                        rules: priceRules(currency: market.currency)
                    ) {
                        store.askAgent(
                            prompt: TechnicalFormat.question(for: symbol, analysis: analysis, currency: market.currency ?? "USD"),
                            attachments: [.init(kind: "ticker", ticker: symbol, label: symbol)]
                        )
                    }
                } else if status == .failed || status == .ready {
                    ContentUnavailableView {
                        Label("暂无可用收盘数据", systemImage: "chart.xyaxis.line")
                    } description: {
                        Text("\(symbol) 当前缺少已收盘的日线。")
                    } actions: {
                        Button("重新加载") { Task { await store.loadMarketDaily(ticker: symbol, force: true) } }
                            .buttonStyle(.bordered)
                    }
                    .padding(.top, 72)
                } else {
                    StageLoadingRow("加载 \(symbol) 日线…", axis: .vertical, verticalPadding: 110)
                        .frame(maxWidth: .infinity)
                }
            }
            .foregroundStyle(DesignTokens.Colors.textPrimary)
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .background(DesignTokens.Colors.canvas)
        .refreshable { await store.loadMarketDaily(ticker: symbol, force: true) }
        .task(id: symbol) { await store.loadMarketDaily(ticker: symbol) }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active, store.companySubView == .technical {
                Task { await store.loadMarketDaily(ticker: symbol) }
            }
        }
    }

    private func priceRules(currency: String?) -> [UserRiskGuardrailDTO] {
        guard store.account.isSignedIn, currency == "USD" else { return [] }
        return store.agentGuardrails.filter {
            $0.enabled && $0.ticker?.uppercased() == symbol && $0.unit == "price"
                && ($0.kind == "price_above" || $0.kind == "price_below") && $0.threshold > 0
        }.sorted { $0.threshold < $1.threshold }
    }
}

enum TechnicalFormat {
    static func question(for ticker: String, analysis: TechnicalAnalysis, currency: String) -> String {
        let point = analysis.latest
        var readings = ["\(ticker) 在 \(point.id) 的收盘价为 \(price(analysis.close, currency: currency))"]
        for days in analysis.periods {
            if let average = point.averages[days] {
                readings.append("\(days) 日均线 \(price(average, currency: currency))")
            }
        }
        if let rsi = point.displayedRSI { readings.append(String(format: "14 日 RSI %.1f", rsi)) }
        if let mfi = point.displayedMFI { readings.append(String(format: "14 日 MFI %.1f", mfi)) }
        return readings.joined(separator: "，") + "。请结合基本面和关键支撑阻力位，帮我评估技术面节奏与风险收益比。"
    }

    static func price(_ price: Double, currency: String) -> String {
        // Round decimal half-cents consistently even after summing hundreds of binary prices.
        let scale = price < 1 ? 10_000.0 : 100.0
        let rounded = ((price * scale) + 1e-8).rounded() / scale
        return FinanceFormat.currencySymbol(for: currency) + String(format: price < 1 ? "%.4f" : "%.2f", rounded)
    }

    static func difference(_ price: Double, from base: Double) -> String {
        guard base > 0 else { return "—" }
        return FinanceFormat.signedPct((price / base - 1) * 100, digits: 2)
    }

    static func direction(_ value: Double) -> Color {
        if value > 0 { return DesignTokens.Colors.financialUp }
        if value < 0 { return DesignTokens.Colors.financialDown }
        return DesignTokens.Colors.textSecondary
    }
}

private struct TechnicalIndicators: View {
    private typealias C = DesignTokens.Colors
    let symbol: String
    let analysis: TechnicalAnalysis
    let currency: String
    let rules: [UserRiskGuardrailDTO]
    let onAskAgent: () -> Void
    @State private var showMethod = false

    private func money(_ value: Double) -> String {
        TechnicalFormat.price(value, currency: currency)
    }

    var body: some View {
        momentum
        ranges
        levels
        TechnicalVolumeProfile(analysis: analysis, currency: currency)

        Button(action: onAskAgent) {
            HStack(spacing: 8) {
                Image(systemName: "sparkles")
                    .font(DesignTokens.Typography.metaEmphasis)
                Text("让 Spontra 结合基本面解读 \(symbol) 技术面")
                    .font(DesignTokens.Typography.ctaLabel)
                Spacer()
                Image(systemName: "arrow.up.right")
                    .font(DesignTokens.Typography.meta)
            }
            .foregroundStyle(DesignTokens.Colors.techBlue)
            .padding(.horizontal, 14)
            .frame(minHeight: 48)
            .cardSurface(stroke: DesignTokens.Colors.techBlue.opacity(0.28), radius: DesignTokens.Layout.subCardRadius)
        }
        .buttonStyle(LiquidGlassPressStyle())

        DisclosureGroup("数据来源与计算方法", isExpanded: $showMethod) {
            VStack(alignment: .leading, spacing: 9) {
                Text("Yahoo Finance · \(currency) · 按交易所日期。技术指标仅使用已收盘日线，切换图表周期不会改变下方指标。")
                Text("均线取最近相应交易日的收盘均值。RSI 取最近 14 次收盘变动的平均涨跌幅度，全部持平记为 50。低于 30 为超卖，高于 70 为超买。")
                Text("均线偏离和区间涨跌以参考价为分母。关键价位和成交区间的距离以最近收盘价为分母。")
                Text("S2 取成交量前六个区间中位于收盘价下方的最近中枢。R1 取 20 日高点和 50 日均线的较高者。R2 依次参考高于 R1 的 200 日线、60 日高点、样本高点。缺少合适价位时留空。")
                Text("成交分布将样本高低点之间等分为 12 档，按每天的收盘价归入全天成交量。它只能估算成交集中位置，无法还原盘中每笔成交或实际持仓成本。")
            }
            .font(DesignTokens.Typography.bodyCompact)
            .lineSpacing(3)
            .padding(.top, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .font(DesignTokens.Typography.rowTitle)
        .foregroundStyle(C.textSecondary)
        .tint(C.textTertiary)
        .padding(.vertical, 10)
    }

    private var momentum: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("均线与动能").font(DesignTokens.Typography.sectionTitle)
            if let alignment = analysis.alignment {
                Label(alignment, systemImage: "waveform.path")
                    .font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
            }
            Divider()
            if let rsi = analysis.latest.displayedRSI {
                MomentumIndicator(name: "RSI", value: rsi, label: TechnicalAnalysis.strengthLabel(rsi), lower: 30, upper: 70)
            } else {
                Text("RSI 需要 15 个交易日的收盘价。").font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
            }
            Divider()
            if let mfi = analysis.latest.displayedMFI {
                MomentumIndicator(name: "MFI", value: mfi, label: TechnicalAnalysis.moneyFlowLabel(mfi), lower: 20, upper: 80)
            } else {
                AdaptiveRow(spacing: 8, verticalSpacing: 2) {
                    Text("MFI · 14 日").font(DesignTokens.Typography.rowTitle)
                    Spacer(minLength: 0)
                    Text("—").font(DesignTokens.Typography.metricValue).foregroundStyle(C.textSecondary)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("14 日 MFI 暂无数据")
            }
        }
        .padding(16)
        .cardSurface(lineWidth: 0.5)
    }

    private var ranges: some View {
        VStack(alignment: .leading, spacing: 15) {
            Text("价格区间").font(DesignTokens.Typography.sectionTitle)
            rangeRow(analysis.fullYear ? "52 周" : "全部样本", bounds: analysis.window)
            if let sixty = analysis.sixty {
                Divider()
                rangeRow("60 日", bounds: sixty)
            }
            if let twenty = analysis.twenty {
                Divider()
                rangeRow("20 日", bounds: twenty)
            }
            if analysis.sixty == nil {
                Text("不足 \(analysis.twenty == nil ? "20 / 60" : "60") 个交易日，相应区间暂不显示。")
                    .font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
            }
        }.padding(16).cardSurface(lineWidth: 0.5)
    }

    private func rangeRow(_ label: String, bounds: TechnicalAnalysis.Bounds) -> some View {
        let position = bounds.high > bounds.low ? (analysis.close - bounds.low) / (bounds.high - bounds.low) : 0.5
        return VStack(spacing: 9) {
            AdaptiveRow(spacing: 6) {
                Text(money(bounds.low))
                Spacer(minLength: 0)
                Text(label).font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
                Spacer(minLength: 0)
                Text(money(bounds.high))
            }
            .font(DesignTokens.Typography.rowValue)
            GeometryReader { proxy in
                Capsule().fill(C.elevated)
                    .overlay(alignment: .leading) {
                        Capsule().fill(C.financialUp.opacity(0.45)).frame(width: proxy.size.width * position)
                    }
                    .overlay(alignment: .leading) {
                        Circle().fill(C.financialUp).frame(width: 10, height: 10)
                            .offset(x: (proxy.size.width - 10) * position)
                    }
            }.frame(height: 5).accessibilityHidden(true)
            AdaptiveRow(spacing: 6) {
                Text("距低点 \(TechnicalFormat.difference(analysis.close, from: bounds.low))")
                Spacer(minLength: 0)
                Text("距高点 \(TechnicalFormat.difference(analysis.close, from: bounds.high))")
            }.font(DesignTokens.Typography.metaNumeric).foregroundStyle(C.textSecondary)
        }.accessibilityElement(children: .combine)
    }

    private var levels: some View {
        VStack(alignment: .leading, spacing: 13) {
            HStack(alignment: .firstTextBaseline) {
                Text("支撑与阻力").font(DesignTokens.Typography.sectionTitle)
                Spacer()
                Text("距收盘").font(DesignTokens.Typography.meta).foregroundStyle(C.textSecondary)
            }
            ForEach(analysis.levels) { item in
                if item.id == "R1" { Divider() }
                AdaptiveRow(spacing: 9, horizontalAlignment: .center) {
                    Text(item.id).font(DesignTokens.Typography.compactValue)
                        .foregroundStyle(item.id.hasPrefix("S") ? C.financialUp : C.financialShift)
                        .frame(minWidth: 20, alignment: .leading)
                    Text(item.basis).font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
                    Spacer(minLength: 0)
                    priceDistance(item.price)
                }
                .accessibilityElement(children: .combine)
            }
            if !rules.isEmpty {
                Divider()
                Text("我的价格提醒")
                    .font(DesignTokens.Typography.sectionEyebrow)
                    .foregroundStyle(C.textSecondary)
                ForEach(rules) { rule in
                    AdaptiveRow(spacing: 8) {
                        Text(rule.kind == "price_above" ? "突破目标价" : "跌破警戒价")
                            .font(DesignTokens.Typography.rowTitle)
                        Spacer()
                        priceDistance(rule.threshold)
                    }.accessibilityElement(children: .combine)
                }
            }
        }.padding(16).cardSurface(lineWidth: 0.5)
    }

    private func priceDistance(_ value: Double?) -> some View {
        HStack(spacing: 6) {
            Text(value.map(money) ?? "—").font(DesignTokens.Typography.rowValue)
            Text(value.map { TechnicalFormat.difference($0, from: analysis.close) } ?? "—")
                .font(DesignTokens.Typography.bodyCompactNumeric).foregroundStyle(C.textSecondary)
                .frame(minWidth: 70, alignment: .trailing)
        }.monospacedDigit().fixedSize(horizontal: true, vertical: false)
    }
}

private struct MomentumIndicator: View {
    private typealias C = DesignTokens.Colors
    let name: String
    let value: Double
    let label: String
    let lower: Int
    let upper: Int

    var body: some View {
        let outside = value < Double(lower) || value > Double(upper)
        VStack(spacing: 8) {
            AdaptiveRow(spacing: 8, verticalSpacing: 2) {
                Text("\(name) · 14 日").font(DesignTokens.Typography.rowTitle)
                Spacer(minLength: 0)
                Text(String(format: "%.1f", value)).font(DesignTokens.Typography.metricValue)
                Text(label).font(DesignTokens.Typography.bodyCompactEmphasis)
                    .foregroundStyle(outside ? C.financialShift : C.textSecondary)
            }
            GeometryReader { proxy in
                let width = proxy.size.width
                HStack(spacing: 1) {
                    Capsule().fill(C.financialDown.opacity(0.55)).frame(width: max(0, width * CGFloat(lower) / 100 - 1))
                    Capsule().fill(C.elevated)
                    Capsule().fill(C.financialShift.opacity(0.65)).frame(width: max(0, width * CGFloat(100 - upper) / 100 - 1))
                }
                Circle().fill(C.textPrimary)
                    .frame(width: 11, height: 11)
                    .overlay(Circle().stroke(C.card, lineWidth: 1.5))
                    .offset(x: (width - 11) * value / 100, y: -3)
            }.frame(height: 5)
            AdaptiveRow(spacing: 8, verticalSpacing: 2) {
                Text("超卖 < \(lower)")
                Spacer(minLength: 0)
                Text("超买 > \(upper)")
            }.font(DesignTokens.Typography.microNumeric).foregroundStyle(C.textSecondary)
        }
        .monospacedDigit()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("14 日 \(name) 指标，当前 \(String(format: "%.1f", value))，\(label)。低于 \(lower) 超卖，高于 \(upper) 超买。")
        .accessibilityIdentifier("technical.\(name.lowercased())")
    }
}
