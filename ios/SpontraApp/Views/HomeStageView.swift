import SwiftUI

/// 主页对话流、首条未读消息入口和底部悬浮输入条。
struct HomeStageView<Header: View>: View {
    let header: Header

    @Environment(SpontraStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var replySelection: ChatReplyActions.Selection?
    @Environment(\.scenePhase) private var scenePhase
    @State private var pendingSheetJump: UserBriefingItemDTO?
    @State private var jump: ConversationJump?
    @State private var visibleJumpRow: String?
    @State private var unavailableBriefingId: String?
    @State private var dismissedOnboardingBanner = false

    @State private var verifiedNewsID: UUID?

    private struct JumpLocation: Equatable {
        let request: ConversationJump
        let rowId: String?
    }

    @FocusState private var isComposerFocused: Bool
    @State private var scrolling = HomeChatScroll()
    @State private var sendRevision = 0
    @State private var lastSequence: Int?

    private func resumeConversation() {
        replySelection = nil
        cancelJump()
        sendRevision += 1
    }

    private var replyActions: ChatReplyActions {
        ChatReplyActions(selection: $replySelection) { reference in
            DesignTokens.selectionTick()
            replySelection = nil
            // 选中引用只更新草稿，保留键盘状态和当前阅读位置。
            store.homeChatDraft.replyTo = reference
        }
    }

    private func showOriginal(_ reply: UserChatReplyDTO) {
        guard store.homeChatDraft.replyTo?.itemId == reply.itemId else { return }
        DesignTokens.selectionTick()
        beginJump(ConversationJump(quote: reply))
    }

    var body: some View {
        @Bindable var bindableStore = store

        ZStack(alignment: .top) {
            DesignTokens.Colors.canvas.ignoresSafeArea()

            if !store.account.isSignedIn {
                signedOutStage
            } else {
                chatStreamStage
                    .contentShape(Rectangle())
                    // 只处理对话区的轻点，避免与气泡长按或底部输入栏争抢手势。
                    .onTapGesture {
                        isComposerFocused = false
                        replySelection = nil
                    }
            }
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if store.account.isSignedIn {
                HomeMessageComposer(
                    draft: store.homeChatDraft, isComposerFocused: $isComposerFocused,
                    showOriginal: showOriginal, submit: submitDraft
                )
                .id(store.account.sessionGeneration)
                .simultaneousGesture(TapGesture().onEnded { replySelection = nil })
            }
        }
        .onChange(of: store.isMenuOpen) { _, open in
            replySelection = nil
            if open, jump?.isQuote == true { cancelJump() }
        }
        .onChange(of: store.homeChatDraft.replyTo?.itemId) { _, itemId in
            if let jump, jump.isQuote, jump.itemId != itemId { cancelJump() }
        }
        .onChange(of: store.agentHasPortfolioAccess) { _, allowed in
            if !allowed, store.homeChatDraft.replyTo?.requiresPortfolioAccess == true { store.homeChatDraft.replyTo = nil }
        }
        .sheet(item: $bindableStore.homeSheet, onDismiss: finishSheetDismissal) { sheet in
            Group {
                switch sheet {
                case .scheduledTasks:
                    HomeScheduledTasksView { pendingSheetJump = $0 }
                case .briefings:
                    HomeBriefingSheetView(unavailableBriefingId: unavailableBriefingId) { item in
                        pendingSheetJump = item
                    }
                    .presentationDetents([.medium, .large])
                }
            }
            .environment(store)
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
        .task(id: scenePhase == .active && store.account.isSignedIn) {
            guard scenePhase == .active, store.account.isSignedIn else { return }
            #if DEBUG
            if SpontraAccount.isAgentPreview { return }
            #endif
            while !Task.isCancelled {
                do { try await Task.sleep(for: .seconds(25)) } catch { return }
                guard !Task.isCancelled, scenePhase == .active, store.account.isSignedIn else { return }
                if !store.isAgentStreaming, !store.isMenuOpen {
                    await store.loadAgentState(incremental: true)
                }
            }
        }
        .onReceive(NotificationCenter.default.publisher(for: .NSCalendarDayChanged)) { _ in
            store.refreshAgentTimeline()
        }
        .onChange(of: store.briefingAnalysis?.id) { _, id in
            guard id != nil else { return }
            pendingSheetJump = nil
            isComposerFocused = false
            cancelJump()
        }
        .onChange(of: store.normalizedAccountOwner) { _, owner in
            if owner != nil, store.account.isSignedIn {
                Task { await store.loadAgentState(incremental: true) }
            }
        }
        .onChange(of: store.account.sessionGeneration) { _, _ in
            replySelection = nil
            store.homeChatDraft = HomeChatDraft()
            isComposerFocused = false
            cancelJump()
            scrolling.cancel()
            scrolling = HomeChatScroll()
            lastSequence = nil
            pendingSheetJump = nil
            unavailableBriefingId = nil
        }
        .onChange(of: store.shouldFocusHomeComposer, initial: true) { _, shouldFocus in
            guard shouldFocus, store.account.isSignedIn else { return }
            store.shouldFocusHomeComposer = false
            Task {
                await Task.yield()
                isComposerFocused = true
            }
        }
        .onDisappear {
            replySelection = nil
            cancelJump()
            scrolling.cancel()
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

                VStack(alignment: .leading, spacing: 14) {
                    HStack(spacing: 12) {
                        Image("SpontraAvatar")
                            .resizable()
                            .scaledToFill()
                            .frame(width: 42, height: 42)
                            .clipShape(RoundedRectangle(cornerRadius: 11, style: .continuous))
                            .overlay {
                                RoundedRectangle(cornerRadius: 11, style: .continuous)
                                    .strokeBorder(DesignTokens.Colors.glassBorder, lineWidth: 0.75)
                            }

                        VStack(alignment: .leading, spacing: 3) {
                            Text("Spontra 专属金融 Agent")
                                .font(DesignTokens.Typography.cardTitle)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text("受邀账号登录后解锁持久对话、离线简报与只读持仓风控")
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }

                    VStack(alignment: .leading, spacing: 9) {
                        capabilityRow(
                            icon: "doc.text.magnifyingglass",
                            tint: DesignTokens.Colors.techBlue,
                            title: "SEC 财报与独立估值",
                            subtitle: "逐份核对原始申报，拆解五年三情景估值与驱动指标"
                        )
                        capabilityRow(
                            icon: "waveform.path.ecg",
                            tint: DesignTokens.Colors.techCyan,
                            title: "宏观雷达与利差预警",
                            subtitle: "八大宏观支柱、美债曲线倒挂与美联储净流动性跟踪"
                        )
                        capabilityRow(
                            icon: "shield.lefthalf.filled",
                            tint: DesignTokens.Colors.financialUp,
                            title: "只读持仓风控与压测",
                            subtitle: "自动评估单票集中度、杠杆红线与组合回撤（不触碰下单）"
                        )
                    }
                    .padding(12)
                    .background(DesignTokens.Colors.elevated.opacity(0.6), in: RoundedRectangle(cornerRadius: 14, style: .continuous))

                    VStack(spacing: 8) {
                        Button {
                            DesignTokens.lightImpact()
                            store.companyLookupSheet = .profile
                        } label: {
                            Text("登录受邀账号")
                                .font(DesignTokens.Typography.ctaLabel)
                                .foregroundStyle(.white)
                                .frame(maxWidth: .infinity)
                                .frame(minHeight: 46)
                                .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(LiquidGlassPressStyle())

                        Button {
                            DesignTokens.selectionTick()
                            store.selectDestination(.macro)
                        } label: {
                            HStack(spacing: 6) {
                                Image(systemName: "globe.asia.australia")
                                    .font(DesignTokens.Typography.bodyCompactEmphasis)
                                Text("先浏览公开宏观与公司研究")
                                    .font(DesignTokens.Typography.ctaLabel)
                            }
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .frame(maxWidth: .infinity)
                            .frame(minHeight: 44)
                            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                        }
                        .buttonStyle(LiquidGlassPressStyle())
                    }
                }
                .padding(16)
                .cardSurface(lineWidth: 0.75)
                .padding(.top, 6)
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, 16)
            .padding(.bottom, 40)
        }
        .homeTopBar { header }
    }

    private func capabilityRow(icon: String, tint: Color, title: String, subtitle: String) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(tint)
                .frame(width: 22, height: 22)
                .padding(.top, 1)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(DesignTokens.Typography.bodyCompactEmphasis)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Text(subtitle)
                    .font(DesignTokens.Typography.meta)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        .accessibilityElement(children: .combine)
    }

    // MARK: - 跳到首条未读消息

    private func finishSheetDismissal() {
        unavailableBriefingId = nil
        defer { pendingSheetJump = nil }
        guard let pendingSheetJump, store.account.isSignedIn, store.briefingAnalysis == nil,
              store.requestedConversationJump == nil, jump?.notification == nil else { return }
        if let topic = pendingSheetJump.analysisTopic, let id = pendingSheetJump.conversationItemId {
            store.openBriefingAnalysis(topic, threadItemId: id, briefingId: pendingSheetJump.id)
            return
        }
        guard let item = store.agentBriefings.first(where: { $0.id == pendingSheetJump.id }),
              let itemId = item.conversationItemId else { return }
        beginJump(ConversationJump(itemId: itemId, briefingId: item.id))
    }

    private func unrelatedWelcome(_ request: ConversationJump) -> Bool {
        guard let id = request.briefingId,
              let briefing = store.agentBriefings.first(where: { $0.id == id }) else { return false }
        return briefing.isUnrelatedWelcome(store.agentItems.first { $0.itemId == request.itemId })
    }

    @ViewBuilder
    private func unreadShortcut(isLoading: Bool) -> some View {
        if let shortcut = HomeUnread.shortcut(
            in: store.agentBriefings, items: store.agentItems,
            lastSeq: store.agentLastSeq, after: store.dismissedUnreadBatch
        ) {
            UnreadMessageButton(count: shortcut.count, isLoading: isLoading,
                                risk: shortcut.first.isRiskBriefing ? shortcut.first : nil) {
                guard jump == nil, shortcut.request.stillAvailable(in: store.agentBriefings) else { return }
                beginJump(shortcut.request)
            }
            .disabled(jump != nil)
        } else {
            Color.clear.frame(height: 44).allowsHitTesting(false)
        }
    }

    private func beginJump(_ request: ConversationJump) {
        guard jump != request else { return }
        replySelection = nil
        isComposerFocused = false
        scrolling.pause()
        visibleJumpRow = nil
        verifiedNewsID = nil
        jump = request
        if unrelatedWelcome(request) { handleUnavailableJump(request) }
    }

    private func cancelJump() {
        guard jump != nil else { return }
        jump = nil
        visibleJumpRow = nil
        scrolling.resumeIfNearEnd()
    }

    private func handleUnavailableJump(_ request: ConversationJump) {
        guard jump == request, store.account.isSignedIn else { return }
        cancelJump()
        if request.isQuote {
            store.showToast("暂时找不到原消息", icon: "exclamationmark.circle")
            return
        }
        unavailableBriefingId = request.briefingId
            ?? store.agentBriefings.first(where: { $0.conversationItemId == request.itemId })?.id
        store.homeSheet = .briefings
    }

    private func finishJump(_ request: ConversationJump) {
        guard jump == request else { return }
        guard !unrelatedWelcome(request) else { return handleUnavailableJump(request) }
        cancelJump()
        if let route = request.notification {
            if verifiedNewsID == route.id { store.markNewsNotificationVisible(route) }
            return
        }
        guard let briefing = request.briefingToMarkRead(in: store.unreadAgentBriefings) else { return }
        store.markBriefingRead(briefing)
    }

    // MARK: - 对话流与贴底跟随

    private func buildChatRows() -> HomeChatTimeline {
        store.agentTimeline.appendingTail(
            streamingKey: store.isAgentStreaming ? (store.streamingClientMessageId ?? "live") : nil,
            streamingBubbles: store.streamingBubbles,
            streamingCards: store.streamingCards,
            toolStatus: store.agentActiveToolStatus,
            outgoing: store.agentOutbox
        )
    }

    private var chatStreamStage: some View {
        let timeline = buildChatRows()
        let location = jump.map { request in
            let ready = request.notification == nil || request.notification?.id == verifiedNewsID
            return JumpLocation(request: request, rowId: ready ? timeline.firstRowIDs[request.itemId] : nil)
        }
        let targetRow = location?.rowId
        let incoming = lastSequence.map { timeline.arrivals(after: $0) } ?? []

        return ScrollViewReader { proxy in
            ScrollView(showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if store.isLoadingAgentState && store.agentItems.isEmpty {
                        AgentConversationSkeleton()
                    }

                    ForEach(timeline.rows) { row in
                        let index = incoming.firstIndex(of: row.id)
                        chatRowView(row, highlighted: targetRow == row.id)
                            .modifier(ChatRowAppearModifier(
                                shouldAnimate: scrolling.following && (index != nil || timeline.streamingRowID == row.id),
                                delay: Double(index ?? 0) * 0.035
                            ))
                            .background {
                                if !row.isAgentMessage {
                                    RoundedRectangle(cornerRadius: 10)
                                        .fill(DesignTokens.Colors.techBlue.opacity(targetRow == row.id ? 0.14 : 0))
                                        .padding(-5)
                                        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: targetRow == row.id)
                                }
                            }
                            .overlay(alignment: .top) {
                                if targetRow == row.id {
                                    // 长卡片可能高于整屏，只检查消息开头是否进入视口。
                                    Color.clear
                                        .frame(height: 16)
                                        .allowsHitTesting(false)
                                        .onScrollVisibilityChange { visible in
                                            if visible {
                                                visibleJumpRow = row.id
                                            } else if visibleJumpRow == row.id {
                                                visibleJumpRow = nil
                                            }
                                        }
                                }
                            }
                    }

                    if let error = store.agentError, !store.agentOutbox.contains(where: { $0.failure != nil }) {
                        agentErrorBanner(error)
                    }

                    if shouldShowStarterPrompts(for: timeline) {
                        starterPromptsSection
                    }

                    Color.clear
                        .frame(height: 24)
                        .id(HomeChatScroll.end)
                }
                .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .frame(maxWidth: .infinity)
                .padding(.top, 8)
            }
            .overlay(alignment: .bottom) {
                if scrolling.showsJumpToBottom && !timeline.rows.isEmpty && !store.isMenuOpen {
                    Button {
                        DesignTokens.lightImpact()
                        isComposerFocused = false
                        cancelJump()
                        scrolling.revealEnd(proxy, animation: reduceMotion ? nil : DesignTokens.Motion.chatInsert)
                    } label: {
                        Image(systemName: "arrow.down")
                            .font(.system(size: 13, weight: .bold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .frame(width: 34, height: 34)
                            .liquidGlass(Circle())
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(LiquidGlassPressStyle())
                    .padding(.bottom, 8)
                    .transition(.scale(scale: 0.85).combined(with: .opacity))
                    .accessibilityLabel("回到底部最新消息")
                }
            }
            .animation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion), value: scrolling.showsJumpToBottom)
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .defaultScrollAnchor(incoming.isEmpty ? scrolling.resizeAnchor : nil, for: .sizeChanges)
            // 流式文字换行仍由聊天滚动动画接管，避免每行都瞬间跳到底部。
            .transaction(value: store.streamingBubbles) { transaction in
                transaction.scrollContentOffsetAdjustmentBehavior = .disabled
            }
            .homeTopBar {
                VStack(spacing: 0) {
                    header
                    if !dismissedOnboardingBanner,
                       let profile = store.account.profile?.investmentProfile,
                       profile.onboardingStatus == "not_started" {
                        onboardingBanner
                    }
                    unreadShortcut(isLoading: jump?.isQuote == false && targetRow == nil)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable {
                await store.loadAgentState(incremental: true)
            }
            .onScrollPhaseChange { old, next, context in
                if next == .interacting {
                    replySelection = nil
                    cancelJump()
                }
                scrolling.phaseChanged(from: old, to: next, geometry: context.geometry)
            }
            .onScrollGeometryChange(for: ChatViewport.self) { ChatViewport($0) } action: { _, new in
                scrolling.changed(new, proxy: proxy, reduceMotion: reduceMotion)
            }
            .onChange(of: timeline.latestSequence, initial: true) { old, new in
                lastSequence = new
                if let old, let row = timeline.arrivals(after: old).first, jump == nil {
                    scrolling.showIncoming(row, proxy: proxy, reduceMotion: reduceMotion)
                }
            }
            .onChange(of: sendRevision) { _, _ in
                scrolling.revealEnd(proxy, animation: reduceMotion ? nil : DesignTokens.Motion.chatInsert)
            }
            .onChange(of: store.requestedConversationJump, initial: true) { _, request in
                guard let request else { return }
                pendingSheetJump = nil
                store.requestedConversationJump = nil
                beginJump(request)
            }
            .onChange(of: store.homeSheet) { _, sheet in
                if sheet != nil {
                    isComposerFocused = false
                    cancelJump()
                }
            }
            .onChange(of: store.agentBriefings) { _, briefings in
                if let jump, !jump.stillAvailable(in: briefings) { cancelJump() }
            }
            .task(id: scenePhase == .active ? location : nil) {
                guard scenePhase == .active, let location else { return }
                let request = location.request
                guard let targetRow = location.rowId else {
                    // 同步替换缓存窗口时，原本存在的行也可能消失。
                    visibleJumpRow = nil
                    if let route = request.notification {
                        let loaded = await store.loadNewsNotification(route)
                        guard !Task.isCancelled, jump == request else { return }
                        guard store.isCurrentNewsAccount(route) else { return cancelJump() }
                        guard loaded, store.agentTimeline.firstRowIDs[request.itemId] != nil else {
                            return handleUnavailableJump(request)
                        }
                        verifiedNewsID = route.id
                        return
                    }
                    await store.inFlightAgentSyncTask?.value
                    guard !Task.isCancelled else { return }
                    await store.loadMissingConversationItem(request.itemId)
                    guard !Task.isCancelled else { return }
                    if store.agentTimeline.firstRowIDs[request.itemId] == nil {
                        handleUnavailableJump(request)
                    }
                    return
                }
                guard !unrelatedWelcome(request) else { return handleUnavailableJump(request) }
                let animate = !reduceMotion && request.notification == nil
                withAnimation(animate ? .smooth(duration: 0.3) : nil) {
                    proxy.scrollTo(targetRow, anchor: .top)
                }
                // Cold launch can replace several screens of estimated row heights as we scroll.
                // Stop correcting as soon as the message is visible or the reader takes over.
                for delay in [animate ? 380 : 100, 200, 360, 540] {
                    try? await Task.sleep(for: .milliseconds(delay))
                    guard !Task.isCancelled, jump == request else { return }
                    if visibleJumpRow != targetRow, !scrolling.isDragging {
                        proxy.scrollTo(targetRow, anchor: .top)
                    }
                }
                // 布局变化可能打断滚动。超时按跳转来源处理，不确认已读。
                try? await Task.sleep(for: .milliseconds(600))
                guard !Task.isCancelled, visibleJumpRow != targetRow else { return }
                handleUnavailableJump(request)
            }
            .task(id: scenePhase == .active && !store.isMenuOpen ? visibleJumpRow : nil) {
                guard scenePhase == .active, !store.isMenuOpen, let jump, let targetRow, visibleJumpRow == targetRow,
                      store.briefingAnalysis == nil, store.homeSheet == nil else { return }
                // 到达时立即收起本批提示。已读回执仍需正文持续可见，且只确认这一条。
                if let batch = jump.unreadBatch, !unrelatedWelcome(jump) {
                    store.dismissedUnreadBatch = batch
                }
                try? await Task.sleep(for: .milliseconds(jump.isQuote ? 950 : 500))
                guard !Task.isCancelled, visibleJumpRow == targetRow, !store.isMenuOpen,
                      store.briefingAnalysis == nil, store.homeSheet == nil else { return }
                finishJump(jump)
            }
        }
    }

    private var onboardingBanner: some View {
        HStack(spacing: 10) {
            Image(systemName: "sparkles")
                .font(.caption.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.techBlue)
            Text("花 1 分钟定制你的投资体系与主动提醒")
                .font(.caption.weight(.medium))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineLimit(1)
            Spacer(minLength: 4)
            Button("开始设置") {
                dismissedOnboardingBanner = true
                DesignTokens.lightImpact()
                if store.sendAgentMessage(
                    text: "帮我构建我的个人投资体系画像并配置主动提醒",
                    attachments: [UserChatAttachmentDTO(kind: "onboarding_choice", ticker: nil, label: "start_onboarding")]
                ) {
                    resumeConversation()
                }
            }
            .font(.caption.weight(.semibold))
            .foregroundStyle(DesignTokens.Colors.techBlue)
            Button {
                dismissedOnboardingBanner = true
            } label: {
                Image(systemName: "xmark")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .frame(width: 24, height: 24)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("稍后再说")
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 8)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(DesignTokens.Colors.techBlue.opacity(0.24), lineWidth: 0.75)
        }
        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
        .padding(.top, 4)
    }

    private func shouldShowStarterPrompts(for timeline: HomeChatTimeline) -> Bool {
        guard !store.isLoadingAgentState,
              !store.isAgentStreaming,
              store.agentOutbox.isEmpty else {
            return false
        }
        return !timeline.rows.contains { row in
            if case .user = row { return true }
            return false
        }
    }

    private struct StarterPromptItem: Identifiable {
        let id: String
        let icon: String
        let tint: Color
        let title: String
        let prompt: String
        let attachments: [UserChatAttachmentDTO]
    }

    private var starterPrompts: [StarterPromptItem] {
        var items: [StarterPromptItem] = []
        if store.agentHasPortfolioAccess {
            items.append(.init(
                id: "portfolio_risk",
                icon: "shield.lefthalf.filled",
                tint: DesignTokens.Colors.financialUp,
                title: "复盘持仓集中度与回撤风险",
                prompt: "帮我基于最新持仓快照复盘组合的集中度、杠杆和潜在回撤风险。",
                attachments: [.init(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照")]
            ))
        }
        items.append(.init(
            id: "macro_radar",
            icon: "waveform.path.ecg",
            tint: DesignTokens.Colors.techCyan,
            title: "解读当前宏观与美债利差",
            prompt: "当前美债收益率曲线、通胀和流动性有什么值得关注的变化？对科技成长股意味着什么？",
            attachments: [.init(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")]
        ))
        let topTicker = store.sidebarCompanies.first?.company.ticker ?? "NVDA"
        items.append(.init(
            id: "company_focus",
            icon: "doc.text.magnifyingglass",
            tint: DesignTokens.Colors.techBlue,
            title: "梳理 \(topTicker) 最新财报与估值",
            prompt: "帮我梳理 \(topTicker) 最新财报的核心变化、估值位置以及接下来要盯紧的关键指标。",
            attachments: [.init(kind: "ticker", ticker: topTicker, label: topTicker)]
        ))
        if store.agentHasPortfolioAccess {
            items.append(.init(
                id: "guardrail_setup",
                icon: "slider.horizontal.3",
                tint: DesignTokens.Colors.financialShift,
                title: "设定组合风控红线或调仓推演",
                prompt: "帮我检查当前风控红线是否足够，如果我想把单一标的权重压到 25% 以下，给我一个只读调仓推演。",
                attachments: [.init(kind: "rebalance_request", ticker: nil, label: "调仓压测推演")]
            ))
        }
        return items
    }

    private var starterPromptsSection: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("快捷提问")
                .font(DesignTokens.Typography.sectionEyebrow)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .padding(.leading, 2)

            VStack(spacing: 8) {
                ForEach(starterPrompts) { item in
                    Button {
                        if store.sendAgentMessage(text: item.prompt, attachments: item.attachments) {
                            resumeConversation()
                        }
                    } label: {
                        HStack(spacing: 10) {
                            Image(systemName: item.icon)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(item.tint)
                                .frame(width: 24, height: 24)
                                .accessibilityHidden(true)

                            Text(item.title)
                                .font(DesignTokens.Typography.rowTitle)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .multilineTextAlignment(.leading)

                            Spacer(minLength: 4)

                            Image(systemName: "arrow.up.right")
                                .font(DesignTokens.Typography.badge)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                                .accessibilityHidden(true)
                        }
                        .padding(.horizontal, 14)
                        .padding(.vertical, 11)
                        .frame(minHeight: 46)
                        .cardSurface(radius: 16, lineWidth: 0.75)
                    }
                    .buttonStyle(LiquidGlassPressStyle())
                }
            }
        }
        .padding(.top, 8)
    }

    private func agentErrorBanner(_ error: String) -> some View {
        HStack(spacing: 8) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(DesignTokens.Typography.meta)
                .foregroundStyle(DesignTokens.Colors.financialDown)
            Text(error)
                .font(DesignTokens.Typography.meta)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 4)
            Button("重试") {
                DesignTokens.selectionTick()
                Task { await store.loadAgentState(incremental: false) }
            }
            .font(DesignTokens.Typography.metaEmphasis)
            .foregroundStyle(DesignTokens.Colors.techBlue)
            .frame(minWidth: 44, minHeight: 44)
            .contentShape(Rectangle())

            Button {
                DesignTokens.selectionTick()
                store.agentError = nil
            } label: {
                Image(systemName: "xmark")
                    .font(DesignTokens.Typography.badge)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .frame(width: 36, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("关闭错误提示")
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 4)
        .cardSurface(stroke: DesignTokens.Colors.financialDown.opacity(0.32), radius: 14)
    }

    @ViewBuilder
    private func chatRowView(_ row: HomeChatTimeline.Row, highlighted: Bool) -> some View {
        switch row {
        case .timestamp(_, let label):
            timestampDivider(label)
        case .user(_, let item):
            if let id = item.clientMessageId, let outgoing = store.agentOutbox.first(where: { $0.id == id }) {
                OutgoingMessageRow(message: outgoing, retry: resumeConversation)
            } else {
                ChatUserMessageRow(item: item, replyActions: replyActions)
                    .modifier(ChatRowAppearModifier(shouldAnimate: item.status == "streaming"))
            }
        case .outgoing(let outgoing):
            OutgoingMessageRow(message: outgoing, retry: resumeConversation)
        case .agentMessage(_, let paragraphs, let reference):
            let canReply = reference?.requiresPortfolioAccess != true || store.agentHasPortfolioAccess
            ChatAgentMessageBubble(
                paragraphs: paragraphs, highlighted: highlighted,
                replyReference: canReply ? reference : nil, replyActions: replyActions,
                onCopy: { text in
                    UIPasteboard.general.string = text
                    DesignTokens.notifySuccess()
                    store.showToast("已复制 Spontra 回复")
                },
                onFollowUp: {
                    if canReply, let reference {
                        replyActions.quote(reference)
                    } else {
                        isComposerFocused = true
                    }
                }
            )
        case .agentCard(_, let card, let isLive):
            HomeAgentCardView(card: card, onExpand: scrolling.pause) { followUp in
                if store.sendAgentMessage(text: followUp) { resumeConversation() }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 2)
            .modifier(ChatRowAppearModifier(shouldAnimate: isLive))
        case .liveStatus(let text):
            AgentActivityPill(text: text)
                .modifier(ChatRowAppearModifier(shouldAnimate: true))
        }
    }

    private func dotsAgentBubble(_ bubble: UserAgentBubbleDTO) -> some View {
        ChatAgentMessageBubble(paragraphs: [bubble])
    }

    private func submitDraft() {
        if store.homeChatDraft.submit({ store.sendAgentMessage(text: $0, attachments: $1, replyTo: $2) }) {
            resumeConversation()
        }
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
            store.homeChatDraft.text = args[idx + 1]
            try? await Task.sleep(for: .milliseconds(600))
            submitDraft()
        }
    }
    #endif

    private func timestampDivider(_ label: String) -> some View {
        Text(label)
            .font(DesignTokens.Typography.microNumeric)
            .foregroundStyle(DesignTokens.Colors.textTertiary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
    }
}

// MARK: - 未读入口

private extension View {
    @ViewBuilder
    func homeTopBar<Bar: View>(@ViewBuilder content: () -> Bar) -> some View {
        let bar = content().background {
            GeometryReader { proxy in
                ProgressiveEdgeBlurView(height: proxy.size.height)
            }
            .ignoresSafeArea(edges: .top)
        }
        if #available(iOS 26.0, *) {
            self.safeAreaBar(edge: .top, spacing: 0) { bar }
                .scrollEdgeEffectStyle(.soft, for: .top)
        } else {
            self.safeAreaInset(edge: .top, spacing: 0) { bar }
        }
    }
}

private struct UnreadMessageButton: View {
    let count: Int
    let isLoading: Bool
    let risk: UserBriefingItemDTO?
    let action: () -> Void

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appeared = false
    @State private var bounce = false

    var body: some View {
        Button(action: action) {
            HStack(spacing: 5) {
                Group {
                    if isLoading {
                        ProgressView().controlSize(.small).tint(DesignTokens.Colors.techBlue)
                    } else {
                        Image(systemName: "arrow.up")
                            .font(.system(size: 16, weight: .heavy))
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                            .symbolEffect(.bounce.up, value: bounce)
                    }
                }
                .frame(width: 17, height: 17)
                VStack(alignment: .leading, spacing: 3) {
                    Text(risk?.title ?? "跳到未读消息")
                        .font(DesignTokens.Typography.bodyCompactEmphasis)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                    if let risk {
                        Text(risk.summary)
                            .font(DesignTokens.Typography.meta)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineLimit(2)
                            .multilineTextAlignment(.leading)
                    }
                }
            }
            .padding(.leading, 10)
            .padding(.trailing, 12)
            .padding(.vertical, 6)
            .liquidGlass(RoundedRectangle(cornerRadius: 18, style: .continuous))
            .padding(.horizontal, 12)
            .frame(minHeight: 44)
            .contentShape(RoundedRectangle(cornerRadius: 18))
        }
        .buttonStyle(LiquidGlassPressStyle())
        .accessibilityLabel("跳到第一条未读消息")
        .accessibilityValue(["\(count) 条未读", risk?.title, risk?.summary].compactMap { $0 }.joined(separator: "，"))
        .scaleEffect(appeared || reduceMotion ? 1 : 0.72)
        .offset(y: appeared || reduceMotion ? 0 : 10)
        .opacity(appeared ? 1 : 0)
        .onAppear {
            withAnimation(reduceMotion ? .easeOut(duration: 0.15) : .spring(duration: 0.42, bounce: 0.32)) {
                appeared = true
            }
        }
        .onChange(of: count) { old, new in
            if new > old && !reduceMotion { bounce.toggle() }
        }
    }
}

// MARK: - Agent 实时思考与工具执行胶囊

private struct AgentActivityPill: View {
    let text: String
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulsing = false

    private var iconName: String {
        if text.contains("持仓") || text.contains("组合") || text.contains("调仓") {
            return "briefcase.fill"
        }
        if text.contains("财报") || text.contains("SEC") || text.contains("报告") || text.contains("研究") {
            return "doc.text.magnifyingglass"
        }
        if text.contains("宏观") || text.contains("利差") || text.contains("利率") || text.contains("流动性") {
            return "waveform.path.ecg"
        }
        if text.contains("红线") || text.contains("风控") {
            return "shield.lefthalf.filled"
        }
        if text.contains("搜索") || text.contains("检索") || text.contains("查") {
            return "magnifyingglass"
        }
        return "sparkles"
    }

    var body: some View {
        HStack(spacing: 8) {
            ZStack {
                Circle()
                    .fill(DesignTokens.Colors.techCyan.opacity(0.16))
                    .frame(width: 22, height: 22)
                    .scaleEffect(!reduceMotion && pulsing ? 1.15 : 0.94)
                Image(systemName: iconName)
                    .font(.system(size: 11, weight: .semibold))
                    .foregroundStyle(DesignTokens.Colors.techCyan)
            }
            .accessibilityHidden(true)

            Text(text)
                .font(DesignTokens.Typography.pillLabelSelected)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .contentTransition(.opacity)
                .animation(.easeInOut(duration: 0.2), value: text)

            ProgressView()
                .controlSize(.mini)
                .tint(DesignTokens.Colors.techCyan)
        }
        .padding(.leading, 8)
        .padding(.trailing, 12)
        .padding(.vertical, 7)
        .background(DesignTokens.Colors.agentBubbleFill, in: Capsule())
        .overlay {
            Capsule()
                .strokeBorder(DesignTokens.Colors.techCyan.opacity(0.24), lineWidth: 0.75)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("Spontra 状态：\(text)")
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1.15).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        }
    }
}

private struct AgentConversationSkeleton: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulsing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            HStack {
                Spacer(minLength: 90)
                RoundedRectangle(cornerRadius: 18, style: .continuous)
                    .fill(DesignTokens.Colors.elevated)
                    .frame(width: 180, height: 42)
            }

            VStack(alignment: .leading, spacing: 9) {
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(DesignTokens.Colors.elevated)
                    .frame(width: 220, height: 14)
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(DesignTokens.Colors.elevated.opacity(0.8))
                    .frame(maxWidth: .infinity, minHeight: 13, maxHeight: 13)
                RoundedRectangle(cornerRadius: 6, style: .continuous)
                    .fill(DesignTokens.Colors.elevated.opacity(0.65))
                    .frame(width: 170, height: 13)
            }
            .padding(16)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DesignTokens.Colors.agentBubbleFill, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
            .padding(.trailing, 42)

            HStack(spacing: 8) {
                ProgressView().controlSize(.mini).tint(DesignTokens.Colors.techCyan)
                Text("正在同步你的专属金融对话流…")
                    .font(DesignTokens.Typography.meta)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
            .padding(.top, 2)
        }
        .opacity(reduceMotion ? 0.78 : (pulsing ? 0.52 : 0.94))
        .padding(.top, 8)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("正在同步你的专属金融对话流")
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1.05).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        }
    }
}

// MARK: - Agent 消息气泡

private struct ChatAgentMessageBubble: View {
    let paragraphs: [UserAgentBubbleDTO]
    var highlighted = false
    var replyReference: UserChatReplyDTO?
    var replyActions: ChatReplyActions?
    var onCopy: ((String) -> Void)? = nil
    var onFollowUp: (() -> Void)? = nil

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var fullPlainText: String {
        paragraphs.map(\.text).joined(separator: "\n\n")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            // 流式段落和最终段落的 bubbleId 不同，同一气泡内按位置复用文本视图。
            ForEach(paragraphs.indices, id: \.self) { index in
                let paragraph = paragraphs[index]
                AgentMarkdownParagraph(text: paragraph.text, isMuted: paragraph.isMuted)
                    .equatable()
            }
        }
        .padding(.horizontal, 15)
        .padding(.vertical, 12)
        .background {
            let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)
            shape.fill(DesignTokens.Colors.agentBubbleFill)
                .overlay {
                    shape.fill(DesignTokens.Colors.techBlue.opacity(highlighted ? 0.18 : 0))
                        .animation(reduceMotion ? nil : .easeOut(duration: 0.2), value: highlighted)
                }
                .overlay {
                    shape.strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.5)
                }
        }
        .modifier(ChatBubbleReply(reference: replyReference, actions: replyActions) {
            if let onCopy {
                Button {
                    onCopy(fullPlainText)
                } label: {
                    Label("复制回复全文", systemImage: "doc.on.doc")
                }
            }
            if let onFollowUp {
                Button {
                    DesignTokens.selectionTick()
                    onFollowUp()
                } label: {
                    Label("继续追问", systemImage: "arrow.turn.up.left")
                }
            }
            ShareLink(item: fullPlainText) {
                Label("分享内容", systemImage: "square.and.arrow.up")
            }
        })
        .padding(.trailing, 38)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// MARK: - 待发送与失败的消息

private struct OutgoingMessageRow: View {
    @Environment(SpontraStore.self) private var store
    let message: AgentOutgoingMessage
    let retry: () -> Void

    var body: some View {
        VStack(alignment: .trailing, spacing: 2) {
            ChatUserMessageRow(item: message.item)
            HStack(spacing: 6) {
                Text(message.failure ?? "等待发送")
                    .font(DesignTokens.Typography.meta)
                    .foregroundStyle(message.failure == nil ? DesignTokens.Colors.textSecondary : DesignTokens.Colors.financialDown)
                    .lineLimit(2)
                if message.failure != nil && store.agentSendQueue.stoppingMessageId != message.id {
                    Button {
                        store.retryAgentMessage(message.id)
                        retry()
                    } label: {
                        Text(message.hasInvalidReply ? "去掉引用重发" : "重试")
                            .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                    }
                    .fixedSize()
                }
                Button {
                    store.discardAgentMessage(message.id)
                } label: {
                    Text(message.failure == nil ? "撤回" : "移除")
                        .frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
                }
                .fixedSize()
            }
            .font(DesignTokens.Typography.metaEmphasis)
            .buttonStyle(.plain)
            .foregroundStyle(DesignTokens.Colors.techBlue)
            .padding(.trailing, 4)
        }
    }
}

private struct ChatUserMessageRow: View {
    @Environment(SpontraStore.self) private var store
    let item: UserThreadItemDTO
    var replyActions: ChatReplyActions?

    var body: some View {
        VStack(alignment: .trailing, spacing: 5) {
            if !item.attachments.isEmpty {
                HStack(spacing: 6) {
                    ForEach(item.attachments) { att in
                        HStack(spacing: 4) {
                            AttachmentBadgeIcon(attachment: att, size: 11)
                            Text(att.label)
                                .font(DesignTokens.Typography.badge)
                                .foregroundStyle(DesignTokens.Colors.techCyan)
                        }
                        .padding(.horizontal, 9)
                        .padding(.vertical, 4)
                        .background(DesignTokens.Colors.techCyan.opacity(0.14), in: Capsule())
                    }
                }
            }

            ForEach(item.bubbles) { bubble in
                HStack {
                    // 借用气泡左侧留白，发送完成时不改变消息行高度。
                    Spacer(minLength: 56)
                        .overlay(alignment: .trailing) {
                            if item.status == "streaming", bubble.id == item.bubbles.last?.id {
                                Text("发送中")
                                    .font(DesignTokens.Typography.micro)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    .lineLimit(1)
                                    .minimumScaleFactor(0.6)
                                    .fixedSize(horizontal: false, vertical: true)
                                    .padding(.trailing, 8)
                            }
                        }
                        .layoutPriority(-1)
                    VStack(alignment: .leading, spacing: 8) {
                        if let reply = item.replyTo, bubble.id == item.bubbles.first?.id,
                           !reply.requiresPortfolioAccess || store.agentHasPortfolioAccess {
                            ChatReplyPreview(reply: reply, sent: true)
                                .equatable()
                                .padding(8)
                                .background(.black.opacity(0.13), in: RoundedRectangle(cornerRadius: 10))
                        }
                        Text(bubble.text)
                            .font(DesignTokens.Typography.reportBody)
                            .foregroundStyle(.white)
                            .textSelection(.enabled)
                    }
                    .padding(.horizontal, 15)
                    .padding(.vertical, 10)
                    .background(
                        DesignTokens.Colors.techBlue,
                        in: RoundedRectangle(cornerRadius: 20, style: .continuous)
                    )
                    .modifier(ChatBubbleReply(reference: item.replyReference, actions: replyActions, bubbleId: bubble.id) {
                        Button {
                            UIPasteboard.general.string = bubble.text
                            DesignTokens.notifySuccess()
                        } label: {
                            Label("复制消息", systemImage: "doc.on.doc")
                        }
                    })
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .trailing)
        .padding(.vertical, 2)
    }
}

private struct ChatRowAppearModifier: ViewModifier {
    let delay: Double
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var appeared: Bool

    init(shouldAnimate: Bool, delay: Double = 0) {
        self.delay = delay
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
                    withAnimation(DesignTokens.Motion.chatInsert.delay(delay)) {
                        appeared = true
                    }
                }
            }
    }
}

// 仅重新解析内容变化的段落，保留 Markdown 强调、次要文字和长按选取。
struct AgentMarkdownParagraph: View, Equatable {
    let text: String
    let isMuted: Bool

    var body: some View {
        Text(Self.attributed(text))
            .font(DesignTokens.Typography.reportBody)
            .lineSpacing(4.5)
            .foregroundStyle(isMuted ? DesignTokens.Colors.textSecondary : DesignTokens.Colors.textPrimary)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }

    private static func attributed(_ raw: String) -> AttributedString {
        (try? AttributedString(
            markdown: raw,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(raw)
    }
}
