import Charts
import SwiftUI

struct MacroSeriesDetailSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let seriesId: String
    let initialTitle: String

    @State private var range: MacroSeriesRange = .m3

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

                    if let detail {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(alignment: .firstTextBaseline, spacing: 8) {
                                Text(MacroFormat.metric(detail.series.latestValue, unit: detail.series.unit))
                                    .font(.title2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                if let delta = detail.series.deltaAbs {
                                    Text(MacroFormat.signedDelta(delta, unit: detail.series.unit))
                                        .font(.subheadline.weight(.medium).monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                }
                            }
                            Text("\(detail.series.sourceName) · \(detail.series.sourceSeriesCode) · \(detail.series.latestDate ?? "--")")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }

                        chartSection(detail)

                        LazyVGrid(
                            columns: [GridItem(.adaptive(minimum: 90), alignment: .leading)],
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
                        .padding(12)
                        .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                        if let url = URL(string: detail.series.sourceUrl) {
                            Link("打开一手数据源", destination: url)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(DesignTokens.Colors.brand)
                        }
                    } else if isLoading {
                        StageLoadingRow("正在加载历史序列...")
                            .frame(maxWidth: .infinity, minHeight: 200)
                    } else if let errorMessage {
                        Text(errorMessage)
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.financialDown)
                    }
                }
                .padding(20)
            }
            .navigationTitle(detail?.series.titleZh ?? initialTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("关闭") { dismiss() }
                }
            }
            .task(id: "\(seriesId)-\(range.rawValue)") {
                await store.loadMacroSeries(seriesId: seriesId, range: range)
            }
        }
    }

    @ViewBuilder
    private func chartSection(_ detail: MacroSeriesDetailResponseDTO) -> some View {
        let parsed = detail.points.compactMap { pt -> (id: String, date: Date, value: Double)? in
            guard let d = FinanceFormat.parseDay(pt.date), pt.value.isFinite else { return nil }
            return (pt.date, d, pt.value)
        }
        if parsed.isEmpty {
            Text("该时间窗暂无观察值")
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
        } else {
            let vals = parsed.map(\.value)
            let lo = vals.min() ?? 0
            let hi = vals.max() ?? 1
            let pad = max(abs(hi - lo) * 0.12, 0.05)

            Chart(parsed, id: \.id) { item in
                AreaMark(
                    x: .value("日期", item.date),
                    yStart: .value("底", lo - pad),
                    yEnd: .value("值", item.value)
                )
                .foregroundStyle(DesignTokens.Colors.brand.opacity(0.10))

                LineMark(
                    x: .value("日期", item.date),
                    y: .value("值", item.value)
                )
                .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round))
                .foregroundStyle(DesignTokens.Colors.brand)
            }
            .chartYScale(domain: (lo - pad)...(hi + pad))
            .chartXAxis {
                AxisMarks(values: .automatic(desiredCount: 4)) { _ in
                    AxisValueLabel(format: .dateTime.month(.abbreviated).day())
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
            }
            .chartYAxis {
                AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) { _ in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                        .foregroundStyle(DesignTokens.Colors.hairline)
                    AxisValueLabel()
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
            }
            .frame(height: 210)
        }
    }

    private func statCell(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(label)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
    }
}

private enum MacroFormat {
    static func metric(_ value: Double?, unit: String) -> String {
        guard let value, value.isFinite else { return "--" }
        if unit == "bps" {
            return "\(Int(value.rounded())) bps"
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
                ? String(format: "%.2fT", value / 1000)
                : String(format: "%.1fB", value)
        }
        if unit == "T USD" {
            return String(format: "%.2fT", value)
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
        let prefix = value > 0 ? "+" : ""
        if unit == "bps" {
            return "\(prefix)\(Int(value.rounded()))bps"
        }
        if unit == "%" {
            return String(format: "\(prefix)%.2fpp", value)
        }
        if unit == "USD Bn" {
            return abs(value) >= 1000
                ? String(format: "\(prefix)%.2fT", value / 1000)
                : String(format: "\(prefix)%.1fB", value)
        }
        if unit == "T USD" {
            return String(format: "\(prefix)%.2fT", value)
        }
        if unit == "contracts" {
            return "\(prefix)\(Int(value.rounded()).formatted(.number.grouping(.automatic)))"
        }
        if unit == "ratio" || unit == "x" {
            return String(format: "\(prefix)%.2fx", value)
        }
        if unit == "net %" {
            return String(format: "\(prefix)%.1fpp", value)
        }
        if unit == "JPY" {
            return String(format: "\(prefix)%.2f", value)
        }
        return String(format: "\(prefix)%.2f", value)
    }
}
