import SwiftUI

/// 主页对话流、首条未读消息入口和底部悬浮输入条。
struct HomeStageView<Header: View>: View {
    let header: Header

    @Environment(SpontraStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var draft = HomeChatDraft()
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
        cancelJump()
        sendRevision += 1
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
        }
        .safeAreaInset(edge: .bottom, spacing: 0) {
            if store.account.isSignedIn {
                HomeMessageComposer(draft: draft, isComposerFocused: $isComposerFocused, submit: submitDraft)
                    .id(store.account.sessionGeneration)
            }
        }
        .sheet(isPresented: $bindableStore.isHomeBriefingSheetPresented, onDismiss: finishSheetDismissal) {
            HomeBriefingSheetView(unavailableBriefingId: unavailableBriefingId) { item in
                pendingSheetJump = item
            }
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
            draft = HomeChatDraft()
            isComposerFocused = false
            cancelJump()
            scrolling.cancel()
            scrolling = HomeChatScroll()
            lastSequence = nil
            pendingSheetJump = nil
            unavailableBriefingId = nil
        }
        .onDisappear {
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

                VStack(alignment: .leading, spacing: 12) {
                    HStack(spacing: 12) {
                        Image("SpontraAvatar")
                            .resizable()
                            .scaledToFill()
                            .frame(width: 40, height: 40)
                            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))

                        VStack(alignment: .leading, spacing: 3) {
                            Text("Spontra 专属金融 Agent")
                                .font(DesignTokens.Typography.cardTitle)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text("使用受邀账号登录以启用持久线程、离线简报与只读持仓风控")
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }

                    Button {
                        DesignTokens.lightImpact()
                        store.companyLookupSheet = .profile
                    } label: {
                        Text("登录受邀账号")
                            .font(DesignTokens.Typography.ctaLabel)
                            .foregroundStyle(.white)
                            .frame(maxWidth: .infinity)
                            .frame(minHeight: 44)
                            .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                    }
                    .buttonStyle(LiquidGlassPressStyle())
                }
                .padding(16)
                .cardSurface(lineWidth: 0.75)
                .padding(.top, 6)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, 16)
            .padding(.bottom, 40)
        }
        .homeTopBar { header }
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
        isComposerFocused = false
        scrolling.pause()
        visibleJumpRow = nil
        verifiedNewsID = nil
        jump = request
        if unrelatedWelcome(request) { showBriefingsIfUnavailable(request) }
    }

    private func cancelJump() {
        guard jump != nil else { return }
        jump = nil
        visibleJumpRow = nil
        scrolling.resumeIfNearEnd()
    }

    private func showBriefingsIfUnavailable(_ request: ConversationJump) {
        guard jump == request, store.account.isSignedIn else { return }
        cancelJump()
        unavailableBriefingId = request.briefingId
            ?? store.agentBriefings.first(where: { $0.conversationItemId == request.itemId })?.id
        store.isHomeBriefingSheetPresented = true
    }

    private func finishJump(_ request: ConversationJump) {
        guard jump == request else { return }
        guard !unrelatedWelcome(request) else { return showBriefingsIfUnavailable(request) }
        cancelJump()
        if let route = request.notification {
            if verifiedNewsID == route.id { store.markNewsNotificationVisible(route) }
            return
        }
        guard let briefing = store.unreadAgentBriefings.first(where: {
            $0.conversationItemId == request.itemId && (request.briefingId == nil || $0.id == request.briefingId)
        }) else { return }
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
                        StageLoadingRow("正在同步你的专属金融对话流…")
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
                                            visibleJumpRow = visible ? row.id : nil
                                        }
                                }
                            }
                    }

                    if let error = store.agentError, !store.agentOutbox.contains(where: { $0.failure != nil }) {
                        agentErrorBanner(error)
                    }

                    Color.clear
                        .frame(height: 24)
                        .id(HomeChatScroll.end)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .padding(.top, 8)
            }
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
                    unreadShortcut(isLoading: jump != nil && targetRow == nil)
                }
            }
            .scrollDismissesKeyboard(.interactively)
            .refreshable {
                await store.loadAgentState(incremental: true)
            }
            .onScrollPhaseChange { old, next, context in
                if next == .interacting { cancelJump() }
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
            .onChange(of: store.isHomeBriefingSheetPresented) { _, presented in
                if presented { cancelJump() }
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
                            return showBriefingsIfUnavailable(request)
                        }
                        verifiedNewsID = route.id
                        return
                    }
                    await store.inFlightAgentSyncTask?.value
                    guard !Task.isCancelled else { return }
                    await store.loadMissingConversationItem(request.itemId)
                    guard !Task.isCancelled else { return }
                    if store.agentTimeline.firstRowIDs[request.itemId] == nil {
                        showBriefingsIfUnavailable(request)
                    }
                    return
                }
                guard !unrelatedWelcome(request) else { return showBriefingsIfUnavailable(request) }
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
                // 滚动可能被布局变化打断，超时只展示简报，不确认已读。
                try? await Task.sleep(for: .milliseconds(600))
                guard !Task.isCancelled, visibleJumpRow != targetRow else { return }
                showBriefingsIfUnavailable(request)
            }
            .task(id: scenePhase == .active && !store.isMenuOpen ? visibleJumpRow : nil) {
                guard scenePhase == .active, !store.isMenuOpen, let jump, let targetRow, visibleJumpRow == targetRow,
                      store.briefingAnalysis == nil, !store.isHomeBriefingSheetPresented else { return }
                // 到达时立即收起本批提示。已读回执仍需正文持续可见，且只确认这一条。
                if let batch = jump.unreadBatch, !unrelatedWelcome(jump) {
                    store.dismissedUnreadBatch = batch
                }
                try? await Task.sleep(for: .milliseconds(500))
                guard !Task.isCancelled, visibleJumpRow == targetRow, !store.isMenuOpen,
                      store.briefingAnalysis == nil, !store.isHomeBriefingSheetPresented else { return }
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
            .frame(minWidth: 44, minHeight: 36)
            .contentShape(Rectangle())
        }
        .padding(12)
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
                ChatUserMessageRow(item: item)
                    .modifier(ChatRowAppearModifier(shouldAnimate: item.status == "streaming"))
            }
        case .outgoing(let outgoing):
            OutgoingMessageRow(message: outgoing, retry: resumeConversation)
        case .agentMessage(_, let paragraphs):
            ChatAgentMessageBubble(paragraphs: paragraphs, highlighted: highlighted)
        case .agentCard(_, let card, let isLive):
            HomeAgentCardView(card: card, onExpand: scrolling.pause) { followUp in
                if store.sendAgentMessage(text: followUp) { resumeConversation() }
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
                    .font(DesignTokens.Typography.pillLabel)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .contentTransition(.opacity)
                    .animation(.easeInOut(duration: 0.2), value: text)
            }
            .frame(height: 22, alignment: .leading)
            .modifier(ChatRowAppearModifier(shouldAnimate: true))
        }
    }

    private func dotsAgentBubble(_ bubble: UserAgentBubbleDTO) -> some View {
        ChatAgentMessageBubble(paragraphs: [bubble])
    }

    private func submitDraft() {
        if draft.submit({ store.sendAgentMessage(text: $0, attachments: $1) }) {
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
            draft.text = args[idx + 1]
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

// MARK: - Agent 消息气泡

private struct ChatAgentMessageBubble: View {
    let paragraphs: [UserAgentBubbleDTO]
    var highlighted = false

    @Environment(\.dynamicTypeSize) private var typeSize
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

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
        .padding(.vertical, 11)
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
        .padding(.trailing, typeSize.isAccessibilitySize ? 12 : 38)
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
                        Text("重试").frame(minWidth: 44, minHeight: 44).contentShape(Rectangle())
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

private struct ChatUserMessageRow: View, Equatable {
    let item: UserThreadItemDTO

    var body: some View {
        VStack(alignment: .trailing, spacing: 5) {
            if !item.attachments.isEmpty {
                HStack(spacing: 6) {
                    ForEach(item.attachments) { att in
                        Text(att.label)
                            .font(DesignTokens.Typography.badge)
                            .foregroundStyle(DesignTokens.Colors.techCyan)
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
                    Text(bubble.text)
                        .font(DesignTokens.Typography.reportBody)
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
