import Charts
import SwiftUI

struct MacroSeriesDetailSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let seriesId: String
    let initialTitle: String

    @State private var range: MacroSeriesRange = .m3
    @State private var selectedDate: Date?
    @State private var lastSnappedID: String?

    var body: some View {
        let key = store.macroSeriesKey(seriesId: seriesId, range: range)
        let detail = store.macroSeriesByKey[key]
        let isLoading = store.loadingMacroSeriesKeys.contains(key)
        let errorMessage = store.macroSeriesErrors[key]

        NavigationStack {
            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 18) {
                    Picker("区间", selection: $range) {
                        ForEach(MacroSeriesRange.allCases) { r in
                            Text(r.labelZh).tag(r)
                        }
                    }
                    .pickerStyle(.segmented)
                    .sensoryFeedback(.selection, trigger: range)

                    if let detail {
                        let parsed = parsePoints(detail.points)
                        let activePoint = nearestPoint(to: selectedDate, in: parsed)

                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(MacroFormat.metric(activePoint?.value ?? detail.series.latestValue, unit: detail.series.unit))
                                    .heroMetricStyle(size: 28, tracking: -0.4)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .contentTransition(.numericText())

                                if activePoint == nil, let delta = detail.series.deltaAbs {
                                    Text(MacroFormat.signedDelta(delta, unit: detail.series.unit))
                                        .font(DesignTokens.Typography.rowValue)
                                        .foregroundStyle(
                                            delta > 0 ? DesignTokens.Colors.financialUp :
                                                delta < 0 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary
                                        )
                                } else if let activePoint {
                                    Text(activePoint.id)
                                        .font(DesignTokens.Typography.rowTitle.monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.techCyan)
                                }
                            }

                            Text("\(detail.series.sourceName) · \(detail.series.sourceSeriesCode) · \(activePoint?.id ?? detail.series.latestDate ?? "--")")
                                .font(DesignTokens.Typography.metaNumeric)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }

                        chartSection(parsed: parsed, activePoint: activePoint)

                        LazyVGrid(
                            columns: [GridItem(.adaptive(minimum: 94), alignment: .leading)],
                            alignment: .leading,
                            spacing: 12
                        ) {
                            statCell("最小值", MacroFormat.metric(detail.stats.min, unit: detail.series.unit))
                            statCell("均值", MacroFormat.metric(detail.stats.mean, unit: detail.series.unit))
                            statCell("最大值", MacroFormat.metric(detail.stats.max, unit: detail.series.unit))
                            statCell(
                                "3Y Z-Score",
                                detail.stats.zScore3y.map { String(format: "%.2fσ", $0) } ?? "--"
                            )
                            statCell(
                                "3Y 分位",
                                detail.stats.pctRank3y.map { String(format: "%.0f%%", $0) } ?? "--"
                            )
                        }
                        .padding(14)
                        .cardSurface(fill: DesignTokens.Colors.card, radius: DesignTokens.Layout.subCardRadius)

                        VStack(spacing: 10) {
                            Button {
                                let latestText = MacroFormat.metric(detail.series.latestValue, unit: detail.series.unit)
                                let rankText = detail.stats.pctRank3y.map { "，近 3 年 \(Int($0.rounded()))% 分位" } ?? ""
                                dismiss()
                                store.askAgent(
                                    prompt: "请帮我解读宏观指标「\(detail.series.titleZh)」（最新 \(latestText)\(rankText)）当前释放的信号，以及对美股估值和资产配置的影响。",
                                    attachments: [.init(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")]
                                )
                            } label: {
                                HStack {
                                    Label("让 Spontra 解读此指标", systemImage: "sparkles")
                                        .font(DesignTokens.Typography.ctaLabel)
                                    Spacer()
                                    Image(systemName: "arrow.up.right")
                                        .font(DesignTokens.Typography.metaEmphasis)
                                }
                                .foregroundStyle(DesignTokens.Colors.techBlue)
                                .padding(.horizontal, 14)
                                .frame(minHeight: 48)
                                .cardSurface(stroke: DesignTokens.Colors.techBlue.opacity(0.28), radius: DesignTokens.Layout.subCardRadius)
                            }
                            .buttonStyle(LiquidGlassPressStyle())

                            if let url = URL(string: detail.series.sourceUrl) {
                                Link(destination: url) {
                                    HStack {
                                        Label("打开一手数据源", systemImage: "safari")
                                            .font(DesignTokens.Typography.ctaLabel)
                                        Spacer()
                                        Image(systemName: "arrow.up.right")
                                            .font(DesignTokens.Typography.metaEmphasis)
                                    }
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .padding(.horizontal, 14)
                                    .frame(minHeight: 46)
                                    .cardSurface(radius: DesignTokens.Layout.subCardRadius)
                                }
                            }
                        }
                    } else if isLoading {
                        StageLoadingRow("正在加载历史序列…")
                            .frame(maxWidth: .infinity, minHeight: 200)
                    } else if let errorMessage {
                        ContentUnavailableView {
                            Label("历史序列暂不可用", systemImage: "exclamationmark.triangle")
                        } description: {
                            Text(errorMessage)
                        } actions: {
                            Button("重试") {
                                Task { await store.loadMacroSeries(seriesId: seriesId, range: range, force: true) }
                            }
                            .buttonStyle(.borderedProminent)
                        }
                    }
                }
                .padding(20)
            }
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle(detail?.series.titleZh ?? initialTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackTitle: "关闭") { dismiss() }
                }
            }
            .onChange(of: range) { _, _ in
                selectedDate = nil
                lastSnappedID = nil
            }
            .task(id: "\(seriesId)-\(range.rawValue)") {
                await store.loadMacroSeries(seriesId: seriesId, range: range)
            }
        }
    }

    private struct ParsedPoint: Identifiable {
        let id: String
        let date: Date
        let value: Double
    }

    private func parsePoints(_ points: [MacroChartPointDTO]) -> [ParsedPoint] {
        points.compactMap { pt in
            guard let d = FinanceFormat.parseDay(pt.date), pt.value.isFinite else { return nil }
            return ParsedPoint(id: pt.date, date: d, value: pt.value)
        }
    }

    private func nearestPoint(to date: Date?, in points: [ParsedPoint]) -> ParsedPoint? {
        guard let date, !points.isEmpty else { return nil }
        return points.min { abs($0.date.timeIntervalSince(date)) < abs($1.date.timeIntervalSince(date)) }
    }

    @ViewBuilder
    private func chartSection(parsed: [ParsedPoint], activePoint: ParsedPoint?) -> some View {
        if parsed.isEmpty {
            Text("该时间窗暂无观察值")
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
        } else {
            let vals = parsed.map(\.value)
            let lo = vals.min() ?? 0
            let hi = vals.max() ?? 1
            let pad = max(abs(hi - lo) * 0.14, 0.05)
            let accent = DesignTokens.Colors.financialUp

            VStack(alignment: .leading, spacing: 6) {
                Chart(parsed) { item in
                    AreaMark(
                        x: .value("日期", item.date),
                        yStart: .value("底", lo - pad),
                        yEnd: .value("值", item.value)
                    )
                    .foregroundStyle(
                        LinearGradient(
                            colors: [accent.opacity(0.22), accent.opacity(0.0)],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                    )

                    LineMark(
                        x: .value("日期", item.date),
                        y: .value("值", item.value)
                    )
                    .lineStyle(StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                    .foregroundStyle(accent)

                    if let activePoint, item.id == activePoint.id {
                        RuleMark(x: .value("选中", activePoint.date))
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))
                            .foregroundStyle(DesignTokens.Colors.textSecondary.opacity(0.75))

                        PointMark(x: .value("日期", activePoint.date), y: .value("值", activePoint.value))
                            .symbolSize(64)
                            .foregroundStyle(accent)
                    }
                }
                .chartYScale(domain: (lo - pad)...(hi + pad))
                .chartXSelection(value: $selectedDate)
                .onChange(of: activePoint?.id) { _, next in
                    if let next, next != lastSnappedID {
                        lastSnappedID = next
                        DesignTokens.selectionTick()
                    }
                }
                .chartXAxis {
                    AxisMarks(values: .automatic(desiredCount: 4)) { _ in
                        AxisValueLabel(format: .dateTime.month(.abbreviated).day())
                            .font(DesignTokens.Typography.microNumeric)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
                .chartYAxis {
                    AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) { _ in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                            .foregroundStyle(DesignTokens.Colors.hairline)
                        AxisValueLabel()
                            .font(DesignTokens.Typography.microNumeric)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
                .frame(height: 215)

                Text("按住并横向拖动曲线可查看历史日期数值")
                    .font(DesignTokens.Typography.micro)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
            .padding(14)
            .cardSurface(radius: DesignTokens.Layout.subCardRadius)
        }
    }

    private func statCell(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label)
                .font(DesignTokens.Typography.micro)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(DesignTokens.Typography.rowValue)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
        .accessibilityElement(children: .combine)
    }
}

enum MacroFormat {
    static func metric(_ value: Double?, unit: String) -> String {
        guard let value, value.isFinite else { return "--" }
        if unit == "bps" {
            return "\(Int(value.rounded()).formatted(.number.grouping(.automatic))) bps"
        }
        if unit == "%" {
            return String(format: "%.2f%%", value)
        }
        if unit == "k" {
            return String(format: "%.0fk", value)
        }
        if unit == "USD" {
            return String(format: "$%.2f", value)
        }
        if unit == "USD Bn" {
            return abs(value) >= 1000
                ? String(format: "$%.2fT", value / 1000)
                : String(format: "$%.1fB", value)
        }
        if unit == "T USD" {
            return String(format: "$%.2fT", value)
        }
        if unit == "contracts" {
            return Int(value.rounded()).formatted(.number.grouping(.automatic))
        }
        if unit == "ratio" || unit == "x" {
            return String(format: "%.2fx", value)
        }
        if unit == "net %" {
            return String(format: "%.1f%%", value)
        }
        if unit == "JPY" {
            return String(format: "%.2f", value)
        }
        return String(format: "%.2f%@", value, unit.isEmpty ? "" : " \(unit)")
    }

    static func signedDelta(_ value: Double?, unit: String) -> String {
        guard let value, value.isFinite else { return "--" }
        let prefix = value > 0 ? "+" : (value < 0 ? "−" : "")
        let magnitude = abs(value)
        if unit == "bps" {
            return "\(prefix)\(Int(magnitude.rounded())) bps"
        }
        if unit == "%" {
            return String(format: "\(prefix)%.2fpp", magnitude)
        }
        if unit == "USD Bn" {
            return magnitude >= 1000
                ? String(format: "\(prefix)$%.2fT", magnitude / 1000)
                : String(format: "\(prefix)$%.1fB", magnitude)
        }
        if unit == "T USD" {
            return String(format: "\(prefix)$%.2fT", magnitude)
        }
        if unit == "contracts" {
            return "\(prefix)\(Int(magnitude.rounded()).formatted(.number.grouping(.automatic)))"
        }
        if unit == "ratio" || unit == "x" {
            return String(format: "\(prefix)%.2fx", magnitude)
        }
        if unit == "net %" {
            return String(format: "\(prefix)%.1fpp", magnitude)
        }
        if unit == "JPY" {
            return String(format: "\(prefix)%.2f", magnitude)
        }
        return String(format: "\(prefix)%.2f", magnitude)
    }
}
