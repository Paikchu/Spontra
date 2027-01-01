import SwiftUI

private typealias Palette = DesignTokens.Colors
private typealias TypeScale = DesignTokens.Typography

struct InsightCardView: View {
    let chart: InsightSurface
    @Environment(SpontraStore.self) private var store

    var body: some View {
        if !chart.needsPortfolio || store.agentHasPortfolioAccess {
            VStack(alignment: .leading, spacing: 14) {
                Text(chart.title)
                    .font(TypeScale.sectionTitle)
                    .accessibilityAddTraits(.isHeader)
                ForEach(chart.widgets.indices, id: \.self) { index in
                    widget(chart.widgets[index])
                }
            }
            .foregroundStyle(Palette.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
            .padding(DesignTokens.Layout.cardSpacing)
            .frame(maxWidth: .infinity, alignment: .leading)
            .cardSurface(lineWidth: 0.75)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("a2ui.insight")
        }
    }

    @ViewBuilder
    private func widget(_ plot: InsightSurface.Widget) -> some View {
        switch plot {
        case .allocation(let rows): AllocationRing(rows: rows)
        case .exposure(let rows): ExposureBars(rows: rows)
        case .stress(let group): StressBars(group: group)
        case .limit(let rule): LimitGauge(rule: rule)
        case .trend(let series): TrendLine(series: series)
        case .curve(let yields): TreasuryCurve(points: yields)
        case .valuation(let band): ValuationBand(band: band)
        case .metrics(let metrics): MetricPair(metrics: metrics)
        }
    }
}

private struct MetricPair: View {
    let metrics: InsightSurface.Metrics
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let layout = size.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 14))
        VStack(alignment: .leading, spacing: 8) {
            if let title = metrics.title {
                Text(title).font(TypeScale.bodyCompactEmphasis)
            }
            layout {
                metric(metrics.leftLabel, metrics.leftValue)
                if !size.isAccessibilitySize {
                    Rectangle().fill(Palette.hairline).frame(width: 1, height: 36)
                }
                metric(metrics.rightLabel, metrics.rightValue)
            }
        }
        .padding(.vertical, 10)
        .padding(.horizontal, 12)
        .background(Palette.elevated.opacity(0.64), in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius))
        .accessibilityIdentifier("a2ui.MetricPair")
    }

    private func metric(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).foregroundStyle(Palette.textSecondary).font(TypeScale.meta)
            Text(value).font(TypeScale.rowValue)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }
}

enum ChartFormat {
    static func number(_ value: Double) -> String {
        if value != 0 && abs(value) < 0.01 { return value.formatted(.number.precision(.significantDigits(2))) }
        return value.formatted(.number.precision(.fractionLength(0...2)))
    }

    static func signed(_ value: Double) -> String {
        (value < 0 ? "−" : value > 0 ? "+" : "") + number(abs(value))
    }
}
