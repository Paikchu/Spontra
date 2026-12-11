import SwiftUI

struct CompanyBusinessMapStageView: View {
    let ticker: String

    @State private var phase: Phase = .loading
    @State private var attempt = 0

    private enum Phase {
        case loading, guide(BusinessDirectory), ready(CompanyBusinessMap), unavailable, failed
    }

    private var stageTopPadding: CGFloat {
        if case .guide = phase { return 0 }
        return DesignTokens.Layout.topSafeClearance
    }

    var body: some View {
        Group {
            switch phase {
            case .loading:
                ProgressView("正在加载业务地图")
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            case .guide(let directory):
                BusinessGuideStage(directory: directory)
            case .ready(let map):
                NavigationStack {
                    BusinessMapOverview(map: map)
                        .toolbar(.hidden, for: .navigationBar)
                }
                .tint(DesignTokens.Colors.techBlue)
            case .unavailable:
                ContentUnavailableView("暂无业务地图", systemImage: "point.3.connected.trianglepath.dotted")
            case .failed:
                ContentUnavailableView {
                    Label("业务地图加载失败", systemImage: "wifi.exclamationmark")
                } actions: {
                    Button("重试") { attempt += 1 }
                }
            }
        }
        .padding(.top, stageTopPadding)
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
        .task(id: attempt) {
            phase = .loading
            do {
                if let directory = try? await SpontraAPIClient.shared.businessDirectory(ticker: ticker),
                   directory.businesses.contains(where: { $0.businessId == directory.defaultBusinessId }) {
                    try Task.checkCancellation()
                    phase = .guide(directory)
                    return
                }
                let map = try await SpontraAPIClient.shared.fetchBusinessMap(ticker: ticker)
                try Task.checkCancellation()
                phase = map.map(Phase.ready) ?? .unavailable
            } catch {
                if !Task.isCancelled { phase = .failed }
            }
        }
    }
}

private struct BusinessMapOverview: View {
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let map: CompanyBusinessMap

    private static let palette: [Color] = [
        DesignTokens.Colors.techCyan,
        DesignTokens.Colors.financialUp,
        DesignTokens.Colors.financialShift,
        DesignTokens.Colors.textSecondary
    ]

    private var period: String {
        if let year = map.fiscalYear, let quarter = map.fiscalQuarter {
            return "\(year) 财年 Q\(quarter) · 截至 \(map.periodEnd)"
        }
        return "截至 \(map.periodEnd)"
    }

    private var shares: [Double] {
        guard let total = map.totalRevenue, total > 0 else { return [] }
        let amounts = map.nodes.compactMap(\.revenue)
        guard amounts.count == map.nodes.count, amounts.allSatisfy({ $0 >= 0 }),
              abs(amounts.reduce(0, +) - total) <= total * 1e-9 else { return [] }
        return amounts.map { $0 / total }
    }

    var body: some View {
        let shares = shares
        return BusinessMapPage {
            if verticalSizeClass == .compact, !dynamicTypeSize.isAccessibilitySize {
                ViewThatFits(in: .horizontal) {
                    HStack(spacing: 16) {
                        heading.fixedSize(horizontal: true, vertical: false)
                        Spacer(minLength: 0)
                        totalRevenue.fixedSize(horizontal: true, vertical: false)
                    }
                    stackedHeading
                }
            } else {
                stackedHeading
            }
            if shares.count > 1 {
                GeometryReader { geometry in
                    HStack(spacing: 0) {
                        ForEach(shares.indices, id: \.self) { index in
                            Self.palette[index % Self.palette.count]
                                .frame(width: geometry.size.width * shares[index])
                        }
                    }
                    .clipShape(Capsule())
                }
                .frame(height: 6)
                .accessibilityHidden(true)
            }
            BusinessMapRows(nodes: map.nodes, currency: map.currency, shares: shares, palette: Self.palette)
            BusinessMapSources(sources: map.sources)
        }
    }

    private var stackedHeading: some View {
        VStack(alignment: .leading, spacing: 18) {
            heading
            totalRevenue
        }
    }

    private var heading: some View {
        VStack(alignment: .leading, spacing: 5) {
            Text("业务构成")
                .font(.title2.bold())
                .accessibilityAddTraits(.isHeader)
            Text(period)
                .font(.subheadline)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
    }

    @ViewBuilder
    private var totalRevenue: some View {
        if let total = map.totalRevenue, let currency = map.currency {
            VStack(alignment: .leading, spacing: 5) {
                Text("总营收")
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Text(FinanceFormat.compactMoney(total, currency: currency))
                    .font(.title.bold().monospacedDigit())
            }
            .accessibilityElement(children: .combine)
        }
    }
}

private struct BusinessMapDetail: View {
    let node: CompanyBusinessMap.Node
    let currency: String?

    var body: some View {
        BusinessMapPage {
            VStack(alignment: .leading, spacing: 6) {
                Text(node.name)
                    .font(.title2.bold())
                    .accessibilityAddTraits(.isHeader)
                if let gloss = node.gloss {
                    Text(gloss)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                if let revenue = node.revenue, let currency {
                    Text("营收 \(FinanceFormat.compactMoney(revenue, currency: currency))")
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                }
            }
            if let summary = node.summary {
                Text(summary).lineSpacing(4)
            }
            if !node.revenueModels.isEmpty {
                VStack(alignment: .leading, spacing: 12) {
                    Text("收入模式").font(.headline).accessibilityAddTraits(.isHeader)
                    ForEach(node.revenueModels.indices, id: \.self) { index in
                        let model = node.revenueModels[index]
                        VStack(alignment: .leading, spacing: 4) {
                            Text(model.label).font(.subheadline.weight(.semibold))
                            Text(model.text).lineSpacing(4)
                        }
                    }
                }
            }
            if !node.children.isEmpty {
                VStack(alignment: .leading, spacing: 2) {
                    Text("下属业务及产品").font(.headline).accessibilityAddTraits(.isHeader)
                    BusinessMapRows(nodes: node.children, currency: currency)
                }
            }
            BusinessMapSources(sources: node.sources)
        }
        .navigationTitle("")
        .navigationBarTitleDisplayMode(.inline)
        .toolbar(.visible, for: .navigationBar)
    }
}

private struct BusinessMapRows: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize

    let nodes: [CompanyBusinessMap.Node]
    let currency: String?
    var shares: [Double] = []
    var palette: [Color] = []

    var body: some View {
        VStack(spacing: 0) {
            ForEach(Array(nodes.enumerated()), id: \.element.id) { index, node in
                Divider()
                if node.hasDetails {
                    NavigationLink {
                        BusinessMapDetail(node: node, currency: currency)
                    } label: {
                        row(node, index: index)
                    }
                    .buttonStyle(.plain)
                } else {
                    row(node, index: index)
                }
            }
            Divider()
        }
    }

    private func row(_ node: CompanyBusinessMap.Node, index: Int) -> some View {
        let largeText = dynamicTypeSize.isAccessibilitySize
        let layout = largeText
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
            : AnyLayout(HStackLayout(spacing: 12))

        return HStack(spacing: 10) {
            if !shares.isEmpty {
                Circle()
                    .fill(palette[index % palette.count])
                    .frame(width: 7, height: 7)
                    .accessibilityHidden(true)
            }
            layout {
                VStack(alignment: .leading, spacing: 3) {
                    Text(node.name).font(.body.weight(.semibold))
                    if let gloss = node.gloss {
                        Text(gloss)
                            .font(.subheadline)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if let revenue = node.revenue, let currency {
                    VStack(alignment: largeText ? .leading : .trailing, spacing: 3) {
                        Text(FinanceFormat.compactMoney(revenue, currency: currency))
                            .font(.subheadline.weight(.medium).monospacedDigit())
                        if !shares.isEmpty {
                            Text(shares[index].formatted(.percent.precision(.fractionLength(1))))
                                .font(.caption.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }
                    .fixedSize(horizontal: !largeText, vertical: false)
                }
            }
            if node.hasDetails {
                Image(systemName: "chevron.right")
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .accessibilityHidden(true)
            }
        }
        .foregroundStyle(DesignTokens.Colors.textPrimary)
        .padding(.vertical, 10)
        .frame(minHeight: 48)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }
}

private struct BusinessMapSources: View {
    let sources: [CompanyBusinessMap.Source]

    var body: some View {
        if !sources.isEmpty {
            VStack(alignment: .leading, spacing: 0) {
                Text("来源").font(.headline).accessibilityAddTraits(.isHeader)
                ForEach(sources, id: \.url) { source in
                    Link(destination: source.url) {
                        Label(source.title, systemImage: "arrow.up.right")
                            .font(.subheadline)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                }
            }
        }
    }
}

private struct BusinessMapPage<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 18) {
                content
            }
            .frame(maxWidth: 680, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, 12)
            .padding(.bottom, DesignTokens.Layout.companyDockClearance)
            .frame(maxWidth: .infinity)
        }
        .background(DesignTokens.Colors.canvas)
    }
}
