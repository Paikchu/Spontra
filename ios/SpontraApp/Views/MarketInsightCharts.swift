import Charts
import SwiftUI

private typealias Palette = DesignTokens.Colors
private typealias Style = DesignTokens.Typography

/// The time scale and tenor scale are intentionally different. Historical
/// observations use calendar spacing; one yield curve uses ordered categories.
struct TrendLine: View {
    let series: InsightSurface.Series
    @Environment(\.dynamicTypeSize) private var size

    var body: some View {
        let points = series.points
        let first = points[0], last = points[points.count - 1]
        let values = points.map(\.value)
        let low = values.min() ?? 0, high = values.max() ?? 0
        let padding = high == low ? max(abs(high) * 0.02, 0.01) : (high - low) * 0.12
        let bottom = low - padding
        let top = high + padding
        let dateStyle = Date.ISO8601FormatStyle().year().month().day()
        let diff = last.value - first.value
        let rangeUnit = series.unit == "%" ? " 个百分点" : " " + series.unit
        VStack(alignment: .leading, spacing: 8) {
            AdaptiveRow(spacing: 8, verticalSpacing: 3, horizontalAlignment: .center) {
                Text(ChartFormat.number(last.value) + series.unit)
                    .font(Style.metricValueLarge).frame(maxWidth: .infinity, alignment: .leading)
                Text("区间变化 " + ChartFormat.signed(diff) + rangeUnit)
                    .font(Style.compactValue).foregroundStyle(Palette.techCyan)
            }
            Chart {
                if low < 0 && high >= 0 {
                    RuleMark(y: .value("零点", 0))
                        .foregroundStyle(Palette.textTertiary)
                        .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 3]))
                }
                ForEach(points, id: \.date) { point in
                    if let date = try? dateStyle.parse(point.date) {
                        AreaMark(x: .value("日期", date), yStart: .value("下沿", bottom), yEnd: .value("观测值", point.value))
                            .foregroundStyle(LinearGradient(colors: [Palette.techCyan.opacity(0.23), Palette.techCyan.opacity(0.01)],
                                                            startPoint: .top, endPoint: .bottom))
                        LineMark(x: .value("日期", date), y: .value("观测值", point.value))
                            .foregroundStyle(Palette.techCyan)
                            .lineStyle(StrokeStyle(lineWidth: 2.2, lineCap: .round, lineJoin: .round))
                        if point.date == last.date {
                            PointMark(x: .value("日期", date), y: .value("观测值", point.value))
                                .foregroundStyle(Palette.techCyan).symbolSize(42)
                        }
                    }
                }
            }
            .chartYScale(domain: bottom...top)
            .chartXScale(range: .plotDimension(startPadding: 4, endPadding: 6))
            .chartXAxis(.hidden)
            .chartYAxis {
                AxisMarks(position: .trailing, values: .automatic(desiredCount: 3)) {
                    AxisGridLine().foregroundStyle(Palette.hairline)
                    AxisValueLabel().font(Style.microNumeric).foregroundStyle(Palette.textSecondary)
                }
            }
            .frame(height: size.isAccessibilitySize ? 170 : 124)
            .accessibilityLabel("按日期显示的\(series.unit)走势")
            AdaptiveRow(spacing: 6, verticalSpacing: 2) {
                Text(first.date + " · " + ChartFormat.number(first.value) + series.unit).frame(maxWidth: .infinity, alignment: .leading)
                Text(last.date + " · " + ChartFormat.number(last.value) + series.unit)
            }
            .font(Style.metaNumeric).foregroundStyle(Palette.textSecondary)
        }
        .accessibilityIdentifier("a2ui.TrendLine")
    }
}

struct TreasuryCurve: View {
    let points: [InsightSurface.Yield]
    @Environment(\.dynamicTypeSize) private var size

    private func title(_ tenor: String) -> String {
        String(tenor.dropLast()) + (tenor.hasSuffix("m") ? "月" : "年")
    }

    var body: some View {
        let values = points.map(\.value)
        let low = values.min() ?? 0, high = values.max() ?? 0
        let margin = max((high - low) * 0.15, 0.05)
        let trough = points.min { $0.value < $1.value }
        VStack(alignment: .leading, spacing: 12) {
            if let ten = points.first(where: { $0.tenor == "10y" }) ?? points.last {
                AdaptiveRow(spacing: 8, verticalSpacing: 6, horizontalAlignment: .center) {
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text(ChartFormat.number(ten.value) + "%").font(Style.metricValueLarge)
                        Text(title(ten.tenor) + "期").font(Style.meta).foregroundStyle(Palette.textSecondary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if let trough, high > low, trough.tenor != ten.tenor {
                        Text("最低 · \(title(trough.tenor))期 \(ChartFormat.number(trough.value))%")
                            .font(Style.compactValue).foregroundStyle(Palette.techCyan)
                    }
                }
            }
            if size.isAccessibilitySize {
                ForEach(points, id: \.tenor) { point in
                    LabeledContent(title(point.tenor) + "期", value: ChartFormat.number(point.value) + "%")
                        .font(Style.rowValue)
                }
            } else {
                Chart(points, id: \.tenor) { point in
                    LineMark(x: .value("期限", title(point.tenor)), y: .value("收益率", point.value))
                        .lineStyle(StrokeStyle(lineWidth: 2, lineJoin: .round))
                        .foregroundStyle(Palette.techCyan)
                    PointMark(x: .value("期限", title(point.tenor)), y: .value("收益率", point.value))
                        .symbolSize(42)
                        .foregroundStyle(Palette.techCyan)
                        .accessibilityValue(ChartFormat.number(point.value) + "%")
                }
                .chartYScale(domain: (low - margin)...(high + margin))
                .chartXAxis {
                    AxisMarks(values: points.map { title($0.tenor) }) { value in
                        AxisValueLabel { Text(value.as(String.self) ?? "").font(Style.microNumeric) }
                            .foregroundStyle(Palette.textSecondary)
                    }
                }
                .chartYAxis {
                    AxisMarks(values: .automatic(desiredCount: 4)) { value in
                        AxisGridLine().foregroundStyle(Palette.hairline)
                        AxisValueLabel {
                            if let number = value.as(Double.self) {
                                Text(ChartFormat.number(number) + "%").font(Style.microNumeric)
                            }
                        }.foregroundStyle(Palette.textSecondary)
                    }
                }
                .frame(height: 145)
            }
        }
        .accessibilityIdentifier("a2ui.YieldCurve")
    }
}

struct ValuationBand: View {
    let band: InsightSurface.PriceBand
    @Environment(\.dynamicTypeSize) private var size

    private var position: String {
        if band.price < band.bear { return "低于保守估值" }
        if band.price > band.bull { return "高于乐观估值" }
        if band.price == band.base { return "与基准估值相同" }
        let diff = abs(band.price - band.base) / band.base * 100
        return (band.price > band.base ? "高于基准 " : "低于基准 ") + FinanceFormat.pct(diff)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            AdaptiveRow(spacing: 8, verticalSpacing: 6, horizontalAlignment: .center) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(ValuationDisplay.number(band.price)).font(Style.metricValueLarge)
                    Text("收盘价 · " + band.currency).font(Style.meta).foregroundStyle(Palette.textSecondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                Text(position).font(Style.compactValue).foregroundStyle(Palette.techCyan)
            }
            // Include out-of-band quotes on the same linear scale, never clamp
            // the quote to the nearest scenario.
            GeometryReader { proxy in
                let low = min(band.bear, band.price)
                let high = max(band.bull, band.price)
                let width = max(0, proxy.size.width - 20)
                let x = { (n: Double) in 10 + width * CGFloat((n - low) / (high - low)) }
                ZStack(alignment: .leading) {
                    Capsule().fill(Palette.elevated).frame(height: 10)
                    Capsule().fill(Palette.techCyan.opacity(0.26))
                        .frame(width: x(band.bull) - x(band.bear), height: 10).offset(x: x(band.bear))
                    ForEach([band.bear, band.base, band.bull], id: \.self) { v in
                        RoundedRectangle(cornerRadius: DesignTokens.Layout.hairlineRadius)
                            .fill(v == band.base ? Palette.textPrimary : Palette.textTertiary)
                            .frame(width: 2, height: v == band.base ? 20 : 14).offset(x: x(v) - 1)
                    }
                    Circle().fill(Palette.techCyan).stroke(Palette.card, lineWidth: 2.5)
                        .frame(width: 15, height: 15).offset(x: x(band.price) - 7.5)
                }
                .frame(height: proxy.size.height)
            }
            .frame(height: 22).accessibilityHidden(true)
            let layout = size >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 8))
                                          : AnyLayout(HStackLayout(spacing: 10))
            layout {
                scenario("保守", band.bear, .leading)
                scenario("基准", band.base, .center)
                scenario("乐观", band.bull, .trailing)
            }
        }
        .accessibilityIdentifier("a2ui.ValuationBand")
    }

    private func scenario(_ title: String, _ value: Double, _ align: HorizontalAlignment) -> some View {
        VStack(alignment: size >= .xxLarge ? .leading : align, spacing: 4) {
            Text(title).font(Style.meta).foregroundStyle(Palette.textSecondary)
            Text(ValuationDisplay.number(value)).font(Style.rowValue)
        }
        .frame(maxWidth: .infinity, alignment: size >= .xxLarge ? .leading : Alignment(horizontal: align, vertical: .center))
        .accessibilityElement(children: .combine)
    }
}
