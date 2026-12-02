import SwiftUI
import WebKit

struct CompanyStreamStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var typeSize
    private static let longReportDetent: PresentationDetent = .fraction(0.8)

    @State private var enabledCategories: Set<StreamFilterCategory> = [.reports, .management]
    @State private var selectedItem: CompanyStreamItem?
    @State private var selectedEarningsItem: CompanyStreamItem?
    @State private var initialSheetDetail: FilingDetailAPIResponse?
    @State private var isLongReportSheet = false
    @State private var sheetDetent: PresentationDetent = .medium

    private var sheetDetents: Set<PresentationDetent> {
        isLongReportSheet ? [Self.longReportDetent, .large] : [.medium, .large]
    }

    private func adaptiveRow<Content: View>(spacing: CGFloat, @ViewBuilder content: () -> Content) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: spacing))
        return layout { content() }
    }

    var body: some View {
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 14) {
                adaptiveRow(spacing: 8) {
                    ForEach(StreamFilterCategory.allCases) { category in
                        let isOn = enabledCategories.contains(category)
                        Button {
                            toggleCategory(category)
                        } label: {
                            HStack(spacing: 4) {
                                if isOn {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 10, weight: .bold))
                                }
                                Text(category.label)
                                    .font(.caption.weight(.medium))
                            }
                            .foregroundStyle(
                                isOn
                                    ? DesignTokens.Colors.textPrimary
                                    : DesignTokens.Colors.textSecondary
                            )
                            .padding(.horizontal, 12)
                            .padding(.vertical, 5)
                            .frame(minHeight: 30)
                            .liquidGlass(
                                Capsule(),
                                tint: isOn ? DesignTokens.Colors.techBlue.opacity(0.32) : nil
                            )
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(isOn ? .isSelected : [])
                        .buttonStyle(LiquidGlassPressStyle())
                    }
                }
                .padding(.top, 2)

                // 3. 按后端合并后的时间线渲染：当季财报合并为单条研读卡片，其余事件按披露日倒序排列
                ForEach([CompanyFeed.filings, .events], id: \.self) { feed in
                    switch store.phase(feed) {
                    case .failed:
                        CompanyFeedFailure(feed: feed)
                    case .loading, nil:
                        if !store.hasCachedData(feed) { loadingRow("正在加载\(feed.rawValue)…") }
                    case .ready:
                        if !store.hasCachedData(feed) { emptyRow("暂无已发布的\(feed.rawValue)") }
                    }
                }
                if !store.currentStreamBlocks.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(store.currentStreamBlocks) { block in
                            switch block {
                            case .insiderDay(let day, let trades):
                                if enabledCategories.contains(.management) {
                                    DisclosureGroup {
                                        ForEach(trades) { trade in
                                            streamItemRow(trade)
                                        }
                                    } label: {
                                        Text("\(FinanceFormat.dotDate(day)) · \(trades.count) 条内部人买入")
                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                            .font(.subheadline.weight(.semibold))
                                            .frame(minHeight: 44, alignment: .leading)
                                    }
                                    Divider()
                                }
                            case .standalone(let item):
                                if enabledCategories.contains(item.category) {
                                    if item.kind == .earningsReport {
                                        earningsReportRow(item)
                                        Divider()
                                            .overlay(DesignTokens.Colors.hairline)
                                    } else {
                                        streamItemRow(item)
                                        Divider()
                                            .overlay(DesignTokens.Colors.hairline)
                                            .padding(.leading, 28)
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .modifier(CompanyStageRefresh())
        .overlay(alignment: .bottom) {
            // iOS 26/27 悬浮 Sheet 底部有微弱圆角间隙，弹窗开启时遮蔽最底缘避免底层文字漏出
            DesignTokens.Colors.canvas
                .frame(height: 44)
                .ignoresSafeArea(edges: .bottom)
                .opacity(selectedItem != nil ? 1 : 0)
                .animation(.easeOut(duration: 0.18), value: selectedItem != nil)
                .allowsHitTesting(false)
        }
        .sheet(item: $selectedItem, onDismiss: {
            initialSheetDetail = nil
        }) { item in
            CompanyStreamDetailSheet(
                ticker: store.selectedTicker,
                item: item,
                isExpanded: verticalSizeClass == .compact || sheetDetent == .large,
                initialDetail: initialSheetDetail,
                onLongReportResolved: { isLong in
                    applyResolvedLongReport(isLong, for: item.id)
                }
            )
            .environment(store)
            .presentationDetents(sheetDetents, selection: $sheetDetent)
            .presentationDragIndicator(.visible)
            .presentationBackground(DesignTokens.Colors.canvas)
            .presentationBackgroundInteraction(.disabled)
            .presentationContentInteraction(.scrolls)
        }
        .fullScreenCover(item: $selectedEarningsItem, onDismiss: {
            initialSheetDetail = nil
        }) { item in
            EarningsReportFullScreenView(
                ticker: store.selectedTicker,
                item: item,
                initialDetail: initialSheetDetail
            )
            .environment(store)
        }
        .onChange(of: store.currentStreamBlocks.count) { _, _ in
            openArticleIfRequested()
        }
        .onAppear {
            openArticleIfRequested()
        }
    }

    private func selectItem(_ item: CompanyStreamItem) {
        let cachedDetail = item.accessionNumber.flatMap {
            store.cachedFilingDetail(ticker: store.selectedTicker, accession: $0)
        }
        initialSheetDetail = cachedDetail
        if item.kind == .earningsReport {
            selectedEarningsItem = item
            return
        }
        let isLong = cachedDetail?.isLongReport ?? item.expectsLongReport
        isLongReportSheet = isLong
        if ProcessInfo.processInfo.arguments.contains("-expandArticle") {
            sheetDetent = .large
        } else {
            sheetDetent = isLong ? Self.longReportDetent : .medium
        }
        selectedItem = item
    }

    private func applyResolvedLongReport(_ isLong: Bool, for itemID: String) {
        guard selectedItem?.id == itemID else { return }
        guard !ProcessInfo.processInfo.arguments.contains("-expandArticle") else {
            isLongReportSheet = isLong
            return
        }
        if isLong {
            let shouldExpand = sheetDetent == .medium
            withAnimation(DesignTokens.Motion.transitionSpring) {
                isLongReportSheet = true
                if shouldExpand {
                    sheetDetent = Self.longReportDetent
                }
            }
        } else if isLongReportSheet {
            let shouldShrink = sheetDetent == Self.longReportDetent
            withAnimation(DesignTokens.Motion.transitionSpring) {
                isLongReportSheet = false
                if shouldShrink {
                    sheetDetent = .medium
                }
            }
        }
    }

    private func openArticleIfRequested() {
        guard selectedItem == nil && selectedEarningsItem == nil else { return }
        let args = ProcessInfo.processInfo.arguments
        let allItems = store.currentStreamBlocks.flatMap(\.items)
        if let idx = args.firstIndex(of: "-openAccession"), idx + 1 < args.count {
            let target = args[idx + 1]
            if let match = allItems.first(where: { $0.accessionNumber == target }) {
                selectItem(match)
            }
            return
        }
        if args.contains("-openFirstEarnings"),
           let first = allItems.first(where: { $0.kind == .earningsReport }) {
            selectItem(first)
            return
        }
        if args.contains("-openFirstArticle"),
           let first = allItems.first(where: { $0.accessionNumber != nil }) {
            selectItem(first)
        }
    }

    private func earningsReportRow(_ item: CompanyStreamItem) -> some View {
        Button {
            selectItem(item)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: item.iconName)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(width: 20, alignment: .center)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 8) {
                    adaptiveRow(spacing: 6) {
                        Text(item.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .multilineTextAlignment(.leading)

                        if let signal = item.overallSignal {
                            overallSignalBadge(signal)
                        }
                    }

                    if !item.highlights.isEmpty {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(item.highlights.enumerated()), id: \.offset) { index, point in
                                let hasNext = index < item.highlights.count - 1
                                HStack(alignment: .top, spacing: 8) {
                                    highlightSignalBadge(point.signal)

                                    Text(point.text)
                                        .font(.footnote)
                                        .foregroundStyle(DesignTokens.Colors.highlightText)
                                        .multilineTextAlignment(.leading)
                                        .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                                        .padding(.bottom, hasNext ? 7 : 0)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(alignment: .topLeading) {
                                    if hasNext {
                                        Rectangle()
                                            .fill(DesignTokens.Colors.highlightRailLine)
                                            .frame(width: 1)
                                            .padding(.top, 18)
                                            .padding(.leading, 8.5)
                                    }
                                }
                            }
                        }
                    } else if let headline = item.fallbackHeadline, !headline.isEmpty {
                        Text(headline)
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .multilineTextAlignment(.leading)
                            .lineLimit(2)
                    }

                    Text(item.metaLine)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
            }
            .padding(.vertical, 12)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
    }

    private func overallSignalBadge(_ signal: FilingOverallSignalDTO) -> some View {
        let isUp = signal.direction != "down"
        let count = min(max(signal.strength, 1), 3)
        let iconColor = isUp ? DesignTokens.Colors.signalUpIcon : DesignTokens.Colors.signalDownIcon
        let fillColor = isUp ? DesignTokens.Colors.signalUpFill : DesignTokens.Colors.signalDownFill
        let ringColor = isUp ? DesignTokens.Colors.signalUpRing : DesignTokens.Colors.signalDownRing

        return HStack(spacing: -1.5) {
            ForEach(0..<count, id: \.self) { _ in
                Image(systemName: isUp ? "arrow.up" : "arrow.down")
                    .font(.system(size: 10, weight: .bold))
            }
        }
        .foregroundStyle(iconColor)
        .padding(.horizontal, count == 1 ? 0 : 6)
        .frame(minWidth: 20, minHeight: 20)
        .background(Capsule().fill(fillColor))
        .overlay(Capsule().strokeBorder(ringColor, lineWidth: 1))
        .accessibilityLabel(isUp ? "整体偏正向，强度 \(count)" : "整体偏承压，强度 \(count)")
    }

    @ViewBuilder
    private func highlightSignalBadge(_ signal: String) -> some View {
        ZStack {
            Circle()
                .fill(DesignTokens.Colors.highlightBadgeSurface)
            Circle()
                .strokeBorder(DesignTokens.Colors.highlightBadgeRing, lineWidth: 1)

            switch signal {
            case "risk":
                Circle()
                    .fill(DesignTokens.Colors.highlightRiskFill)
                    .frame(width: 13, height: 13)
                Image(systemName: "exclamationmark")
                    .font(.system(size: 8.5, weight: .black))
                    .foregroundStyle(DesignTokens.Colors.highlightRiskIcon)
            case "positive":
                Image(systemName: "arrow.up")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(DesignTokens.Colors.highlightPositiveIcon)
            case "negative":
                Image(systemName: "arrow.down")
                    .font(.system(size: 9, weight: .bold))
                    .foregroundStyle(DesignTokens.Colors.highlightNegativeIcon)
            default:
                Circle()
                    .fill(DesignTokens.Colors.highlightNeutralIcon)
                    .frame(width: 4.5, height: 4.5)
            }
        }
        .frame(width: 18, height: 18)
    }

    private func streamItemRow(_ item: CompanyStreamItem) -> some View {
        Button {
            selectItem(item)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: item.iconName)
                    .font(.system(size: 14, weight: .regular))
                    .foregroundStyle(
                        item.isNegativeSignal
                            ? DesignTokens.Colors.textSecondary
                            : DesignTokens.Colors.textPrimary
                    )
                    .frame(width: 18, alignment: .center)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 3) {
                    Text(item.title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .multilineTextAlignment(.leading)
                        .lineLimit(2)

                    Text(item.metaLine)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
            }
            .padding(.vertical, 10)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
    }

    private func toggleCategory(_ category: StreamFilterCategory) {
        DesignTokens.selectionTick()
        if enabledCategories.contains(category) {
            if enabledCategories.count > 1 {
                enabledCategories.remove(category)
            }
        } else {
            enabledCategories.insert(category)
        }
    }

    private func loadingRow(_ text: String) -> some View {
        HStack(spacing: 10) {
            ProgressView().tint(DesignTokens.Colors.techCyan)
            Text(text).font(.footnote).foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .padding(.vertical, 16)
    }

    private func emptyRow(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(DesignTokens.Colors.textSecondary)
            .padding(.vertical, 16)
    }
}

private enum EarningsDetailTab: String, CaseIterable, Identifiable {
    case report = "分析报告"
    case statements = "财务报表"
    var id: Self { self }
}

struct EarningsReportFullScreenView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @ScaledMetric(relativeTo: .body) private var articleBodySize: CGFloat = 15

    let ticker: String
    let item: CompanyStreamItem
    let initialDetail: FilingDetailAPIResponse?

    @State private var activeTab: EarningsDetailTab = .report
    @State private var detail: FilingDetailAPIResponse?
    @State private var isLoadingArticle = false

    @State private var flowResponse: CompanyFlowAPIResponse?
    @State private var capitalResponse: CapitalAPIResponse?
    @State private var revenueSegments: [String: [StatementRevenueSegment]] = [:]
    @State private var isLoadingStatements = true
    @State private var statementsAttempt = 0
    @State private var statement: CompanyStatement = .profit
    @State private var selectedPeriodEnd: String?
    @State private var fallbackToLatest = false
    @State private var showImpactSheet = false

    init(
        ticker: String,
        item: CompanyStreamItem,
        initialDetail: FilingDetailAPIResponse? = nil
    ) {
        self.ticker = ticker
        self.item = item
        self.initialDetail = initialDetail
        _detail = State(initialValue: initialDetail)
    }

    private var resolvedPeriodTarget: StatementPeriodTarget {
        StatementPeriodTarget(
            periodEnd: item.periodEnd ?? detail?.filing?.reportBundle?.periodEnd,
            fiscalYear: item.fiscalYear,
            fiscalQuarter: item.fiscalQuarter
        )
    }

    var body: some View {
        NavigationStack {
            ZStack {
                DesignTokens.Colors.canvas.ignoresSafeArea()

                FilingReportBodyView(
                    item: item,
                    detail: detail,
                    isLoadingArticle: isLoadingArticle,
                    topPadding: 14,
                    bodyFontSize: min(max(articleBodySize, 15), 28)
                )
                .opacity(activeTab == .report ? 1 : 0)
                .allowsHitTesting(activeTab == .report)
                .accessibilityHidden(activeTab != .report)

                if activeTab == .statements {
                    EarningsStatementsView(
                        periodTarget: resolvedPeriodTarget,
                        periodHeading: item.quarterHeading,
                        flowResponse: flowResponse,
                        capitalResponse: capitalResponse,
                        revenueSegments: revenueSegments,
                        isLoading: isLoadingStatements,
                        statement: $statement,
                        selectedPeriodEnd: $selectedPeriodEnd,
                        fallbackToLatest: $fallbackToLatest,
                        onRetry: { statementsAttempt += 1 }
                    )
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    if #available(iOS 26.0, *) {
                        Button(role: .close) {
                            dismiss()
                        }
                        .accessibilityLabel("关闭")
                    } else {
                        Button {
                            dismiss()
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .frame(minWidth: 44, minHeight: 44)
                                .contentShape(Rectangle())
                        }
                        .accessibilityLabel("关闭")
                    }
                }

                ToolbarItem(placement: .principal) {
                    Picker("详情视图", selection: $activeTab) {
                        ForEach(EarningsDetailTab.allCases) { tab in
                            Text(tab.rawValue).tag(tab)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()
                    .frame(maxWidth: 220)
                    .sensoryFeedback(.selection, trigger: activeTab)
                }

                if activeTab == .report,
                   let artifact = detail?.artifact,
                   let chains = artifact.filingImpact?.chains,
                   !chains.isEmpty {
                    ToolbarItem(placement: .topBarTrailing) {
                        Button {
                            DesignTokens.selectionTick()
                            showImpactSheet = true
                        } label: {
                            Text("传导链 \(chains.count)")
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 10)
                                .padding(.vertical, 6)
                                .frame(minHeight: 32)
                                .background(DesignTokens.Colors.surfaceRaised, in: Capsule())
                                .overlay(Capsule().strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1))
                        }
                        .accessibilityLabel("查看 \(chains.count) 条投资传导链")
                    }
                }
            }
            .sheet(isPresented: $showImpactSheet) {
                if let artifact = detail?.artifact,
                   let chains = artifact.filingImpact?.chains,
                   !chains.isEmpty {
                    FilingImpactChainsSheet(artifact: artifact, chains: chains)
                        .presentationDetents([.medium, .large])
                        .presentationDragIndicator(.visible)
                        .presentationBackground(DesignTokens.Colors.surfaceRaised)
                }
            }
        }
        .onAppear {
            #if DEBUG
            let args = ProcessInfo.processInfo.arguments
            if let idx = args.firstIndex(of: "-detailTab"), idx + 1 < args.count,
               args[idx + 1] == "statements" {
                activeTab = .statements
            }
            if let idx = args.firstIndex(of: "-statement"), idx + 1 < args.count {
                switch args[idx + 1] {
                case "profit": statement = .profit
                case "cash": statement = .cash
                case "balance": statement = .balance
                default: break
                }
            }
            #endif
        }
        .task(id: item.id) {
            detail = initialDetail
            guard let accession = item.accessionNumber else {
                isLoadingArticle = false
                return
            }
            if detail == nil {
                isLoadingArticle = true
            }
            let loaded = await store.loadFilingDetail(ticker: ticker, accession: accession)
            guard !Task.isCancelled else { return }
            if let loaded {
                detail = loaded
            }
            isLoadingArticle = false
        }
        .task(id: "\(ticker)-\(item.id)-\(statementsAttempt)") {
            await loadStatements()
        }
    }

    private func loadStatements() async {
        isLoadingStatements = true
        async let flowTask = try? SpontraAPIClient.shared.fetchCompanyFlow(ticker: ticker)
        async let capitalTask = try? SpontraAPIClient.shared.fetchCapitalStructure(ticker: ticker)

        let (flowRes, capRes) = await (flowTask, capitalTask)
        guard !Task.isCancelled else { return }
        flowResponse = flowRes
        capitalResponse = capRes
        revenueSegments = StatementRevenueSegments.byPeriod(
            flow: flowRes?.allFlowQuarters ?? [],
            history: flowRes?.history?.quarters ?? []
        )
        isLoadingStatements = false
    }
}

struct CompanyStreamDetailSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @ScaledMetric(relativeTo: .body) private var articleBodySize: CGFloat = 15
    let ticker: String
    let item: CompanyStreamItem
    let isExpanded: Bool
    let initialDetail: FilingDetailAPIResponse?
    let onLongReportResolved: (Bool) -> Void

    @State private var detail: FilingDetailAPIResponse?
    @State private var isLoadingArticle = false

    init(
        ticker: String,
        item: CompanyStreamItem,
        isExpanded: Bool,
        initialDetail: FilingDetailAPIResponse? = nil,
        onLongReportResolved: @escaping (Bool) -> Void = { _ in }
    ) {
        self.ticker = ticker
        self.item = item
        self.isExpanded = isExpanded
        self.initialDetail = initialDetail
        self.onLongReportResolved = onLongReportResolved
        _detail = State(initialValue: initialDetail)
    }

    var body: some View {
        ZStack(alignment: .topLeading) {
            DesignTokens.Colors.canvas.ignoresSafeArea()

            FilingReportBodyView(
                item: item,
                detail: detail,
                isLoadingArticle: isLoadingArticle,
                topPadding: isExpanded ? 68 : 22,
                bodyFontSize: min(max(articleBodySize, 15), 28)
            )

            // 全屏详情使用关闭按钮，半屏详情使用系统拖动条。
            Button {
                dismiss()
            } label: {
                Image(systemName: "xmark")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(width: 44, height: 44)
                    .liquidGlass(Circle())
                    .contentShape(Circle())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("关闭")
            .padding(.leading, 16)
            .padding(.top, 14)
            .opacity(isExpanded ? 1 : 0)
            .scaleEffect(reduceMotion ? 1.0 : (isExpanded ? 1.0 : 0.84))
            .blur(radius: reduceMotion ? 0 : (isExpanded ? 0 : 6))
            .allowsHitTesting(isExpanded)
        }
        .animation(reduceMotion ? .easeOut(duration: 0.15) : DesignTokens.Motion.transitionSpring, value: isExpanded)
        .task(id: item.id) {
            detail = initialDetail
            guard let accession = item.accessionNumber else {
                isLoadingArticle = false
                return
            }
            if detail == nil {
                isLoadingArticle = true
            }
            let loaded = await store.loadFilingDetail(ticker: ticker, accession: accession)
            guard !Task.isCancelled else { return }
            if let loaded {
                detail = loaded
                onLongReportResolved(loaded.isLongReport)
            }
            isLoadingArticle = false
        }
    }
}

private struct FilingReportBodyView: View {
    @Environment(\.colorScheme) private var colorScheme
    let item: CompanyStreamItem
    let detail: FilingDetailAPIResponse?
    let isLoadingArticle: Bool
    let topPadding: CGFloat
    let bodyFontSize: CGFloat

    @State private var jumpTargetBlock: String?
    @State private var jumpNonce: Int = 0

    private static let orderedSections: [(id: String, label: String)] = [
        ("summary", "总览"),
        ("highlights", "亮点"),
        ("risks", "风险"),
        ("versus-prior", "跨期"),
        ("overlooked", "附注"),
        ("what-to-watch", "追踪")
    ]

    private func availableSections(in html: String) -> [(id: String, label: String)] {
        Self.orderedSections.filter { html.contains("data-block=\"\($0.id)\"") }
    }

    var body: some View {
        if isLoadingArticle {
            VStack(spacing: 10) {
                ProgressView().tint(DesignTokens.Colors.techCyan)
                Text("正在加载线上文章...")
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
        } else if let artifact = detail?.artifact, let html = artifact.html, !html.isEmpty {
            let sources = detail?.filing?.reportBundle?.sources ?? []
            let sections = availableSections(in: html)
            VStack(spacing: 0) {
                if sections.count >= 2 {
                    ScrollView(.horizontal, showsIndicators: false) {
                        HStack(spacing: 6) {
                            ForEach(sections, id: \.id) { section in
                                let selected = jumpTargetBlock == section.id
                                Button {
                                    DesignTokens.selectionTick()
                                    jumpTargetBlock = section.id
                                    jumpNonce += 1
                                } label: {
                                    Text(section.label)
                                        .font(.caption.weight(selected ? .semibold : .medium))
                                        .foregroundStyle(selected ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                                        .padding(.horizontal, 10)
                                        .padding(.vertical, 6)
                                        .frame(minHeight: 32)
                                        .background(
                                            selected ? DesignTokens.Colors.surfaceRaised : Color.clear,
                                            in: Capsule()
                                        )
                                        .overlay(
                                            Capsule().strokeBorder(selected ? DesignTokens.Colors.border : DesignTokens.Colors.hairline, lineWidth: 1)
                                        )
                                        .frame(minHeight: 40)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 4)
                    }
                    .background(DesignTokens.Colors.canvas)
                    .overlay(alignment: .bottom) {
                        Rectangle().fill(DesignTokens.Colors.hairline).frame(height: 1)
                    }
                }
                ArtifactWebView(
                    html: html,
                    css: artifact.css ?? "",
                    lang: artifact.lang ?? "zh-CN",
                    metaLine: item.metaLine,
                    edgarUrl: detail?.filing?.edgarUrl ?? item.edgarUrl,
                    sources: sources,
                    reportVersionNumber: detail?.filing?.reportBundle?.version,
                    isDark: colorScheme == .dark,
                    topPadding: sections.count >= 2 ? max(8, topPadding - 4) : topPadding,
                    bodyFontSize: bodyFontSize,
                    jumpTargetBlock: jumpTargetBlock,
                    jumpNonce: jumpNonce
                )
                .ignoresSafeArea(edges: .bottom)
            }
        } else {
            fallbackScrollContent
        }
    }

    private var fallbackScrollContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(item.metaLine)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)

                Text(item.title)
                    .font(.headline.weight(.bold))
                    .fontDesign(.serif)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Divider().overlay(DesignTokens.Colors.hairline)

                if let reportMarkdown = detail?.filing?.summary?.report, !reportMarkdown.isEmpty {
                    Text(reportMarkdown)
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineSpacing(4)
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("披露摘要")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Text(item.detailBody)
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(4)
                        Text(item.sourceLabel)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }

                let sources = detail?.filing?.reportBundle?.sources ?? []
                if !sources.isEmpty {
                    let versionTag = (detail?.filing?.reportBundle?.version ?? 0) > 1 ? " · v\(detail!.filing!.reportBundle!.version!)" : ""
                    VStack(alignment: .leading, spacing: 8) {
                        Text("数据来源\(versionTag)")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)

                        ForEach(sources) { src in
                            let labelText = "\(src.form) · \(src.kindLabelZh) · \(src.filingDate)\(src.title.map { " · \($0)" } ?? "")"
                            if let raw = src.destinationURLString, let url = URL(string: raw) {
                                Link(destination: url) {
                                    HStack {
                                        Image(systemName: "doc.text")
                                        Text(labelText)
                                            .font(.footnote.weight(.medium))
                                            .lineLimit(2)
                                        Spacer()
                                        Image(systemName: "arrow.up.right")
                                            .font(.caption2.weight(.bold))
                                    }
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 10)
                                    .frame(minHeight: 44)
                                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                            } else {
                                Text(labelText)
                                    .font(.footnote)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                        }
                    }
                    .padding(.top, 4)
                } else if let raw = detail?.filing?.edgarUrl ?? item.edgarUrl, let url = URL(string: raw) {
                    Link(destination: url) {
                        HStack {
                            Image(systemName: "safari")
                            Text("在 SEC EDGAR 查看原始文件")
                                .font(.footnote.weight(.semibold))
                            Spacer()
                            Image(systemName: "arrow.up.right")
                                .font(.caption2.weight(.bold))
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .frame(minHeight: 44)
                        .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .padding(.top, 4)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, topPadding)
            .padding(.bottom, 32)
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
    }
}

// MARK: - 线上 HTML 文章 WebKit 渲染器（完整复用 Web 端 artifact-frame 的 tokens.css + frame.css + artifact.css，还原指标网格、表格与 SVG 图表）

struct ArtifactWebView: UIViewRepresentable {
    let html: String
    let css: String
    let lang: String
    let metaLine: String
    let edgarUrl: String?
    let sources: [FilingReportSourceDTO]
    let reportVersionNumber: Int?
    let isDark: Bool
    let topPadding: CGFloat
    let bodyFontSize: CGFloat
    var jumpTargetBlock: String? = nil
    var jumpNonce: Int = 0

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.underPageBackgroundColor = UIColor(DesignTokens.Colors.canvas)
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.overrideUserInterfaceStyle = isDark ? .dark : .light
        context.coordinator.loadIfNeeded(
            webView: webView,
            html: html,
            css: css,
            lang: lang,
            metaLine: metaLine,
            edgarUrl: edgarUrl,
            sources: sources,
            reportVersionNumber: reportVersionNumber,
            isDark: isDark,
            topPadding: topPadding,
            bodyFontSize: bodyFontSize
        )
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        webView.underPageBackgroundColor = UIColor(DesignTokens.Colors.canvas)
        webView.overrideUserInterfaceStyle = isDark ? .dark : .light
        context.coordinator.loadIfNeeded(
            webView: webView,
            html: html,
            css: css,
            lang: lang,
            metaLine: metaLine,
            edgarUrl: edgarUrl,
            sources: sources,
            reportVersionNumber: reportVersionNumber,
            isDark: isDark,
            topPadding: topPadding,
            bodyFontSize: bodyFontSize
        )
        context.coordinator.syncPresentation(
            webView: webView,
            isDark: isDark,
            topPadding: topPadding,
            bodyFontSize: bodyFontSize
        )
        context.coordinator.jumpIfNeeded(webView: webView, blockId: jumpTargetBlock, nonce: jumpNonce)
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        private var loadedKey: String?
        private var lastIsDark: Bool?
        private var lastTopPadding: CGFloat?
        private var lastBodyFontSize: CGFloat?
        private var lastJumpNonce: Int = 0

        func loadIfNeeded(
            webView: WKWebView,
            html: String,
            css: String,
            lang: String,
            metaLine: String,
            edgarUrl: String?,
            sources: [FilingReportSourceDTO],
            reportVersionNumber: Int?,
            isDark: Bool,
            topPadding: CGFloat,
            bodyFontSize: CGFloat
        ) {
            let sourceKey = sources.map(\.id).joined(separator: ",")
            let key = "\(html.hashValue):\(css.hashValue):\(metaLine):\(sourceKey):\(reportVersionNumber ?? 0)"
            guard loadedKey != key else { return }
            loadedKey = key
            lastIsDark = isDark
            lastTopPadding = topPadding
            lastBodyFontSize = bodyFontSize
            let doc = Self.buildDocument(
                html: html,
                css: css,
                lang: lang,
                metaLine: metaLine,
                edgarUrl: edgarUrl,
                sources: sources,
                reportVersionNumber: reportVersionNumber,
                isDark: isDark,
                topPadding: topPadding,
                bodyFontSize: bodyFontSize
            )
            webView.loadHTMLString(doc, baseURL: nil)
        }

        func syncPresentation(webView: WKWebView, isDark: Bool, topPadding: CGFloat, bodyFontSize: CGFloat) {
            guard lastIsDark != isDark || lastTopPadding != topPadding || lastBodyFontSize != bodyFontSize else { return }
            lastIsDark = isDark
            lastTopPadding = topPadding
            lastBodyFontSize = bodyFontSize
            let js = """
            (() => {
              document.documentElement.classList.toggle('dark', \(isDark ? "true" : "false"));
              document.documentElement.classList.toggle('light', \(isDark ? "false" : "true"));
              document.documentElement.style.setProperty('--ios-top-pad', '\(Int(topPadding))px');
              document.documentElement.style.setProperty('--ios-body-size', '\(Int(bodyFontSize.rounded()))px');
            })();
            """
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        func jumpIfNeeded(webView: WKWebView, blockId: String?, nonce: Int) {
            guard nonce != lastJumpNonce, let blockId, !blockId.isEmpty else { return }
            lastJumpNonce = nonce
            let escaped = blockId.replacingOccurrences(of: "\"", with: "")
            let js = "window.__spontraJumpToBlock && window.__spontraJumpToBlock(\"\(escaped)\");"
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            #if DEBUG
            let args = ProcessInfo.processInfo.arguments
            if let idx = args.firstIndex(of: "-articleScrollY"),
               idx + 1 < args.count,
               let y = Double(args[idx + 1]), y > 0 {
                webView.evaluateJavaScript("window.scrollTo(0, \(y));", completionHandler: nil)
            }
            #endif
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            await Self.navigationPolicy(for: action)
        }

        static func navigationPolicy(for action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.navigationType == .linkActivated,
               let url = action.request.url,
               url.scheme == "https" || url.scheme == "http" {
                _ = await UIApplication.shared.open(url)
                return .cancel
            }
            return .allow
        }

        private static func escapeHTML(_ text: String) -> String {
            text
                .replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
                .replacingOccurrences(of: "\"", with: "&quot;")
        }

        private static func buildDocument(
            html: String,
            css: String,
            lang: String,
            metaLine: String,
            edgarUrl: String?,
            sources: [FilingReportSourceDTO],
            reportVersionNumber: Int?,
            isDark: Bool,
            topPadding: CGFloat,
            bodyFontSize: CGFloat
        ) -> String {
            let safeLang = lang.filter { $0.isLetter || $0 == "-" }
            let themeClass = isDark ? "dark" : "light"
            let escapedMeta = escapeHTML(metaLine)
            let versionTag = (reportVersionNumber ?? 0) > 1 ? " · v\(reportVersionNumber!)" : ""
            let edgarFooter: String
            if !sources.isEmpty {
                let items = sources.map { src -> String in
                    let label = "\(src.form) · \(src.kindLabelZh) · \(src.filingDate)\(src.title.map { " · \($0)" } ?? "")"
                    if let url = src.destinationURLString {
                        return "<li><a href=\"\(escapeHTML(url))\">\(escapeHTML(label)) ↗</a></li>"
                    }
                    return "<li><span>\(escapeHTML(label))</span></li>"
                }.joined(separator: "\n")
                edgarFooter = """
                <footer class="ios-edgar-footer">
                  <div class="ios-sources-heading">数据来源\(escapeHTML(versionTag))</div>
                  <ul class="ios-sources-list">
                    \(items)
                  </ul>
                </footer>
                """
            } else if let edgarUrl, !edgarUrl.isEmpty {
                edgarFooter = """
                <footer class="ios-edgar-footer">
                  <a href="\(escapeHTML(edgarUrl))">在 SEC EDGAR 查看原始申报 ↗</a>
                </footer>
                """
            } else {
                edgarFooter = ""
            }

            return """
            <!doctype html>
            <html lang="\(safeLang.isEmpty ? "zh-CN" : safeLang)" class="\(themeClass)" style="--ios-top-pad:\(Int(topPadding))px; --ios-body-size:\(Int(bodyFontSize.rounded()))px;">
            <head>
              <meta charset="UTF-8">
              <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
              <meta name="color-scheme" content="light dark">
              <style id="spontra-tokens-and-frame">
              \(Self.webFrameStyles)
              </style>
              <style id="artifact-css">
              \(css)
              </style>
            </head>
            <body>
              <main class="ios-article-shell">
                <div class="ios-article-meta">\(escapedMeta)</div>
                \(html)
                \(edgarFooter)
              </main>
              <script>
              \(Self.webFrameScript)
              </script>
            </body>
            </html>
            """
        }

        /// 与 Web 端 `apps/business-site/src/tokens.css` + `apps/business-site/src/artifact-frame/frame.css` 同源的样式定义
        static let webFrameStyles = """
        :root {
          color-scheme: dark;
          --report-measure: 760px;
          --background: #000000;
          --surface: #0d0d0d;
          --surface-raised: #161616;
          --border: #2a2a2a;
          --hairline: #ffffff14;
          --foreground: #ededed;
          --muted-foreground: #a1a1a1;
          --faint: #8b8b8b;
          --grid: #666666;
          --fill: #141414;
          --card: #0d0d0d;
          --brand: #eff457;
          --sp-accent: #eff457;
          --focus-ring: #eff457;
          --up: #79d9cd;
          --loss: #f08e83;
          --chart-1: #93b799;
          --chart-2: #79d9cd;
          --chart-3: #e8b777;
          --chart-4: #96aeca;
          --biz-0: #7d8f88;
          --biz-1: #4489e0;
          --biz-2: #d2578c;
          --biz-3: #8a7ae8;
          --biz-4: #2ea6b8;
          --sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", system-ui, sans-serif;
          --mono: ui-monospace, "SF Mono", Menlo, monospace;
          --display: "New York", "Songti SC", "STSong", Georgia, serif;
        }
        :root.light {
          color-scheme: light;
          --background: #f3f5f2;
          --surface: #ffffff;
          --surface-raised: #ffffff;
          --border: #dbe3dd;
          --hairline: #0b1f1a12;
          --foreground: #13231f;
          --muted-foreground: #55685f;
          --faint: #606d68;
          --grid: #74827c;
          --fill: #e9efea;
          --card: #ffffff;
          --brand: #5e6510;
          --sp-accent: #5e6510;
          --focus-ring: #0e8b7c;
          --up: #096b5f;
          --loss: #a33d34;
          --chart-1: #637f9e;
          --chart-2: #0e8b7c;
          --chart-3: #b96a26;
          --chart-4: #68875d;
          --biz-0: #8a9a93;
          --biz-1: #2a78d6;
          --biz-2: #c44b80;
          --biz-3: #6a58d0;
          --biz-4: #1a8cab;
        }
        :root, :root.light {
          --card-foreground: var(--foreground);
          --popover: var(--surface-raised);
          --popover-foreground: var(--foreground);
          --primary: var(--brand);
          --primary-foreground: var(--background);
          --secondary: var(--fill);
          --secondary-foreground: var(--foreground);
          --muted: var(--fill);
          --accent: var(--fill);
          --accent-foreground: var(--foreground);
          --destructive: var(--loss);
          --input: var(--border);
          --ring: var(--focus-ring);
          --chart-5: var(--biz-0);
          --gain: var(--up);
          --gain-soft: color-mix(in srgb, var(--up) 16%, transparent);
          --loss-soft: color-mix(in srgb, var(--loss) 16%, transparent);
          --caution: var(--chart-3);
          --caution-soft: color-mix(in srgb, var(--chart-3) 16%, transparent);
          --brand-soft: color-mix(in srgb, var(--brand) 16%, transparent);
          --sp-accent-soft: color-mix(in srgb, var(--sp-accent) 20%, transparent);
          --radius: 10px;
          --font-sans: var(--sans);
        }

        html, body {
          margin: 0;
          padding: 0;
          background: var(--background);
          color: var(--foreground);
          font: var(--ios-body-size, 15px)/1.7 var(--sans);
          -webkit-font-smoothing: antialiased;
          -webkit-text-size-adjust: 100%;
          overflow-x: hidden;
        }
        * { box-sizing: border-box; }

        .ios-article-shell {
          width: 100%;
          max-width: var(--report-measure);
          margin: 0 auto;
          padding: var(--ios-top-pad, 22px) 18px calc(36px + env(safe-area-inset-bottom, 0px));
        }
        .ios-article-meta {
          font-size: 12px;
          line-height: 1.4;
          color: var(--muted-foreground);
          font-variant-numeric: tabular-nums;
          margin-bottom: 10px;
        }
        .ios-edgar-footer {
          margin-top: 20px;
          padding-top: 14px;
          border-top: 1px solid var(--hairline);
        }
        .ios-sources-heading {
          font-size: 12px;
          font-weight: 600;
          color: var(--muted-foreground);
          margin-bottom: 8px;
        }
        .ios-sources-list {
          list-style: none;
          margin: 0;
          padding: 0;
          display: flex;
          flex-direction: column;
          gap: 6px;
        }
        .ios-sources-list li span {
          font-size: 13px;
          color: var(--muted-foreground);
        }
        .ios-edgar-footer a {
          color: var(--focus-ring);
          text-decoration: none;
          font-size: 13px;
          font-weight: 600;
        }

        article[data-artifact] { width: 100%; max-width: var(--report-measure); min-width: 0; margin-inline: auto; overflow-wrap: anywhere; }
        article[data-artifact] > *, article[data-artifact] :where(section, header, footer, aside, figure, div, dl) { min-width: 0; max-width: 100%; }
        article[data-artifact] [data-slot="table-container"] { width: 100%; max-width: 100%; min-width: 0; overflow-x: auto; -webkit-overflow-scrolling: touch; overscroll-behavior-inline: contain; }
        article[data-artifact] :is(pre, .katex-display) { max-width: 100%; overflow-x: auto; }

        @layer base {
          article[data-artifact] { container-type: inline-size; display: flex; flex-direction: column; gap: 24px; padding: 0 0 12px; }
          article[data-artifact] > section { min-width: 0; width: 100%; }
          article[data-artifact] > section + section { border-top: 1px solid var(--hairline); padding-top: 22px; }
          article[data-artifact] > section[data-block="summary"] { padding-bottom: 4px; }
          article[data-artifact] > section[data-block="summary"] > h2 { font: 650 20.5px/1.3 var(--sans); letter-spacing: -0.015em; margin-bottom: 12px; }
          article[data-artifact] > section[data-block="summary"] + section { border-top-color: var(--border); padding-top: 24px; }
          article[data-artifact] > section[data-block="overlooked"] > h2 { font-size: 16px; color: var(--foreground); }
          article[data-artifact] h2 { font: 600 19px/1.35 var(--sans); letter-spacing: -0.01em; margin: 0 0 10px; color: var(--foreground); }
          article[data-artifact] h3 { font: 600 15.5px/1.4 var(--sans); margin: 16px 0 6px; color: var(--foreground); }
          article[data-artifact] h4 { font: 600 14px/1.4 var(--sans); margin: 14px 0 4px; color: var(--muted-foreground); }
          article[data-artifact] p { margin: 0 0 10px; }
          article[data-artifact] ul, article[data-artifact] ol { margin: 0 0 10px; padding-left: 1.25em; }
          article[data-artifact] li + li { margin-top: 5px; }
          article[data-artifact] a { color: var(--foreground); text-decoration: underline; text-decoration-color: var(--border); text-underline-offset: 3px; }
          article[data-artifact] blockquote { margin: 10px 0; padding-left: 14px; border-left: 2px solid var(--border); color: var(--muted-foreground); }
          article[data-artifact] data, article[data-artifact] td, article[data-artifact] th { font-variant-numeric: tabular-nums; }
          article[data-artifact] table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
          article[data-artifact] th { text-align: left; font-weight: 500; color: var(--muted-foreground); padding: 7px 8px; border-bottom: 1px solid var(--border); white-space: nowrap; }
          article[data-artifact] td { padding: 8px 8px; border-bottom: 1px solid var(--hairline); vertical-align: top; }
          article[data-artifact] th:first-child, article[data-artifact] td:first-child { padding-left: 0; white-space: normal; }
          article[data-artifact] th:last-child, article[data-artifact] td:last-child { padding-right: 0; }
          article[data-artifact] [data-slot="table-container"] { overflow-x: auto; margin: 8px 0 14px; }
          @container (max-width: 560px) {
            article[data-artifact] [data-slot="table-container"] table { font-size: 12.5px; min-width: 100%; }
            article[data-artifact] [data-slot="table-container"] th,
            article[data-artifact] [data-slot="table-container"] td { padding: 7px 6px; }
            article[data-artifact] [data-slot="table-container"] th:first-child,
            article[data-artifact] [data-slot="table-container"] td:first-child {
              position: sticky;
              left: 0;
              z-index: 1;
              background: var(--background);
              padding-left: 0;
              padding-right: 10px;
              min-width: 112px;
            }
          }
          article[data-artifact] figure { margin: 12px 0; }
          article[data-artifact] figure svg { display: block; width: 100%; height: auto; }
          article[data-artifact] figcaption { font-size: 12.5px; color: var(--muted-foreground); margin-top: 6px; }
          article[data-artifact] [data-slot="separator"] { height: 1px; background: var(--hairline); margin: 16px 0; }
          :where(article[data-artifact] button) { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }

          [data-slot="tabs-list"] { display: flex; gap: 6px; border-bottom: 1px solid var(--hairline); margin-bottom: 14px; overflow-x: auto; scrollbar-width: none; }
          [data-slot="tabs-trigger"] { min-height: 36px; padding: 7px 12px; font-size: 13.5px; font-weight: 500; color: var(--muted-foreground); border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
          [data-slot="tabs-trigger"][aria-selected="true"] { color: var(--foreground); border-bottom-color: var(--foreground); }
          [data-slot="accordion-item"] { border-bottom: 1px solid var(--hairline); }
          [data-slot="accordion-trigger"], [data-slot="collapsible-trigger"] { display: flex; width: 100%; align-items: center; justify-content: space-between; gap: 12px; min-height: 44px; padding: 10px 0; font-weight: 500; }
          [data-slot="accordion-trigger"]::after, [data-slot="collapsible-trigger"]::after { content: "+"; color: var(--muted-foreground); flex-shrink: 0; font-variant-numeric: tabular-nums; }
          [data-slot="accordion-trigger"][aria-expanded="true"]::after, [data-slot="collapsible-trigger"][aria-expanded="true"]::after { content: "−"; }
          [data-slot="progress"] { position: relative; height: 6px; border-radius: 999px; background: var(--fill); overflow: hidden; }
          [data-slot="carousel-content"] { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: 12px; }
          [data-slot="carousel-item"] { flex: 0 0 100%; scroll-snap-align: start; min-width: 0; }

          [data-pattern="metrics"] { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 20px; margin: 12px 0 16px; padding: 12px 0; border-top: 1px solid var(--hairline); border-bottom: 1px solid var(--hairline); }
          [data-pattern="metrics"] > div { min-width: 0; }
          [data-pattern="metrics"] dt { font-size: 12.5px; line-height: 1.4; color: var(--muted-foreground); }
          [data-pattern="metrics"] dd { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--muted-foreground); }
          [data-pattern="metrics"] dt + dd { margin-top: 2px; font: 600 19px/1.25 var(--sans); letter-spacing: -0.01em; color: var(--foreground); font-variant-numeric: tabular-nums; }
          @container (min-width: 520px) { [data-pattern="metrics"] { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
          @container (min-width: 700px) { [data-pattern="metrics"]:has(> div:nth-child(4)) { grid-template-columns: repeat(4, minmax(0, 1fr)); } }

          [data-pattern="focus-grid"] { display: grid; grid-template-columns: minmax(0, 1fr); gap: 14px 20px; margin: 12px 0 8px; padding: 12px 0; border-bottom: 1px solid var(--hairline); }
          [data-pattern="focus-grid"] > div { min-width: 0; }
          [data-pattern="focus-grid"] h3 { font: 600 12px/1.35 var(--sans); text-transform: uppercase; letter-spacing: 0.04em; color: var(--muted-foreground); margin: 0 0 8px; }
          [data-pattern="focus-grid"] ul { margin: 0; padding-left: 1.15em; font-size: 14px; line-height: 1.55; }
          [data-pattern="focus-grid"] li + li { margin-top: 6px; }
          @container (min-width: 600px) {
            [data-pattern="focus-grid"] { grid-template-columns: repeat(2, minmax(0, 1fr)); }
            [data-pattern="focus-grid"] > div + div { border-left: 1px solid var(--hairline); padding-left: 20px; }
          }

          [data-pattern="progress-row"] { display: flex; flex-direction: column; gap: 6px; margin: 10px 0 14px; padding: 10px 0; border-bottom: 1px solid var(--hairline); }
          [data-pattern="progress-row"] > div:first-child { display: flex; justify-content: space-between; align-items: baseline; gap: 12px; font-size: 13.5px; font-weight: 500; }
          [data-pattern="progress-row"] > div:first-child data { font: 600 13.5px/1.3 var(--sans); font-variant-numeric: tabular-nums; color: var(--foreground); white-space: nowrap; }
          [data-pattern="progress-row"] > small { font-size: 12px; line-height: 1.45; color: var(--muted-foreground); }

          [data-pattern="disclosure-list"] { margin: 8px 0 4px; border-top: 1px solid var(--hairline); }
          [data-pattern="disclosure-list"] [data-slot="accordion-trigger"] { padding: 11px 0; font-size: 14px; flex-wrap: wrap; align-items: baseline; }
          [data-pattern="disclosure-list"] [data-slot="accordion-trigger"] > span { flex: 1 1 200px; min-width: 0; }
          [data-pattern="disclosure-list"] [data-slot="accordion-trigger"] > small { flex: 0 1 auto; max-width: 100%; font-size: 12px; font-weight: 500; color: var(--muted-foreground); font-variant-numeric: tabular-nums; overflow-wrap: anywhere; }
          [data-pattern="disclosure-list"] [data-slot="accordion-content"] { padding: 0 0 14px; font-size: 14px; line-height: 1.65; color: var(--muted-foreground); }
          [data-pattern="disclosure-list"] [data-slot="accordion-content"] :is(strong, data) { color: var(--foreground); }

          [data-pattern="compare"] th:not(:first-child), [data-pattern="compare"] td:not(:first-child) { text-align: right; white-space: nowrap; }
          [data-pattern="compare"] td:first-child { color: var(--foreground); }
          [data-pattern="compare"] tbody tr:last-child td { border-bottom-color: var(--border); }

          [data-pattern="figure-note"] { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px 24px; align-items: start; margin: 12px 0; }
          [data-pattern="figure-note"] > figure { margin: 0; }
          [data-pattern="figure-note"] > div { font-size: 14px; color: var(--muted-foreground); }
          @container (min-width: 640px) { [data-pattern="figure-note"] { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); } }

          article[data-artifact] ol[data-pattern="timeline"] { list-style: none; margin: 12px 0; padding: 0 0 0 16px; border-left: 1px solid var(--border); }
          [data-pattern="timeline"] > li { position: relative; padding: 0 0 12px; }
          article[data-artifact] [data-pattern="timeline"] > li + li { margin-top: 0; }
          [data-pattern="timeline"] > li::before { content: ""; position: absolute; left: -20px; top: 8px; width: 7px; height: 7px; border-radius: 50%; background: var(--muted-foreground); }
          [data-pattern="timeline"] > li > strong { display: block; font-size: 12.5px; font-weight: 500; color: var(--muted-foreground); }
          [data-pattern="timeline"] > li > p { margin: 2px 0 0; }

          [data-pattern="qa"] { margin: 12px 0; }
          [data-pattern="qa"] dt { font-weight: 600; padding-top: 12px; border-top: 1px solid var(--hairline); }
          [data-pattern="qa"] dt:first-child { border-top: 0; padding-top: 0; }
          [data-pattern="qa"] dd { margin: 4px 0 12px; }
          [data-pattern="qa"] dd + dd { margin-top: -6px; color: var(--muted-foreground); font-size: 14px; }

          th[data-sort] { cursor: pointer; user-select: none; }
          th[data-sort][aria-sort="ascending"]::after { content: " ↑"; }
          th[data-sort][aria-sort="descending"]::after { content: " ↓"; }
        }

        [data-slot="tabs-content"][hidden], [data-slot="accordion-content"][hidden], [data-slot="collapsible-content"][hidden] { display: none; }
        [data-slot="progress"] > [data-artifact-progress] { position: absolute; inset: 0 auto 0 0; background: var(--foreground); border-radius: inherit; }
        """

        /// 对齐 Web 端 `apps/business-site/src/artifact-frame/main.ts` 的表格容器包装与交互行为
        private static let webFrameScript = """
        (() => {
          const root = document.body;
          const within = (el, name) => [...el.querySelectorAll('[data-slot="' + name + '"]')];

          // 1. 表格外层自动包裹横向滚动容器 + 表头排序
          for (const table of [...root.querySelectorAll('table')]) {
            if (!table.closest('[data-slot="table-container"]')) {
              const box = document.createElement('div');
              box.setAttribute('data-slot', 'table-container');
              table.replaceWith(box);
              box.appendChild(table);
            }
          }
          for (const th of [...root.querySelectorAll('th[data-sort]')]) {
            th.tabIndex = 0;
            th.addEventListener('click', () => {
              const table = th.closest('table'), body = table && table.tBodies[0];
              if (!body) return;
              const index = [...th.parentElement.children].indexOf(th);
              const dir = th.getAttribute('aria-sort') === 'ascending' ? -1 : 1;
              table.querySelectorAll('th[data-sort]').forEach(h => h.removeAttribute('aria-sort'));
              th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending');
              const key = (row) => {
                const cell = row.cells[index];
                const v = (cell && (cell.dataset.sortValue || cell.textContent)) || '';
                const n = Number(v.replace(/[^0-9.-]/g, ''));
                return th.dataset.sort === 'text' || Number.isNaN(n) || !/\\d/.test(v) ? v.trim().toLowerCase() : n;
              };
              [...body.rows].sort((a, b) => {
                const x = key(a), y = key(b);
                return (x < y ? -1 : x > y ? 1 : 0) * dir;
              }).forEach(r => body.appendChild(r));
            });
          }

          // 2. Tabs
          for (const group of within(root, 'tabs')) {
            const triggers = within(group, 'tabs-trigger').filter(t => t.closest('[data-slot="tabs"]') === group);
            const panels = within(group, 'tabs-content').filter(p => p.closest('[data-slot="tabs"]') === group);
            const select = (value) => {
              triggers.forEach(t => {
                const on = t.dataset.value === value;
                t.setAttribute('aria-selected', String(on));
                t.dataset.state = on ? 'active' : 'inactive';
              });
              panels.forEach(p => {
                const on = p.dataset.value === value;
                p.hidden = !on;
                p.dataset.state = on ? 'active' : 'inactive';
              });
            };
            triggers.forEach(t => t.addEventListener('click', () => select(t.dataset.value || '')));
            select(group.dataset.default || (triggers[0] && triggers[0].dataset.value) || '');
          }

          // 3. Accordion & Collapsible
          for (const [itemSlot, triggerSlot, contentSlot] of [
            ['accordion-item', 'accordion-trigger', 'accordion-content'],
            ['collapsible', 'collapsible-trigger', 'collapsible-content']
          ]) {
            for (const item of within(root, itemSlot)) {
              const trigger = within(item, triggerSlot)[0];
              const content = within(item, contentSlot)[0];
              if (!trigger || !content) continue;
              const accordion = item.closest('[data-slot="accordion"]');
              const set = (open) => {
                trigger.setAttribute('aria-expanded', String(open));
                content.hidden = !open;
                item.setAttribute('data-state', open ? 'open' : 'closed');
              };
              trigger.addEventListener('click', () => {
                const open = trigger.getAttribute('aria-expanded') !== 'true';
                if (open && accordion && accordion.dataset.type !== 'multiple') {
                  within(accordion, triggerSlot).forEach(other => {
                    if (other !== trigger && other.getAttribute('aria-expanded') === 'true') other.click();
                  });
                }
                set(open);
              });
              set(item.getAttribute('data-default') === 'open' || (accordion && accordion.dataset.default === item.dataset.value));
            }
          }

          // 4. Progress bars
          for (const bar of within(root, 'progress')) {
            const value = Number(bar.dataset.value), max = Number(bar.dataset.max || 100) || 100;
            if (!Number.isFinite(value)) continue;
            const fill = within(bar, 'progress-indicator')[0] || bar.appendChild(document.createElement('div'));
            fill.setAttribute('data-artifact-progress', '');
            fill.style.width = Math.max(0, Math.min(100, (value / max) * 100)) + '%';
          }

          // 5. Section jump helper
          window.__spontraJumpToBlock = (id) => {
            const target = document.querySelector('section[data-block="' + id + '"]');
            if (!target) return;
            target.scrollIntoView({ behavior: 'smooth', block: 'start' });
          };
        })();
        """
    }
}

private struct FilingImpactChainsSheet: View {
    @Environment(\.dismiss) private var dismiss
    let artifact: PublishedArtifactDTO
    let chains: [FilingInvestmentChainDTO]

    private func t(_ text: String) -> String {
        artifact.localizedImpactText(text)
    }

    @ViewBuilder
    private func chainCard(_ chain: FilingInvestmentChainDTO) -> some View {
        let isQuantifiable = chain.quantificationStatus == "quantifiable"
        VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(chain.id)
                    .font(.caption.monospaced().weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Spacer()
                Text(chain.statusLabelZh)
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(isQuantifiable ? DesignTokens.Colors.financialUp : DesignTokens.Colors.textSecondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 3)
                    .background(DesignTokens.Colors.canvas, in: Capsule())
                    .overlay(Capsule().strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1))
            }

            VStack(alignment: .leading, spacing: 6) {
                Text("修正假设")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Text(t(chain.revisedAssumption))
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            VStack(alignment: .leading, spacing: 4) {
                Text("财务与估值传导")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                Text(t(chain.financialEffect))
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                Text(t(chain.valuationEffect))
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            DisclosureGroup("新增证据、反证与验证窗口") {
                VStack(alignment: .leading, spacing: 8) {
                    Text("旧假设：\(t(chain.priorAssumption))")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Text("当期证据：\(t(chain.newEvidence))")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text("反证边界：\(t(chain.counterEvidence))")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Text("下期验证（\(t(chain.window))）：\(t(chain.verification))")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                }
                .padding(.top, 6)
            }
            .font(.caption.weight(.medium))
            .tint(DesignTokens.Colors.textSecondary)
        }
        .padding(14)
        .background(DesignTokens.Colors.canvas, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1))
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    ForEach(chains) { chain in
                        chainCard(chain)
                    }
                }
                .padding(.horizontal, 16)
                .padding(.vertical, 14)
            }
            .background(DesignTokens.Colors.surfaceRaised.ignoresSafeArea())
            .navigationTitle("投资传导链 (\(chains.count))")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .confirmationAction) {
                    Button("完成") { dismiss() }
                }
            }
        }
    }
}

struct CompanyFeedFailure: View {
    @Environment(SpontraStore.self) private var store
    let feed: CompanyFeed

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(store.hasCachedData(feed)
                 ? "\(feed.rawValue)更新失败，正在显示上次数据。"
                 : "\(feed.rawValue)加载失败。")
            Button("重试\(feed.rawValue)") {
                let ticker = store.selectedTicker
                Task { await store.loadFeed(feed, ticker: ticker) }
            }
        }
        .font(.subheadline)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
