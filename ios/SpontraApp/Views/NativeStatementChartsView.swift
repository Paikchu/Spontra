import SwiftUI
import Charts

// MARK: - 图表语义色彩（1:1 对齐 apps/business-site/src/tokens.css 深浅双模式）

enum StatementChartColors {
    static let flowRevenue = DesignTokens.Colors.adaptive(light: 0x33443F, dark: 0xD6D6D6)
    static let flowProfit = DesignTokens.Colors.adaptive(light: 0x0E8B7C, dark: 0x79D9CD)
    static let flowExpense = DesignTokens.Colors.adaptive(light: 0xC07A35, dark: 0xE8B777)
    static let loss = DesignTokens.Colors.adaptive(light: 0xA33D34, dark: 0xF08E83)

    static let biz0 = DesignTokens.Colors.adaptive(light: 0x8A9A93, dark: 0x7D8F88)
    static let biz1 = DesignTokens.Colors.adaptive(light: 0x2A78D6, dark: 0x4489E0)
    static let biz2 = DesignTokens.Colors.adaptive(light: 0xC44B80, dark: 0xD2578C)
    static let biz3 = DesignTokens.Colors.adaptive(light: 0x6A58D0, dark: 0x8A7AE8)
    static let biz4 = DesignTokens.Colors.adaptive(light: 0x1A8CAB, dark: 0x2EA6B8)

    static let chart1 = DesignTokens.Colors.adaptive(light: 0x637F9E, dark: 0x93B799)
    static let chart4 = DesignTokens.Colors.adaptive(light: 0x68875D, dark: 0x96AECA)

    private static let segmentPalette = [
        biz1, biz2, biz3, biz4,
        DesignTokens.Colors.adaptive(light: 0x588039, dark: 0x95BD6C),
        DesignTokens.Colors.adaptive(light: 0xAD6019, dark: 0xE4B260),
        DesignTokens.Colors.adaptive(light: 0x455E98, dark: 0x91A7DE),
        DesignTokens.Colors.adaptive(light: 0x8D4C42, dark: 0xE68F82),
    ]

    static func bizColor(slot: Int) -> Color {
        guard slot > 0 else { return biz0 }
        return segmentPalette[(slot - 1) % segmentPalette.count]
    }

    static func flowColor(tone: FlowTone, segmentSlot: Int?) -> Color {
        if let slot = segmentSlot { return bizColor(slot: slot) }
        switch tone {
        case .source: return flowRevenue
        case .profit: return flowProfit
        case .expense: return flowExpense
        case .loss: return loss
        }
    }

    static func poolColor(_ tone: PoolTone) -> Color {
        switch tone {
        case .own: flowProfit
        case .debt: flowExpense
        case .lease: DesignTokens.Colors.adaptive(light: 0xA8885E, dark: 0xBA9F7A)
        case .customer: biz1
        case .payable: biz0
        case .equity: biz3
        case .deficit: loss
        case .returned: biz2
        case .productive: biz4
        case .cash: chart1
        case .invest: chart4
        case .other: biz0
        }
    }
}

// MARK: - 贝塞尔色带路径（与 FlowChart.tsx bandPath / PoolChart.tsx band 数学公式一致）

private func cubicBandPath(x0: CGFloat, y0: CGFloat, x1: CGFloat, y1: CGFloat, h0: CGFloat, h1: CGFloat) -> Path {
    let xm = (x0 + x1) / 2
    var path = Path()
    path.move(to: CGPoint(x: x0, y: y0))
    path.addCurve(to: CGPoint(x: x1, y: y1), control1: CGPoint(x: xm, y: y0), control2: CGPoint(x: xm, y: y1))
    path.addLine(to: CGPoint(x: x1, y: y1 + h1))
    path.addCurve(to: CGPoint(x: x0, y: y0 + h0), control1: CGPoint(x: xm, y: y1 + h1), control2: CGPoint(x: xm, y: y0 + h0))
    path.closeSubpath()
    return path
}

// MARK: - 1. 原生利润表桑基流向图（SwiftUI Canvas）

struct NativeFlowChartView: View {
    let quarter: BusinessFlowQuarterDTO
    let availablePeriods: Set<String>
    let revenueHistory: RevenueHistoryDTO?
    let revenueSegments: [String: [StatementRevenueSegment]]
    let revenueGrowth: [String: Double]
    let availableSize: CGSize
    var anchorPeriodEnd: String? = nil
    let onSelectPeriod: (String) -> Void
    @State private var selectedNode: PlacedFlowNode?
    @ScaledMetric(relativeTo: .caption) private var labelScale: CGFloat = 1

    private var selectedNodeId: String? { selectedNode?.id }

    var body: some View {
        let graph = StatementGraphBuilder.buildFlowGraph(from: quarter, segments: revenueSegments[quarter.periodEnd] ?? [])
        let hasTrend = revenueHistory?.quarters.isEmpty == false
        let sideBySide = hasTrend && availableSize.height < 290 && availableSize.width >= 430
        let trendWidth = sideBySide ? min(260, max(154, availableSize.width * 0.29)) : availableSize.width
        let plotHeight = sideBySide
            ? min(150, max(56, availableSize.height - 34))
            : min(152, max(56, availableSize.height * 0.24))
        let layout = sideBySide
            ? AnyLayout(HStackLayout(spacing: 12))
            : AnyLayout(VStackLayout(spacing: 4))

        layout {
            GeometryReader { geometry in
                if let layout = StatementGraphBuilder.layoutFlow(
                    graph: graph,
                    containerWidth: geometry.size.width,
                    containerHeight: geometry.size.height,
                    preferredLabelScale: labelScale,
                    currency: quarter.currency,
                    scale: quarter.scale
                ) {
                    let verticalScale = min(1, geometry.size.height / layout.height)
                    Canvas { context, _ in
                        context.scaleBy(x: 1, y: verticalScale)
                        drawLinks(in: &context, layout: layout)
                        drawNodes(in: &context, layout: layout)
                        drawLabels(in: &context, layout: layout)
                    }
                    .frame(height: layout.height * verticalScale)
                    .frame(maxHeight: .infinity)
                    .contentShape(Rectangle())
                    .onTapGesture { point in
                        let chartTop = (geometry.size.height - layout.height * verticalScale) / 2
                        handleTap(at: CGPoint(x: point.x, y: (point.y - chartTop) / verticalScale), layout: layout)
                    }
                    .popover(item: $selectedNode) { node in
                        nodeDetailCard(node: node, layout: layout)
                            .frame(minWidth: 240)
                            .presentationCompactAdaptation(.popover)
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityLabel("利润流向")
                    .accessibilityChildren {
                        ForEach(layout.nodes) { node in
                            let money = StatementFormatter.compactFlowValue(node.node.value, currency: layout.currency, scale: layout.scale)
                            let pct = layout.revenueValue > 0 ? String(format: "，占营收 %.1f%%", node.node.value / layout.revenueValue * 100) : ""
                            Button("\(node.node.label)，\(money)\(pct)") {
                                DesignTokens.selectionTick()
                                selectedNode = node
                            }
                            .accessibilityHint("轻点查看明细")
                        }
                    }
                } else {
                    emptyState("暂无利润流向")
                }
            }

            if let history = revenueHistory, !history.quarters.isEmpty {
                NativeRevenueTrendChart(
                    history: history,
                    revenueSegments: revenueSegments,
                    currentPeriodEnd: quarter.periodEnd,
                    availablePeriods: availablePeriods,
                    revenueGrowth: revenueGrowth,
                    anchorPeriodEnd: anchorPeriodEnd,
                    plotHeight: plotHeight,
                    compact: availableSize.height < 420,
                    narrow: trendWidth < 210,
                    onSelectPeriod: onSelectPeriod
                )
                .frame(width: sideBySide ? trendWidth : nil)
            }
        }
        .onChange(of: quarter.periodEnd) { _, _ in
            selectedNode = nil
        }
    }

    private func drawLinks(in context: inout GraphicsContext, layout: FlowInfographicLayout) {
        let activeSet = relatedNodes(for: selectedNodeId, links: layout.links)
        for link in layout.links {
            let color = StatementChartColors.flowColor(tone: link.tone, segmentSlot: link.segmentSlot)
            let isLit = selectedNodeId == nil || (activeSet.contains(link.source) && activeSet.contains(link.target))
            let opacity = selectedNodeId == nil ? (link.segmentSlot == nil ? 0.34 : 0.56) : (isLit ? 0.72 : 0.08)
            let path = cubicBandPath(x0: link.x0, y0: link.sy, x1: link.x1, y1: link.ty, h0: link.h, h1: link.h)
            context.fill(path, with: .color(color.opacity(opacity)))
        }
    }

    private func drawNodes(in context: inout GraphicsContext, layout: FlowInfographicLayout) {
        let activeSet = relatedNodes(for: selectedNodeId, links: layout.links)
        for node in layout.nodes {
            let color = StatementChartColors.flowColor(tone: node.tone, segmentSlot: node.node.segmentSlot)
            let isLit = selectedNodeId == nil || activeSet.contains(node.id)
            let rect = CGRect(x: node.x, y: node.y, width: layout.nodeWidth, height: node.h)
            let rounded = Path(roundedRect: rect, cornerRadius: 3)
            context.fill(rounded, with: .color(color.opacity(isLit ? 1 : 0.22)))
            if selectedNodeId == node.id {
                context.stroke(rounded, with: .color(DesignTokens.Colors.textPrimary.opacity(0.9)), lineWidth: 1.5)
            }
        }
    }

    private func drawLabels(in context: inout GraphicsContext, layout: FlowInfographicLayout) {
        let activeSet = relatedNodes(for: selectedNodeId, links: layout.links)
        for node in layout.nodes {
            let isLit = selectedNodeId == nil || activeSet.contains(node.id)
            let alpha: Double = isLit ? 1.0 : 0.28
            var cursorY = node.side == .top
                ? node.y - layout.labelGap - node.labelHeight
                : node.y + node.h + layout.labelGap
            let centerX = node.x + layout.nodeWidth / 2

            for line in node.stackedLines {
                let textColor: Color
                let font: Font
                switch line.kind {
                case .name:
                    textColor = DesignTokens.Colors.textSecondary.opacity(alpha)
                    font = .system(size: line.size, weight: .medium)
                case .value:
                    textColor = (node.tone == .loss ? StatementChartColors.loss : DesignTokens.Colors.textPrimary).opacity(alpha)
                    font = .system(size: line.size, weight: .semibold, design: .rounded).monospacedDigit()
                case .share:
                    textColor = DesignTokens.Colors.textTertiary.opacity(alpha)
                    font = .system(size: line.size, weight: .regular).monospacedDigit()
                }
                let resolved = context.resolve(Text(line.content).font(font).foregroundStyle(textColor))
                context.draw(resolved, at: CGPoint(x: centerX, y: cursorY + line.advance / 2), anchor: .center)
                cursorY += line.advance
            }
        }
    }

    private func handleTap(at point: CGPoint, layout: FlowInfographicLayout) {
        let target = layout.nodes.compactMap { node -> (node: PlacedFlowNode, distance: CGFloat)? in
            let xDistance = abs(point.x - node.x - layout.nodeWidth / 2)
            let textHeight = node.labelHeight + layout.labelGap
            let top = node.side == .top ? node.y - textHeight : node.y
            let bottom = node.y + node.h + (node.side == .bottom ? textHeight : 0)
            guard xDistance <= 24, point.y >= top - 6, point.y <= bottom + 6 else { return nil }
            let yDistance = max(top - point.y, point.y - bottom, 0)
            return (node, xDistance + yDistance)
        }.min { $0.distance < $1.distance }
        guard let target else { return }
        DesignTokens.selectionTick()
        selectedNode = target.node
    }

    private func relatedNodes(for id: String?, links: [PlacedFlowLink]) -> Set<String> {
        guard let id else { return [] }
        var set: Set<String> = [id]
        for l in links where l.source == id || l.target == id {
            set.insert(l.source)
            set.insert(l.target)
        }
        return set
    }

    private func nodeDetailCard(node: PlacedFlowNode, layout: FlowInfographicLayout) -> some View {
        let color = StatementChartColors.flowColor(tone: node.tone, segmentSlot: node.node.segmentSlot)
        let pct = layout.revenueValue > 0 ? String(format: "%.1f%%", node.node.value / layout.revenueValue * 100) : "—"
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Circle().fill(color).frame(width: 9, height: 9)
                Text(node.node.label)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                Text(StatementFormatter.compactFlowValue(node.node.value, currency: layout.currency, scale: layout.scale))
                    .font(.subheadline.weight(.bold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }
            HStack {
                Text("营收占比")
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Spacer()
                Text(pct)
                    .font(.caption.weight(.medium).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            if !node.node.details.isEmpty {
                Divider().overlay(DesignTokens.Colors.hairline)
                ForEach(Array(node.node.details.prefix(5).enumerated()), id: \.offset) { _, row in
                    HStack {
                        Text(row.0)
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                        Spacer()
                        Text(StatementFormatter.compactFlowValue(row.1, currency: layout.currency, scale: layout.scale))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                }
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                .fill(DesignTokens.Colors.card)
                .overlay(
                    RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                        .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.5)
                )
        )
    }
}

// MARK: - 2. 原生资金池流向图（现金流 & 资产负债表，SwiftUI Canvas）

struct NativePoolChartView: View {
    let pool: PoolModel
    let leftHeader: String
    let rightHeader: String
    let trendSeries: [CapitalTrendSeries]
    let currentPeriodEnd: String
    let plotHeight: CGFloat
    let compact: Bool
    let onSelectPeriod: (String) -> Void
    @State private var selectedNode: PlacedPoolNode?

    private var selectedKey: String? { selectedNode?.id }

    var body: some View {
        VStack(spacing: compact ? 4 : 8) {
            if !compact {
                poolHeader
            }
            GeometryReader { geometry in
                let layout = PoolModelBuilder.layoutPool(pool, width: geometry.size.width, height: geometry.size.height)
                let verticalScale = min(1, geometry.size.height / layout.height)
                Canvas { context, _ in
                    context.scaleBy(x: 1, y: verticalScale)
                    drawColumnHeaders(in: &context, layout: layout)
                    drawPoolBands(in: &context, layout: layout)
                    drawPoolBars(in: &context, layout: layout)
                    drawPoolLabels(in: &context, layout: layout)
                }
                .contentShape(Rectangle())
                .onTapGesture { point in
                    handleTap(at: CGPoint(x: point.x, y: point.y / verticalScale), layout: layout)
                }
                .popover(item: $selectedNode) { node in
                    poolDetailCard(node: node)
                        .frame(minWidth: 240)
                        .presentationCompactAdaptation(.popover)
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("资金流向")
                .accessibilityChildren {
                    ForEach(layout.nodes) { node in
                        let sideText = node.side == .source ? leftHeader : rightHeader
                        let money = StatementFormatter.compactMoney(node.item.value, currency: pool.currency)
                        let pct = pool.total > 0 ? String(format: "，占比 %.1f%%", node.item.value / pool.total * 100) : ""
                        Button("\(sideText)：\(node.item.label)，\(money)\(pct)") {
                            DesignTokens.selectionTick()
                            selectedNode = node
                        }
                        .accessibilityHint("轻点查看明细")
                    }
                }
            }
            if !trendSeries.isEmpty {
                NativeCapitalTrendCard(
                    seriesList: trendSeries,
                    currency: pool.currency,
                    currentPeriodEnd: currentPeriodEnd,
                    plotHeight: plotHeight,
                    compact: compact,
                    onSelectPeriod: onSelectPeriod
                )
            }
        }
        .onChange(of: currentPeriodEnd) { _, _ in
            selectedNode = nil
        }
    }

    private var poolHeader: some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(pool.title)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
            Text(StatementFormatter.compactMoney(pool.total, currency: pool.currency))
                .font(.headline.weight(.bold).monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func drawColumnHeaders(in context: inout GraphicsContext, layout: PoolLayout) {
        let font = Font.system(size: 11, weight: .semibold)
        let color = DesignTokens.Colors.textTertiary
        context.draw(context.resolve(Text(leftHeader).font(font).foregroundStyle(color)), at: CGPoint(x: 4, y: 16), anchor: .leading)
        context.draw(context.resolve(Text(rightHeader).font(font).foregroundStyle(color)), at: CGPoint(x: layout.width - 4, y: 16), anchor: .trailing)
    }

    private func drawPoolBands(in context: inout GraphicsContext, layout: PoolLayout) {
        for n in layout.nodes {
            let color = StatementChartColors.poolColor(n.item.tone)
            let isLit = selectedKey == nil || selectedKey == n.item.key
            let opacity: Double = selectedKey == nil ? 0.34 : (isLit ? 0.66 : 0.08)
            let bandH = max(1.5, CGFloat(n.item.value) * layout.scale)
            let path = n.side == .source
                ? cubicBandPath(x0: n.x + layout.bar, y0: n.y, x1: layout.center, y1: n.poolY, h0: n.h, h1: bandH)
                : cubicBandPath(x0: layout.center + layout.bar, y0: n.poolY, x1: n.x, y1: n.y, h0: bandH, h1: n.h)
            context.fill(path, with: .color(color.opacity(opacity)))
        }
    }

    private func drawPoolBars(in context: inout GraphicsContext, layout: PoolLayout) {
        // 中央资金池柱体
        let centerRect = CGRect(x: layout.center, y: layout.poolY, width: layout.bar, height: max(8, layout.poolH))
        context.fill(Path(roundedRect: centerRect, cornerRadius: 3), with: .color(DesignTokens.Colors.textPrimary.opacity(0.82)))

        // 左右各条目柱体
        for n in layout.nodes {
            let color = StatementChartColors.poolColor(n.item.tone)
            let isLit = selectedKey == nil || selectedKey == n.item.key
            let rect = CGRect(x: n.x, y: n.y, width: layout.bar, height: n.h)
            let rounded = Path(roundedRect: rect, cornerRadius: 3)
            context.fill(rounded, with: .color(color.opacity(isLit ? 0.96 : 0.22)))
            if selectedKey == n.item.key {
                context.stroke(rounded, with: .color(DesignTokens.Colors.textPrimary), lineWidth: 1.5)
            }
        }
    }

    private func drawPoolLabels(in context: inout GraphicsContext, layout: PoolLayout) {
        for n in layout.nodes {
            let isLit = selectedKey == nil || selectedKey == n.item.key
            let alpha: Double = isLit ? 1.0 : 0.28
            let midY = n.y + n.h / 2
            let money = StatementFormatter.compactMoney(n.item.value, currency: pool.currency)
            let pct = pool.total > 0 ? "\(Int((n.item.value / pool.total * 100).rounded()))%" : ""
            let isSource = n.side == .source
            let x = isSource ? n.x - 8 : n.x + layout.bar + 8
            let anchor: UnitPoint = isSource ? .trailing : .leading

            if layout.inlineLabels {
                let label = Text("\(n.item.label)  \(money)")
                    .font(.system(size: 11, weight: .medium).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary.opacity(alpha))
                context.draw(context.resolve(label), at: CGPoint(x: x, y: midY), anchor: anchor)
                continue
            }

            let nameResolved = context.resolve(
                Text(n.item.label)
                    .font(.system(size: 11.5, weight: .medium))
                    .foregroundStyle(DesignTokens.Colors.textSecondary.opacity(alpha))
            )
            let valResolved = context.resolve(
                Text("\(money) \(pct)")
                    .font(.system(size: 12, weight: .semibold, design: .rounded).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary.opacity(alpha))
            )

            context.draw(nameResolved, at: CGPoint(x: x, y: midY - 7), anchor: anchor)
            context.draw(valResolved, at: CGPoint(x: x, y: midY + 7), anchor: anchor)
        }
    }

    private func handleTap(at point: CGPoint, layout: PoolLayout) {
        let side: PlacedPoolNode.Side = point.x < layout.center + layout.bar / 2 ? .source : .use
        let hit = layout.nodes
            .filter { $0.side == side && point.y >= $0.y - 16 && point.y <= $0.y + $0.h + 16 }
            .min { abs(point.y - $0.y - $0.h / 2) < abs(point.y - $1.y - $1.h / 2) }
        guard let hit else { return }
        DesignTokens.selectionTick()
        selectedNode = hit
    }

    private func poolDetailCard(node: PlacedPoolNode) -> some View {
        let color = StatementChartColors.poolColor(node.item.tone)
        let pct = pool.total > 0 ? String(format: "%.1f%%", node.item.value / pool.total * 100) : "—"
        return VStack(alignment: .leading, spacing: 8) {
            HStack {
                Circle().fill(color).frame(width: 9, height: 9)
                Text(node.item.label)
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                Text(StatementFormatter.compactMoney(node.item.value, currency: pool.currency))
                    .font(.subheadline.weight(.bold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }
            HStack {
                Text("资金占比")
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Spacer()
                Text(pct)
                    .font(.caption.weight(.medium).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            if !node.item.lines.isEmpty {
                Divider().overlay(DesignTokens.Colors.hairline)
                ForEach(Array(node.item.lines.prefix(6).enumerated()), id: \.offset) { _, row in
                    HStack {
                        Text(row.label)
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineLimit(1)
                        Spacer()
                        Text(StatementFormatter.compactMoney(abs(row.value), currency: pool.currency))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                }
            }
        }
        .padding(14)
        .background(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                .fill(DesignTokens.Colors.card)
                .overlay(
                    RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                        .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.5)
                )
        )
    }
}

// MARK: - 通用辅助组件

private func emptyState(_ message: String) -> some View {
    Text(message)
        .font(.footnote)
        .foregroundStyle(DesignTokens.Colors.textSecondary)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
}

// MARK: - 3. 利润表下方：原生 Swift Charts 季度营收堆叠柱状图 + 同比/环比折线

private struct NativeRevenueTrendChart: View {
    struct BarSlice: Identifiable {
        let id: String
        let periodEnd: String
        let segmentName: String
        let slot: Int
        let value: Double
    }

    struct QuarterSummary: Identifiable {
        var id: String { periodEnd }
        let periodEnd: String
        let periodLabel: String
        let total: Double
        let growthPct: Double?
        let growthRun: Int
    }

    let history: RevenueHistoryDTO
    let revenueSegments: [String: [StatementRevenueSegment]]
    let currentPeriodEnd: String
    let availablePeriods: Set<String>
    let revenueGrowth: [String: Double]
    let anchorPeriodEnd: String?
    let plotHeight: CGFloat
    let compact: Bool
    let narrow: Bool
    let onSelectPeriod: (String) -> Void

    private var visibleQuarters: ArraySlice<RevenueHistoryQuarterDTO> {
        let sorted = history.quarters.sorted { $0.periodEnd < $1.periodEnd }
        if let anchor = anchorPeriodEnd {
            let upToAnchor = sorted.filter { $0.periodEnd <= anchor }
            if !upToAnchor.isEmpty {
                return upToAnchor.suffix(5)
            }
        }
        return sorted.suffix(5)
    }

    private var barSlices: [BarSlice] {
        visibleQuarters.flatMap { quarter -> [BarSlice] in
            let period = quarter.periodEnd
            let segments = revenueSegments[period] ?? []
            if segments.isEmpty {
                return [
                    BarSlice(id: period, periodEnd: period, segmentName: "总营收", slot: 0,
                             value: quarter.numericRevenue * quarter.scale)
                ]
            }
            return segments.sorted { $0.colorSlot < $1.colorSlot }.map { segment in
                BarSlice(id: "\(period):\(segment.id)", periodEnd: period, segmentName: segment.name,
                         slot: segment.colorSlot, value: segment.value)
            }
        }
    }

    private var summaries: [QuarterSummary] {
        var previousGrowthIndex: Int?
        var growthRun = 0
        return visibleQuarters.map { q in
            let pct = revenueGrowth[q.periodEnd]
            let index = q.fiscalPeriod?.index
            if previousGrowthIndex.map({ $0 + 1 }) != index { growthRun += 1 }
            previousGrowthIndex = pct == nil ? nil : index
            return QuarterSummary(
                periodEnd: q.periodEnd,
                periodLabel: q.fiscalPeriod?.shortLabel ?? StatementFormatter.compactPeriodEnd(q.periodEnd),
                total: q.numericRevenue * q.scale,
                growthPct: pct,
                growthRun: growthRun
            )
        }
    }

    private var maxRevenue: Double {
        max(1, summaries.map(\.total).max() ?? 1)
    }

    var body: some View {
        let axisLabelWidth: CGFloat = narrow ? 30 : 42
        let quarters = summaries
        VStack(alignment: .leading, spacing: 3) {
            Chart {
                ForEach(barSlices) { slice in
                    BarMark(
                        x: .value("季度", slice.periodEnd),
                        y: .value("营收", slice.value),
                        width: .ratio(0.54)
                    )
                    .foregroundStyle(StatementChartColors.bizColor(slot: slice.slot))
                    .accessibilityLabel(Text(slice.segmentName))
                }

                // 增长率折线（映射到柱状图上半区视觉轨道，清晰对比趋势）
                let validGrowths = quarters.compactMap(\.growthPct)
                if !validGrowths.isEmpty {
                    let minG = min(validGrowths.min() ?? 0, 0)
                    let maxG = max(validGrowths.max() ?? 10, 10)
                    let spanG = max(1, maxG - minG)
                    ForEach(Array(quarters.enumerated()), id: \.element.id) { index, item in
                        if let g = item.growthPct {
                            let mappedY = maxRevenue * (0.28 + 0.64 * ((g - minG) / spanG))
                            let growthLabel = String(format: "%@%.0f%%", g >= 0 ? "+" : "", g)
                            LineMark(
                                x: .value("季度", item.periodEnd),
                                y: .value("增速", mappedY),
                                series: .value("连续财季", item.growthRun)
                            )
                            .foregroundStyle(DesignTokens.Colors.textPrimary.opacity(0.9))
                            .lineStyle(StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
                            .interpolationMethod(.monotone)

                            PointMark(
                                x: .value("季度", item.periodEnd),
                                y: .value("增速", mappedY)
                            )
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .symbolSize(24)
                            .accessibilityLabel(Text("营收增速"))
                            .accessibilityValue(Text(growthLabel))

                            if !narrow || (quarters.count - 1 - index).isMultiple(of: 2) {
                                PointMark(
                                    x: .value("季度", item.periodEnd),
                                    y: .value("标签位置", max(mappedY, item.total))
                                )
                                .foregroundStyle(.clear)
                                .symbolSize(0)
                                .accessibilityHidden(true)
                                .annotation(position: .top, spacing: 3) {
                                    Text(growthLabel)
                                        .font(.caption2.weight(.semibold).monospacedDigit())
                                        .lineLimit(1)
                                        .minimumScaleFactor(0.75)
                                        .foregroundStyle(g >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                                }
                            }
                        }
                    }
                }
            }
            .chartXScale(domain: quarters.map(\.periodEnd))
            .chartYScale(domain: 0...(maxRevenue * 1.24))
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 3]))
                        .foregroundStyle(DesignTokens.Colors.hairline)
                    if let num = value.as(Double.self) {
                        AxisValueLabel {
                            Text(shortAxisMoney(num))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                                .frame(width: axisLabelWidth, alignment: .trailing)
                        }
                    }
                }
            }
            .chartXAxis(.hidden)
            .frame(height: plotHeight)
            .chartOverlay { proxy in
                GeometryReader { geo in
                    Rectangle().fill(.clear).contentShape(Rectangle())
                        .onTapGesture { location in
                            guard let plotFrame = proxy.plotFrame else { return }
                            let x = location.x - geo[plotFrame].origin.x
                            if let period: String = proxy.value(atX: x), availablePeriods.contains(period) {
                                DesignTokens.selectionTick()
                                onSelectPeriod(period)
                            }
                        }
                }
            }

            // 底部季度金额摘要行
            HStack(spacing: narrow ? 2 : 4) {
                ForEach(quarters) { item in
                    let isCurrent = item.periodEnd == currentPeriodEnd
                    let canPick = availablePeriods.contains(item.periodEnd)
                    Button {
                        if canPick {
                            DesignTokens.selectionTick()
                            onSelectPeriod(item.periodEnd)
                        }
                    } label: {
                        VStack(spacing: 2) {
                            Text(item.periodLabel)
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(isCurrent ? DesignTokens.Colors.techCyan : DesignTokens.Colors.textTertiary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                            Text(StatementFormatter.compactMoney(item.total, showsCurrency: false))
                                .font(.caption2.weight(isCurrent ? .bold : .medium).monospacedDigit())
                                .foregroundStyle(isCurrent ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.65)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, compact ? 2 : 5)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(isCurrent ? DesignTokens.Colors.elevated : .clear)
                        )
                        .frame(minHeight: 44)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .disabled(!canPick)
                    .accessibilityAddTraits(isCurrent ? .isSelected : [])
                }
            }
            .padding(.leading, axisLabelWidth + 3)
        }
    }
}

// MARK: - 4. 现金流 & 资产负债表下方：原生 Swift Charts 季度指标柱状图

struct CapitalTrendPoint: Identifiable {
    var id: String { periodEnd }
    let periodEnd: String
    let periodLabel: String
    let value: Double
}

struct CapitalTrendSeries: Identifiable {
    let id: String
    let title: String
    let accent: Color
    let points: [CapitalTrendPoint]
}

private struct NativeCapitalTrendCard: View {
    let seriesList: [CapitalTrendSeries]
    let currency: String
    let currentPeriodEnd: String
    let plotHeight: CGFloat
    let compact: Bool
    let onSelectPeriod: (String) -> Void

    @State private var selectedSeriesId: String = ""

    private var activeSeries: CapitalTrendSeries? {
        seriesList.first(where: { $0.id == selectedSeriesId }) ?? seriesList.first
    }

    var body: some View {
        if let series = activeSeries, !series.points.isEmpty {
            let values = series.points.map(\.value)
            let minVal = min(0, values.min() ?? 0)
            let maxVal = max(0, values.max() ?? 1)
            let pad = max(abs(maxVal), abs(minVal)) * 0.22

            VStack(alignment: .leading, spacing: compact ? 3 : 8) {
                if seriesList.count > 1 {
                    HStack(spacing: 2) {
                        ForEach(seriesList) { s in
                            let active = s.id == series.id
                            Button {
                                DesignTokens.selectionTick()
                                selectedSeriesId = s.id
                            } label: {
                                Text(s.title)
                                    .font(.caption2.weight(active ? .semibold : .regular))
                                    .foregroundStyle(active ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                    .padding(.horizontal, 8)
                                    .padding(.vertical, 4)
                                    .background(
                                        Capsule(style: .continuous)
                                            .fill(active ? DesignTokens.Colors.elevated : .clear)
                                    )
                                    .frame(minWidth: 44, minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(active ? .isSelected : [])
                        }
                    }
                    .padding(2)
                    .background(Capsule(style: .continuous).fill(DesignTokens.Colors.canvas.opacity(0.6)))
                } else {
                    Text(series.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                }

                Chart {
                    if minVal < 0 {
                        RuleMark(y: .value("零线", 0))
                            .foregroundStyle(DesignTokens.Colors.textTertiary.opacity(0.6))
                            .lineStyle(StrokeStyle(lineWidth: 0.8))
                    }
                    ForEach(series.points) { pt in
                        let isCurrent = pt.periodEnd == currentPeriodEnd
                        let barColor = pt.value < 0 ? StatementChartColors.loss : series.accent
                        BarMark(
                            x: .value("期末", pt.periodEnd),
                            y: .value("金额", pt.value),
                            width: .ratio(0.52)
                        )
                        .foregroundStyle(barColor.opacity(isCurrent ? 0.96 : 0.62))
                        .cornerRadius(4)
                        .annotation(position: pt.value >= 0 ? .top : .bottom, spacing: 3) {
                            Text(shortAxisMoney(pt.value))
                                .font(.caption2.weight(isCurrent ? .bold : .medium).monospacedDigit())
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                                .foregroundStyle(isCurrent ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                        }
                    }
                }
                .chartYScale(domain: (minVal - (minVal < 0 ? pad : 0))...(maxVal + pad))
                .chartYAxis {
                    AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                        AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 3]))
                            .foregroundStyle(DesignTokens.Colors.hairline)
                        if let num = value.as(Double.self) {
                            AxisValueLabel {
                                Text(shortAxisMoney(num))
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                    }
                }
                .chartXAxis {
                    AxisMarks { value in
                        if let period = value.as(String.self),
                           let point = series.points.first(where: { $0.periodEnd == period }) {
                            let isCurrent = point.periodEnd == currentPeriodEnd
                            AxisValueLabel {
                                Text(point.periodLabel)
                                    .font(.caption2.weight(isCurrent ? .semibold : .regular).monospacedDigit())
                                    .foregroundStyle(isCurrent ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                            }
                        }
                    }
                }
                .frame(height: plotHeight)
                .chartOverlay { proxy in
                    GeometryReader { geo in
                        Rectangle().fill(.clear).contentShape(Rectangle())
                            .onTapGesture { location in
                                guard let plotFrame = proxy.plotFrame else { return }
                                let x = location.x - geo[plotFrame].origin.x
                                if let period: String = proxy.value(atX: x),
                                   series.points.contains(where: { $0.periodEnd == period }) {
                                    DesignTokens.selectionTick()
                                    onSelectPeriod(period)
                                }
                            }
                    }
                }
                .id(series.id)
            }
            .padding(compact ? 6 : 12)
            .background(
                RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                    .fill(DesignTokens.Colors.card)
                    .overlay(
                        RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                            .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.5)
                    )
            )
        }
    }
}

private func shortAxisMoney(_ value: Double) -> String {
    let sign = value < 0 ? "−" : ""
    let a = abs(value)
    if a >= 1e12 { return String(format: "%@%.1f万亿", sign, a / 1e12) }
    if a >= 1e8 {
        return a >= 1e10 ? String(format: "%@%.0f亿", sign, a / 1e8) : String(format: "%@%.1f亿", sign, a / 1e8)
    }
    if a >= 1e4 { return String(format: "%@%.0f万", sign, a / 1e4) }
    return "\(sign)\(Int(a.rounded()))"
}
