import SwiftUI

struct CompanyStreamStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let longReportDetent: PresentationDetent = .fraction(0.8)

    @State private var enabledCategories: Set<StreamFilterCategory> = [.reports, .management]
    @State private var selectedItem: CompanyStreamItem?
    @State private var selectedEarningsItem: CompanyStreamItem?
    @State private var initialSheetDetail: FilingDetailAPIResponse?
    @State private var isLongReportSheet = false
    @State private var sheetDetent: PresentationDetent = .medium
    #if DEBUG
    @State private var hasHandledLaunchArticle = false
    #endif

    private var sheetDetents: Set<PresentationDetent> {
        isLongReportSheet ? [Self.longReportDetent, .large] : [.medium, .large]
    }

    private var activeStreamTicker: String? {
        guard scenePhase == .active, store.activeDestination == .company, store.companySubView == .stream else { return nil }
        return store.selectedTicker
    }

    var body: some View {
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 14) {
                AdaptiveRow(spacing: 8) {
                    ForEach(StreamFilterCategory.allCases) { category in
                        let isOn = enabledCategories.contains(category)
                        Button {
                            toggleCategory(category)
                        } label: {
                            HStack(spacing: 5) {
                                if isOn {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 10, weight: .bold))
                                }
                                Text(category.label)
                                    .font(isOn ? DesignTokens.Typography.pillLabelSelected : DesignTokens.Typography.pillLabel)
                            }
                            .foregroundStyle(
                                isOn
                                    ? Color.white
                                    : DesignTokens.Colors.textSecondary
                            )
                            .padding(.horizontal, 13)
                            .padding(.vertical, 6)
                            .frame(minHeight: 32)
                            .background(
                                isOn ? DesignTokens.Colors.techBlue : DesignTokens.Colors.elevated,
                                in: Capsule()
                            )
                            .frame(minWidth: 44, minHeight: 44)
                            .contentShape(Rectangle())
                        }
                        .accessibilityAddTraits(isOn ? .isSelected : [])
                        .buttonStyle(LiquidGlassPressStyle())
                    }
                }
                .padding(.top, 2)

                let visibleBlocks = store.currentStreamBlocks.filter { block in
                    switch block {
                    case .insiderDay: enabledCategories.contains(.management)
                    case .standalone(let item): enabledCategories.contains(item.category)
                    }
                }
                let reportsOnly = enabledCategories == [.reports]
                let feeds: [CompanyFeed] = reportsOnly ? [.filings] : [.filings, .events]
                if visibleBlocks.isEmpty && feeds.allSatisfy({ store.phase($0) == .loading || store.phase($0) == nil }) {
                    StageSkeletonList(rowCount: 6)
                } else {
                    ForEach(feeds, id: \.self) { feed in
                        switch store.phase(feed) {
                        case .failed:
                            CompanyFeedFailure(feed: feed)
                        case .loading, nil:
                            if !store.hasCachedData(feed) { StageLoadingRow("正在加载\(feed.rawValue)…") }
                        case .ready:
                            EmptyView()
                        }
                    }
                }
                if visibleBlocks.isEmpty {
                    if feeds.allSatisfy({ store.phase($0) == .ready }) {
                        ContentUnavailableView {
                            Label(reportsOnly ? "暂无已发布的财报分析" : "当前筛选下暂无动态", systemImage: "line.3.horizontal.decrease.circle")
                        } actions: {
                            if reportsOnly {
                                Button("刷新财报") { store.refreshCompany(ticker: store.selectedTicker) }
                                    .buttonStyle(.borderedProminent)
                            }
                            if enabledCategories.count < StreamFilterCategory.allCases.count {
                                Button("显示全部分类") {
                                    DesignTokens.selectionTick()
                                    withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                                        enabledCategories = Set(StreamFilterCategory.allCases)
                                    }
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                        .padding(.top, 24)
                    }
                } else {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(visibleBlocks) { block in
                            switch block {
                            case .insiderDay(let day, let trades):
                                DisclosureGroup {
                                    ForEach(trades) { trade in
                                        streamItemRow(trade)
                                    }
                                } label: {
                                    Text("\(FinanceFormat.dotDate(day)) · \(trades.count) 条内部人买入")
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                        .font(DesignTokens.Typography.rowTitleStrong)
                                        .frame(minHeight: 44, alignment: .leading)
                                }
                                Divider().overlay(DesignTokens.Colors.hairline)
                            case .standalone(let item):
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
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .task(id: activeStreamTicker) {
            guard let ticker = activeStreamTicker else { return }
            await store.loadCompanyBundle(ticker: ticker, force: false)
        }
        .onChange(of: enabledCategories) { _, categories in
            guard categories == [.reports], !store.hasCachedData(.filings), let ticker = activeStreamTicker else { return }
            Task { await store.loadCompanyBundle(ticker: ticker, force: false) }
        }
        .refreshable {
            await store.refreshCompanyAsync(ticker: store.selectedTicker)
        }
        .overlay(alignment: .bottom) {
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
            openPendingFilingIfNeeded()
            openArticleIfRequested()
        }
        .onChange(of: store.pendingOpenAccession) { _, _ in
            openPendingFilingIfNeeded()
        }
        .onAppear {
            openPendingFilingIfNeeded()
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
        #if DEBUG
        if ProcessInfo.processInfo.arguments.contains("-expandArticle") {
            sheetDetent = .large
        } else {
            sheetDetent = isLong ? Self.longReportDetent : .medium
        }
        #else
        sheetDetent = isLong ? Self.longReportDetent : .medium
        #endif
        selectedItem = item
    }

    private func applyResolvedLongReport(_ isLong: Bool, for itemID: String) {
        guard selectedItem?.id == itemID else { return }
        #if DEBUG
        guard !ProcessInfo.processInfo.arguments.contains("-expandArticle") else {
            isLongReportSheet = isLong
            return
        }
        #endif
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

    private func openPendingFilingIfNeeded() {
        guard let pending = store.pendingOpenAccession,
              pending.ticker.uppercased() == store.selectedTicker.uppercased(),
              selectedItem == nil && selectedEarningsItem == nil else { return }
        let allItems = store.currentStreamBlocks.flatMap(\.items)
        if let match = allItems.first(where: { $0.accessionNumber == pending.accession })
            ?? allItems.first(where: { $0.filingTopic == pending.accession }) {
            store.pendingOpenAccession = nil
            selectItem(match)
        }
    }

    private func openArticleIfRequested() {
        #if DEBUG
        guard !hasHandledLaunchArticle,
              selectedItem == nil && selectedEarningsItem == nil else { return }
        let args = ProcessInfo.processInfo.arguments
        let allItems = store.currentStreamBlocks.flatMap(\.items)
        if let idx = args.firstIndex(of: "-openAccession"), idx + 1 < args.count {
            let target = args[idx + 1]
            if let match = allItems.first(where: { $0.accessionNumber == target }) {
                hasHandledLaunchArticle = true
                selectItem(match)
            }
            return
        }
        if args.contains("-openFirstEarnings"),
           let first = allItems.first(where: { $0.kind == .earningsReport }) {
            hasHandledLaunchArticle = true
            selectItem(first)
            return
        }
        if args.contains("-openFirstArticle"),
           let first = allItems.first(where: { $0.accessionNumber != nil }) {
            hasHandledLaunchArticle = true
            selectItem(first)
        }
        #endif
    }

    private func earningsReportRow(_ item: CompanyStreamItem) -> some View {
        Button {
            selectItem(item)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                VStack(alignment: .leading, spacing: 8) {
                    AdaptiveRow(spacing: 7) {
                        if let form = item.filingForm {
                            Text(form)
                                .font(DesignTokens.Typography.tickerCompact)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 5))
                                .fixedSize()
                        }
                        Text(item.title)
                            .font(DesignTokens.Typography.rowTitleStrong)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .multilineTextAlignment(.leading)

                        if let signal = item.overallSignal {
                            overallSignalBadge(signal)
                                .fixedSize()
                        }
                    }

                    if !item.highlights.isEmpty {
                        VStack(alignment: .leading, spacing: 0) {
                            ForEach(Array(item.highlights.enumerated()), id: \.offset) { index, point in
                                let hasNext = index < item.highlights.count - 1
                                HStack(alignment: .top, spacing: 8) {
                                    highlightSignalBadge(point.signal)

                                    Text(point.text)
                                        .font(DesignTokens.Typography.bodyCompact)
                                        .foregroundStyle(DesignTokens.Colors.highlightText)
                                        .multilineTextAlignment(.leading)
                                        .lineLimit(nil)
                                        .fixedSize(horizontal: false, vertical: true)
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
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .multilineTextAlignment(.leading)
                            .lineLimit(2)
                    }

                    Text(item.metaLine)
                        .font(DesignTokens.Typography.microNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .padding(.top, 4)
                    .accessibilityHidden(true)
            }
            .padding(.vertical, 12)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button {
                selectItem(item)
            } label: {
                Label("打开财报分析", systemImage: "doc.text")
            }
            Button {
                let ticker = store.selectedTicker
                store.askAgent(
                    prompt: "请结合 \(ticker) 的「\(item.title)」财报要点，帮我解读核心超预期与风险信号。",
                    attachments: [.init(kind: "ticker", ticker: ticker, label: ticker)]
                )
            } label: {
                Label("让 Spontra 解读这份财报", systemImage: "sparkles")
            }
        }
    }

    private func overallSignalBadge(_ signal: FilingOverallSignalDTO) -> some View {
        let isUp = signal.direction == "up"
        let count = signal.strength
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
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isUp ? "整体偏正向，强度 \(count)" : "整体偏承压，强度 \(count)")
    }

    @ViewBuilder
    private func highlightSignalBadge(_ signal: String) -> some View {
        let label = switch signal {
        case "positive": "改善"
        case "negative": "承压"
        case "risk": "风险"
        default: "中性"
        }
        ZStack {
            Circle()
                .fill(DesignTokens.Colors.surface)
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
                    .foregroundStyle(DesignTokens.Colors.signalDownIcon)
            default:
                Circle()
                    .fill(DesignTokens.Colors.highlightNeutralIcon)
                    .frame(width: 4.5, height: 4.5)
            }
        }
        .frame(width: 18, height: 18)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }

    private func streamIconColor(for item: CompanyStreamItem) -> Color {
        if item.kind == .insiderPurchase {
            return DesignTokens.Colors.financialUp
        }
        if item.isNegativeSignal {
            return DesignTokens.Colors.financialShift
        }
        if item.iconName == "person.badge.clock" {
            return DesignTokens.Colors.techBlue
        }
        return DesignTokens.Colors.textPrimary
    }

    private func streamItemRow(_ item: CompanyStreamItem) -> some View {
        Button {
            selectItem(item)
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: item.iconName)
                    .font(.system(size: 14, weight: .medium))
                    .foregroundStyle(streamIconColor(for: item))
                    .frame(width: 18, alignment: .center)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 3) {
                    Text(item.title)
                        .font(DesignTokens.Typography.rowTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .multilineTextAlignment(.leading)
                        .lineLimit(2)

                    Text(item.metaLine)
                        .font(DesignTokens.Typography.microNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
                Image(systemName: "chevron.right")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .padding(.top, 3)
                    .accessibilityHidden(true)
            }
            .padding(.vertical, 11)
            .frame(minHeight: 48)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button {
                selectItem(item)
            } label: {
                Label("查看公告详情", systemImage: "doc.text")
            }
            Button {
                let ticker = store.selectedTicker
                store.askAgent(
                    prompt: "请帮我评估 \(ticker) 这条动态的影响：\(item.title)（\(item.metaLine)）。",
                    attachments: [.init(kind: "ticker", ticker: ticker, label: ticker)]
                )
            } label: {
                Label("让 Spontra 解读此动态", systemImage: "sparkles")
            }
        }
    }

    private func toggleCategory(_ category: StreamFilterCategory) {
        DesignTokens.selectionTick()
        withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
            if enabledCategories.contains(category) {
                if enabledCategories.count > 1 {
                    enabledCategories.remove(category)
                }
            } else {
                enabledCategories.insert(category)
            }
        }
    }
}

struct EarningsReportFullScreenView: View {
    @Environment(\.dismiss) private var dismiss

    let ticker: String
    let item: CompanyStreamItem
    var initialDetail: FilingDetailAPIResponse? = nil

    var body: some View {
        NavigationStack {
            ZStack {
                DesignTokens.Colors.canvas.ignoresSafeArea()

                FilingReportBodyView(
                    ticker: ticker,
                    item: item,
                    initialDetail: initialDetail,
                    topPadding: 14
                )
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    SheetCloseButton { dismiss() }
                }

                ToolbarItem(placement: .principal) {
                    HStack(spacing: 8) {
                        CompanyLogoView(ticker: ticker, size: 24, cornerRadius: 7)

                        Text(ticker.uppercased())
                            .font(DesignTokens.Typography.ticker)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineLimit(1)

                        if let form = item.filingForm {
                            Text(form)
                                .font(DesignTokens.Typography.ticker)
                                .fixedSize()
                        }

                        if !item.quarterHeading.isEmpty {
                            Text(item.quarterHeading)
                                .font(DesignTokens.Typography.pillLabel.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 3)
                                .background(DesignTokens.Colors.elevated, in: Capsule())
                                .lineLimit(1)
                                .minimumScaleFactor(0.85)
                        }
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityLabel([ticker.uppercased(), item.filingForm, item.quarterHeading].compactMap { $0 }.joined(separator: " "))
                }

                if let source = item.edgarUrl, let url = URL(string: source),
                   url.scheme == "https", ["www.sec.gov", "sec.gov"].contains(url.host?.lowercased()) {
                    ToolbarItem(placement: .topBarTrailing) {
                        Link(destination: url) { Image(systemName: "doc.text.magnifyingglass") }
                            .accessibilityLabel("查看 \(item.filingForm ?? "SEC") 原文")
                    }
                }
            }
        }
    }
}

struct CompanyStreamDetailSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let ticker: String
    let item: CompanyStreamItem
    let isExpanded: Bool
    var initialDetail: FilingDetailAPIResponse? = nil
    var onLongReportResolved: (Bool) -> Void = { _ in }

    var body: some View {
        ZStack(alignment: .topLeading) {
            DesignTokens.Colors.canvas.ignoresSafeArea()

            FilingReportBodyView(
                ticker: ticker,
                item: item,
                initialDetail: initialDetail,
                topPadding: isExpanded ? 68 : 22,
                onLongReportResolved: onLongReportResolved
            )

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
    }
}

private struct FilingReportBodyView: View {
    @Environment(SpontraStore.self) private var store
    let ticker: String
    let item: CompanyStreamItem
    let initialDetail: FilingDetailAPIResponse?
    let topPadding: CGFloat
    var onLongReportResolved: ((Bool) -> Void)? = nil

    @State private var detail: FilingDetailAPIResponse?
    @State private var isLoadingArticle = false

    init(
        ticker: String,
        item: CompanyStreamItem,
        initialDetail: FilingDetailAPIResponse? = nil,
        topPadding: CGFloat,
        onLongReportResolved: ((Bool) -> Void)? = nil
    ) {
        self.ticker = ticker
        self.item = item
        self.initialDetail = initialDetail
        self.topPadding = topPadding
        self.onLongReportResolved = onLongReportResolved
        _detail = State(initialValue: initialDetail)
    }

    var body: some View {
        Group {
            if let publicationId = item.publicationId, !publicationId.isEmpty {
                ResearchPublicationLoaderView(
                    publicationId: publicationId,
                    showCloseButton: false,
                    topPadding: topPadding
                )
            } else if isLoadingArticle {
                StageLoadingRow("正在加载申报详情…", axis: .vertical, verticalPadding: 0)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else {
                fallbackScrollContent
            }
        }
        .task(id: item.id) {
            detail = initialDetail
            if item.publicationId != nil {
                isLoadingArticle = false
                return
            }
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
                onLongReportResolved?(loaded.isLongReport)
            }
            isLoadingArticle = false
        }
    }

    private var fallbackScrollContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(item.metaLine)
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)

                Text(item.title)
                    .font(DesignTokens.Typography.reportTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)

                Divider().overlay(DesignTokens.Colors.hairline)

                if let reportMarkdown = detail?.filing?.summary?.report, !reportMarkdown.isEmpty {
                    Text(reportMarkdown)
                        .font(DesignTokens.Typography.reportBody)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineSpacing(5)
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("披露摘要")
                            .font(DesignTokens.Typography.reportHeading2)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .accessibilityAddTraits(.isHeader)
                        Text(item.detailBody)
                            .font(DesignTokens.Typography.reportBody)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(5)
                        Text(item.sourceLabel)
                            .font(DesignTokens.Typography.metaNumeric)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }

                let sources = detail?.filing?.reportBundle?.sources ?? []
                if !sources.isEmpty {
                    let versionTag = (detail?.filing?.reportBundle?.version ?? 0) > 1 ? " · v\(detail!.filing!.reportBundle!.version!)" : ""
                    VStack(alignment: .leading, spacing: 8) {
                        Text("数据来源\(versionTag)")
                            .font(DesignTokens.Typography.reportHeading2)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .accessibilityAddTraits(.isHeader)

                        ForEach(sources) { src in
                            let labelText = "\(src.form) · \(src.kindLabelZh) · \(src.filingDate)\(src.title.map { " · \($0)" } ?? "")"
                            if let raw = src.destinationURLString, let url = URL(string: raw) {
                                Link(destination: url) {
                                    HStack {
                                        Image(systemName: "doc.text")
                                        Text(labelText)
                                            .font(DesignTokens.Typography.bodyCompactEmphasis)
                                            .lineLimit(2)
                                        Spacer()
                                        Image(systemName: "arrow.up.right")
                                            .font(DesignTokens.Typography.badge)
                                    }
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 10)
                                    .frame(minHeight: 44)
                                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                                }
                            } else {
                                Text(labelText)
                                    .font(DesignTokens.Typography.bodyCompact)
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
                                .font(DesignTokens.Typography.ctaLabel)
                            Spacer()
                            Image(systemName: "arrow.up.right")
                                .font(DesignTokens.Typography.badge)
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

struct CompanyFeedFailure: View {
    @Environment(SpontraStore.self) private var store
    let feed: CompanyFeed

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(DesignTokens.Typography.meta)
                .foregroundStyle(DesignTokens.Colors.financialShift)
            Text(store.hasCachedData(feed)
                 ? "\(feed.rawValue)更新失败，正在显示上次数据。"
                 : "\(feed.rawValue)加载失败。")
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("重试") {
                DesignTokens.selectionTick()
                let ticker = store.selectedTicker
                Task { await store.loadFeed(feed, ticker: ticker) }
            }
            .font(DesignTokens.Typography.metaEmphasis)
            .foregroundStyle(DesignTokens.Colors.techBlue)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 4)
        .cardSurface(stroke: DesignTokens.Colors.financialShift.opacity(0.30), radius: 14)
    }
}
