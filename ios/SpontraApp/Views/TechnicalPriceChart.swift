import SwiftUI
import UIKit

struct TechnicalPriceChart: View {
    private typealias C = DesignTokens.Colors
    let analysis: TechnicalAnalysis
    let currency: String

    @State private var months = 0
    @State private var hidden: Set<Int> = []
    @State private var selection: Int?
    @Namespace private var rangeNamespace
    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var ranges: [Int] {
        [1, 3, 6].filter { analysis.chartPoints(months: $0).count < analysis.points.count } + [0]
    }

    private func price(_ value: Double) -> String {
        TechnicalFormat.price(value, currency: currency)
    }

    var body: some View {
        let sample = analysis.chartPoints(months: months)
        let active = selection.flatMap { sample.indices.contains($0) ? $0 : nil }
        let point = active.map { sample[$0] } ?? analysis.latest
        let prior = active.map { $0 - 1 } ?? (analysis.points.count - 2)
        VStack(alignment: .leading, spacing: 10) {
            header(point, previous: prior >= 0 ? analysis.points[prior].bar.close : nil, inspecting: active != nil)
            if let live = analysis.intraday, active == nil {
                Text("盘中参考 \(price(live.close)) · 指标采用上次收盘")
                    .font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
            }
            if sample.count > 1 {
                PricePlot(points: sample, periods: analysis.periods, hidden: hidden, selection: $selection)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("日线走势，轻点或横向滑动查看历史")
                    .accessibilityValue("\(point.id) 收盘 \(price(point.bar.close))")
                    .accessibilityAdjustableAction { direction in
                        let current = active ?? sample.endIndex - 1
                        switch direction {
                        case .increment: selection = min(sample.endIndex - 1, current + 1)
                        case .decrement: selection = max(sample.startIndex, current - 1)
                        @unknown default: break
                        }
                    }
                if ranges.count > 1 {
                    HStack(spacing: 4) {
                        ForEach(ranges, id: \.self) { range in
                            let selected = months == range
                            Button {
                                DesignTokens.selectionTick()
                                withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                                    selection = nil
                                    months = range
                                }
                            } label: {
                                Text(range == 0 ? (analysis.fullYear ? "1 年" : "全部") : "\(range) 个月")
                                    .font(selected ? DesignTokens.Typography.pillLabelSelected : DesignTokens.Typography.pillLabel)
                                    .foregroundStyle(selected ? C.textPrimary : C.textSecondary)
                                    .frame(maxWidth: .infinity)
                                    .padding(.vertical, 6)
                                    .background {
                                        if selected {
                                            Capsule()
                                                .fill(C.elevated)
                                                .matchedGeometryEffect(id: "technicalRangePill", in: rangeNamespace)
                                        }
                                    }
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(selected ? .isSelected : [])
                            .accessibilityIdentifier("technical.range.\(range)")
                        }
                    }
                }
            }
            if active != nil {
                detail(point.bar)
                if let rsi = point.displayedRSI {
                    let mfi = point.displayedMFI.map { String(format: "%.1f", $0) } ?? "—"
                    Text("当日指标 · 14 日  RSI \(String(format: "%.1f", rsi))   MFI \(mfi)")
                        .font(DesignTokens.Typography.bodyCompactNumeric)
                        .accessibilityIdentifier("technical.history.momentum")
                }
            }
            averages(point)
            if active != nil {
                Text("下方指标仍以 \(FinanceFormat.dotDate(analysis.latest.id)) 收盘为准。")
                    .font(DesignTokens.Typography.meta).foregroundStyle(C.textSecondary)
            }
            if !analysis.fullYear || analysis.points.count < 200 {
                Text(historyNote).font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
            }
        }
        .monospacedDigit()
        .onChange(of: analysis.latest.id) { _, _ in selection = nil }
    }

    private var historyNote: String {
        let count = analysis.points.count
        if count < 50 { return "短历史采用 5 / 10 / 20 日均线。样本不足，不计算 50 和 200 日线。" }
        if count < 200 { return "仅有 \(count) 个交易日，暂缺 200 日均线。区间与成交分布按已有日线计算。" }
        return "不足一年，按已有 \(count) 个交易日计算。"
    }

    private func header(_ point: TechnicalAnalysis.Point, previous: Double?, inspecting: Bool) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            AdaptiveRow(spacing: 6) {
                Text(inspecting ? "历史收盘" : "技术面").font(DesignTokens.Typography.sectionEyebrow)
                Text(FinanceFormat.dotDate(point.id) + (inspecting ? "" : " 收盘"))
                Spacer(minLength: 0)
                if !inspecting {
                    Text("\(analysis.points.count) 个交易日")
                }
            }
            .font(DesignTokens.Typography.bodyCompact)
            .foregroundStyle(C.textSecondary)
            AdaptiveRow(spacing: 10, horizontalAlignment: .center) {
                Text(price(point.bar.close))
                    .heroMetricStyle()
                    .contentTransition(.numericText(value: point.bar.close))
                    .lineLimit(1).minimumScaleFactor(0.7)
                if let previous {
                    Text(TechnicalFormat.difference(point.bar.close, from: previous))
                        .font(DesignTokens.Typography.heroDelta)
                        .foregroundStyle(TechnicalFormat.direction(point.bar.close - previous))
                        .contentTransition(.numericText(value: point.bar.close - previous))
                }
                Spacer(minLength: 0)
                if inspecting {
                    Button { selection = nil } label: {
                        Image(systemName: "xmark.circle.fill")
                            .font(.title3).foregroundStyle(C.textSecondary).frame(width: 44, height: 44)
                    }.accessibilityLabel("返回最新收盘")
                }
            }
        }
    }

    private func detail(_ bar: DailyPriceBarDTO) -> some View {
        let volume = bar.volume.map { $0.formatted(.number.notation(.compactName)) } ?? "—"
        return Text("开 \(price(bar.open))  高 \(price(bar.high))  低 \(price(bar.low))  量 \(volume)")
            .font(DesignTokens.Typography.metaNumeric).foregroundStyle(C.textSecondary)
    }

    private func averages(_ point: TechnicalAnalysis.Point) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 14))
            : AnyLayout(HStackLayout(alignment: .top, spacing: 6))
        return layout {
            ForEach(analysis.periods, id: \.self) { days in
                let average = point.averages[days]
                let on = !hidden.contains(days) && analysis.latest.averages[days] != nil
                Button {
                    DesignTokens.selectionTick()
                    withAnimation(DesignTokens.Motion.resolved(.easeOut(duration: 0.16), reduceMotion: reduceMotion)) {
                        if !hidden.insert(days).inserted { hidden.remove(days) }
                    }
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        HStack(spacing: 5) {
                            Image(systemName: on ? "checkmark.circle.fill" : "circle")
                                .foregroundStyle(on ? Self.lineColor(days) : C.textTertiary)
                            Text("MA\(days)").foregroundStyle(C.textSecondary)
                        }.font(DesignTokens.Typography.bodyCompactEmphasis)
                        Text(average.map(price) ?? "—")
                            .font(DesignTokens.Typography.sectionTitle).lineLimit(1).minimumScaleFactor(0.75)
                        if let average {
                            Text(TechnicalFormat.difference(point.bar.close, from: average))
                                .font(DesignTokens.Typography.bodyCompactNumeric)
                                .foregroundStyle(TechnicalFormat.direction(point.bar.close - average))
                        } else {
                            Text("样本不足").font(DesignTokens.Typography.meta).foregroundStyle(C.textSecondary)
                        }
                    }
                    .opacity(on || analysis.latest.averages[days] == nil ? 1.0 : 0.52)
                    .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(analysis.latest.averages[days] == nil)
                .accessibilityLabel("\(days) 日均线，\(average.map(price) ?? "样本不足")")
                .accessibilityValue(on ? "已显示" : "已隐藏")
                .accessibilityHint("切换图中的均线")
                .accessibilityIdentifier("technical.ma.\(days)")
            }
        }
        .padding(.horizontal, 10)
    }

    static func lineColor(_ days: Int) -> Color {
        switch days {
        case 10, 50: C.chartMaMid
        case 20: C.chartMaShort
        default: C.chartMaLong
        }
    }
}

private struct PricePlot: View {
    private typealias C = DesignTokens.Colors
    let points: ArraySlice<TechnicalAnalysis.Point>
    let periods: [Int]
    let hidden: Set<Int>
    @Binding var selection: Int?

    private var visible: [Int] { periods.filter { !hidden.contains($0) } }
    @ScaledMetric(relativeTo: .caption2) private var right: CGFloat = 49
    private let padding: CGFloat = 5

    var body: some View {
        let plot = visible
        let values = points.flatMap { point in [point.bar.close] + plot.compactMap { point.averages[$0] } }
        let minValue = values.min() ?? 0
        let maxValue = values.max() ?? 0
        let pad = max(0.001, (maxValue - minValue) * 0.045)
        let low = minValue - pad
        let high = maxValue + pad
        let maxVolume = points.compactMap(\.bar.volume).max() ?? 0
        VStack(spacing: 6) {
            GeometryReader { geo in
                let width = max(1, geo.size.width - right - padding * 2)
                let height = geo.size.height - (maxVolume > 0 ? 44 : 0)
                let step = width / CGFloat(max(1, points.count - 1))
                let series = points
                let cursor = selection
                let inset = padding
                Canvas { context, size in
                    func x(_ i: Int) -> CGFloat { inset + CGFloat(i - series.startIndex) * step }
                    func y(_ v: Double) -> CGFloat { height * (high - v) / (high - low) }
                    func path(_ get: (TechnicalAnalysis.Point) -> Double?) -> Path {
                        var line = Path()
                        var start = true
                        for i in series.indices {
                            guard let v = get(series[i]) else { start = true; continue }
                            let p = CGPoint(x: x(i), y: y(v))
                            if start { line.move(to: p) } else { line.addLine(to: p) }
                            start = false
                        }
                        return line
                    }
                    for i in 0...3 {
                        let value = maxValue - (maxValue - minValue) * Double(i) / 3
                        if maxValue == minValue && i > 0 { break }
                        var grid = Path()
                        grid.move(to: .init(x: inset, y: y(value)))
                        grid.addLine(to: .init(x: inset + width, y: y(value)))
                        context.stroke(grid, with: .color(C.textTertiary.opacity(0.24)),
                                       style: StrokeStyle(lineWidth: 0.6, dash: [3, 4]))
                        let label = Text(String(format: value >= 1000 ? "%.0f" : "%.2f", value))
                            .font(DesignTokens.Typography.microNumeric).foregroundStyle(C.textSecondary)
                        context.draw(label, at: .init(x: size.width, y: y(value)), anchor: .trailing)
                    }
                    let periodStart = series.first?.bar.close ?? 0
                    let periodEnd = series.last?.bar.close ?? 0
                    let traceColor = periodEnd >= periodStart ? C.financialUp : C.financialDown

                    if periodStart > 0 && maxValue > minValue {
                        var baseline = Path()
                        let baseY = y(periodStart)
                        baseline.move(to: .init(x: inset, y: baseY))
                        baseline.addLine(to: .init(x: inset + width, y: baseY))
                        context.stroke(
                            baseline,
                            with: .color(C.textSecondary.opacity(0.32)),
                            style: StrokeStyle(lineWidth: 0.9, dash: [4, 4])
                        )
                    }

                    let trace = path { $0.bar.close }
                    var area = trace
                    area.addLine(to: .init(x: width + inset, y: height))
                    area.addLine(to: .init(x: inset, y: height))
                    area.closeSubpath()
                    context.fill(area, with: .linearGradient(
                        Gradient(colors: [traceColor.opacity(0.18), traceColor.opacity(0)]),
                        startPoint: .zero, endPoint: .init(x: 0, y: height)))
                    for days in plot {
                        let line = path { $0.averages[days] }
                        context.stroke(line, with: .color(TechnicalPriceChart.lineColor(days).opacity(0.84)),
                                       style: StrokeStyle(lineWidth: 1.35, lineCap: .round, lineJoin: .round))
                    }
                    context.stroke(trace, with: .color(traceColor),
                                   style: StrokeStyle(lineWidth: 2, lineCap: .round, lineJoin: .round))
                    if maxVolume > 0 {
                        let barWidth = max(0.65, min(8, step * 0.72))
                        for i in series.indices {
                            let bar = series[i].bar
                            guard let volume = bar.volume, volume > 0 else { continue }
                            let h = 35 * volume / maxVolume
                            let rect = CGRect(x: x(i) - barWidth / 2, y: size.height - h, width: barWidth, height: h)
                            let color = bar.close >= bar.open ? C.financialUp : C.financialDown
                            context.fill(Path(rect), with: .color(color.opacity(0.6)))
                        }
                        context.draw(Text("成交量").font(DesignTokens.Typography.micro).foregroundStyle(C.textSecondary),
                                     at: .init(x: size.width, y: size.height - 10), anchor: .trailing)
                    }
                    let i = cursor.flatMap { series.indices.contains($0) ? $0 : nil } ?? series.endIndex - 1
                    if cursor != nil {
                        var guide = Path()
                        guide.move(to: .init(x: x(i), y: 14))
                        guide.addLine(to: .init(x: x(i), y: size.height))
                        context.stroke(guide, with: .color(C.textSecondary.opacity(0.8)), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
                        let dateTag = Text(FinanceFormat.dotDate(series[i].id))
                            .font(DesignTokens.Typography.badgeNumeric)
                            .foregroundStyle(C.textPrimary)
                        let clampedX = min(max(inset + 38, x(i)), inset + width - 38)
                        context.draw(dateTag, at: .init(x: clampedX, y: 6), anchor: .center)
                    }
                    let mark = CGRect(x: x(i) - 4.5, y: y(series[i].bar.close) - 4.5, width: 9, height: 9)
                    context.fill(Path(ellipseIn: mark), with: .color(traceColor))
                    context.stroke(Path(ellipseIn: mark), with: .color(C.canvas), lineWidth: 1.75)
                }
                .contentShape(Rectangle())
                .onTapGesture { location in select(location.x, step: step) }
                .gesture(ChartPan { x in select(x, step: step) })
            }.frame(height: maxVolume > 0 ? 220 : 176)
            HStack {
                ForEach(0..<4, id: \.self) { i in
                    if i > 0 { Spacer() }
                    if points.count >= 4 || i == 0 || i == 3 {
                        Text(FinanceFormat.shortMonthDay(points[points.startIndex + (points.count - 1) * i / 3].id))
                    }
                }
            }
            .font(DesignTokens.Typography.microNumeric).foregroundStyle(C.textSecondary)
            .padding(.trailing, right)
        }
    }

    private func select(_ x: CGFloat, step: CGFloat) {
        let index = points.startIndex + Int(((x - padding) / step).rounded())
        let clamped = min(points.endIndex - 1, max(points.startIndex, index))
        if selection != clamped {
            DesignTokens.selectionTick()
            selection = clamped
        }
    }
}

/// Keep vertical scrolling and the workspace's leading-edge drawer gesture available.
private struct ChartPan: UIGestureRecognizerRepresentable {
    let select: (CGFloat) -> Void
    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        if pan.state == .began || pan.state == .changed {
            select(context.converter.location(in: .local).x)
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            return abs(velocity.x) > abs(velocity.y) * 1.2 && pan.location(in: nil).x > 40
        }
    }
}
