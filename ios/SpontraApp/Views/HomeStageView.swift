import SwiftUI

struct HomeStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var draftText: String = ""
    @State private var pendingAttachments: [UserChatAttachmentDTO] = []
    @State private var isBriefingCollapsed: Bool = false
    @State private var activeBriefingIndex: Int = 0
    @State private var dictation = SpeechDictationController()
    @FocusState private var isComposerFocused: Bool
    @State private var chatScrollPosition = ScrollPosition()
    @State private var chatBottomTargetY: CGFloat = 0
    @State private var followBottomTask: Task<Void, Never>?
    @State private var chatScrollPhase: ScrollPhase = .idle
    @State private var isFollowingBottom = true

    private struct ChatViewportMetrics: Equatable {
        let contentHeight: CGFloat
        let visibleHeight: CGFloat
        let bottomTargetY: CGFloat
    }

    private func scheduleFollowBottom(_ animation: Animation?) {
        followBottomTask?.cancel()
        followBottomTask = Task { @MainActor in
            try? await Task.sleep(for: .milliseconds(20))
            guard !Task.isCancelled else { return }
            guard isFollowingBottom,
                  chatScrollPhase != .interacting,
                  chatScrollPhase != .decelerating else { return }
            scrollChatToBottom(animation)
        }
    }

    private func scrollChatToBottom(_ animation: Animation?) {
        withAnimation(animation) {
            chatScrollPosition.scrollTo(y: chatBottomTargetY)
        }
    }

    private static func bottomScrollTargetY(_ geo: ScrollGeometry) -> CGFloat {
        max(0, geo.contentSize.height - geo.containerSize.height)
    }

    private static func distanceFromBottom(_ geo: ScrollGeometry) -> CGFloat {
        (bottomScrollTargetY(geo) - geo.contentInsets.top) - geo.contentOffset.y
    }

    private static let dotsHeaderClearance: CGFloat = 94

    private var unreadBriefings: [UserBriefingItemDTO] {
        store.unreadAgentBriefings
    }

    var body: some View {
        @Bindable var bindableStore = store

        ZStack(alignment: .top) {
            DesignTokens.Colors.canvas.ignoresSafeArea()

            if !store.account.isSignedIn {
                signedOutStage
            } else {
                chatStreamStage
            }

            if store.account.isSignedIn, !unreadBriefings.isEmpty {
                topOfflineBriefingWindow
                    .padding(.top, Self.dotsHeaderClearance)
                    .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                    .transition(.move(edge: .top).combined(with: .opacity))
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if store.account.isSignedIn {
                composerArea
            }
        }
        .sheet(isPresented: $bindableStore.isHomeBriefingSheetPresented) {
            HomeBriefingSheetView()
                .environment(store)
                .presentationDetents([.medium, .large])
                .presentationDragIndicator(.visible)
        }
        .task {
            if store.account.isSignedIn {
                await store.loadAgentState(incremental: !store.agentItems.isEmpty)
            }
            #if DEBUG
            await runAgentPreviewScript()
            #endif
        }
        .onChange(of: isComposerFocused) { _, focused in
            if focused, !unreadBriefings.isEmpty {
                withAnimation(DesignTokens.Motion.transitionSpring) {
                    isBriefingCollapsed = true
                }
            }
        }
        .onDisappear {
            dictation.stopRecording()
        }
    }

    private var signedOutStage: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 10) {
                dotsAgentBubble(
                    UserAgentBubbleDTO(
                        bubbleId: "guest_1",
                        text: "你好，我是 **Spontra**。登录后我会为你维护一条专属的长期金融分析对话流，持续跟踪你的持仓风险与自选标的。",
                        emphasis: "normal"
                    )
                )

                dotsAgentBubble(
                    UserAgentBubbleDTO(
                        bubbleId: "guest_2",
                        text: "你可以在这里查询**公司业务、财报和宏观数据**，也可以查看新报告和风控提醒。",
                        emphasis: "normal"
                    )
                )

                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 12) {
                        Image("SpontraAvatar")
                            .resizable()
                            .scaledToFill()
                            .frame(width: 40, height: 40)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

                        VStack(alignment: .leading, spacing: 3) {
                            Text("Spontra 专属金融 Agent")
                                .font(.subheadline.weight(.bold))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text("使用受邀账号登录以启用持久线程、离线简报与只读持仓风控")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }

                    Button {
                        DesignTokens.lightImpact()
                        store.companyLookupSheet = .profile
                    } label: {
                        Text("登录受邀账号")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(minHeight: 44)
                            .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(.plain)
                }
                .padding(16)
                .cardSurface(lineWidth: 0.75)
                .padding(.top, 6)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, Self.dotsHeaderClearance + 8)
            .padding(.bottom, 40)
        }
    }

    @ViewBuilder
    private var topOfflineBriefingWindow: some View {
        let items = unreadBriefings
        let safeIndex = min(max(activeBriefingIndex, 0), max(0, items.count - 1))
        let current = items[safeIndex]

        if isBriefingCollapsed {
            Button {
                withAnimation(DesignTokens.Motion.transitionSpring) {
                    isBriefingCollapsed = false
                }
                DesignTokens.selectionTick()
            } label: {
                HStack(spacing: 8) {
                    Circle()
                        .fill(current.severity == "high" ? DesignTokens.Colors.financialDown : DesignTokens.Colors.techCyan)
                        .frame(width: 7, height: 7)

                    Text("\(items.count) 条未读简报 · \(current.title)")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(1)

                    Spacer(minLength: 4)

                    Image(systemName: "chevron.down")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .padding(.horizontal, 14)
                .frame(maxWidth: .infinity)
                .frame(height: 36)
                .liquidGlass(Capsule())
            }
            .buttonStyle(LiquidGlassPressStyle())
        } else {
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 8) {
                    let accent = current.accentColor
                    Text(current.categoryLabel)
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(accent)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(accent.opacity(0.15), in: Capsule())

                    if let ticker = current.ticker, !ticker.isEmpty {
                        Text(ticker)
                            .font(.caption2.weight(.bold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }

                    if items.count > 1 {
                        Text("\(safeIndex + 1)/\(items.count)")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }

                    Spacer()

                    if items.count > 1 {
                        Button {
                            withAnimation(.easeOut(duration: 0.18)) {
                                activeBriefingIndex = (safeIndex + 1) % items.count
                            }
                            DesignTokens.selectionTick()
                        } label: {
                            Image(systemName: "chevron.right.circle.fill")
                                .font(.callout)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("下一条未读简报")
                    }

                    Button {
                        withAnimation(DesignTokens.Motion.transitionSpring) {
                            isBriefingCollapsed = true
                        }
                    } label: {
                        Image(systemName: "chevron.up")
                            .font(.caption.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .frame(width: 28, height: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("收起简报窗")
                }

                Button {
                    store.markBriefingRead(current)
                    store.openBriefingTarget(current.target)
                } label: {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(current.title)
                            .font(.subheadline.weight(.bold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)

                        Text(current.summary)
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)

                HStack(spacing: 8) {
                    Button {
                        store.markBriefingRead(current)
                        store.openBriefingTarget(current.target)
                    } label: {
                        HStack(spacing: 4) {
                            Text(briefingActionTitle(for: current))
                                .font(.caption.weight(.semibold))
                            Image(systemName: "arrow.up.right")
                                .font(.caption2.weight(.bold))
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 6)
                        .background(DesignTokens.Colors.techBlue, in: Capsule())
                    }
                    .buttonStyle(.plain)

                    Button {
                        withAnimation(.easeOut(duration: 0.2)) {
                            store.markBriefingRead(current)
                            activeBriefingIndex = 0
                        }
                    } label: {
                        Text("知道了")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 6)
                            .background(DesignTokens.Colors.elevated, in: Capsule())
                    }
                    .buttonStyle(.plain)

                    Spacer()

                    Button {
                        store.isHomeBriefingSheetPresented = true
                    } label: {
                        Text("全部简报")
                            .font(.caption.weight(.medium))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                    .buttonStyle(.plain)
                }
            }
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .liquidGlass(RoundedRectangle(cornerRadius: 20, style: .continuous))
            .shadow(color: DesignTokens.Colors.ambientShadow, radius: 14, x: 0, y: 6)
        }
    }

    private func briefingActionTitle(for item: UserBriefingItemDTO) -> String {
        switch item.target {
        case .researchPublication: "打开研究报告"
        case .filing: "查看申报详情"
        case .marketReport: "查看历史报告说明"
        case .valuation, .companyStream: "查看个股动态"
        case .macroStage: "查看宏观信号"
        case .portfolio: "前往持仓页"
        case .threadItem(let id): id.hasPrefix("news_") ? "查看新闻详情" : "定位到对话"
        }
    }

    fileprivate enum ChatRow: Identifiable {
        case timestamp(id: String, label: String)
        case user(id: String, item: UserThreadItemDTO, showsStatus: Bool)
        case agentBubble(id: String, bubble: UserAgentBubbleDTO, isLive: Bool)
        case agentCard(id: String, card: UserAgentCardDTO, isLive: Bool)
        case liveStatus(String)

        var id: String {
            switch self {
            case .timestamp(let id, _), .user(let id, _, _), .agentBubble(let id, _, _), .agentCard(let id, _, _):
                id
            case .liveStatus:
                "live_status"
            }
        }
    }

    private enum TimelineEntry {
        case thread(UserThreadItemDTO, Date?)

        var date: Date? {
            switch self {
            case .thread(_, let date): date
            }
        }
    }

    private static func turnKey(_ item: UserThreadItemDTO) -> String {
        if let clientId = item.clientMessageId, !clientId.isEmpty { return clientId }
        return item.itemId
    }

    private func timelineEntries() -> [TimelineEntry] {
        store.agentItems.map { TimelineEntry.thread($0, FinanceFormat.parseISO($0.createdAt)) }
    }

    private func buildChatRows() -> [ChatRow] {
        var rows: [ChatRow] = []
        var usedIds = Set<String>()
        func uniqueId(_ preferred: String, fallback: String) -> String {
            let id = usedIds.contains(preferred) ? fallback : preferred
            usedIds.insert(id)
            return id
        }

        let items = store.agentItems
        let lastItemId = items.last(where: \.isUser)?.itemId
        var previousDate: Date?
        var isFirstEntry = true

        for entry in timelineEntries() {
            let date = entry.date
            let showsTimestamp: Bool = {
                if isFirstEntry { return true }
                guard let date, let previousDate else { return false }
                return date.timeIntervalSince(previousDate) >= 15 * 60
            }()

            switch entry {
            case .thread(let item, _):
                let key = Self.turnKey(item)
                if showsTimestamp {
                    rows.append(.timestamp(
                        id: uniqueId("ts_\(item.isUser ? "u" : "a")_\(key)", fallback: "ts_\(item.itemId)"),
                        label: date.map(FinanceFormat.relativeTimestamp) ?? String(item.createdAt.prefix(16))
                    ))
                }
                if item.isUser {
                    rows.append(.user(
                        id: uniqueId("user_\(key)", fallback: "user_\(item.itemId)"),
                        item: item,
                        showsStatus: item.itemId == lastItemId || item.status == "streaming"
                    ))
                } else {
                    for (idx, bubble) in item.bubbles.enumerated() {
                        rows.append(.agentBubble(
                            id: uniqueId("agent_\(key)_\(idx)", fallback: "agent_\(item.itemId)_\(bubble.bubbleId)"),
                            bubble: bubble,
                            isLive: false
                        ))
                    }
                    for card in item.cards {
                        rows.append(.agentCard(
                            id: uniqueId("card_\(card.id)", fallback: "card_\(item.itemId)_\(card.id)"),
                            card: card,
                            isLive: false
                        ))
                    }
                }
            }

            if let date { previousDate = date }
            isFirstEntry = false
        }

        if store.isAgentStreaming {
            let key = store.streamingClientMessageId ?? "live"
            for (idx, bubble) in store.streamingBubbles.enumerated() {
                rows.append(.agentBubble(
                    id: uniqueId("agent_\(key)_\(idx)", fallback: "agent_live_\(bubble.bubbleId)"),
                    bubble: bubble,
                    isLive: true
                ))
            }
            for card in store.streamingCards {
                rows.append(.agentCard(
                    id: uniqueId("card_\(card.id)", fallback: "card_live_\(card.id)"),
                    card: card,
                    isLive: true
                ))
            }
            if let toolStatus = store.agentActiveToolStatus {
                rows.append(.liveStatus(toolStatus))
            } else if store.streamingBubbles.isEmpty {
                rows.append(.liveStatus("Spontra 正在思考…"))
            }
        }
        return rows
    }

    private func rowId(forThreadItem itemId: String) -> String? {
        guard let item = store.agentItems.first(where: { $0.itemId == itemId }) else { return nil }
        let key = Self.turnKey(item)
        return item.isUser ? "user_\(key)" : "agent_\(key)_0"
    }

    private var chatStreamStage: some View {
        let topBriefingOffset: CGFloat = unreadBriefings.isEmpty
            ? 0
            : (isBriefingCollapsed ? 46 : 158)
        let rows = buildChatRows()

        return ScrollViewReader { proxy in
            ScrollView(showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if store.isLoadingAgentState && store.agentItems.isEmpty {
                        StageLoadingRow("正在同步你的专属金融对话流…")
                    }

                    if let error = store.agentError {
                        agentErrorBanner(error)
                    }

                    ForEach(rows) { row in
                        chatRowView(row)
                    }

                    Color.clear
                        .frame(height: 8)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .padding(.top, Self.dotsHeaderClearance + topBriefingOffset + 8)
                .padding(.bottom, 16)
            }
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .scrollPosition($chatScrollPosition)
            .scrollDismissesKeyboard(.interactively)
            .refreshable {
                await store.loadAgentState(incremental: true)
            }
            .onScrollPhaseChange { old, next, context in
                chatScrollPhase = next
                if next == .interacting {
                    followBottomTask?.cancel()
                }
                let userDriven = old == .interacting || old == .decelerating
                if next == .decelerating || (next == .idle && userDriven) {
                    isFollowingBottom = Self.distanceFromBottom(context.geometry) < 56
                }
                if next == .interacting, !isBriefingCollapsed, !unreadBriefings.isEmpty {
                    withAnimation(DesignTokens.Motion.transitionSpring) {
                        isBriefingCollapsed = true
                    }
                }
            }
            .onScrollGeometryChange(for: Bool.self) { geo in
                Self.distanceFromBottom(geo) < 56
            } action: { _, isNearBottom in
                if isNearBottom {
                    isFollowingBottom = true
                } else if chatScrollPhase == .interacting || chatScrollPhase == .decelerating {
                    isFollowingBottom = false
                }
            }
            .onScrollGeometryChange(for: ChatViewportMetrics.self) { geo in
                ChatViewportMetrics(
                    contentHeight: geo.contentSize.height.rounded(),
                    visibleHeight: geo.containerSize.height.rounded(),
                    bottomTargetY: Self.bottomScrollTargetY(geo).rounded()
                )
            } action: { old, new in
                chatBottomTargetY = new.bottomTargetY
                guard isFollowingBottom,
                      chatScrollPhase != .interacting,
                      chatScrollPhase != .decelerating else { return }
                let viewportShrank = new.visibleHeight < old.visibleHeight
                let growth = new.contentHeight - old.contentHeight
                guard growth > 0 || viewportShrank else { return }
                if reduceMotion || growth > new.visibleHeight * 0.6 {
                    followBottomTask?.cancel()
                    scrollChatToBottom(nil)
                } else if viewportShrank {
                    followBottomTask?.cancel()
                    scrollChatToBottom(.interpolatingSpring(mass: 3, stiffness: 1000, damping: 500))
                } else {
                    scheduleFollowBottom(.smooth(duration: 0.28))
                }
            }
            .onChange(of: isComposerFocused) { _, focused in
                guard focused else { return }
                isFollowingBottom = true
                scrollChatToBottom(reduceMotion ? nil : DesignTokens.Motion.chatInsert)
            }
            .onChange(of: store.streamingClientMessageId) { _, newId in
                guard newId != nil else { return }
                isFollowingBottom = true
                scrollChatToBottom(reduceMotion ? nil : DesignTokens.Motion.chatInsert)
            }
            .onChange(of: store.scrollToThreadItemId) { _, targetId in
                guard let targetId else { return }
                if let rowId = rowId(forThreadItem: targetId) {
                    withAnimation(DesignTokens.Motion.transitionSpring) {
                        proxy.scrollTo(rowId, anchor: .center)
                    }
                }
                store.scrollToThreadItemId = nil
            }
        }
    }

    private func agentErrorBanner(_ error: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.financialDown)
            Text(error)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("重试") {
                Task { await store.loadAgentState(incremental: false) }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(DesignTokens.Colors.techBlue)
        }
        .padding(12)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
    }

    @ViewBuilder
    private func chatRowView(_ row: ChatRow) -> some View {
        switch row {
        case .timestamp(_, let label):
            timestampDivider(label)
        case .user(_, let item, let showsStatus):
            ChatUserMessageRow(item: item, showsStatus: showsStatus)
                .modifier(ChatRowAppearModifier(shouldAnimate: item.status == "streaming"))
        case .agentBubble(_, let bubble, _):
            StreamingMarkdownBubble(text: bubble.text, isMuted: bubble.isMuted)
        case .agentCard(_, let card, let isLive):
            HomeAgentCardView(card: card) { followUp in
                store.sendAgentMessage(text: followUp)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 2)
            .modifier(ChatRowAppearModifier(shouldAnimate: isLive))
        case .liveStatus(let text):
            HStack(spacing: 8) {
                ProgressView()
                    .controlSize(.mini)
                    .tint(DesignTokens.Colors.techCyan)
                Text(text)
                    .font(.caption.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .contentTransition(.opacity)
                    .animation(.easeInOut(duration: 0.2), value: text)
            }
            .frame(height: 22, alignment: .leading)
            .modifier(ChatRowAppearModifier(shouldAnimate: true))
        }
    }

    private func dotsAgentBubble(_ bubble: UserAgentBubbleDTO) -> some View {
        StreamingMarkdownBubble(text: bubble.text, isMuted: bubble.isMuted)
    }

    private var composerArea: some View {
        VStack(spacing: 8) {
            if let speechErr = dictation.errorMessage {
                Text(speechErr)
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.financialDown)
                    .padding(.horizontal, 18)
            }

            if !pendingAttachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(pendingAttachments) { att in
                            HStack(spacing: 5) {
                                Text(att.label)
                                    .font(.caption.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Button {
                                    pendingAttachments.removeAll { $0.id == att.id }
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .font(.caption)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                }
                                .buttonStyle(.plain)
                            }
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .liquidGlass(Capsule(), tint: DesignTokens.Colors.techBlue.opacity(0.18))
                        }
                    }
                    .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                }
            }

            HStack(alignment: .bottom, spacing: 8) {
                Menu {
                    Button {
                        appendAttachment(
                            UserChatAttachmentDTO(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")
                        )
                    } label: {
                        Label("附加宏观监控上下文", systemImage: "waveform.path.ecg")
                    }

                    if store.agentHasPortfolioAccess {
                        Button {
                            appendAttachment(
                                UserChatAttachmentDTO(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照")
                            )
                        } label: {
                            Label("附加当前持仓快照", systemImage: "briefcase.fill")
                        }

                        Button {
                            appendAttachment(
                                UserChatAttachmentDTO(kind: "rebalance_request", ticker: nil, label: "调仓压测推演")
                            )
                        } label: {
                            Label("发起调仓压测推演", systemImage: "slider.horizontal.3")
                        }

                        Button {
                            appendAttachment(
                                UserChatAttachmentDTO(kind: "guardrail_review", ticker: nil, label: "审查风控红线")
                            )
                        } label: {
                            Label("审查 / 设定风控红线", systemImage: "shield.lefthalf.filled")
                        }
                    }

                    let quickTickers = Array(store.sidebarCompanies.prefix(8))
                    if !quickTickers.isEmpty {
                        Menu("附加持仓 / 自选个股") {
                            ForEach(quickTickers) { item in
                                Button("\(item.company.ticker) · \(item.company.displayName)") {
                                    appendAttachment(
                                        UserChatAttachmentDTO(
                                            kind: "ticker",
                                            ticker: item.company.ticker,
                                            label: item.company.ticker
                                        )
                                    )
                                }
                            }
                        }
                    }
                } label: {
                    Image(systemName: "plus")
                        .font(.system(size: 19, weight: .medium))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .frame(width: 36, height: 36)
                        .contentShape(Circle())
                }
                .accessibilityLabel("附加金融上下文")

                TextField(
                    dictation.isRecording ? "正在聆听，请说话…" : "给 Spontra 发消息",
                    text: $draftText,
                    axis: .vertical
                )
                .font(.body)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineLimit(1...5)
                .focused($isComposerFocused)
                .submitLabel(.send)
                .onSubmit {
                    submitDraft()
                }
                .padding(.vertical, 7)

                trailingComposerButton
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .frame(maxWidth: .infinity)
            .frame(minHeight: 48)
            .liquidGlass(RoundedRectangle(cornerRadius: 24, style: .continuous))
            .padding(.horizontal, 14)
            .padding(.bottom, 8)
            .padding(.top, 4)
        }
        .background(
            LinearGradient(
                stops: [
                    .init(color: DesignTokens.Colors.canvas.opacity(0), location: 0),
                    .init(color: DesignTokens.Colors.canvas.opacity(0.85), location: 0.45),
                    .init(color: DesignTokens.Colors.canvas, location: 1)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
        )
    }

    @ViewBuilder
    private var trailingComposerButton: some View {
        let hasPayload = !draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty || !pendingAttachments.isEmpty

        if store.isAgentStreaming {
            Button {
                store.cancelAgentStream()
                DesignTokens.lightImpact()
            } label: {
                Image(systemName: "stop.fill")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(DesignTokens.Colors.financialDown, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("停止生成")
        } else if hasPayload {
            Button {
                submitDraft()
            } label: {
                Image(systemName: "arrow.up")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(DesignTokens.Colors.techBlue, in: Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("发送消息")
        } else {
            Button {
                dictation.toggleRecording(existingText: draftText) { transcript in
                    draftText = transcript
                }
            } label: {
                Image(systemName: dictation.isRecording ? "waveform.circle.fill" : "mic")
                    .font(.system(size: dictation.isRecording ? 24 : 18, weight: .medium))
                    .foregroundStyle(
                        dictation.isRecording
                            ? DesignTokens.Colors.financialDown
                            : DesignTokens.Colors.textPrimary
                    )
                    .frame(width: 36, height: 36)
                    .contentShape(Circle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(dictation.isRecording ? "停止语音听写" : "语音听写输入")
        }
    }

    private func appendAttachment(_ attachment: UserChatAttachmentDTO) {
        if !pendingAttachments.contains(where: { $0.id == attachment.id }) {
            pendingAttachments.append(attachment)
            DesignTokens.selectionTick()
        }
    }

    private func submitDraft() {
        dictation.stopRecording()
        let text = draftText.trimmingCharacters(in: .whitespacesAndNewlines)
        let attachments = pendingAttachments
        guard !text.isEmpty || !attachments.isEmpty else { return }
        draftText = ""
        pendingAttachments = []
        store.sendAgentMessage(text: text, attachments: attachments)
    }

    #if DEBUG
    private func runAgentPreviewScript() async {
        let args = ProcessInfo.processInfo.arguments
        guard SpontraAccount.isAgentPreview else { return }
        if args.contains("-agentFocusComposer") {
            try? await Task.sleep(for: .seconds(1.5))
            isComposerFocused = true
        }
        if let idx = args.firstIndex(of: "-agentAutoSend"), idx + 1 < args.count {
            try? await Task.sleep(for: .seconds(3))
            draftText = args[idx + 1]
            try? await Task.sleep(for: .milliseconds(600))
            submitDraft()
        }
    }
    #endif

    private func timestampDivider(_ label: String) -> some View {
        Text(label)
            .font(.caption2.monospacedDigit())
            .foregroundStyle(DesignTokens.Colors.textTertiary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
    }
}

private struct ChatUserMessageRow: View, Equatable {
    let item: UserThreadItemDTO
    let showsStatus: Bool

    var body: some View {
        VStack(alignment: .trailing, spacing: 5) {
            if !item.attachments.isEmpty {
                HStack(spacing: 6) {
                    ForEach(item.attachments) { att in
                        Text(att.label)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                            .padding(.horizontal, 9)
                            .padding(.vertical, 4)
                            .background(DesignTokens.Colors.techCyan.opacity(0.14), in: Capsule())
                    }
                }
            }

            ForEach(item.bubbles) { bubble in
                HStack {
                    Spacer(minLength: 56)
                    Text(bubble.text)
                        .font(.body)
                        .foregroundStyle(.white)
                        .padding(.horizontal, 15)
                        .padding(.vertical, 10)
                        .background(
                            DesignTokens.Colors.techBlue,
                            in: RoundedRectangle(cornerRadius: 20, style: .continuous)
                        )
                        .textSelection(.enabled)
                }
            }

            if showsStatus {
                Text(item.status == "streaming" ? "发送中" : "已读")
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .padding(.trailing, 4)
                    .contentTransition(.opacity)
                    .transition(.opacity)
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.vertical, 2)
    }
}

private struct ChatRowAppearModifier: ViewModifier {
    let shouldAnimate: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appeared: Bool

    init(shouldAnimate: Bool) {
        self.shouldAnimate = shouldAnimate
        _appeared = State(initialValue: !shouldAnimate)
    }

    func body(content: Content) -> some View {
        content
            .opacity(appeared ? 1 : 0)
            .offset(y: appeared ? 0 : 8)
            .onAppear {
                guard !appeared else { return }
                if reduceMotion {
                    appeared = true
                } else {
                    withAnimation(DesignTokens.Motion.chatInsert) {
                        appeared = true
                    }
                }
            }
    }
}

private struct StreamingMarkdownBubble: View {
    let text: String
    let isMuted: Bool

    @State private var cachedAttributed: AttributedString

    init(text: String, isMuted: Bool) {
        self.text = text
        self.isMuted = isMuted
        _cachedAttributed = State(initialValue: Self.attributed(text))
    }

    private var baseTextColor: Color {
        isMuted ? DesignTokens.Colors.textSecondary : DesignTokens.Colors.textPrimary
    }

    var body: some View {
        Text(cachedAttributed)
            .font(.body)
            .lineSpacing(4.5)
            .foregroundStyle(baseTextColor)
            .frame(maxWidth: .infinity, minHeight: 22, alignment: .topLeading)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
            .onChange(of: text) { _, newValue in
                cachedAttributed = Self.attributed(newValue)
            }
    }

    private static func attributed(_ raw: String) -> AttributedString {
        (try? AttributedString(
            markdown: raw,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(raw)
    }
}
