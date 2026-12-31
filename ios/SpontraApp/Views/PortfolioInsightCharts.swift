import Charts
import SwiftUI

private typealias Palette = DesignTokens.Colors
private typealias Style = DesignTokens.Typography

struct AllocationRing: View {
    let rows: [InsightSurface.Weight]
    @Environment(\.dynamicTypeSize) private var size

    private func tint(_ index: Int) -> Color {
        if rows[index].label == "现金" { return Palette.textTertiary.opacity(0.7) }
        return [Palette.techCyan, Palette.techBlue, Palette.financialShift,
                Palette.chartMaLong, Palette.financialUp, Palette.textTertiary][index]
    }

    var body: some View {
        let layout = size >= .xxLarge
            ? AnyLayout(VStackLayout(alignment: .center, spacing: 15))
            : AnyLayout(HStackLayout(alignment: .center, spacing: 22))
        layout {
            Chart(rows.indices, id: \.self) { i in
                SectorMark(angle: .value("净资产占比", rows[i].weight), innerRadius: .ratio(0.75), angularInset: 1.25)
                    .cornerRadius(3).foregroundStyle(tint(i))
            }
            .chartLegend(.hidden)
            .overlay {
                if !size.isAccessibilitySize, let first = rows.first {
                    VStack(spacing: 2) {
                        Text(ChartFormat.number(first.weight) + "%")
                            .font(Style.metricValueLarge).lineLimit(1).minimumScaleFactor(0.65)
                        Text(first.label).font(Style.tickerCompact).foregroundStyle(Palette.textSecondary)
                            .lineLimit(1).minimumScaleFactor(0.7)
                    }
                    .frame(maxWidth: 88)
                }
            }
            .frame(width: size >= .xxLarge ? 168 : 134, height: size >= .xxLarge ? 168 : 134)
            .accessibilityHidden(true)

            VStack(spacing: 9) {
                ForEach(rows.indices, id: \.self) { i in
                    HStack(spacing: 7) {
                        Circle().fill(tint(i)).frame(width: 9, height: 9)
                        Text(rows[i].label).font(Style.rowTitle)
                        Spacer(minLength: 3)
                        Text(ChartFormat.number(rows[i].weight) + "%").font(Style.rowValue)
                            .layoutPriority(1)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
        }
        .accessibilityIdentifier("a2ui.AllocationRing")
    }
}

/// Negative weights and leverage share a true zero. They must not be
/// normalized into segments of the ring.
struct ExposureBars: View {
    let rows: [InsightSurface.Weight]
    var body: some View {
        let scale = ComparisonScale(rows.map(\.weight))
        VStack(alignment: .leading, spacing: 12) {
            ForEach(rows.indices, id: \.self) { i in
                let row = rows[i]
                VStack(alignment: .leading, spacing: 5) {
                    HStack {
                        Text(row.label).font(Style.rowTitle)
                        Spacer()
                        Text(ChartFormat.signed(row.weight) + "%").font(Style.rowValue)
                            .foregroundStyle(row.weight < 0 ? Palette.financialShift : Palette.textPrimary)
                    }
                    ComparisonBar(scale: scale, value: row.weight, baseline: false,
                                  tint: row.weight < 0 ? Palette.financialShift : Palette.techCyan)
                        .frame(height: 7)
                }
                .accessibilityElement(children: .combine)
            }
        }
        .accessibilityIdentifier("a2ui.ExposureBars")
    }
}

struct StressBars: View {
    let group: InsightSurface.Stress

    private func amount(_ amount: Double) -> String {
        let symbol = group.currency == "USD" ? "$" : group.currency + " "
        return (amount < 0 ? "−" : amount > 0 ? "+" : "") + symbol + ChartFormat.number(abs(amount))
    }

    var body: some View {
        let scale = ComparisonScale(group.rows.map(\.pct))
        VStack(alignment: .leading, spacing: 13) {
            ForEach(group.rows.indices, id: \.self) { i in
                let row = group.rows[i]
                let color = row.pct < 0 ? Palette.financialDown : Palette.financialUp
                VStack(alignment: .leading, spacing: 6) {
                    AdaptiveRow(spacing: 7, verticalSpacing: 4, horizontalAlignment: .center) {
                        Text(row.label).font(Style.bodyCompactEmphasis).frame(maxWidth: .infinity, alignment: .leading)
                        HStack(spacing: 9) {
                            Text(amount(row.amount)).font(Style.metaNumeric).foregroundStyle(Palette.textSecondary)
                            Text(ChartFormat.signed(row.pct) + "%")
                                .font(Style.rowValue).foregroundStyle(color)
                        }
                    }
                    ComparisonBar(scale: scale, value: row.pct, baseline: false, tint: color.opacity(0.82))
                        .frame(height: 7)
                }
                .accessibilityElement(children: .ignore)
                .accessibilityLabel("\(row.label)，组合变动 \(ChartFormat.signed(row.pct))%，估计损益 \(amount(row.amount))")
            }
        }
        .accessibilityIdentifier("a2ui.StressBars")
    }
}

struct LimitGauge: View {
    let rule: InsightSurface.Limit
    private var tint: Color {
        rule.room < 0 ? Palette.financialDown : rule.room == 0 ? Palette.financialShift : Palette.techCyan
    }
    private var status: String {
        if rule.room == 0 { return "已到阈值" }
        let distance = ChartFormat.number(abs(rule.room)) + " 个百分点"
        if rule.room > 0 { return (rule.direction == .floor ? "高于下限 " : "低于上限 ") + distance }
        return (rule.direction == .floor ? "低于下限 " : "超出上限 ") + distance
    }

    var body: some View {
        let name = rule.direction == .floor ? "下限" : "上限"
        let maxValue = max(100, max(rule.value, rule.limit))
        let scale = ComparisonScale([min(0,rule.value),maxValue])
        VStack(alignment: .leading, spacing: 6) {
            AdaptiveRow(spacing: 10, verticalSpacing: 4) {
                Text(rule.label).font(Style.rowTitleStrong).frame(maxWidth: .infinity, alignment: .leading)
                Text(ChartFormat.number(rule.value) + "%").font(Style.rowValue).foregroundStyle(tint)
            }
            GeometryReader { proxy in
                let zero = scale.position(0) * proxy.size.width
                let mark = scale.position(rule.limit) * proxy.size.width
                let current = scale.position(rule.value) * proxy.size.width
                ZStack(alignment: .leading) {
                    Capsule().fill(Palette.elevated).frame(height: 7)
                    Capsule().fill(tint.opacity(0.85))
                        .frame(width: abs(current-zero), height: 7).offset(x: min(zero,current))
                    RoundedRectangle(cornerRadius: DesignTokens.Layout.hairlineRadius).fill(Palette.textPrimary)
                        .frame(width: 2, height: 15).offset(x: max(0,mark-1))
                }
            }
            .frame(height: 15)
            .accessibilityHidden(true)
            AdaptiveRow(spacing: 7, verticalSpacing: 3) {
                Text(name + " " + ChartFormat.number(rule.limit) + "%")
                    .foregroundStyle(Palette.textSecondary).frame(maxWidth: .infinity, alignment: .leading)
                Text(status).foregroundStyle(tint)
            }
            .font(Style.metaNumeric)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("a2ui.LimitGauge")
    }
}
