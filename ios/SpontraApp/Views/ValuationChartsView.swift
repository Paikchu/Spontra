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

// MARK: - 5. 多方法交叉校验（Football Field 图：DCF / 远期 EV/EBITDA / 远期 P/E）

struct ValuationFootballFieldChartView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let methods: [ValuationMethodDTO]
    let triangulation: ValuationTriangulationDTO?
    var gates: [ValuationGateDTO]? = nil
    let referencePrice: Double?
    let consensus: ValuationConsensusDTO?
    let currency: String

    private enum WeightPreset: String, CaseIterable, Identifiable {
        case judged = "评审权重"
        case pureDcf = "纯 DCF"
        case equal = "均权对照"
        var id: String { rawValue }
    }
    @State private var weightPreset: WeightPreset = .judged

    private static let canonicalOrder = ["dcf", "ev_ebitda_forward", "pe_forward"]

    private struct RowItem: Identifiable {
        let id: String
        let title: String
        let weight: Double?
        let low: Double?
        let base: Double?
        let high: Double?
        let basis: String?
        let isComposite: Bool

        var hasAnyValue: Bool {
            [low, base, high].compactMap { $0 }.contains(where: \.isFinite)
        }
    }

    private var applicableMethods: [ValuationMethodDTO] {
        methods.filter { m in
            guard let lo = m.low, let base = m.base, let hi = m.high else { return false }
            return lo.isFinite && base.isFinite && hi.isFinite
        }
    }

    private func previewWeight(for method: ValuationMethodDTO) -> Double? {
        let applicable = applicableMethods
        switch weightPreset {
        case .judged:
            switch method.method {
            case "dcf": return triangulation?.weights?.dcf ?? method.weight
            case "ev_ebitda_forward": return triangulation?.weights?.evEbitdaForward ?? method.weight
            case "pe_forward": return triangulation?.weights?.peForward ?? method.weight
            default: return method.weight
            }
        case .pureDcf:
            guard applicable.contains(where: { $0.method == method.method }) else { return 0 }
            if applicable.contains(where: { $0.method == "dcf" }) {
                return method.method == "dcf" ? 1.0 : 0.0
            }
            return 1.0 / Double(max(applicable.count, 1))
        case .equal:
            guard applicable.contains(where: { $0.method == method.method }) else { return 0 }
            return 1.0 / Double(max(applicable.count, 1))
        }
    }

    private var previewComposite: (low: Double, base: Double, high: Double)? {
        if weightPreset == .judged,
           let tri = triangulation,
           let lo = tri.low, let base = tri.base, let hi = tri.high,
           lo.isFinite, base.isFinite, hi.isFinite {
            return (lo, base, hi)
        }
        let pairs = applicableMethods.compactMap { m -> (ValuationMethodDTO, Double)? in
            guard let w = previewWeight(for: m), w > 0 else { return nil }
            return (m, w)
        }
        let total = pairs.reduce(0.0) { $0 + $1.1 }
        guard total > 0 else { return nil }
        let lo = pairs.reduce(0.0) { $0 + ($1.1 / total) * ($1.0.low ?? 0) }
        let base = pairs.reduce(0.0) { $0 + ($1.1 / total) * ($1.0.base ?? 0) }
        let hi = pairs.reduce(0.0) { $0 + ($1.1 / total) * ($1.0.high ?? 0) }
        guard lo.isFinite, base.isFinite, hi.isFinite else { return nil }
        return (lo, base, hi)
    }

    private var orderedRows: [RowItem] {
        let sortedMethods = methods.sorted { lhs, rhs in
            let li = Self.canonicalOrder.firstIndex(of: lhs.method) ?? 99
            let ri = Self.canonicalOrder.firstIndex(of: rhs.method) ?? 99
            return li < ri
        }

        var rows: [RowItem] = sortedMethods.map { m in
            let title = ValuationFormat.methodLabel(m.method)
            return RowItem(
                id: m.method,
                title: title == m.method ? (m.label ?? m.method) : title,
                weight: previewWeight(for: m),
                low: m.low.flatMap { $0.isFinite ? $0 : nil },
                base: m.base.flatMap { $0.isFinite ? $0 : nil },
                high: m.high.flatMap { $0.isFinite ? $0 : nil },
                basis: m.basis,
                isComposite: false
            )
        }

        if let comp = previewComposite {
            rows.append(
                RowItem(
                    id: "__composite__",
                    title: weightPreset == .judged ? "多方法加权综合" : "本地权重预览（\(weightPreset.rawValue)）",
                    weight: 1.0,
                    low: comp.low,
                    base: comp.base,
                    high: comp.high,
                    basis: nil,
                    isComposite: true
                )
            )
        }
        return rows
    }

    private var buildPhaseCallout: String? {
        if let gate = gates?.first(where: { $0.key == "build_phase_multiple_distortion" && $0.status != "pass" }),
           let detail = gate.detail, !detail.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return ValuationProse.readerText(detail)
        }
        guard let dcf = methods.first(where: { $0.method == "dcf" })?.base, dcf.isFinite, dcf > 0,
              let ev = methods.first(where: { $0.method == "ev_ebitda_forward" })?.base, ev.isFinite, ev > 0 else {
            return nil
        }
        let diffRatio = (ev - dcf) / dcf
        guard abs(diffRatio) > 0.25 else { return nil }
        let direction = diffRatio > 0 ? "高于" : "低于"
        return "远期 EV/EBITDA 基准（\(ValuationFormat.perShare(ev, currency: currency))）较 DCF（\(ValuationFormat.perShare(dcf, currency: currency))）\(direction) \(ValuationFormat.pct(abs(diffRatio), digits: 0))，因未调整 EV/EBITDA 不直接扣除预测期后段的持续资本开支负担，阅读时可切换上方权重对照灵敏度。"
    }

    private var domainBounds: ClosedRange<Double>? {
        var values: [Double] = []
        for row in orderedRows {
            if let v = row.low { values.append(v) }
            if let v = row.base { values.append(v) }
            if let v = row.high { values.append(v) }
        }
        if let p = referencePrice, p.isFinite, p > 0 { values.append(p) }
        if let c = consensus?.mean, c.isFinite, c > 0 { values.append(c) }
        guard let rawMin = values.min(), let rawMax = values.max() else { return nil }
        let span = max(rawMax - rawMin, max(abs(rawMax) * 0.1, 1.0))
        let pad = span * 0.08
        return max(0, rawMin - pad)...(rawMax + pad)
    }

    var body: some View {
        let rows = orderedRows
        if let bounds = domainBounds, !rows.isEmpty {
            let span = max(bounds.upperBound - bounds.lowerBound, 1e-6)
            let frac: (Double) -> CGFloat = { v in
                CGFloat(min(max((v - bounds.lowerBound) / span, 0), 1))
            }

            VStack(alignment: .leading, spacing: 12) {
                // 顶部图例与参考价说明
                FlowLegendRow {
                    legendDot(color: DesignTokens.Colors.brand, label: "方法基准")
                    if let ref = referencePrice, ref.isFinite {
                        legendLine(color: DesignTokens.Colors.textPrimary, label: "参考价 \(ValuationFormat.perShare(ref, currency: currency))")
                    }
                    if let cons = consensus, cons.mean.isFinite {
                        legendDot(color: DesignTokens.Colors.chart3, label: "卖方均值 \(ValuationFormat.perShare(cons.mean, currency: currency))")
                    }
                }

                if applicableMethods.count >= 2 {
                    VStack(alignment: .leading, spacing: 6) {
                        Picker("权重视角", selection: $weightPreset) {
                            ForEach(WeightPreset.allCases) { preset in
                                Text(preset.rawValue).tag(preset)
                            }
                        }
                        .pickerStyle(.segmented)
                        .sensoryFeedback(.selection, trigger: weightPreset)

                        if weightPreset != .judged, let comp = previewComposite {
                            let refDelta = referencePrice.flatMap { $0 > 0 ? (comp.base / $0 - 1) : nil }
                            HStack(spacing: 6) {
                                Text("本地权重对照预览（不改变发布基准）")
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                if let refDelta {
                                    Text("· 较参考价 \(ValuationFormat.signedPct(refDelta))")
                                        .font(.caption2.weight(.medium).monospacedDigit())
                                        .foregroundStyle(refDelta >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                                }
                            }
                        }
                    }
                }

                // 各方法横条
                VStack(alignment: .leading, spacing: 10) {
                    ForEach(rows) { row in
                        if row.isComposite {
                            Divider().overlay(DesignTokens.Colors.hairline)
                                .padding(.vertical, 2)
                        }
                        footballRow(row: row, frac: frac)
                    }
                }
                .padding(.vertical, 12)
                .padding(.horizontal, 12)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(DesignTokens.Colors.surface)
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
                        )
                )

                // 刻度范围注记
                HStack {
                    Text(ValuationFormat.perShare(bounds.lowerBound, currency: currency))
                    Spacer()
                    Text(ValuationFormat.perShare(bounds.upperBound, currency: currency))
                }
                .font(.caption2.monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .padding(.horizontal, 4)

                // 离散度与建设期倍数提示
                if let callout = buildPhaseCallout {
                    HStack(alignment: .top, spacing: 8) {
                        Image(systemName: "info.circle.fill")
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.financialShift)
                            .padding(.top, 2)
                            .accessibilityHidden(true)
                        Text(callout)
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(.horizontal, 10)
                    .padding(.vertical, 8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(
                        RoundedRectangle(cornerRadius: 8, style: .continuous)
                            .fill(DesignTokens.Colors.financialShift.opacity(0.09))
                            .overlay(
                                RoundedRectangle(cornerRadius: 8, style: .continuous)
                                    .strokeBorder(DesignTokens.Colors.financialShift.opacity(0.28), lineWidth: 1)
                            )
                    )
                }

                if let dispersion = triangulation?.dispersion, dispersion.isFinite {
                    if dispersion > 2.0 {
                        HStack(alignment: .top, spacing: 8) {
                            Image(systemName: "exclamationmark.triangle.fill")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.financialShift)
                                .padding(.top, 2)
                                .accessibilityHidden(true)
                            Text("方法间基准估值离散度达 \(String(format: "%.2fx", dispersion))（高于 2.0x 警戒线），不同估值框架对盈利或折现假设分歧较大，应重点审视各方法权重理由。")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .lineSpacing(3)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .padding(.horizontal, 10)
                        .padding(.vertical, 8)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(DesignTokens.Colors.financialShift.opacity(0.10))
                                .overlay(
                                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                                        .strokeBorder(DesignTokens.Colors.financialShift.opacity(0.30), lineWidth: 1)
                                )
                        )
                    } else {
                        Text("方法间基准离散度 \(String(format: "%.2fx", dispersion))（2.0x 以内，交叉校验收敛）")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                }
            }
        }
    }

    private func footballRow(row: RowItem, frac: @escaping (Double) -> CGFloat) -> some View {
        let headerLayout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 3))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))

        let rangeLabel: String = {
            if let lo = row.low, let hi = row.high {
                return ValuationFormat.range(
                    ValuationFormat.perShare(lo, currency: currency),
                    ValuationFormat.perShare(hi, currency: currency)
                )
            }
            if let base = row.base {
                return ValuationFormat.perShare(base, currency: currency)
            }
            return "暂不适用"
        }()

        let accessibleSummary: String = {
            var parts = [row.title]
            if let w = row.weight, !row.isComposite {
                parts.append("权重 \(ValuationFormat.pct(w, digits: 0))")
            }
            if let base = row.base {
                parts.append("基准 \(ValuationFormat.perShare(base, currency: currency))")
            }
            if row.low != nil && row.high != nil {
                parts.append("区间 \(rangeLabel)")
            } else if !row.hasAnyValue {
                parts.append("暂不适用")
            }
            return parts.joined(separator: "，")
        }()

        return VStack(alignment: .leading, spacing: 6) {
            headerLayout {
                HStack(spacing: 6) {
                    Text(row.title)
                        .font(.caption.weight(row.isComposite ? .bold : .semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    if let w = row.weight, w.isFinite, !row.isComposite {
                        Text("权重 \(ValuationFormat.pct(w, digits: 0))")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(DesignTokens.Colors.elevated, in: Capsule())
                    }
                }
                if !typeSize.isAccessibilitySize {
                    Spacer(minLength: 8)
                }
                HStack(spacing: 6) {
                    if let base = row.base {
                        Text("基准 \(ValuationFormat.perShare(base, currency: currency))")
                            .font(.caption.weight(.semibold).monospacedDigit())
                            .foregroundStyle(row.isComposite ? DesignTokens.Colors.brand : DesignTokens.Colors.textPrimary)
                    }
                    if row.low != nil && row.high != nil {
                        Text("(\(rangeLabel))")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    } else if !row.hasAnyValue {
                        Text("暂不适用")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
            }

            GeometryReader { geo in
                let w = max(1, geo.size.width)
                let barFill = row.isComposite
                    ? DesignTokens.Colors.brand.opacity(0.24)
                    : DesignTokens.Colors.chart2.opacity(0.24)
                let barStroke = row.isComposite
                    ? DesignTokens.Colors.brand.opacity(0.85)
                    : DesignTokens.Colors.chart2.opacity(0.65)

                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(DesignTokens.Colors.fill)
                        .frame(height: row.isComposite ? 10 : 8)

                    if let lo = row.low, let hi = row.high {
                        let start = frac(min(lo, hi)) * w
                        let end = frac(max(lo, hi)) * w
                        let bw = min(w, max(6, end - start))
                        let bx = min(start, max(0, w - bw))
                        Capsule()
                            .fill(barFill)
                            .overlay(
                                Capsule().strokeBorder(barStroke, lineWidth: row.isComposite ? 1.2 : 1)
                            )
                            .frame(width: bw, height: row.isComposite ? 10 : 8)
                            .offset(x: bx)
                    }

                    if let cons = consensus?.mean, cons.isFinite {
                        let cx = frac(cons) * w
                        Circle()
                            .fill(DesignTokens.Colors.chart3)
                            .frame(width: 6, height: 6)
                            .offset(x: min(max(0, cx - 3), max(0, w - 6)))
                    }

                    if let ref = referencePrice, ref.isFinite {
                        let rx = frac(ref) * w
                        Path { path in
                            path.move(to: CGPoint(x: rx, y: 0))
                            path.addLine(to: CGPoint(x: rx, y: 20))
                        }
                        .stroke(
                            DesignTokens.Colors.textPrimary.opacity(0.78),
                            style: StrokeStyle(lineWidth: 1.5, dash: [3, 2])
                        )
                    }

                    if let base = row.base {
                        let bx = frac(base) * w
                        let d: CGFloat = row.isComposite ? 12 : 10
                        Circle()
                            .fill(row.isComposite ? DesignTokens.Colors.brand : DesignTokens.Colors.chart2)
                            .frame(width: d, height: d)
                            .overlay(Circle().stroke(DesignTokens.Colors.surface, lineWidth: 2))
                            .offset(x: min(max(0, bx - d / 2), max(0, w - d)))
                    }
                }
                .frame(width: w, height: 20)
            }
            .frame(height: 20)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(accessibleSummary)
    }

    private func legendDot(color: Color, label: String) -> some View {
        HStack(spacing: 4) {
            Circle().fill(color).frame(width: 7, height: 7)
            Text(label)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
    }

    private func legendLine(color: Color, label: String) -> some View {
        HStack(spacing: 4) {
            Rectangle().fill(color).frame(width: 2, height: 10)
            Text(label)
                .font(.caption2.monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
    }
}

private struct FlowLegendRow<Content: View>: View {
    @ViewBuilder let content: () -> Content
    var body: some View {
        ViewThatFits(in: .horizontal) {
            HStack(spacing: 12) { content() }
            VStack(alignment: .leading, spacing: 4) { content() }
        }
    }
}

// MARK: - 6. 2D 市场隐含预期边界（Reverse DCF Frontier + 1D Implied 回退）

struct ValuationImpliedFrontierView: View {
    let frontier: [ValuationImpliedFrontierPointDTO]?
    let implied: ValuationImpliedPathDTO?

    private static func normalizedPp(_ raw: Double) -> Double {
        if abs(raw) > 0 && abs(raw) < 0.5 { return raw * 100 }
        return raw
    }

    private static func ppLabel(_ raw: Double) -> String {
        let pp = normalizedPp(raw)
        if abs(pp) < 0.05 { return "基准" }
        let sign = pp > 0 ? "+" : ValuationFormat.minus
        let absVal = abs(pp)
        if abs(absVal - absVal.rounded()) < 0.05 {
            return "\(sign)\(Int(absVal.rounded()))pp"
        }
        return "\(sign)\(String(format: "%.1f", absVal))pp"
    }

    var body: some View {
        if let rawPoints = frontier, !rawPoints.isEmpty {
            let points = rawPoints.sorted { $0.operatingMargin < $1.operatingMargin }
            let centerPoint = points.first(where: { abs(Self.normalizedPp($0.marginDeltaPp)) < 0.05 }) ?? points[points.count / 2]
            let baseGrowth = implied?.baseAverage ?? (centerPoint.impliedRevenueGrowth - centerPoint.gapToBase)

            VStack(alignment: .leading, spacing: 10) {
                HStack(alignment: .firstTextBaseline) {
                    Text("2D 市场隐含增速边界")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Spacer()
                    Text("基准增速均值 \(ValuationFormat.pct(baseGrowth))")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.chart2)
                }

                frontierCurveCanvas(points: points, baseGrowth: baseGrowth)
                    .frame(height: 158)
                    .padding(.vertical, 8)
                    .padding(.horizontal, 8)
                    .background(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .fill(DesignTokens.Colors.surface)
                            .overlay(
                                RoundedRectangle(cornerRadius: 10, style: .continuous)
                                    .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
                            )
                    )
                    .accessibilityElement(children: .ignore)
                    .accessibilityLabel("市场隐含营业利润率与营收增速二维边界")
                    .accessibilityValue(
                        "基准利润率 \(ValuationFormat.pct(centerPoint.operatingMargin)) 下市场隐含增速 \(ValuationFormat.pct(centerPoint.impliedRevenueGrowth))，较基准预期差 \(ValuationFormat.signedPct(centerPoint.gapToBase))"
                    )

                // 5 档情景明细表
                VStack(spacing: 0) {
                    HStack {
                        Text("营业利润率假设")
                            .frame(maxWidth: .infinity, alignment: .leading)
                        Text("隐含营收增速")
                            .frame(width: 84, alignment: .trailing)
                        Text("较基准预期差")
                            .frame(width: 86, alignment: .trailing)
                    }
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .padding(.vertical, 6)
                    .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.border) }

                    ForEach(points) { pt in
                        let isCenter = abs(Self.normalizedPp(pt.marginDeltaPp)) < 0.05
                        // gap = implied - baseAverage: 负值说明市场隐含增速低于基准（市场更保守，具估值安全边际）
                        let gapColor: Color = pt.gapToBase < -0.002
                            ? DesignTokens.Colors.financialUp
                            : (pt.gapToBase > 0.002 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)

                        HStack(spacing: 6) {
                            HStack(spacing: 5) {
                                Text(ValuationFormat.pct(pt.operatingMargin))
                                    .fontWeight(isCenter ? .semibold : .regular)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Text(Self.ppLabel(pt.marginDeltaPp))
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(isCenter ? DesignTokens.Colors.brand : DesignTokens.Colors.textTertiary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)

                            HStack(spacing: 3) {
                                if !pt.converged {
                                    Text("边界")
                                        .font(.caption2)
                                        .foregroundStyle(DesignTokens.Colors.financialShift)
                                }
                                Text(ValuationFormat.pct(pt.impliedRevenueGrowth))
                                    .fontWeight(isCenter ? .semibold : .regular)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                            }
                            .frame(width: 84, alignment: .trailing)

                            Text(ValuationFormat.signedPct(pt.gapToBase))
                                .fontWeight(.semibold)
                                .foregroundStyle(gapColor)
                                .frame(width: 86, alignment: .trailing)
                        }
                        .font(.caption.monospacedDigit())
                        .padding(.vertical, 7)
                        .background(isCenter ? DesignTokens.Colors.elevated.opacity(0.45) : Color.clear)
                        .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.hairline) }
                        .accessibilityElement(children: .combine)
                    }
                }
            }
        } else if let imp = implied, let impliedVal = imp.implied, let baseAvg = imp.baseAverage {
            // 1D 市场隐含营收增速回退视图
            let gap = imp.gap ?? (impliedVal - baseAvg)
            let gapColor: Color = gap < -0.002
                ? DesignTokens.Colors.financialUp
                : (gap > 0.002 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)

            VStack(alignment: .leading, spacing: 8) {
                Text("市场隐含营收增速")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("当前股价隐含")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                        Text(ValuationFormat.pct(impliedVal))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    VStack(alignment: .leading, spacing: 2) {
                        Text("基准假设均值")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                        Text(ValuationFormat.pct(baseAvg))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.chart2)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    VStack(alignment: .leading, spacing: 2) {
                        Text("预期差")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                        Text(ValuationFormat.signedPct(gap))
                            .font(.subheadline.weight(.semibold).monospacedDigit())
                            .foregroundStyle(gapColor)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
                .padding(10)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(DesignTokens.Colors.surface)
                        .overlay(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
                        )
                )
            }
            .accessibilityElement(children: .combine)
        }
    }

    private func frontierCurveCanvas(points: [ValuationImpliedFrontierPointDTO], baseGrowth: Double) -> some View {
        let ys = points.map(\.impliedRevenueGrowth) + [baseGrowth]
        let rawMinY = ys.min() ?? 0
        let rawMaxY = ys.max() ?? 0.2
        let ySpan = max(rawMaxY - rawMinY, 0.04)
        let minY = rawMinY - ySpan * 0.16
        let maxY = rawMaxY + ySpan * 0.16
        let totalY = max(maxY - minY, 0.01)

        return Canvas { ctx, size in
            let ml: CGFloat = 42
            let mr: CGFloat = 14
            let mt: CGFloat = 10
            let mb: CGFloat = 22
            let plotW = max(1, size.width - ml - mr)
            let plotH = max(1, size.height - mt - mb)

            let xOf: (Int) -> CGFloat = { idx in
                guard points.count > 1 else { return ml + plotW / 2 }
                return ml + CGFloat(idx) / CGFloat(points.count - 1) * plotW
            }
            let yOf: (Double) -> CGFloat = { v in
                mt + CGFloat((maxY - v) / totalY) * plotH
            }

            // Y 轴网格线（3 档）
            let ticks = [maxY, (maxY + minY) / 2, minY]
            for tick in ticks {
                let y = yOf(tick)
                var line = Path()
                line.move(to: CGPoint(x: ml, y: y))
                line.addLine(to: CGPoint(x: ml + plotW, y: y))
                ctx.stroke(line, with: .color(DesignTokens.Colors.chartGrid), lineWidth: 1)

                let label = Text(ValuationFormat.pct(tick, digits: 0))
                    .font(.system(size: 10).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                ctx.draw(label, at: CGPoint(x: ml - 5, y: y), anchor: .trailing)
            }

            // 基准增速水平虚线
            let baseY = yOf(baseGrowth)
            var baseLine = Path()
            baseLine.move(to: CGPoint(x: ml, y: baseY))
            baseLine.addLine(to: CGPoint(x: ml + plotW, y: baseY))
            ctx.stroke(
                baseLine,
                with: .color(DesignTokens.Colors.chart2.opacity(0.85)),
                style: StrokeStyle(lineWidth: 1.2, dash: [4, 3])
            )

            // 隐含增速折线
            if points.count >= 2 {
                var path = Path()
                path.move(to: CGPoint(x: xOf(0), y: yOf(points[0].impliedRevenueGrowth)))
                for i in 1..<points.count {
                    path.addLine(to: CGPoint(x: xOf(i), y: yOf(points[i].impliedRevenueGrowth)))
                }
                ctx.stroke(
                    path,
                    with: .color(DesignTokens.Colors.textPrimary),
                    style: StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round)
                )
            }

            // 数据点与 X 轴标签
            for (idx, pt) in points.enumerated() {
                let cx = xOf(idx)
                let cy = yOf(pt.impliedRevenueGrowth)
                let isCenter = abs(Self.normalizedPp(pt.marginDeltaPp)) < 0.05

                if isCenter {
                    let halo = CGRect(x: cx - 8, y: cy - 8, width: 16, height: 16)
                    ctx.fill(Path(ellipseIn: halo), with: .color(DesignTokens.Colors.brand.opacity(0.24)))
                }

                let r: CGFloat = isCenter ? 4.8 : 3.8
                let dot = CGRect(x: cx - r, y: cy - r, width: r * 2, height: r * 2)
                if pt.converged {
                    let fillColor = isCenter
                        ? DesignTokens.Colors.brand
                        : (pt.gapToBase < 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                    ctx.fill(Path(ellipseIn: dot), with: .color(fillColor))
                    ctx.stroke(Path(ellipseIn: dot), with: .color(DesignTokens.Colors.surface), lineWidth: 1.5)
                } else {
                    ctx.fill(Path(ellipseIn: dot), with: .color(DesignTokens.Colors.surface))
                    ctx.stroke(Path(ellipseIn: dot), with: .color(DesignTokens.Colors.financialShift), lineWidth: 1.5)
                }

                let xLabel = Text(Self.ppLabel(pt.marginDeltaPp))
                    .font(.system(size: 10, weight: isCenter ? .semibold : .regular).monospacedDigit())
                    .foregroundStyle(isCenter ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textTertiary)
                ctx.draw(xLabel, at: CGPoint(x: cx, y: size.height - 6), anchor: .center)
            }
        }
    }
}

// MARK: - 7. 关键驱动敏感性（5x5 WACC × 营业利润率热力图 + Tornado 龙卷风图回退）

struct ValuationSensitivityHeatmapView: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let grid: ValuationSensitivityGridDTO?
    let sensitivities: [ValuationSensitivityDTO]?
    let baseValue: Double?
    let referencePrice: Double?
    let currency: String

    private struct CellSelection: Equatable {
        let row: Int
        let col: Int
    }
    @State private var selected: CellSelection?

    static func factorLabel(_ key: String) -> String {
        switch key {
        case "discountRate", "wacc": "折现率 (WACC)"
        case "operatingMargin": "营业利润率"
        case "revenueGrowth": "营收增速"
        case "terminalGrowth": "永续增速"
        case "terminalRoic": "永续 ROIC"
        case "capex": "资本开支"
        case "salesToCapital": "营收资本比"
        case "growth": "增速"
        case "afterSbcEquityCashMargin": "扣 SBC 现金利润率"
        case "roe": "ROE"
        case "terminalRoe": "永续 ROE"
        case "multiple": "估值倍数"
        case "assetPrices": "资产价格"
        default: key
        }
    }

    private func isZeroLabel(_ label: String) -> Bool {
        let trimmed = label.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return trimmed == "0" || trimmed == "0pp" || trimmed == "0.0pp" || trimmed == "+0pp" || trimmed == "0%" || trimmed == "基准"
    }

    var body: some View {
        if let grid, !grid.rowLabels.isEmpty, !grid.colLabels.isEmpty, !grid.values.isEmpty {
            heatmapSection(grid: grid)
        } else if let list = sensitivities, !list.isEmpty {
            tornadoSection(sensitivities: list)
        }
    }

    private func heatmapSection(grid: ValuationSensitivityGridDTO) -> some View {
        let anchor = referencePrice.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
            ?? baseValue.flatMap { $0.isFinite && $0 > 0 ? $0 : nil }
        let anchorName = (referencePrice != nil && (referencePrice ?? 0) > 0) ? "参考价" : "基准"
        let centerRow = grid.rowLabels.firstIndex(where: isZeroLabel) ?? (grid.rowLabels.count / 2)
        let centerCol = grid.colLabels.firstIndex(where: isZeroLabel) ?? (grid.colLabels.count / 2)

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                Text("行：\(Self.factorLabel(grid.rowFactor))  ·  列：\(Self.factorLabel(grid.colFactor))")
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Spacer()
                Text("单位：\(ValuationFormat.currencyName(currency))/股")
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }

            Group {
                if typeSize.isAccessibilitySize {
                    ScrollView(.horizontal, showsIndicators: false) {
                        heatmapMatrix(
                            grid: grid,
                            anchor: anchor,
                            centerRow: centerRow,
                            centerCol: centerCol,
                            fixedCellWidth: 66
                        )
                    }
                } else {
                    heatmapMatrix(
                        grid: grid,
                        anchor: anchor,
                        centerRow: centerRow,
                        centerCol: centerCol,
                        fixedCellWidth: nil
                    )
                }
            }

            // 点选明细读数
            if let sel = selected,
               sel.row < grid.rowLabels.count,
               sel.col < grid.colLabels.count,
               sel.row < grid.values.count,
               sel.col < grid.values[sel.row].count {
                let rowLabel = grid.rowLabels[sel.row]
                let colLabel = grid.colLabels[sel.col]
                let cellVal = grid.values[sel.row][sel.col]
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text("\(Self.factorLabel(grid.rowFactor)) \(rowLabel) × \(Self.factorLabel(grid.colFactor)) \(colLabel)")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Spacer(minLength: 4)
                    if let v = cellVal, v.isFinite {
                        let vsAnchor = anchor.flatMap { $0 > 0 ? (v - $0) / $0 : nil }
                        HStack(spacing: 5) {
                            Text(ValuationFormat.perShare(v, currency: currency))
                                .font(.caption.weight(.bold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            if let delta = vsAnchor {
                                Text("较\(anchorName) \(ValuationFormat.signedPct(delta))")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(delta >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                            }
                        }
                    } else {
                        Text("触发模型约束（无有效解）")
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
                .padding(.horizontal, 10)
                .padding(.vertical, 8)
                .background(DesignTokens.Colors.elevated.opacity(0.65), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }

            // 紧凑色阶图例
            FlowLegendRow {
                heatmapSwatch(color: DesignTokens.Colors.financialUp.opacity(0.24), border: nil, label: "高于\(anchorName)")
                heatmapSwatch(color: Color.clear, border: DesignTokens.Colors.brand, label: "基准中心")
                heatmapSwatch(color: DesignTokens.Colors.financialDown.opacity(0.22), border: nil, label: "低于\(anchorName)")
                heatmapSwatch(color: DesignTokens.Colors.fill, border: DesignTokens.Colors.hairline, label: "— 触发约束")
            }
        }
    }

    private func heatmapMatrix(
        grid: ValuationSensitivityGridDTO,
        anchor: Double?,
        centerRow: Int,
        centerCol: Int,
        fixedCellWidth: CGFloat?
    ) -> some View {
        let rowHeaderW: CGFloat = fixedCellWidth != nil ? 64 : 52

        return VStack(spacing: 4) {
            // 列标题
            HStack(spacing: 4) {
                Text("WACC \\ 利润率")
                    .font(.system(size: 9, weight: .medium))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .lineLimit(1)
                    .minimumScaleFactor(0.75)
                    .frame(width: rowHeaderW, alignment: .leading)

                ForEach(Array(grid.colLabels.enumerated()), id: \.offset) { cIdx, label in
                    Text(label)
                        .font(.caption2.weight(cIdx == centerCol ? .semibold : .regular).monospacedDigit())
                        .foregroundStyle(cIdx == centerCol ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .frame(maxWidth: fixedCellWidth == nil ? .infinity : nil)
                        .frame(width: fixedCellWidth)
                }
            }
            .padding(.bottom, 2)

            // 5 行矩阵
            ForEach(Array(grid.rowLabels.enumerated()), id: \.offset) { rIdx, rowLabel in
                let rowVals = rIdx < grid.values.count ? grid.values[rIdx] : []
                HStack(spacing: 4) {
                    Text(rowLabel)
                        .font(.caption2.weight(rIdx == centerRow ? .semibold : .regular).monospacedDigit())
                        .foregroundStyle(rIdx == centerRow ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                        .minimumScaleFactor(0.75)
                        .frame(width: rowHeaderW, alignment: .leading)

                    ForEach(0..<grid.colLabels.count, id: \.self) { cIdx in
                        let val: Double? = cIdx < rowVals.count ? rowVals[cIdx] : nil
                        let isCenter = (rIdx == centerRow && cIdx == centerCol)
                        let isSelected = (selected == CellSelection(row: rIdx, col: cIdx))
                        let bg = cellTint(value: val, anchor: anchor)
                        let cellText = val.flatMap { $0.isFinite ? String(format: "%.1f", $0) : nil } ?? "—"

                        Button {
                            DesignTokens.selectionTick()
                            let target = CellSelection(row: rIdx, col: cIdx)
                            selected = (selected == target) ? nil : target
                        } label: {
                            Text(cellText)
                                .font(.caption2.weight(isCenter || isSelected ? .bold : .medium).monospacedDigit())
                                .foregroundStyle(val?.isFinite == true ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.72)
                                .frame(maxWidth: fixedCellWidth == nil ? .infinity : nil)
                                .frame(width: fixedCellWidth, height: 44)
                                .background(
                                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                                        .fill(bg)
                                        .overlay(
                                            RoundedRectangle(cornerRadius: 6, style: .continuous)
                                                .strokeBorder(
                                                    isSelected
                                                        ? DesignTokens.Colors.textPrimary
                                                        : (isCenter ? DesignTokens.Colors.brand : DesignTokens.Colors.hairline),
                                                    lineWidth: (isSelected || isCenter) ? 1.5 : 0.5
                                                )
                                        )
                                )
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("\(Self.factorLabel(grid.rowFactor)) \(rowLabel)，\(Self.factorLabel(grid.colFactor)) \(grid.colLabels[cIdx])")
                        .accessibilityValue(val.flatMap { $0.isFinite ? ValuationFormat.perShare($0, currency: currency) : nil } ?? "触发约束")
                        .accessibilityAddTraits(isSelected ? .isSelected : [])
                    }
                }
            }
        }
    }

    private func cellTint(value: Double?, anchor: Double?) -> Color {
        guard let v = value, v.isFinite else { return DesignTokens.Colors.fill }
        guard let a = anchor, a > 0 else { return DesignTokens.Colors.surface }
        let ratio = (v - a) / a
        let strength = min(0.28, 0.06 + abs(ratio) * 0.45)
        if ratio > 0.005 {
            return DesignTokens.Colors.financialUp.opacity(strength)
        } else if ratio < -0.005 {
            return DesignTokens.Colors.financialDown.opacity(strength)
        }
        return DesignTokens.Colors.elevated.opacity(0.6)
    }

    private func heatmapSwatch(color: Color, border: Color?, label: String) -> some View {
        HStack(spacing: 4) {
            RoundedRectangle(cornerRadius: 3, style: .continuous)
                .fill(color)
                .overlay(
                    RoundedRectangle(cornerRadius: 3, style: .continuous)
                        .strokeBorder(border ?? Color.clear, lineWidth: 1.2)
                )
                .frame(width: 11, height: 11)
            Text(label)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
    }

    private func tornadoSection(sensitivities: [ValuationSensitivityDTO]) -> some View {
        let sorted = sensitivities.sorted { abs($0.changePercent) > abs($1.changePercent) }
        let maxAbs = max(sorted.map { abs($0.changePercent) }.max() ?? 0.05, 0.01)

        return VStack(alignment: .leading, spacing: 10) {
            Text("单因素敏感性（基准现金流折现）")
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textSecondary)

            VStack(spacing: 10) {
                ForEach(sorted) { item in
                    let isPositive = item.changePercent >= 0
                    let barTint = isPositive ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown
                    let ratio = min(1.0, abs(item.changePercent) / maxAbs)

                    VStack(alignment: .leading, spacing: 4) {
                        HStack(alignment: .firstTextBaseline) {
                            Text("\(Self.factorLabel(item.factor)) \(item.step)")
                                .font(.caption.weight(.medium))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Spacer()
                            Text(ValuationFormat.signedPct(item.changePercent))
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(barTint)
                            Text("(\(ValuationFormat.perShare(item.perShare, currency: currency)))")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }

                        GeometryReader { geo in
                            let mid = geo.size.width / 2
                            let barW = max(3, CGFloat(ratio) * (mid - 4))
                            ZStack(alignment: .leading) {
                                Capsule()
                                    .fill(DesignTokens.Colors.fill)
                                    .frame(height: 6)

                                Rectangle()
                                    .fill(DesignTokens.Colors.border)
                                    .frame(width: 1, height: 12)
                                    .offset(x: mid - 0.5)

                                RoundedRectangle(cornerRadius: 3, style: .continuous)
                                    .fill(barTint)
                                    .frame(width: barW, height: 6)
                                    .offset(x: isPositive ? mid : mid - barW)
                            }
                            .frame(height: 12)
                        }
                        .frame(height: 12)
                    }
                    .accessibilityElement(children: .combine)
                }
            }
            .padding(12)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(DesignTokens.Colors.surface)
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
                    )
            )
        }
    }
}

// MARK: - 8. 估值变动归因桥（Valuation Bridge Waterfall）

struct ValuationBridgeWaterfallView: View {
    let bridge: ValuationBridgeDTO
    let currency: String

    @State private var expandedKey: String?

    private struct RunningStep: Identifiable {
        let id: String
        let key: String
        let label: String
        let delta: Double
        let startValue: Double
        let endValue: Double
        let detail: String?
    }

    private static func localizedStepLabel(_ step: ValuationBridgeStepDTO) -> String {
        switch step.key {
        case "revenue": "营收路径"
        case "margin": "营业利润率"
        case "reinvestment": "再投资与资本开支"
        case "discountRate": "折现率"
        case "capitalStructure": "资本结构与股本"
        case "multiplesAndWeights": "相对倍数与权重"
        case "residual": "交互项与残差"
        default: step.label
        }
    }

    private var runningSteps: [RunningStep] {
        var cursor = bridge.priorBase
        return bridge.steps.map { step in
            let next = cursor + step.deltaPerShare
            let item = RunningStep(
                id: step.id,
                key: step.key,
                label: Self.localizedStepLabel(step),
                delta: step.deltaPerShare,
                startValue: cursor,
                endValue: next,
                detail: step.detail
            )
            cursor = next
            return item
        }
    }

    private var axisBounds: ClosedRange<Double> {
        var vals: [Double] = [bridge.priorBase, bridge.currentBase]
        var cursor = bridge.priorBase
        for s in bridge.steps {
            cursor += s.deltaPerShare
            vals.append(cursor)
        }
        let lo = vals.min() ?? 0
        let hi = vals.max() ?? 1
        let span = max(hi - lo, max(abs(bridge.currentBase) * 0.08, 1))
        let pad = span * 0.12
        return max(0, lo - pad)...(hi + pad)
    }

    var body: some View {
        let steps = runningSteps
        let bounds = axisBounds
        let span = max(bounds.upperBound - bounds.lowerBound, 1e-6)
        let frac: (Double) -> CGFloat = { v in
            CGFloat(min(max((v - bounds.lowerBound) / span, 0), 1))
        }
        let totalPct: Double? = bridge.priorBase > 0 ? bridge.totalDelta / bridge.priorBase : nil
        let totalColor: Color = bridge.totalDelta > 0.005
            ? DesignTokens.Colors.financialUp
            : (bridge.totalDelta < -0.005 ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textSecondary)

        VStack(alignment: .leading, spacing: 10) {
            // 顶部对比摘要
            VStack(alignment: .leading, spacing: 4) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("较前版 \(ValuationFormat.day(bridge.priorResearchAsOf))（财报期 \(bridge.priorPeriodEnd)）")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Spacer()
                    Text(signedPerShare(bridge.totalDelta))
                        .font(.caption.weight(.bold).monospacedDigit())
                        .foregroundStyle(totalColor)
                    if let pct = totalPct {
                        Text("(\(ValuationFormat.signedPct(pct)))")
                            .font(.caption2.weight(.semibold).monospacedDigit())
                            .foregroundStyle(totalColor)
                    }
                }
            }

            VStack(spacing: 0) {
                // 前版基准锚点
                anchorRow(
                    title: "前版基准",
                    value: bridge.priorBase,
                    color: DesignTokens.Colors.textSecondary,
                    frac: frac
                )

                // 归因瀑布行
                ForEach(steps) { step in
                    let hasDetail = !(step.detail?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                    let isExpanded = expandedKey == step.key
                    let isUp = step.delta > 0.005
                    let isDown = step.delta < -0.005
                    let barColor: Color = isUp
                        ? DesignTokens.Colors.financialUp
                        : (isDown ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textTertiary)

                    VStack(alignment: .leading, spacing: 4) {
                        Button {
                            guard hasDetail else { return }
                            DesignTokens.selectionTick()
                            withAnimation(DesignTokens.Motion.pressSpring) {
                                expandedKey = isExpanded ? nil : step.key
                            }
                        } label: {
                            VStack(alignment: .leading, spacing: 5) {
                                HStack(alignment: .firstTextBaseline, spacing: 6) {
                                    Text(step.label)
                                        .font(.caption.weight(.medium))
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    if hasDetail {
                                        Image(systemName: isExpanded ? "chevron.up" : "chevron.down")
                                            .font(.system(size: 9, weight: .semibold))
                                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                                            .accessibilityHidden(true)
                                    }
                                    Spacer()
                                    Text(signedPerShare(step.delta))
                                        .font(.caption.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(barColor)
                                }

                                GeometryReader { geo in
                                    let w = max(1, geo.size.width)
                                    let xStart = frac(min(step.startValue, step.endValue)) * w
                                    let xEnd = frac(max(step.startValue, step.endValue)) * w
                                    let bw = max(3, xEnd - xStart)

                                    ZStack(alignment: .leading) {
                                        Capsule()
                                            .fill(DesignTokens.Colors.fill)
                                            .frame(height: 6)
                                        RoundedRectangle(cornerRadius: 3, style: .continuous)
                                            .fill(barColor)
                                            .frame(width: bw, height: 8)
                                            .offset(x: min(xStart, max(0, w - bw)))
                                    }
                                    .frame(height: 10)
                                }
                                .frame(height: 10)
                            }
                            .padding(.vertical, 8)
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .disabled(!hasDetail)
                        .accessibilityLabel("\(step.label)，变动 \(signedPerShare(step.delta))")
                        .accessibilityHint(hasDetail ? "点击展开归因明细" : "")

                        if isExpanded, let detail = step.detail, !detail.isEmpty {
                            Text(ValuationProse.readerText(detail))
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineSpacing(3)
                                .padding(.bottom, 8)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.hairline) }
                }

                // 本期基准锚点
                anchorRow(
                    title: "本期基准",
                    value: bridge.currentBase,
                    color: DesignTokens.Colors.brand,
                    frac: frac,
                    isBottom: true
                )
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 4)
            .background(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .fill(DesignTokens.Colors.surface)
                    .overlay(
                        RoundedRectangle(cornerRadius: 10, style: .continuous)
                            .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
                    )
            )

            if let notes = bridge.notes, !notes.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(notes.enumerated()), id: \.offset) { _, note in
                        Text("· \(ValuationProse.readerText(note))")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                            .lineSpacing(2)
                    }
                }
            }
        }
    }

    private func anchorRow(
        title: String,
        value: Double,
        color: Color,
        frac: @escaping (Double) -> CGFloat,
        isBottom: Bool = false
    ) -> some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack(alignment: .firstTextBaseline) {
                Text(title)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                Text(ValuationFormat.perShare(value, currency: currency))
                    .font(.caption.weight(.bold).monospacedDigit())
                    .foregroundStyle(isBottom ? DesignTokens.Colors.brand : DesignTokens.Colors.textPrimary)
            }

            GeometryReader { geo in
                let w = max(1, geo.size.width)
                let x = frac(value) * w
                ZStack(alignment: .leading) {
                    Capsule()
                        .fill(DesignTokens.Colors.fill)
                        .frame(height: 6)
                    Capsule()
                        .fill(color.opacity(0.45))
                        .frame(width: max(4, x), height: 6)
                    Circle()
                        .fill(color)
                        .frame(width: 10, height: 10)
                        .overlay(Circle().stroke(DesignTokens.Colors.surface, lineWidth: 1.5))
                        .offset(x: min(max(0, x - 5), max(0, w - 10)))
                }
                .frame(height: 12)
            }
            .frame(height: 12)
        }
        .padding(.vertical, 9)
        .overlay(alignment: .bottom) {
            if !isBottom {
                Divider().overlay(DesignTokens.Colors.border)
            }
        }
        .accessibilityElement(children: .combine)
    }

    private func signedPerShare(_ delta: Double) -> String {
        guard delta.isFinite else { return "—" }
        let prefix = delta > 0.005 ? "+" : (delta < -0.005 ? ValuationFormat.minus : "")
        return "\(prefix)\(ValuationFormat.perShare(abs(delta), currency: currency))"
    }
}

// MARK: - 9. 分部营收与 EBIT 驱动拆解（Scenario Inspector Segment Breakdown）

struct ValuationSegmentBreakdownView: View {
    let segments: [ValuationSegmentResultDTO]
    let driverSegments: [ValuationSegmentDriverPathDTO]?
    let currency: String
    let citationOrder: [String: Int]
    let onCite: (String) -> Void

    private enum ShareMode: String, CaseIterable, Identifiable {
        case revenue = "终期营收占比"
        case ebit = "终期 EBIT 占比"
        var id: String { rawValue }
    }
    @State private var mode: ShareMode = .revenue

    private static let palette: [Color] = [
        DesignTokens.Colors.chart2,
        DesignTokens.Colors.techBlue,
        DesignTokens.Colors.chart3,
        DesignTokens.Colors.chart1,
        DesignTokens.Colors.financialShift
    ]

    private var hasPositiveEbitShares: Bool {
        segments.contains { $0.ebitShareEnd > 0.001 }
    }

    private var driverMap: [String: ValuationSegmentDriverPathDTO] {
        Dictionary(uniqueKeysWithValues: (driverSegments ?? []).map { ($0.id, $0) })
    }

    var body: some View {
        if !segments.isEmpty {
            VStack(alignment: .leading, spacing: 12) {
                HStack(alignment: .firstTextBaseline) {
                    Text("分部营收与 EBIT 驱动拆解")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    Spacer()
                    Text("共 \(segments.count) 个分部")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }

                if hasPositiveEbitShares {
                    Picker("分部结构视角", selection: $mode) {
                        ForEach(ShareMode.allCases) { item in
                            Text(item.rawValue).tag(item)
                        }
                    }
                    .pickerStyle(.segmented)
                    .sensoryFeedback(.selection, trigger: mode)
                }

                // 比例堆叠条
                stackedShareBar

                // 分部明细卡片行
                VStack(spacing: 0) {
                    ForEach(Array(segments.enumerated()), id: \.element.id) { idx, seg in
                        segmentRow(seg, color: Self.palette[idx % Self.palette.count])
                        if idx < segments.count - 1 {
                            Divider().overlay(DesignTokens.Colors.hairline)
                        }
                    }
                }
                .padding(.horizontal, 12)
                .padding(.vertical, 4)
                .background(
                    RoundedRectangle(cornerRadius: 10, style: .continuous)
                        .fill(DesignTokens.Colors.surface)
                        .overlay(
                            RoundedRectangle(cornerRadius: 10, style: .continuous)
                                .strokeBorder(DesignTokens.Colors.border, lineWidth: 1)
                        )
                )

                // 逐年分部营收与利润率横向对照表
                if let yearCount = segments.first?.yearly.count, yearCount > 0 {
                    segmentYearlyTable(yearCount: yearCount)
                }
            }
        }
    }

    private var stackedShareBar: some View {
        let weights: [Double] = segments.map { seg in
            let raw = (mode == .revenue || !hasPositiveEbitShares) ? seg.revenueShareEnd : max(0, seg.ebitShareEnd)
            return max(0, raw)
        }
        let total = weights.reduce(0, +)

        return Group {
            if total > 0 {
                GeometryReader { geo in
                    let w = max(1, geo.size.width)
                    HStack(spacing: 2) {
                        ForEach(Array(segments.enumerated()), id: \.element.id) { idx, seg in
                            let share = weights[idx] / total
                            if share > 0.005 {
                                RoundedRectangle(cornerRadius: 3, style: .continuous)
                                    .fill(Self.palette[idx % Self.palette.count])
                                    .frame(width: max(4, w * CGFloat(share) - 2))
                                    .accessibilityLabel("\(seg.name) \(ValuationFormat.pct(share, digits: 0))")
                            }
                        }
                    }
                }
                .frame(height: 10)
            }
        }
    }

    private func segmentRow(_ seg: ValuationSegmentResultDTO, color: Color) -> some View {
        let endRow = seg.yearly.last
        let years = seg.yearly.count
        let cagr: Double? = {
            guard let endRev = endRow?.revenue, seg.revenue0 > 0, endRev > 0, years > 0 else { return nil }
            return pow(endRev / seg.revenue0, 1.0 / Double(years)) - 1.0
        }()
        let driver = driverMap[seg.id]

        return VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Circle()
                    .fill(color)
                    .frame(width: 8, height: 8)
                    .accessibilityHidden(true)
                Text(seg.name)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                if let cagr {
                    Text("CAGR \(ValuationFormat.signedPct(cagr))")
                        .font(.caption2.weight(.semibold).monospacedDigit())
                        .foregroundStyle(cagr >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                }
            }

            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("营收（基期 → 第\(years)年）")
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    Text("\(ValuationFormat.compactMoney(seg.revenue0, currency: currency)) → \(ValuationFormat.compactMoney(endRow?.revenue, currency: currency))")
                        .font(.caption.weight(.medium).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text("终期营收占比 \(ValuationFormat.pct(seg.revenueShareEnd, digits: 0))")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                VStack(alignment: .trailing, spacing: 2) {
                    Text("终期 EBIT · 利润率")
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    let ebit = endRow?.operatingIncome
                    Text("\(ValuationFormat.compactMoney(ebit, currency: currency)) · \(ValuationFormat.pct(endRow?.operatingMargin))")
                        .font(.caption.weight(.medium).monospacedDigit())
                        .foregroundStyle((ebit ?? 0) >= 0 ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.financialDown)
                    Text("终期 EBIT 占比 \(ValuationFormat.pct(seg.ebitShareEnd, digits: 0))")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }

            if let rationale = driver?.rationale, !rationale.isEmpty {
                ValuationCitationText(
                    text: rationale,
                    trailingEvidenceIds: driver?.evidenceIds ?? [],
                    citationOrder: citationOrder,
                    font: .caption2,
                    color: DesignTokens.Colors.textSecondary,
                    onCite: onCite
                )
            }
        }
        .padding(.vertical, 9)
    }

    private func segmentYearlyTable(yearCount: Int) -> some View {
        let firstColW: CGFloat = 92
        let colW: CGFloat = 86

        return HStack(alignment: .top, spacing: 0) {
            VStack(alignment: .leading, spacing: 0) {
                Text("分部")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .frame(width: firstColW, height: 28, alignment: .leading)
                    .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.border) }

                ForEach(segments) { seg in
                    Text(seg.name)
                        .font(.caption2.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(2)
                        .minimumScaleFactor(0.85)
                        .frame(width: firstColW, height: 38, alignment: .leading)
                        .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.hairline) }
                }
            }

            ScrollView(.horizontal, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 0) {
                    HStack(spacing: 0) {
                        ForEach(1...yearCount, id: \.self) { yr in
                            Text("第 \(yr) 年")
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .frame(width: colW, height: 28, alignment: .trailing)
                                .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.border) }
                        }
                    }

                    ForEach(segments) { seg in
                        HStack(spacing: 0) {
                            ForEach(seg.yearly) { row in
                                VStack(alignment: .trailing, spacing: 1) {
                                    Text(ValuationFormat.compactMoney(row.revenue, currency: currency))
                                        .font(.caption2.weight(.medium).monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Text("OPM \(ValuationFormat.pct(row.operatingMargin))")
                                        .font(.system(size: 10).monospacedDigit())
                                        .foregroundStyle(row.operatingMargin >= 0 ? DesignTokens.Colors.textTertiary : DesignTokens.Colors.financialDown)
                                }
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)
                                .frame(width: colW, height: 38, alignment: .trailing)
                            }
                        }
                        .overlay(alignment: .bottom) { Divider().overlay(DesignTokens.Colors.hairline) }
                    }
                }
            }
        }
    }
}
