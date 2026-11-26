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

    static func bizColor(slot: Int) -> Color {
        switch slot {
        case 1: biz1
        case 2: biz2
        case 3: biz3
        case 4: biz4
        default: biz0
        }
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
    let comparison: StatementComparison?
    let onSelectPeriod: (String) -> Void
    @State private var selectedNodeId: String?

    private var graph: FinancialGraphModel {
        StatementGraphBuilder.buildFlowGraph(from: quarter)
    }

    var body: some View {
        GeometryReader { geo in
            let chartWidth = max(320, geo.size.width - DesignTokens.Layout.horizontalPadding * 2)
            if let layout = StatementGraphBuilder.layoutFlow(
                graph: graph,
                containerWidth: chartWidth,
                currency: quarter.currency,
                scale: quarter.scale
            ) {
                ScrollView(.vertical, showsIndicators: false) {
                    VStack(alignment: .leading, spacing: 14) {
                        headerSummary(layout: layout)

                        ScrollView(.horizontal, showsIndicators: false) {
                            ZStack(alignment: .topLeading) {
                                Canvas { context, _ in
                                    drawLinks(in: &context, layout: layout)
                                    drawNodes(in: &context, layout: layout)
                                    drawLabels(in: &context, layout: layout)
                                }
                                .frame(width: layout.width, height: layout.height)
                                .contentShape(Rectangle())
                                .onTapGesture { location in
                                    handleTap(at: location, layout: layout)
                                }
                            }
                        }

                        if let selectedId = selectedNodeId,
                           let node = layout.nodes.first(where: { $0.id == selectedId }) {
                            nodeDetailCard(node: node, layout: layout)
                                .transition(.opacity.combined(with: .move(edge: .bottom)))
                        } else {
                            hintBar(layout.width > chartWidth ? "左右滑动查看完整流向 · 点按色块高亮明细" : "点按任意色块或流向可高亮查看明细")
                        }

                        if let history = revenueHistory, !history.quarters.isEmpty {
                            NativeRevenueTrendCard(
                                history: history,
                                currentPeriodEnd: quarter.periodEnd,
                                availablePeriods: availablePeriods,
                                externalComparison: comparison,
                                onSelectPeriod: onSelectPeriod
                            )
                            .padding(.top, 4)
                        }
                    }
                    .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                    .padding(.bottom, DesignTokens.Layout.companyDockClearance)
                }
            } else {
                emptyState("暂无可绘制的利润流向数据")
            }
        }
    }

    private func drawLinks(in context: inout GraphicsContext, layout: FlowInfographicLayout) {
        let activeSet = relatedNodes(for: selectedNodeId, links: layout.links)
        for link in layout.links {
            let color = StatementChartColors.flowColor(tone: link.tone, segmentSlot: link.segmentSlot)
            let isLit = selectedNodeId == nil || (activeSet.contains(link.source) && activeSet.contains(link.target))
            let opacity: Double = selectedNodeId == nil ? 0.34 : (isLit ? 0.62 : 0.08)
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
            context.fill(rounded, with: .color(color.opacity(isLit ? 0.96 : 0.22)))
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
            let totalH = node.stackedLines.reduce(CGFloat(0)) { $0 + $1.advance }
            var cursorY: CGFloat = node.side == .top ? (node.y - 6 - totalH) : (node.y + node.h + 6)
            let centerX = node.x + layout.nodeWidth / 2
            let clampedX = min(max(centerX, 44), layout.width - 44)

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
                context.draw(resolved, at: CGPoint(x: clampedX, y: cursorY + line.advance / 2), anchor: .center)
                cursorY += line.advance
            }
        }
    }

    private func handleTap(at point: CGPoint, layout: FlowInfographicLayout) {
        let hit = layout.nodes.first { n in
            let rect = CGRect(x: n.x - 28, y: n.y - 44, width: layout.nodeWidth + 56, height: n.h + 88)
            return rect.contains(point)
        }
        withAnimation(.spring(response: 0.26, dampingFraction: 0.85)) {
            if let hit {
                selectedNodeId = (selectedNodeId == hit.id) ? nil : hit.id
                DesignTokens.selectionTick()
            } else {
                selectedNodeId = nil
            }
        }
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

    private func headerSummary(layout: FlowInfographicLayout) -> some View {
        let rev = quarter.figure("revenue")
        let gross = quarter.figure("gross")
        let net = quarter.figure("net")
        return HStack(spacing: 10) {
            if let rev {
                kpiPill(title: "总营收", value: StatementFormatter.compactFlowValue(rev, currency: quarter.currency, scale: quarter.scale), accent: StatementChartColors.flowRevenue)
            }
            if let gross, let rev, rev > 0 {
                kpiPill(title: "毛利率", value: String(format: "%.1f%%", gross / rev * 100), accent: StatementChartColors.flowProfit)
            }
            if let net {
                let isLoss = net < 0
                kpiPill(
                    title: isLoss ? "净亏损" : "净利润",
                    value: StatementFormatter.compactFlowValue(abs(net), currency: quarter.currency, scale: quarter.scale),
                    accent: isLoss ? StatementChartColors.loss : StatementChartColors.flowProfit
                )
            }
        }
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
                Text("占营收比例")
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
    let onSelectPeriod: (String) -> Void
    @State private var selectedKey: String?

    var body: some View {
        GeometryReader { geo in
            let width = max(320, geo.size.width - DesignTokens.Layout.horizontalPadding * 2)
            let layout = PoolModelBuilder.layoutPool(pool, width: width)

            ScrollView(.vertical, showsIndicators: false) {
                VStack(alignment: .leading, spacing: 14) {
                    poolHeader

                    Canvas { context, _ in
                        drawColumnHeaders(in: &context, layout: layout)
                        drawPoolBands(in: &context, layout: layout)
                        drawPoolBars(in: &context, layout: layout)
                        drawPoolLabels(in: &context, layout: layout)
                    }
                    .frame(width: layout.width, height: layout.height)
                    .contentShape(Rectangle())
                    .onTapGesture { point in
                        handleTap(at: point, layout: layout)
                    }

                    if let key = selectedKey,
                       let node = layout.nodes.first(where: { $0.item.key == key }) {
                        poolDetailCard(node: node)
                            .transition(.opacity.combined(with: .move(edge: .bottom)))
                    } else {
                        hintBar("点按左侧来源或右侧去向可查看构成明细")
                    }

                    if !trendSeries.isEmpty {
                        NativeCapitalTrendCard(
                            seriesList: trendSeries,
                            currency: pool.currency,
                            currentPeriodEnd: currentPeriodEnd,
                            onSelectPeriod: onSelectPeriod
                        )
                        .padding(.top, 4)
                    }
                }
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .padding(.bottom, DesignTokens.Layout.companyDockClearance)
            }
        }
    }

    private var poolHeader: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Text(pool.title)
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Text(StatementFormatter.compactMoney(pool.total, currency: pool.currency))
                    .font(.headline.weight(.bold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
            }
            Spacer()
            HStack(spacing: 12) {
                Label("\(pool.sources.count) 项来源", systemImage: "arrow.right.circle.fill")
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Label("\(pool.uses.count) 项去向", systemImage: "arrow.left.circle.fill")
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
        }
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

            if n.side == .source {
                let x = n.x - 8
                context.draw(nameResolved, at: CGPoint(x: x, y: midY - 8), anchor: .trailing)
                context.draw(valResolved, at: CGPoint(x: x, y: midY + 9), anchor: .trailing)
            } else {
                let x = n.x + layout.bar + 8
                context.draw(nameResolved, at: CGPoint(x: x, y: midY - 8), anchor: .leading)
                context.draw(valResolved, at: CGPoint(x: x, y: midY + 9), anchor: .leading)
            }
        }
    }

    private func handleTap(at point: CGPoint, layout: PoolLayout) {
        let hit = layout.nodes.first { n in
            let rect: CGRect = n.side == .source
                ? CGRect(x: 0, y: n.y - 20, width: layout.center, height: n.h + 40)
                : CGRect(x: layout.center + layout.bar, y: n.y - 20, width: layout.width - layout.center, height: n.h + 40)
            return rect.contains(point)
        }
        withAnimation(.spring(response: 0.26, dampingFraction: 0.85)) {
            if let hit {
                selectedKey = (selectedKey == hit.item.key) ? nil : hit.item.key
                DesignTokens.selectionTick()
            } else {
                selectedKey = nil
            }
        }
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
                Text("占\(pool.title)比例")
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

private func kpiPill(title: String, value: String, accent: Color) -> some View {
    VStack(alignment: .leading, spacing: 3) {
        HStack(spacing: 5) {
            Circle().fill(accent).frame(width: 6, height: 6)
            Text(title)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        Text(value)
            .font(.footnote.weight(.semibold).monospacedDigit())
            .foregroundStyle(DesignTokens.Colors.textPrimary)
            .lineLimit(1)
            .minimumScaleFactor(0.8)
    }
    .frame(maxWidth: .infinity, alignment: .leading)
    .padding(.horizontal, 10)
    .padding(.vertical, 8)
    .background(
        RoundedRectangle(cornerRadius: 12, style: .continuous)
            .fill(DesignTokens.Colors.card)
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.5)
            )
    )
}

private func hintBar(_ text: String) -> some View {
    HStack(spacing: 6) {
        Image(systemName: "hand.tap")
            .font(.caption2)
        Text(text)
            .font(.caption2)
    }
    .foregroundStyle(DesignTokens.Colors.textTertiary)
    .frame(maxWidth: .infinity, alignment: .center)
    .padding(.vertical, 6)
}

private func emptyState(_ message: String) -> some View {
    Text(message)
        .font(.footnote)
        .foregroundStyle(DesignTokens.Colors.textSecondary)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
}

// MARK: - 3. 利润表下方：原生 Swift Charts 季度营收堆叠柱状图 + 同比/环比折线

private struct NativeRevenueTrendCard: View {
    enum GrowthBasis: String, CaseIterable {
        case yoy = "同比"
        case qoq = "环比"
        var lag: Int { self == .yoy ? 4 : 1 }
    }

    struct BarSlice: Identifiable {
        let id: String
        let periodEnd: String
        let periodLabel: String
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
    }

    let history: RevenueHistoryDTO
    let currentPeriodEnd: String
    let availablePeriods: Set<String>
    let externalComparison: StatementComparison?
    let onSelectPeriod: (String) -> Void

    @State private var basis: GrowthBasis = .yoy

    private var sortedAll: [RevenueHistoryQuarterDTO] {
        history.quarters.sorted { $0.periodEnd < $1.periodEnd }
    }

    private var visibleQuarters: [RevenueHistoryQuarterDTO] {
        Array(sortedAll.suffix(5))
    }

    private var currency: String {
        visibleQuarters.last?.currency ?? "USD"
    }

    private var scale: Double {
        visibleQuarters.last?.scale ?? 1
    }

    private var segmentOrder: [(name: String, slot: Int)] {
        // 按最新季度的分部降序分配颜色槽位（1:1 对齐上方桑基图 --biz-1..4）
        let latestSegs = (visibleQuarters.last?.segments ?? [])
            .filter { $0.numericValue > 0 }
            .sorted { $0.numericValue > $1.numericValue }
        if latestSegs.count >= 2 {
            var list: [(String, Int)] = latestSegs.prefix(4).enumerated().map { ($0.element.name, $0.offset + 1) }
            if latestSegs.count > 4 { list.append(("其他业务", 0)) }
            return list
        }
        return [("总营收", 0)]
    }

    private var barSlices: [BarSlice] {
        let order = segmentOrder
        let keptNames = Set(order.map(\.name))
        let slotMap = Dictionary(uniqueKeysWithValues: order.map { ($0.name, $0.slot) })
        var out: [BarSlice] = []

        for q in visibleQuarters {
            let pLabel = shortQuarterLabel(q.periodEnd)
            let segs = (q.segments ?? []).filter { $0.numericValue > 0 }
            if order.count > 1 && segs.count >= 2 {
                var matchedSum = 0.0
                var otherSum = 0.0
                for s in segs {
                    if keptNames.contains(s.name) {
                        out.append(BarSlice(
                            id: "\(q.periodEnd)-\(s.name)",
                            periodEnd: q.periodEnd,
                            periodLabel: pLabel,
                            segmentName: s.name,
                            slot: slotMap[s.name] ?? 0,
                            value: s.numericValue * q.scale
                        ))
                        matchedSum += s.numericValue
                    } else {
                        otherSum += s.numericValue
                    }
                }
                if otherSum > 0 {
                    out.append(BarSlice(
                        id: "\(q.periodEnd)-other",
                        periodEnd: q.periodEnd,
                        periodLabel: pLabel,
                        segmentName: "其他业务",
                        slot: 0,
                        value: otherSum * q.scale
                    ))
                } else if matchedSum == 0 {
                    out.append(BarSlice(
                        id: "\(q.periodEnd)-total",
                        periodEnd: q.periodEnd,
                        periodLabel: pLabel,
                        segmentName: "总营收",
                        slot: 0,
                        value: q.numericRevenue * q.scale
                    ))
                }
            } else {
                out.append(BarSlice(
                    id: "\(q.periodEnd)-total",
                    periodEnd: q.periodEnd,
                    periodLabel: pLabel,
                    segmentName: "总营收",
                    slot: 0,
                    value: q.numericRevenue * q.scale
                ))
            }
        }
        return out
    }

    private var summaries: [QuarterSummary] {
        let all = sortedAll
        let lag = effectiveBasis.lag
        let offset = max(0, all.count - visibleQuarters.count)
        return visibleQuarters.enumerated().map { idx, q in
            let globalIdx = offset + idx
            var pct: Double? = nil
            if globalIdx >= lag {
                let prev = all[globalIdx - lag].numericRevenue * all[globalIdx - lag].scale
                let curr = q.numericRevenue * q.scale
                if prev > 0 {
                    pct = (curr - prev) / prev * 100
                }
            }
            return QuarterSummary(
                periodEnd: q.periodEnd,
                periodLabel: shortQuarterLabel(q.periodEnd),
                total: q.numericRevenue * q.scale,
                growthPct: pct
            )
        }
    }

    private var effectiveBasis: GrowthBasis {
        let preferred: GrowthBasis = externalComparison == .quarterOverQuarter ? .qoq : (externalComparison == .yearOverYear ? .yoy : basis)
        if preferred == .yoy && sortedAll.count < 5 { return .qoq }
        return preferred
    }

    private var maxRevenue: Double {
        max(1, summaries.map(\.total).max() ?? 1)
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("季度营收趋势")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    if let latest = summaries.last, let g = latest.growthPct {
                        HStack(spacing: 6) {
                            Text("最新\(effectiveBasis.rawValue)")
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                            Text(String(format: "%@%.1f%%", g >= 0 ? "+" : "", g))
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(g >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                        }
                    }
                }
                Spacer()
                if sortedAll.count >= 5 {
                    HStack(spacing: 2) {
                        ForEach(GrowthBasis.allCases, id: \.self) { opt in
                            Button {
                                DesignTokens.selectionTick()
                                withAnimation(.spring(response: 0.25, dampingFraction: 0.85)) {
                                    basis = opt
                                }
                            } label: {
                                Text(opt.rawValue)
                                    .font(.caption2.weight(basis == opt ? .semibold : .regular))
                                    .foregroundStyle(basis == opt ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                    .padding(.horizontal, 9)
                                    .padding(.vertical, 4)
                                    .background(
                                        Capsule(style: .continuous)
                                            .fill(basis == opt ? DesignTokens.Colors.elevated : .clear)
                                    )
                            }
                            .buttonStyle(.plain)
                        }
                    }
                    .padding(2)
                    .background(Capsule(style: .continuous).fill(DesignTokens.Colors.canvas.opacity(0.6)))
                }
            }

            // 图例
            if segmentOrder.count > 1 {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 10) {
                        ForEach(segmentOrder, id: \.name) { item in
                            HStack(spacing: 4) {
                                RoundedRectangle(cornerRadius: 2)
                                    .fill(StatementChartColors.bizColor(slot: item.slot))
                                    .frame(width: 8, height: 8)
                                Text(item.name)
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    .lineLimit(1)
                            }
                        }
                    }
                }
            }

            // Swift Charts 堆叠柱状图 + 顶部数值/增速标注
            Chart {
                ForEach(barSlices) { slice in
                    let isCurrent = slice.periodEnd == currentPeriodEnd
                    BarMark(
                        x: .value("季度", slice.periodLabel),
                        y: .value("营收", slice.value),
                        width: .ratio(0.54)
                    )
                    .foregroundStyle(StatementChartColors.bizColor(slot: slice.slot).opacity(isCurrent ? 0.96 : 0.62))
                    .cornerRadius(3)
                }

                // 增长率折线（映射到柱状图上半区视觉轨道，清晰对比趋势）
                let validGrowths = summaries.compactMap(\.growthPct)
                if validGrowths.count >= 2 {
                    let minG = min(validGrowths.min() ?? 0, 0)
                    let maxG = max(validGrowths.max() ?? 10, 10)
                    let spanG = max(1, maxG - minG)
                    ForEach(summaries) { item in
                        if let g = item.growthPct {
                            let mappedY = maxRevenue * (0.28 + 0.64 * ((g - minG) / spanG))
                            LineMark(
                                x: .value("季度", item.periodLabel),
                                y: .value("增速", mappedY)
                            )
                            .foregroundStyle(DesignTokens.Colors.textPrimary.opacity(0.9))
                            .lineStyle(StrokeStyle(lineWidth: 1.8, lineCap: .round, lineJoin: .round))
                            .interpolationMethod(.monotone)

                            PointMark(
                                x: .value("季度", item.periodLabel),
                                y: .value("增速", mappedY)
                            )
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .symbolSize(24)
                            .annotation(position: .top, spacing: 3) {
                                Text(String(format: "%@%.0f%%", g >= 0 ? "+" : "", g))
                                    .font(.system(size: 9.5, weight: .semibold).monospacedDigit())
                                    .foregroundStyle(g >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                            }
                        }
                    }
                }
            }
            .chartYScale(domain: 0...(maxRevenue * 1.24))
            .chartYAxis {
                AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 3]))
                        .foregroundStyle(DesignTokens.Colors.hairline)
                    if let num = value.as(Double.self) {
                        AxisValueLabel {
                            Text(shortAxisMoney(num))
                                .font(.system(size: 10).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                    }
                }
            }
            .chartXAxis {
                AxisMarks { value in
                    if let label = value.as(String.self) {
                        let isCurrent = summaries.first(where: { $0.periodLabel == label })?.periodEnd == currentPeriodEnd
                        AxisValueLabel {
                            Text(label)
                                .font(.system(size: 10.5, weight: isCurrent ? .semibold : .regular).monospacedDigit())
                                .foregroundStyle(isCurrent ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                        }
                    }
                }
            }
            .frame(height: 196)
            .chartOverlay { proxy in
                GeometryReader { geo in
                    Rectangle().fill(.clear).contentShape(Rectangle())
                        .onTapGesture { location in
                            guard let plotFrame = proxy.plotFrame else { return }
                            let x = location.x - geo[plotFrame].origin.x
                            if let label: String = proxy.value(atX: x),
                               let matched = summaries.first(where: { $0.periodLabel == label }),
                               availablePeriods.contains(matched.periodEnd) {
                                DesignTokens.selectionTick()
                                onSelectPeriod(matched.periodEnd)
                            }
                        }
                }
            }

            // 底部季度金额摘要行
            HStack(spacing: 4) {
                ForEach(summaries) { item in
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
                                .font(.system(size: 9.5).monospacedDigit())
                                .foregroundStyle(isCurrent ? DesignTokens.Colors.techCyan : DesignTokens.Colors.textTertiary)
                            Text(StatementFormatter.compactMoney(item.total, currency: currency).replacingOccurrences(of: "美元", with: ""))
                                .font(.system(size: 10.5, weight: isCurrent ? .bold : .medium).monospacedDigit())
                                .foregroundStyle(isCurrent ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.75)
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5)
                        .background(
                            RoundedRectangle(cornerRadius: 8, style: .continuous)
                                .fill(isCurrent ? DesignTokens.Colors.elevated : .clear)
                        )
                    }
                    .buttonStyle(.plain)
                    .disabled(!canPick)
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

            VStack(alignment: .leading, spacing: 12) {
                HStack {
                    Text(series.title)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Spacer()
                    if seriesList.count > 1 {
                        HStack(spacing: 2) {
                            ForEach(seriesList) { s in
                                let active = s.id == series.id
                                Button {
                                    DesignTokens.selectionTick()
                                    withAnimation(.spring(response: 0.24, dampingFraction: 0.85)) {
                                        selectedSeriesId = s.id
                                    }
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
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(2)
                        .background(Capsule(style: .continuous).fill(DesignTokens.Colors.canvas.opacity(0.6)))
                    }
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
                            x: .value("季度", pt.periodLabel),
                            y: .value("金额", pt.value),
                            width: .ratio(0.52)
                        )
                        .foregroundStyle(barColor.opacity(isCurrent ? 0.96 : 0.62))
                        .cornerRadius(4)
                        .annotation(position: pt.value >= 0 ? .top : .bottom, spacing: 3) {
                            Text(shortAxisMoney(pt.value))
                                .font(.system(size: 9.5, weight: isCurrent ? .bold : .medium).monospacedDigit())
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
                                    .font(.system(size: 10).monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                    }
                }
                .chartXAxis {
                    AxisMarks { value in
                        if let label = value.as(String.self) {
                            let isCurrent = series.points.first(where: { $0.periodLabel == label })?.periodEnd == currentPeriodEnd
                            AxisValueLabel {
                                Text(label)
                                    .font(.system(size: 10.5, weight: isCurrent ? .semibold : .regular).monospacedDigit())
                                    .foregroundStyle(isCurrent ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                            }
                        }
                    }
                }
                .frame(height: 176)
                .chartOverlay { proxy in
                    GeometryReader { geo in
                        Rectangle().fill(.clear).contentShape(Rectangle())
                            .onTapGesture { location in
                                guard let plotFrame = proxy.plotFrame else { return }
                                let x = location.x - geo[plotFrame].origin.x
                                if let label: String = proxy.value(atX: x),
                                   let matched = series.points.first(where: { $0.periodLabel == label }) {
                                    DesignTokens.selectionTick()
                                    onSelectPeriod(matched.periodEnd)
                                }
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
            .onAppear {
                if selectedSeriesId.isEmpty, let first = seriesList.first {
                    selectedSeriesId = first.id
                }
            }
        }
    }
}

private func shortQuarterLabel(_ iso: String) -> String {
    let parts = iso.split(separator: "-")
    guard parts.count >= 2, let y = parts.first, let m = Int(parts[1]) else { return iso }
    let shortY = String(y.suffix(2))
    let q = (m - 1) / 3 + 1
    return "\(shortY)Q\(q)"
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
