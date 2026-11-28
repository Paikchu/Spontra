import SwiftUI

// MARK: - 1. 五维研究评分交互式五边形雷达图（对齐 ValuationCharts.tsx Radar）

struct ValuationRadarView: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let dimensions: [ValuationDimensionDTO]
    let selectedKey: String
    let onSelect: (String) -> Void

    private static let orderedKeys = [
        "businessQuality",
        "growthExecution",
        "valuationSafety",
        "mispricingCatalysts",
        "financialResilience"
    ]
    private static let anchorLevels: [Double] = [2, 4, 6, 8, 10]

    private var byKey: [String: ValuationDimensionDTO] {
        Dictionary(uniqueKeysWithValues: dimensions.map { ($0.key, $0) })
    }

    var body: some View {
        if dynamicTypeSize.isAccessibilitySize {
            VStack(spacing: 12) {
                radarCanvas(size: 200, radius: 78)
                    .accessibilityHidden(true)

                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Self.orderedKeys, id: \.self) { key in
                        dimensionButton(for: key, fullWidth: true)
                    }
                }
            }
            .frame(maxWidth: .infinity)
        } else {
            let size: CGFloat = 292
            let cx = size / 2
            let cy = size / 2 + 4
            let radius: CGFloat = 78
            let labelRadius: CGFloat = 118

            ZStack {
                radarCanvas(size: size, radius: radius)

                // 5 个可点击顶点标签胶囊
                ForEach(Array(Self.orderedKeys.enumerated()), id: \.element) { idx, key in
                    let angle = (Double(idx) * 72.0 - 90.0) * .pi / 180.0
                    let lx = cx + labelRadius * CGFloat(cos(angle))
                    let ly = cy + labelRadius * CGFloat(sin(angle))

                    dimensionButton(for: key, fullWidth: false)
                        .position(x: lx, y: ly)
                }
            }
            .frame(width: size, height: size)
            .frame(maxWidth: .infinity, alignment: .center)
        }
    }

    private func radarCanvas(size: CGFloat, radius: CGFloat) -> some View {
        let cx = size / 2
        let cy = size / 2 + 4

        return Canvas { ctx, _ in
            let vertex: (Int, CGFloat) -> CGPoint = { idx, r in
                let angle = (Double(idx) * 72.0 - 90.0) * .pi / 180.0
                return CGPoint(
                    x: cx + r * CGFloat(cos(angle)),
                    y: cy + r * CGFloat(sin(angle))
                )
            }

            // 5 圈刻度环 (2 / 4 / 6 / 8 / 10)
            for level in Self.anchorLevels {
                var ringPath = Path()
                let r = radius * CGFloat(level / 10.0)
                for i in 0..<5 {
                    let p = vertex(i, r)
                    if i == 0 { ringPath.move(to: p) } else { ringPath.addLine(to: p) }
                }
                ringPath.closeSubpath()
                ctx.stroke(ringPath, with: .color(DesignTokens.Colors.border), lineWidth: 1)
            }

            // 5 条中心轴线
            for i in 0..<5 {
                var axis = Path()
                axis.move(to: CGPoint(x: cx, y: cy))
                axis.addLine(to: vertex(i, radius))
                ctx.stroke(axis, with: .color(DesignTokens.Colors.border), lineWidth: 1)
            }

            // 得分多边形
            var poly = Path()
            var pts: [(key: String, point: CGPoint, score: Double?)] = []
            for (i, key) in Self.orderedKeys.enumerated() {
                let score = byKey[key]?.score
                let clamped = min(max(score ?? 0, 0), 10)
                let p = vertex(i, radius * CGFloat(clamped / 10.0))
                pts.append((key, p, score))
                if i == 0 { poly.move(to: p) } else { poly.addLine(to: p) }
            }
            poly.closeSubpath()
            ctx.fill(poly, with: .color(DesignTokens.Colors.chart2.opacity(0.16)))
            ctx.stroke(
                poly,
                with: .color(DesignTokens.Colors.chart2),
                style: StrokeStyle(lineWidth: 1.5, lineJoin: .round)
            )

            // 顶点圆点与选中光晕
            for item in pts {
                let active = item.key == selectedKey
                if active {
                    let haloRect = CGRect(x: item.point.x - 9, y: item.point.y - 9, width: 18, height: 18)
                    ctx.fill(Path(ellipseIn: haloRect), with: .color(DesignTokens.Colors.chart2.opacity(0.22)))
                    ctx.stroke(Path(ellipseIn: haloRect), with: .color(DesignTokens.Colors.chart2), lineWidth: 1)
                }
                let r: CGFloat = active ? 5.5 : 4.2
                let dotRect = CGRect(x: item.point.x - r, y: item.point.y - r, width: r * 2, height: r * 2)
                let dotFill = active ? DesignTokens.Colors.chart2 : DesignTokens.Colors.textPrimary
                ctx.fill(Path(ellipseIn: dotRect), with: .color(dotFill))
                ctx.stroke(Path(ellipseIn: dotRect), with: .color(DesignTokens.Colors.canvas), lineWidth: 2)
            }
        }
        .frame(width: size, height: size)
    }

    private func dimensionButton(for key: String, fullWidth: Bool) -> some View {
        let dim = byKey[key]
        let active = selectedKey == key

        return Button {
            DesignTokens.selectionTick()
            onSelect(key)
        } label: {
            HStack(spacing: fullWidth ? 8 : 3) {
                Text(dim?.titleZh ?? key)
                    .font(.caption.weight(active ? .semibold : .medium))
                if fullWidth { Spacer() }
                Text(dim?.score.map { String(format: "%.1f", $0) } ?? "—")
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }
            .foregroundStyle(active ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
            .padding(.horizontal, fullWidth ? 12 : 8)
            .padding(.vertical, fullWidth ? 8 : 4)
            .frame(maxWidth: fullWidth ? .infinity : nil, alignment: .leading)
            .background(
                Capsule()
                    .fill(active ? DesignTokens.Colors.chart2.opacity(0.16) : Color.clear)
            )
            .overlay(
                Capsule()
                    .strokeBorder(active ? DesignTokens.Colors.chart2.opacity(0.55) : (fullWidth ? DesignTokens.Colors.hairline : Color.clear), lineWidth: 1)
            )
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
    }
}

// MARK: - 2. 12 个月正常经营区间光谱条（对齐 ValuationCharts.tsx DualSpectrum）

private struct SpectrumEndpointLabels: Layout {
    let fractions: [CGFloat]

    func sizeThatFits(proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) -> CGSize {
        let width = proposal.width ?? subviews.reduce(0) { $0 + $1.sizeThatFits(.unspecified).width }
        let frames = frames(width: width, subviews: subviews)
        return CGSize(width: width, height: frames.map(\.maxY).max() ?? 0)
    }

    func placeSubviews(in bounds: CGRect, proposal: ProposedViewSize, subviews: Subviews, cache: inout ()) {
        for (view, frame) in zip(subviews, frames(width: bounds.width, subviews: subviews)) {
            view.place(at: CGPoint(x: bounds.minX + frame.minX, y: bounds.minY + frame.minY),
                       anchor: .topLeading, proposal: ProposedViewSize(frame.size))
        }
    }

    private func frames(width: CGFloat, subviews: Subviews) -> [CGRect] {
        let gap: CGFloat = 12
        let labelWidth = max(0, (width - gap) / 2)
        var frames = zip(subviews, fractions).map { view, fraction in
            let size = view.sizeThatFits(ProposedViewSize(width: labelWidth, height: nil))
            let anchor = 7 + max(0, width - 14) * fraction
            let x = max(0, min(width - size.width, anchor - size.width / 2))
            return CGRect(origin: CGPoint(x: x, y: 0), size: size)
        }
        if frames.count == 2 {
            let overlap = frames[0].maxX + gap - frames[1].minX
            if overlap > 0 {
                let left = max(0, min(frames[0].minX - overlap / 2, width - frames[0].width - gap - frames[1].width))
                frames[0].origin.x = left
                frames[1].origin.x = left + frames[0].width + gap
            }
        }
        return frames
    }
}

struct ValuationNormalSpectrumView: View {
    let low: Double
    let base: Double
    let high: Double
    let latestQuote: ValuationQuoteDTO?
    let currency: String
    let fiftyTwoWeekBounds: ClosedRange<Double>?

    private struct Mark: Identifiable {
        let id: String
        let label: String
        let value: Double
        let kind: String // "lower" | "base" | "upper" | "price"
        let date: String?
    }

    private struct AxisSpec {
        let bounds: ClosedRange<Double>
        let lowerLabel: String?
        let upperLabel: String?
    }

    private var marks: [Mark] {
        var list: [Mark] = []
        if let q = latestQuote, let p = q.price, p.isFinite {
            list.append(Mark(id: "latest", label: "最新参考价", value: p, kind: "price", date: q.priceDate))
        }
        list.append(Mark(id: "n-low", label: "正常下限", value: low, kind: "lower", date: nil))
        list.append(Mark(id: "n-base", label: "基准", value: base, kind: "base", date: nil))
        list.append(Mark(id: "n-high", label: "正常上限", value: high, kind: "upper", date: nil))
        return list.sorted { $0.value < $1.value }
    }

    private var resolvedAxis: AxisSpec {
        let valLow = min(low, min(base, high))
        let valHigh = max(low, max(base, high))
        let quotePrice = latestQuote?.price.flatMap { $0.isFinite ? $0 : nil }

        let rawLower: Double
        let rawUpper: Double
        let lowerLabel: String?
        let upperLabel: String?

        if let fiftyTwoWeekBounds {
            let wLow = fiftyTwoWeekBounds.lowerBound
            let wHigh = fiftyTwoWeekBounds.upperBound

            if valLow < wLow && (quotePrice == nil || valLow <= quotePrice!) {
                rawLower = valLow
                lowerLabel = "估值下限 \(ValuationFormat.perShare(valLow, currency: currency))"
            } else if let p = quotePrice, p < wLow {
                rawLower = p
                lowerLabel = "52 周低点 \(ValuationFormat.perShare(p, currency: currency))"
            } else {
                rawLower = wLow
                lowerLabel = "52 周低点 \(ValuationFormat.perShare(wLow, currency: currency))"
            }

            if valHigh > wHigh && (quotePrice == nil || valHigh >= quotePrice!) {
                rawUpper = valHigh
                upperLabel = "估值上限 \(ValuationFormat.perShare(valHigh, currency: currency))"
            } else if let p = quotePrice, p > wHigh {
                rawUpper = p
                upperLabel = "52 周高点 \(ValuationFormat.perShare(p, currency: currency))"
            } else {
                rawUpper = wHigh
                upperLabel = "52 周高点 \(ValuationFormat.perShare(wHigh, currency: currency))"
            }
        } else {
            rawLower = min(valLow, quotePrice ?? valLow)
            rawUpper = max(valHigh, quotePrice ?? valHigh)
            lowerLabel = nil
            upperLabel = nil
        }

        if rawUpper > rawLower {
            return AxisSpec(bounds: rawLower...rawUpper, lowerLabel: lowerLabel, upperLabel: upperLabel)
        } else {
            let pad = max(abs(rawLower) * 0.05, 1)
            return AxisSpec(bounds: (rawLower - pad)...(rawUpper + pad), lowerLabel: lowerLabel, upperLabel: upperLabel)
        }
    }

    var body: some View {
        let axis = resolvedAxis
        let bounds = axis.bounds
        let span = bounds.upperBound - bounds.lowerBound
        let frac: (Double) -> CGFloat = { value in
            CGFloat(min(max((value - bounds.lowerBound) / span, 0), 1))
        }

        VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Capsule()
                    .fill(DesignTokens.Colors.brand)
                    .frame(width: 3, height: 15)
                    .accessibilityHidden(true)
                Text("12 个月正常经营区间（\(ValuationFormat.currencyName(currency))）")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
            }

            GeometryReader { geo in
                let w = max(0, geo.size.width - 14)
                let bandStart = frac(min(low, high)) * w
                let bandEnd = frac(max(low, high)) * w

                ZStack(alignment: .leading) {
                    // 轨道底色
                    Capsule()
                        .fill(DesignTokens.Colors.fill)
                        .frame(height: 8)

                    // 正常经营区段
                    if bandEnd > bandStart {
                        let bandWidth = min(w, max(6, bandEnd - bandStart))
                        let bandX = min(bandStart, max(0, w - bandWidth))
                        Capsule()
                            .fill(DesignTokens.Colors.chart2.opacity(0.32))
                            .overlay(
                                Capsule()
                                    .strokeBorder(DesignTokens.Colors.chart2.opacity(0.60), lineWidth: 1)
                            )
                            .frame(width: bandWidth, height: 8)
                            .offset(x: bandX)
                    }

                    // 标记点
                    ForEach(marks.filter { bounds.contains($0.value) }) { mark in
                        let x = frac(mark.value) * w
                        if mark.kind == "price" {
                            RoundedRectangle(cornerRadius: 1.5)
                                .fill(DesignTokens.Colors.textPrimary)
                                .frame(width: 3, height: 20)
                                .offset(x: x - 1.5)
                        } else if mark.kind == "base" {
                            Circle()
                                .fill(DesignTokens.Colors.brand)
                                .frame(width: 13, height: 13)
                                .overlay(Circle().stroke(DesignTokens.Colors.canvas, lineWidth: 2))
                                .offset(x: x - 6.5)
                        } else {
                            Circle()
                                .fill(DesignTokens.Colors.chart2)
                                .frame(width: 10, height: 10)
                                .overlay(Circle().stroke(DesignTokens.Colors.canvas, lineWidth: 2))
                                .offset(x: x - 5)
                        }
                    }
                }
                .frame(width: w, height: 22)
                .padding(.horizontal, 7)
            }
            .frame(height: 22)

            SpectrumEndpointLabels(fractions: [frac(low), frac(high)]) {
                endpoint("下限", value: low)
                endpoint("上限", value: high)
            }

            if let lowerLabel = axis.lowerLabel, let upperLabel = axis.upperLabel {
                HStack {
                    Text(lowerLabel)
                    Spacer(minLength: 8)
                    Text(upperLabel)
                        .multilineTextAlignment(.trailing)
                }
                .font(.caption2.monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textSecondary)
            }

            // 紧凑两列图例（对齐网页移动端 .val-spec-legend）
            LazyVGrid(
                columns: [
                    GridItem(.flexible(minimum: 130), alignment: .leading),
                    GridItem(.flexible(minimum: 130), alignment: .leading)
                ],
                alignment: .leading,
                spacing: 6
            ) {
                ForEach(marks.filter { $0.kind == "price" || $0.kind == "base" }) { mark in
                    HStack(spacing: 5) {
                        if mark.kind == "price" {
                            RoundedRectangle(cornerRadius: 1)
                                .fill(DesignTokens.Colors.textPrimary)
                                .frame(width: 3, height: 10)
                        } else {
                            Circle()
                                .fill(mark.kind == "base" ? DesignTokens.Colors.brand : DesignTokens.Colors.chart2)
                                .frame(width: 7, height: 7)
                        }
                        Text(mark.label)
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Text(ValuationFormat.perShare(mark.value, currency: currency))
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        if let date = mark.date {
                            Text(date)
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                    }
                }
            }
        }
    }

    private func endpoint(_ label: String, value: Double) -> some View {
        Text(value, format: .number.precision(.fractionLength(2)))
            .font(.caption2.weight(.semibold).monospacedDigit())
            .foregroundStyle(DesignTokens.Colors.chart2)
            .lineLimit(1)
            .minimumScaleFactor(0.65)
            .accessibilityLabel(label + " " + ValuationFormat.perShare(value, currency: currency))
    }

}

// MARK: - 3. 实时股价合理范围评估日线 K 线 + 动态估值上下限图（对齐 ValuationCharts.tsx LivePriceValuationTool）

struct LivePriceValuationChartView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    let report: ValuationReportDTO
    let model: ValuationModelDTO
    let guide: ValuationPriceGuideDTO?
    let versions: [ValuationVersionSummaryDTO]

    @State private var hoveredIndex: Int? = nil

    private struct Checkpoint {
        let date: String
        let generatedAt: String
        let low: Double
        let mid: Double
        let high: Double
    }

    private struct TimelinePoint {
        let time: String
        let low: Double
        let mid: Double
        let high: Double
    }

    private var symbol: String {
        report.ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }

    private var market: LiveMarketDailyDTO? {
        store.marketDailyByTicker[symbol]
    }

    private var marketStatus: String {
        store.marketDailyStatusByTicker[symbol] ?? "loading"
    }

    private var currentBounds: (low: Double, mid: Double, high: Double)? {
        guard let fair = model.fairValueRange, fair.status == "available",
              let low = fair.low, let base = fair.base, let high = fair.high,
              low.isFinite, base.isFinite, high.isFinite else { return nil }
        return (low, base, high)
    }

    private func buildTimeline(bars: [DailyPriceBarDTO], bounds: (low: Double, mid: Double, high: Double)) -> [TimelinePoint] {
        guard !bars.isEmpty else { return [] }
        let reportGen = report.generatedAt ?? ""
        var byDate: [String: Checkpoint] = [:]
        func put(_ cp: Checkpoint) {
            if let prev = byDate[cp.date], cp.generatedAt < prev.generatedAt { return }
            byDate[cp.date] = cp
        }

        for v in versions {
            if v.reportStatus != "ready" { continue }
            if !reportGen.isEmpty, v.generatedAt > reportGen { continue }
            guard let range = v.normalRange, range.low.isFinite, range.base.isFinite, range.high.isFinite else { continue }
            let date = String((v.researchAsOf.isEmpty ? v.generatedAt : v.researchAsOf).prefix(10))
            if date.count == 10 {
                put(Checkpoint(date: date, generatedAt: v.generatedAt, low: range.low, mid: range.base, high: range.high))
            }
        }

        let currentVer = versions.first { $0.versionId == report.versionId }
        let curRaw = currentVer?.researchAsOf ?? report.researchAsOf ?? report.generatedAt ?? ""
        let curDate = String(curRaw.prefix(10))
        if curDate.count == 10 {
            put(Checkpoint(date: curDate, generatedAt: reportGen, low: bounds.low, mid: bounds.mid, high: bounds.high))
        }

        let checkpoints = byDate.values.sorted { $0.date < $1.date }
        guard !checkpoints.isEmpty, let lastBarDate = bars.last?.time else { return [] }

        var effectiveByDate: [String: Checkpoint] = [:]
        for cp in checkpoints {
            let eff = cp.date > lastBarDate ? lastBarDate : cp.date
            if let prev = effectiveByDate[eff], cp.generatedAt < prev.generatedAt { continue }
            effectiveByDate[eff] = Checkpoint(date: eff, generatedAt: cp.generatedAt, low: cp.low, mid: cp.mid, high: cp.high)
        }
        let ordered = effectiveByDate.values.sorted { $0.date < $1.date }

        var result: [TimelinePoint] = []
        var idx = 0
        for bar in bars {
            while idx + 1 < ordered.count && ordered[idx + 1].date <= bar.time {
                idx += 1
            }
            let active = ordered[idx]
            result.append(TimelinePoint(time: bar.time, low: active.low, mid: active.mid, high: active.high))
        }
        return result
    }

    var body: some View {
        if let bounds = currentBounds {
            let bars = market?.bars ?? []
            let timeline = buildTimeline(bars: bars, bounds: bounds)
            let activeIdx = hoveredIndex.flatMap { ($0 >= 0 && $0 < bars.count) ? $0 : nil } ?? (bars.isEmpty ? nil : bars.count - 1)
            let activeBar = activeIdx.map { bars[$0] }
            let activePoint = activeIdx.flatMap { $0 < timeline.count ? timeline[$0] : nil }

            let prevClose: Double? = {
                guard let idx = activeIdx else { return market?.previousClose }
                if hoveredIndex != nil {
                    return idx > 0 ? bars[idx - 1].close : nil
                }
                return market?.previousClose ?? (bars.count >= 2 ? bars[bars.count - 2].close : nil)
            }()
            let shownPrice = activeBar?.close ?? market?.livePrice ?? guide?.quote?.price ?? report.quote?.price ?? model.range?.price
            let dayChange: Double? = {
                guard let s = shownPrice, let p = prevClose, p > 0 else { return nil }
                return (s - p) / p
            }()

            ZStack(alignment: .topLeading) {
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(DesignTokens.Colors.surface)

                if !bars.isEmpty, !timeline.isEmpty {
                    candlestickCanvas(bars: bars, timeline: timeline)
                        .padding(.top, activeBar != nil ? 48 : 8)
                        .padding(.bottom, 4)
                } else if marketStatus == "loading" {
                    Text("正在读取实时日线行情…")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else {
                    Text("暂无法读取实时日线行情")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }

                if let bar = activeBar {
                    hudOverlay(bar: bar, dayChange: dayChange, point: activePoint)
                        .padding(.top, 8)
                        .padding(.leading, 10)
                        .padding(.trailing, 10)
                }
            }
            .frame(height: 310)
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
            )
        }
    }

    private func hudOverlay(bar: DailyPriceBarDTO, dayChange: Double?, point: TimelinePoint?) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 6) {
                Text(bar.time)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                if let chg = dayChange {
                    Text(ValuationFormat.signedPct(chg))
                        .fontWeight(.semibold)
                        .foregroundStyle(chg > 0 ? DesignTokens.Colors.financialUp : (chg < 0 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary))
                }
                if let point {
                    Text("·")
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    Text("当日合理范围")
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    Text(String(format: "%.2f–%.2f", point.low, point.high))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .fontWeight(.medium)
                }
            }
            .lineLimit(1)
            .minimumScaleFactor(0.85)

            HStack(spacing: 8) {
                ohlcItem("开", bar.open)
                ohlcItem("高", bar.high)
                ohlcItem("低", bar.low)
                ohlcItem("收", bar.close, bold: true)
            }
            .lineLimit(1)
            .minimumScaleFactor(0.85)
        }
        .font(.caption2.monospacedDigit())
        .padding(.horizontal, 8)
        .padding(.vertical, 5)
        .background(
            RoundedRectangle(cornerRadius: 6, style: .continuous)
                .fill(DesignTokens.Colors.surface.opacity(0.88))
        )
    }

    private func ohlcItem(_ label: String, _ val: Double, bold: Bool = false) -> some View {
        HStack(spacing: 2) {
            Text(label)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(String(format: "%.2f", val))
                .fontWeight(bold ? .semibold : .regular)
                .foregroundStyle(bold ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
        }
    }

    private func candlestickCanvas(bars: [DailyPriceBarDTO], timeline: [TimelinePoint]) -> some View {
        GeometryReader { geo in
            let w = geo.size.width
            let h = geo.size.height
            let rightAxisW: CGFloat = 52
            let bottomAxisH: CGFloat = 20
            let plotW = max(1, w - rightAxisW - 8)
            let plotH = max(1, h - bottomAxisH - 8)
            let plotLeft: CGFloat = 6
            let plotTop: CGFloat = 4

            let allPrices = bars.flatMap { [$0.low, $0.high] } + timeline.flatMap { [$0.low, $0.high] }
            let rawMin = allPrices.min() ?? 0
            let rawMax = allPrices.max() ?? 1
            let rawSpan = max(rawMax - rawMin, 1)
            let minP = rawMin - rawSpan * 0.12
            let maxP = rawMax + rawSpan * 0.12
            let pSpan = max(maxP - minP, 1)

            let xOf: (Int) -> CGFloat = { idx in
                guard bars.count > 1 else { return plotLeft + plotW / 2 }
                return plotLeft + (CGFloat(idx) / CGFloat(bars.count - 1)) * (plotW - 10) + 5
            }
            let yOf: (Double) -> CGFloat = { price in
                plotTop + CGFloat((maxP - price) / pSpan) * plotH
            }

            Canvas { ctx, _ in
                // 水平网格线 + 右侧价格轴
                let gridCount = 4
                for i in 0...gridCount {
                    let frac = Double(i) / Double(gridCount)
                    let price = maxP - frac * pSpan
                    let y = yOf(price)
                    var line = Path()
                    line.move(to: CGPoint(x: plotLeft, y: y))
                    line.addLine(to: CGPoint(x: plotLeft + plotW, y: y))
                    ctx.stroke(line, with: .color(DesignTokens.Colors.chartGrid), lineWidth: 1)

                    let label = Text(String(format: "%.1f", price))
                        .font(.system(size: 11).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    ctx.draw(label, at: CGPoint(x: plotLeft + plotW + 6, y: y), anchor: .leading)
                }

                // 淡绿色半透明合理估值走廊
                if timeline.count >= 2 {
                    var corridor = Path()
                    corridor.move(to: CGPoint(x: xOf(0), y: yOf(timeline[0].high)))
                    for i in 1..<timeline.count {
                        corridor.addLine(to: CGPoint(x: xOf(i), y: yOf(timeline[i].high)))
                    }
                    for i in stride(from: timeline.count - 1, through: 0, by: -1) {
                        corridor.addLine(to: CGPoint(x: xOf(i), y: yOf(timeline[i].low)))
                    }
                    corridor.closeSubpath()
                    ctx.fill(corridor, with: .color(DesignTokens.Colors.bandFill))

                    // 上限折线（实线红）
                    var upperPath = Path()
                    upperPath.move(to: CGPoint(x: xOf(0), y: yOf(timeline[0].high)))
                    for i in 1..<timeline.count {
                        upperPath.addLine(to: CGPoint(x: xOf(i), y: yOf(timeline[i].high)))
                    }
                    ctx.stroke(upperPath, with: .color(DesignTokens.Colors.financialDown), lineWidth: 1.8)

                    // 下限折线（实线绿）
                    var lowerPath = Path()
                    lowerPath.move(to: CGPoint(x: xOf(0), y: yOf(timeline[0].low)))
                    for i in 1..<timeline.count {
                        lowerPath.addLine(to: CGPoint(x: xOf(i), y: yOf(timeline[i].low)))
                    }
                    ctx.stroke(lowerPath, with: .color(DesignTokens.Colors.financialUp), lineWidth: 1.8)

                    // 右轴最新上下限标签
                    if let last = timeline.last {
                        drawPricePill(ctx: ctx, text: String(format: "%.1f", last.high), y: yOf(last.high), x: plotLeft + plotW + 2, bg: DesignTokens.Colors.financialDown)
                        drawPricePill(ctx: ctx, text: String(format: "%.1f", last.low), y: yOf(last.low), x: plotLeft + plotW + 2, bg: DesignTokens.Colors.financialUp)
                    }
                }

                // 日线蜡烛图
                let stepX = bars.count > 1 ? (plotW - 10) / CGFloat(bars.count - 1) : 6
                let bodyW = max(1.5, min(6, stepX * 0.65))
                for (i, bar) in bars.enumerated() {
                    let x = xOf(i)
                    let isUp = bar.close >= bar.open
                    let col = isUp ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown

                    var wick = Path()
                    wick.move(to: CGPoint(x: x, y: yOf(bar.high)))
                    wick.addLine(to: CGPoint(x: x, y: yOf(bar.low)))
                    ctx.stroke(wick, with: .color(col), lineWidth: 1)

                    let yOpen = yOf(bar.open)
                    let yClose = yOf(bar.close)
                    let bodyRect = CGRect(
                        x: x - bodyW / 2,
                        y: min(yOpen, yClose),
                        width: bodyW,
                        height: max(1.2, abs(yClose - yOpen))
                    )
                    ctx.fill(Path(bodyRect), with: .color(col))
                }

                // 底部日期刻度（首 / 中 / 尾）
                let tickIndices = Array(Set([0, bars.count / 2, max(0, bars.count - 1)])).sorted()
                for idx in tickIndices where idx < bars.count {
                    let x = xOf(idx)
                    let label = Text(String(bars[idx].time.dropFirst(2)))
                        .font(.system(size: 11).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    let anchor: UnitPoint = idx == 0 ? .topLeading : (idx == bars.count - 1 ? .topTrailing : .top)
                    ctx.draw(label, at: CGPoint(x: x, y: plotTop + plotH + 4), anchor: anchor)
                }

                // 十字光标（拖动时）
                if let hi = hoveredIndex, hi >= 0, hi < bars.count {
                    let x = xOf(hi)
                    let y = yOf(bars[hi].close)
                    var vLine = Path()
                    vLine.move(to: CGPoint(x: x, y: plotTop))
                    vLine.addLine(to: CGPoint(x: x, y: plotTop + plotH))
                    ctx.stroke(vLine, with: .color(DesignTokens.Colors.border), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))

                    var hLine = Path()
                    hLine.move(to: CGPoint(x: plotLeft, y: y))
                    hLine.addLine(to: CGPoint(x: plotLeft + plotW, y: y))
                    ctx.stroke(hLine, with: .color(DesignTokens.Colors.border), style: StrokeStyle(lineWidth: 1, dash: [3, 3]))
                }
            }
            .contentShape(Rectangle())
            .gesture(
                DragGesture(minimumDistance: 0)
                    .onChanged { value in
                        guard bars.count > 1 else { return }
                        let rel = (value.location.x - plotLeft - 5) / max(1, plotW - 10)
                        let idx = Int((rel * CGFloat(bars.count - 1)).rounded())
                        hoveredIndex = min(max(idx, 0), bars.count - 1)
                    }
                    .onEnded { _ in
                        hoveredIndex = nil
                    }
            )
            .accessibilityElement(children: .ignore)
            .accessibilityLabel("实时股价与合理估值区间日线图")
            .accessibilityValue(chartAccessibilityValue(bars: bars, timeline: timeline))
            .accessibilityHint("上下轻扫可切换查看不同交易日的股价与估值区间")
            .accessibilityAdjustableAction { direction in
                guard !bars.isEmpty else { return }
                let current = hoveredIndex ?? (bars.count - 1)
                switch direction {
                case .increment:
                    hoveredIndex = min(bars.count - 1, current + 1)
                case .decrement:
                    hoveredIndex = max(0, current - 1)
                @unknown default:
                    break
                }
            }
        }
    }

    private func chartAccessibilityValue(bars: [DailyPriceBarDTO], timeline: [TimelinePoint]) -> String {
        guard !bars.isEmpty else { return "暂无行情数据" }
        let idx = hoveredIndex.flatMap { ($0 >= 0 && $0 < bars.count) ? $0 : nil } ?? (bars.count - 1)
        let bar = bars[idx]
        var summary = "\(bar.time)，收盘 \(String(format: "%.2f", bar.close))"
        if idx < timeline.count {
            let pt = timeline[idx]
            summary += "，当日合理范围 \(String(format: "%.2f", pt.low)) 至 \(String(format: "%.2f", pt.high))"
        }
        return summary
    }

    private func drawPricePill(ctx: GraphicsContext, text: String, y: CGFloat, x: CGFloat, bg: Color) {
        let rect = CGRect(x: x, y: y - 8.5, width: 48, height: 17)
        ctx.fill(Path(roundedRect: rect, cornerRadius: 3), with: .color(bg))
        let label = Text(text)
            .font(.system(size: 11, weight: .semibold).monospacedDigit())
            .foregroundStyle(colorScheme == .dark ? Color.black : Color.white)
        ctx.draw(label, at: CGPoint(x: x + 24, y: y), anchor: .center)
    }
}

// MARK: - 4. 逐年营收 / 资本开支 / 自由现金流路径图 + 粘性首列表格（对齐 ValuationCharts.tsx YearlyTrajectory）

struct YearlyTrajectoryView: View {
    let yearly: [ValuationYearRowDTO]
    let currency: String
    let explicitCapital: Bool
    let normalization: [Double]?

    private func capVal(_ row: ValuationYearRowDTO) -> Double {
        explicitCapital ? (row.capex ?? 0) : (row.reinvestment ?? 0)
    }

    private var hasNegative: Bool {
        yearly.contains { $0.cashFlow < 0 || capVal($0) < 0 || ($0.revenue ?? 0) < 0 }
    }

    private var adjusted: Bool {
        normalization?.contains { $0 != 0 } ?? false
    }

    var body: some View {
        if !yearly.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                // 图例与单位
                HStack(alignment: .center) {
                    HStack(spacing: 10) {
                        legendItem(color: DesignTokens.Colors.chart1, label: "营收")
                        legendItem(color: DesignTokens.Colors.chart3, label: explicitCapital ? "资本开支" : "再投资")
                        legendItem(color: DesignTokens.Colors.financialUp, label: "企业自由现金流 (+)")
                        if hasNegative {
                            legendItem(color: DesignTokens.Colors.financialDown, label: "企业自由现金流 (−)")
                        }
                    }
                    Spacer()
                }
                Text(ValuationFormat.axisUnit(currency: currency))
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)

                // 分组柱状图
                groupedBarChart
                    .frame(height: 185)
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("逐年营收、\(explicitCapital ? "资本开支" : "再投资")与自由现金流柱状图")
                    .accessibilityValue("共 \(yearly.count) 年预测，详细数据见下方表格")

                // 粘性首列横向滚动明细表
                yearlyTable
            }
        }
    }

    private func legendItem(color: Color, label: String) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 2)
                .fill(color)
                .frame(width: 8, height: 8)
            Text(label)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
    }

    private var groupedBarChart: some View {
        let allVals: [Double] = yearly.flatMap { [$0.revenue ?? 0.0, capVal($0), $0.cashFlow] }
        let minV = min(0.0, allVals.min() ?? 0.0)
        let maxV = max(0.0, allVals.max() ?? 0.0)
        let span = max(maxV - minV, 1)
        let padMax = maxV + span * 0.08
        let padMin = minV < 0 ? minV - span * 0.08 : 0
        let totalSpan = max(padMax - padMin, 1)
        let ticks: [Double] = [padMax, (padMax > 0 && padMin < 0) ? 0 : padMax * 0.5, padMin < 0 ? padMin : 0]

        return Canvas { ctx, size in
            let ml: CGFloat = 46
            let mr: CGFloat = 8
            let mt: CGFloat = 10
            let mb: CGFloat = 22
            let plotW = max(1, size.width - ml - mr)
            let plotH = max(1, size.height - mt - mb)
            let yOf: (Double) -> CGFloat = { v in
                mt + CGFloat((padMax - v) / totalSpan) * plotH
            }
            let yZero = yOf(0)

            for t in ticks {
                let y = yOf(t)
                let isZero = abs(t) < 1e-6
                var line = Path()
                line.move(to: CGPoint(x: ml, y: y))
                line.addLine(to: CGPoint(x: size.width - mr, y: y))
                ctx.stroke(
                    line,
                    with: .color(isZero ? DesignTokens.Colors.grid : DesignTokens.Colors.hairline),
                    style: isZero ? StrokeStyle(lineWidth: 1) : StrokeStyle(lineWidth: 1, dash: [3, 3])
                )
                let label = Text(ValuationFormat.axisNumber(t))
                    .font(.system(size: 11).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                ctx.draw(label, at: CGPoint(x: ml - 6, y: y), anchor: .trailing)
            }

            let groupW = plotW / CGFloat(yearly.count)
            let barW = min(12, max(4, (groupW - 10) / 3))

            func drawBar(_ v: Double, x: CGFloat, color: Color) {
                let yTop = v >= 0 ? yOf(v) : yZero
                let h = max(1.5, abs(yOf(v) - yZero))
                let rect = CGRect(x: x, y: yTop, width: barW, height: h)
                ctx.fill(Path(roundedRect: rect, cornerRadius: 2), with: .color(color))
            }

            for (idx, row) in yearly.enumerated() {
                let cx = ml + CGFloat(idx) * groupW + groupW / 2
                drawBar(row.revenue ?? 0, x: cx - barW * 1.6, color: DesignTokens.Colors.chart1)
                drawBar(capVal(row), x: cx - barW * 0.5, color: DesignTokens.Colors.chart3)
                drawBar(
                    row.cashFlow,
                    x: cx + barW * 0.6,
                    color: row.cashFlow >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown
                )
                let xLabel = Text("第\(row.year)年")
                    .font(.system(size: 11))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                ctx.draw(xLabel, at: CGPoint(x: cx, y: size.height - 8), anchor: .center)
            }
        }
    }

    private var yearlyTable: some View {
        let colW: CGFloat = 88
        let firstColW: CGFloat = 62

        return HStack(alignment: .top, spacing: 0) {
            // 粘性首列：年份
            VStack(alignment: .leading, spacing: 0) {
                tableHeaderCell("年份", width: firstColW, alignment: .leading)
                ForEach(yearly) { row in
                    Text("第 \(row.year) 年")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .frame(width: firstColW, height: 32, alignment: .leading)
                        .overlay(alignment: .bottom) {
                            Divider().overlay(DesignTokens.Colors.hairline)
                        }
                }
            }

            // 横向可滚动数值列
            ScrollView(.horizontal, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        tableHeaderCell("营收", width: colW)
                        tableHeaderCell("税后经营利润", width: colW + 8)
                        if explicitCapital {
                            tableHeaderCell("资本开支", width: colW)
                            tableHeaderCell("折旧摊销", width: colW)
                            tableHeaderCell("营运资本变动", width: colW + 8)
                        } else {
                            tableHeaderCell("再投资", width: colW)
                        }
                        if adjusted {
                            tableHeaderCell("调整", width: colW)
                        }
                        tableHeaderCell("企业自由现金流", width: colW + 14)
                    }

                    ForEach(yearly) { row in
                        HStack(spacing: 0) {
                            tableValueCell(ValuationFormat.compactMoney(row.revenue, currency: currency), width: colW)
                            tableValueCell(ValuationFormat.compactMoney(row.nopat, currency: currency), width: colW + 8)
                            if explicitCapital {
                                tableValueCell(ValuationFormat.compactMoney(row.capex, currency: currency), width: colW)
                                tableValueCell(ValuationFormat.compactMoney(row.depreciation, currency: currency), width: colW)
                                tableValueCell(ValuationFormat.compactMoney(row.workingCapitalChange, currency: currency), width: colW + 8)
                            } else {
                                tableValueCell(ValuationFormat.compactMoney(row.reinvestment, currency: currency), width: colW)
                            }
                            if adjusted {
                                let normVal = (normalization != nil && row.year >= 1 && row.year <= normalization!.count) ? normalization![row.year - 1] : nil
                                tableValueCell(ValuationFormat.compactMoney(normVal, currency: currency), width: colW)
                            }
                            tableValueCell(
                                ValuationFormat.compactMoney(row.cashFlow, currency: currency),
                                width: colW + 14,
                                color: row.cashFlow >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown,
                                bold: true
                            )
                        }
                        .overlay(alignment: .bottom) {
                            Divider().overlay(DesignTokens.Colors.hairline)
                        }
                    }
                }
            }
        }
    }

    private func tableHeaderCell(_ title: String, width: CGFloat, alignment: Alignment = .trailing) -> some View {
        Text(title)
            .font(.caption2.weight(.medium))
            .foregroundStyle(DesignTokens.Colors.textSecondary)
            .frame(width: width, height: 30, alignment: alignment)
            .overlay(alignment: .bottom) {
                Divider().overlay(DesignTokens.Colors.border)
            }
    }

    private func tableValueCell(_ text: String, width: CGFloat, color: Color = DesignTokens.Colors.textPrimary, bold: Bool = false) -> some View {
        Text(text)
            .font(.caption.weight(bold ? .semibold : .regular).monospacedDigit())
            .foregroundStyle(color)
            .lineLimit(1)
            .minimumScaleFactor(0.85)
            .frame(width: width, height: 32, alignment: .trailing)
    }
}
