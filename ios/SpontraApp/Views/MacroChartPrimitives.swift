import Charts
import SwiftUI

enum MacroFormat {
    static func decimalPct(_ value: Double?, digits: Int = 2) -> String {
        guard let value, value.isFinite else { return "--" }
        return String(format: "%.\(digits)f%%", value * 100)
    }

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

    static func bps(_ value: Double?) -> String {
        guard let value, value.isFinite else { return "--" }
        return "\(Int(value.rounded())) bps"
    }

    static func color(for token: String) -> Color {
        switch token {
        case "teal": DesignTokens.Colors.financialUp
        case "amber": DesignTokens.Colors.chart3
        case "coral": DesignTokens.Colors.financialDown
        case "purple": DesignTokens.Colors.chart2
        default: DesignTokens.Colors.brand
        }
    }

    static func stanceColor(_ stance: String) -> Color {
        switch stance {
        case "supportive", "tightening": DesignTokens.Colors.financialUp
        case "headwind", "widening": DesignTokens.Colors.financialDown
        default: DesignTokens.Colors.textSecondary
        }
    }

    static func stanceLabelZh(_ stance: String) -> String {
        switch stance {
        case "supportive": "顺风"
        case "headwind": "逆风"
        case "tightening": "收敛"
        case "widening": "走阔"
        default: "中性"
        }
    }

    private static let dateParser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func parseDay(_ raw: String) -> Date? {
        let prefix = String(raw.prefix(10))
        return dateParser.date(from: prefix)
    }
}

struct MacroYieldCurveChartView: View {
    let points: [MacroYieldCurvePointDTO]

    var body: some View {
        let valid = points.filter { $0.yieldPct.isFinite }
        if valid.isEmpty {
            Text("暂无美债曲线数据")
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
        } else {
            let ys = valid.map(\.yieldPct)
            let minY = max(0, (ys.min() ?? 0) - 0.35)
            let maxY = (ys.max() ?? 5) + 0.35

            Chart(valid) { point in
                AreaMark(
                    x: .value("期限", point.label),
                    yStart: .value("基线", minY),
                    yEnd: .value("收益率", point.yieldPct)
                )
                .foregroundStyle(DesignTokens.Colors.brand.opacity(0.10))

                LineMark(
                    x: .value("期限", point.label),
                    y: .value("收益率", point.yieldPct)
                )
                .lineStyle(StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                .foregroundStyle(DesignTokens.Colors.brand)

                PointMark(
                    x: .value("期限", point.label),
                    y: .value("收益率", point.yieldPct)
                )
                .symbolSize(34)
                .foregroundStyle(DesignTokens.Colors.brand)
                .annotation(position: .top, spacing: 4) {
                    Text(String(format: "%.2f%%", point.yieldPct))
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
            .chartYScale(domain: minY...maxY)
            .chartXAxis {
                AxisMarks { _ in
                    AxisValueLabel()
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
            .chartYAxis {
                AxisMarks(position: .trailing, values: .automatic(desiredCount: 4)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                        .foregroundStyle(DesignTokens.Colors.hairline)
                    if let num = value.as(Double.self) {
                        AxisValueLabel {
                            Text(String(format: "%.1f%%", num))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                    }
                }
            }
            .frame(height: 168)
        }
    }
}

struct MacroMultiSeriesChartView: View {
    let series: [MacroChartSeriesDataDTO]
    let chartKind: String

    private struct FlattenedPoint: Identifiable {
        var id: String { "\(seriesId)-\(dateStr)" }
        let seriesId: String
        let label: String
        let color: Color
        let date: Date
        let dateStr: String
        let value: Double
    }

    var body: some View {
        let flattened: [FlattenedPoint] = series.flatMap { (s: MacroChartSeriesDataDTO) -> [FlattenedPoint] in
            let color = MacroFormat.color(for: s.colorToken)
            return s.points.compactMap { (pt: MacroChartPointDTO) -> FlattenedPoint? in
                guard let d = MacroFormat.parseDay(pt.date), pt.value.isFinite else { return nil }
                return FlattenedPoint(
                    seriesId: s.seriesId,
                    label: s.label,
                    color: color,
                    date: d,
                    dateStr: pt.date,
                    value: pt.value
                )
            }
        }

        if flattened.isEmpty {
            Text("暂无时间序列数据")
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
        } else {
            VStack(alignment: .leading, spacing: 10) {
                Chart(flattened) { pt in
                    if chartKind == "bar" {
                        BarMark(
                            x: .value("日期", pt.date),
                            y: .value("数值", pt.value)
                        )
                        .foregroundStyle(pt.color)
                    } else {
                        LineMark(
                            x: .value("日期", pt.date),
                            y: .value("数值", pt.value),
                            series: .value("序列", pt.seriesId)
                        )
                        .lineStyle(StrokeStyle(lineWidth: 1.8, lineCap: .round))
                        .foregroundStyle(pt.color)
                    }
                }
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
                .frame(height: 170)

                HStack(spacing: 12) {
                    ForEach(series) { s in
                        HStack(spacing: 5) {
                            Circle()
                                .fill(MacroFormat.color(for: s.colorToken))
                                .frame(width: 7, height: 7)
                            Text(s.label)
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                        }
                    }
                }
            }
        }
    }
}
