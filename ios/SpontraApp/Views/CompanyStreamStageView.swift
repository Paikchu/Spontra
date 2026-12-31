import SwiftUI

struct CompanyStreamStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    private static let longReportDetent: PresentationDetent = .fraction(0.8)

    @State private var enabledCategories: Set<StreamFilterCategory> = Set(StreamFilterCategory.allCases)
    @State private var filter = StreamFilter()
    @State private var showingFilters = false

    private var preferenceKey: String {
        "stream.filter.v1." + (store.account.profile?.email.lowercased() ?? "guest")
    }

    private func saveFilter(_ value: StreamFilter) {
        filter = value
        UserDefaults.standard.set(try? JSONEncoder().encode(value), forKey: preferenceKey)
    }

    private func resetFilters() {
        enabledCategories = Set(StreamFilterCategory.allCases)
        saveFilter(StreamFilter())
    }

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
            LazyVStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .top, spacing: 0) {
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
                    Spacer(minLength: 0)
                    Button { showingFilters = true } label: {
                        Image(systemName: filter == StreamFilter() ? "line.3.horizontal.decrease.circle" : "line.3.horizontal.decrease.circle.fill")
                            .font(.system(size: 19))
                            .foregroundStyle(filter == StreamFilter() ? DesignTokens.Colors.textSecondary : DesignTokens.Colors.techBlue)
                            .frame(width: 44, height: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("动态筛选")
                    .accessibilityValue(filter.hidden.isEmpty || filter.level != .all ? filter.level.rawValue : "自定义筛选")
                }
                .padding(.top, 2)
                .padding(.bottom, 6)

                let visibleBlocks = filter.blocks(store.currentStreamBlocks, categories: enabledCategories)
                let pending = store.currentStreamBlocks.flatMap(\.items).filter { $0.needsVerification && enabledCategories.contains($0.category) }
                let filtered = filter != StreamFilter() || enabledCategories.count < StreamFilterCategory.allCases.count
                let feeds: [CompanyFeed] = [.filings, .events]
                if visibleBlocks.isEmpty && feeds.allSatisfy({ store.phase($0) == .loading || store.phase($0) == nil }) {
                    ActivityPlaceholder()
                } else {
                    ForEach(feeds, id: \.self) { feed in
                        switch store.phase(feed) {
                        case .failed:
                            ActivityFeedNotice(feed: feed, failed: true)
                        case .loading, nil:
                            if visibleBlocks.isEmpty && !store.hasCachedData(feed) { ActivityFeedNotice(feed: feed, failed: false) }
                        case .ready:
                            EmptyView()
                        }
                    }
                }
                if visibleBlocks.isEmpty && pending.isEmpty {
                    if feeds.allSatisfy({ store.phase($0) == .ready }) {
                        ContentUnavailableView {
                            Label(filtered ? "当前筛选下暂无动态" : "暂无动态", systemImage: "line.3.horizontal.decrease.circle")
                        } actions: {
                            if !filtered {
                                Button("刷新动态") { store.refreshCompany(ticker: store.selectedTicker) }
                                    .buttonStyle(.borderedProminent)
                            }
                            if filtered {
                                Button("显示全部") {
                                    DesignTokens.selectionTick()
                                    withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                                        resetFilters()
                                    }
                                }
                                .buttonStyle(.bordered)
                            }
                        }
                        .padding(.top, 24)
                    }
                } else {
                    ForEach(visibleBlocks) { block in
                        VStack(spacing: 0) {
                            switch block {
                            case .insiderDay(let day, let trades):
                                StreamDisclosureGroup(day: day, trades: trades, open: selectItem, ask: askAbout)
                            case .standalone(let item):
                                CompanyActivityRow(item: item, open: selectItem, ask: askAbout)
                            }
                            ActivityDivider()
                        }
                    }
                }
                if !pending.isEmpty {
                    DisclosureGroup("待核实（\(pending.count)）") {
                        ForEach(pending) { item in
                            CompanyActivityRow(item: item, open: selectItem, ask: askAbout)
                        }
                    }
                    .foregroundStyle(.secondary)
                    .padding(.vertical, 14)
                }
                if visibleBlocks.isEmpty && !pending.isEmpty && filtered {
                    Button("显示全部", action: resetFilters)
                }
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .onChange(of: preferenceKey, initial: true) { _, key in
            showingFilters = false
            filter = UserDefaults.standard.data(forKey: key).flatMap { try? JSONDecoder().decode(StreamFilter.self, from: $0) } ?? StreamFilter()
        }
        .sheet(isPresented: $showingFilters) {
            StreamFilterSheet(draft: filter, blocks: store.currentStreamBlocks, categories: enabledCategories, save: saveFilter)
                .presentationDetents([.height(585), .large])
                .presentationDragIndicator(.visible)
        }
        .task(id: activeStreamTicker) {
            guard let ticker = activeStreamTicker else { return }
            await store.loadCompanyBundle(ticker: ticker, force: false)
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(60)) } catch { return }
                guard activeStreamTicker == ticker else { return }
                await store.loadCompanyBundle(ticker: ticker, force: false)
            }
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
                .animation(DesignTokens.Motion.resolved(.easeOut(duration: 0.18), reduceMotion: reduceMotion), value: selectedItem != nil)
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
        .onChange(of: store.currentStreamBlocks) { _, blocks in
            if let selected = selectedItem, selected.embeddedNotice,
               let updated = blocks.flatMap(\.items).first(where: { $0.disclosure.accession == selected.disclosure.accession }) {
                selectedItem = updated
            }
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
            DesignTokens.Motion.withResolvedAnimation(DesignTokens.Motion.transitionSpring, reduceMotion: reduceMotion) {
                isLongReportSheet = true
                if shouldExpand {
                    sheetDetent = Self.longReportDetent
                }
            }
        } else if isLongReportSheet {
            let shouldShrink = sheetDetent == Self.longReportDetent
            DesignTokens.Motion.withResolvedAnimation(DesignTokens.Motion.transitionSpring, reduceMotion: reduceMotion) {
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

    private func askAbout(_ item: CompanyStreamItem) {
        let ticker = store.selectedTicker
        let prompt = item.kind == .earningsReport
            ? "请解读 \(ticker) 的「\(item.title)」财报要点。实际业绩与市场预期相比如何？有哪些风险值得关注？"
            : "请帮我评估 \(ticker) 这条动态的影响：\(item.title)（\(item.metaLine)）。"
        store.askAgent(prompt: prompt, attachments: [.init(kind: "ticker", ticker: ticker, label: ticker)])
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
            if item.publicationId != nil || item.embeddedNotice {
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
                Text(item.title)
                    .font(DesignTokens.Typography.reportTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)
                    .accessibilityAddTraits(.isHeader)

                Text(item.metaLine)
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)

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
                            let labelText = "\(src.form) · \(src.kindLabelZh) · \(FinanceFormat.dotDate(src.filingDate))\(src.title.map { " · \($0)" } ?? "")"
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
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, topPadding)
            .padding(.bottom, 32)
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
    }
}

private struct StreamFilterSheet: View {
    @Environment(\.dismiss) private var dismiss
    @State var draft: StreamFilter
    let blocks: [CompanyStreamBlock]
    let categories: Set<StreamFilterCategory>
    let save: (StreamFilter) -> Void

    private func hide(_ code: String) -> Binding<Bool> {
        Binding(get: { draft.hidden.contains(code) }, set: { value in
            if value { draft.hidden.insert(code) } else { draft.hidden.remove(code) }
        })
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    ForEach(StreamFilter.Level.allCases, id: \.self) { option in
                        Button { draft.level = option } label: {
                            HStack {
                                VStack(alignment: .leading, spacing: 4) {
                                    Text(option.rawValue)
                                    Text(option.hint).font(.footnote).foregroundStyle(.secondary)
                                }
                                Spacer()
                                if draft.level == option {
                                    Image(systemName: "checkmark").foregroundStyle(DesignTokens.Colors.techBlue)
                                }
                            }
                            .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityAddTraits(draft.level == option ? .isSelected : [])
                    }
                } footer: {
                    Text("按当前分类将显示 \(draft.blocks(blocks, categories: categories).count) 条动态。适用于本机当前账号的所有公司，不影响通知。")
                }
                if draft.level == .all {
                    Section("单独隐藏以下日常事项") {
                        Toggle("扣股缴税及行权款", isOn: hide("withholding"))
                        Toggle("分红产生的股权变动", isOn: hide("dividend"))
                        Toggle("常规股东投票", isOn: hide("vote"))
                    }
                }

            }
            .navigationTitle("动态筛选")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("重置") { draft = StreamFilter() } }
                ToolbarItem(placement: .confirmationAction) { Button("完成") { save(draft); dismiss() } }
            }
        }
    }
}
