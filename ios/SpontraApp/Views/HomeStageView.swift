import SwiftUI

/// 主页舞台：ChatGPT Dots 风格单用户唯一持久 Agent 对话流 + 顶部离线简报通知窗 + 底部悬浮输入条。
struct HomeStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var draftText: String = ""
    @State private var pendingAttachments: [UserChatAttachmentDTO] = []
    @State private var isBriefingCollapsed: Bool = false
    @State private var activeBriefingIndex: Int = 0
    @State private var isNearBottom: Bool = true
    @State private var dictation = SpeechDictationController()
    @FocusState private var isComposerFocused: Bool
    // 注意：不要用 scrollTo(edge: .bottom)。边缘型 ScrollPosition 会在内容增高时被系统「钉」在底部、
    // 单帧硬跳，动画无效；统一用基于偏移量的 scrollTo(y:)，由贴底跟随逻辑以动画驱动。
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

    /// 内容增长后合并同一布局周期内的多次高度变化再平滑跟随：
    /// LazyVStack 插入新行时会先按估算高度布局、同帧再修正为实测高度，延迟 ~20ms 可完全吸收估算尖峰。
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

    /// `ScrollPosition.scrollTo(y:)` 使用扣除顶部 inset 后的 0-based 坐标系（0 = 内容顶边贴齐顶部安全区），
    /// 而 `containerSize.height` 已扣除上下安全区/输入框/键盘高度，因此精确贴底目标为 `contentSize.height - containerSize.height`。
    private static func bottomScrollTargetY(_ geo: ScrollGeometry) -> CGFloat {
        max(0, geo.contentSize.height - geo.containerSize.height)
    }

    /// `ScrollGeometry.contentOffset.y` 以全屏顶边为原点（顶边对齐时为 `-contentInsets.top`），
    /// 因此真实底部对应的 `contentOffset.y` 为 `bottomScrollTargetY(geo) - contentInsets.top`。
    private static func distanceFromBottom(_ geo: ScrollGeometry) -> CGFloat {
        (bottomScrollTargetY(geo) - geo.contentInsets.top) - geo.contentOffset.y
    }

    private static let bottomAnchorId = "home-chat-bottom-anchor"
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

            // 顶部离线简报通知窗（有未读简报时悬浮展示；滚动或打字时自动收拢为单行胶囊）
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

    // MARK: - 未登录欢迎态（Dots 风格引导气泡 + 一键登录卡）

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
                        text: "你可以随时在这里发起**美股财报、估值、宏观行业与实时市场分析**，也可以在离线期间接收新财报与风控红线简报。",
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

    // MARK: - 顶部离线简报通知窗（仅离线防遗漏简报，支持展开/自动收拢）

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
        case .filing, .marketReport: "打开完整报告"
        case .valuation: "查看估值模型"
        case .companyStream: "查看个股动态"
        case .macroStage: "查看宏观信号"
        case .portfolio: "前往持仓页"
        case .threadItem: "定位到对话"
        }
    }

    // MARK: - Dots 对话流（扁平化行模型 + 贴底跟随滚动）
    //
    // 1. 每个气泡 / 卡片 / 时间戳都是 LazyVStack 中一个稳定 ID 的行，流式气泡与落库气泡共用同一 ID
    //    （按 clientMessageId + 序号），完成瞬间只是文本替换，不再出现整段闪烁、重排。
    // 2. 滚动采用「贴底跟随」：ScrollPosition + onScrollGeometryChange，内容增长、键盘弹出 /
    //    输入框增高导致视口变化时保持底部对齐；用户上滑回看历史时暂停跟随，不再每个 delta 强制 scrollTo。
    // 3. 流式文本由 StreamingMarkdownBubble 以帧节奏平滑展开，抹平服务端 4~10Hz 的分块跳变。

    fileprivate enum ChatRow: Identifiable {
        case timestamp(id: String, label: String)
        case user(id: String, item: UserThreadItemDTO, showsStatus: Bool)
        case agentBubble(id: String, bubble: UserAgentBubbleDTO, isLive: Bool)
        case agentCard(id: String, card: UserAgentCardDTO, isLive: Bool)
        case report(PublicReportSummaryDTO)
        case liveStatus(String)

        var id: String {
            switch self {
            case .timestamp(let id, _), .user(let id, _, _), .agentBubble(let id, _, _), .agentCard(let id, _, _):
                id
            case .report(let summary):
                "report_\(summary.id)"
            case .liveStatus:
                "live_status"
            }
        }
    }

    private enum TimelineEntry {
        case thread(UserThreadItemDTO, Date?)
        case report(PublicReportSummaryDTO, Date?)

        var date: Date? {
            switch self {
            case .thread(_, let date), .report(_, let date): date
            }
        }
    }

    private static func turnKey(_ item: UserThreadItemDTO) -> String {
        if let clientId = item.clientMessageId, !clientId.isEmpty { return clientId }
        return item.itemId
    }

    /// 把落库对话条目与推送研报按时间合并（研报插入到首个晚于其发布时间的对话之前）。
    private func timelineEntries() -> [TimelineEntry] {
        let threadEntries = store.agentItems.map { TimelineEntry.thread($0, FinanceFormat.parseISO($0.createdAt)) }
        let reports = store.pushedResearchReports
            .map { ($0, Self.parseReportDate($0)) }
            .sorted { ($0.1 ?? .distantPast) < ($1.1 ?? .distantPast) }
        guard !reports.isEmpty else { return threadEntries }

        var result: [TimelineEntry] = []
        result.reserveCapacity(threadEntries.count + reports.count)
        var reportIndex = 0
        for entry in threadEntries {
            while reportIndex < reports.count,
                  let entryDate = entry.date,
                  (reports[reportIndex].1 ?? .distantPast) <= entryDate {
                result.append(.report(reports[reportIndex].0, reports[reportIndex].1))
                reportIndex += 1
            }
            result.append(entry)
        }
        while reportIndex < reports.count {
            result.append(.report(reports[reportIndex].0, reports[reportIndex].1))
            reportIndex += 1
        }
        return result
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
        // 「已读 / 发送中」固定挂在最后一条用户消息下：若按「最后一条条目」判定，回复落库瞬间标签消失，
        // 上方内容缩短 ~16pt，整屏会在完成时向下顿一下。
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
            case .report(let summary, _):
                if showsTimestamp, let date {
                    rows.append(.timestamp(id: uniqueId("ts_report_\(summary.id)", fallback: "ts_report_\(summary.id)_dup"), label: FinanceFormat.relativeTimestamp(date)))
                }
                let row = ChatRow.report(summary)
                if !usedIds.contains(row.id) {
                    usedIds.insert(row.id)
                    rows.append(row)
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
                        .id(Self.bottomAnchorId)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .padding(.top, Self.dotsHeaderClearance + topBriefingOffset + 8)
                .padding(.bottom, 16)
            }
            // 仅用于首屏停在最新消息。不能用无 role 的 defaultScrollAnchor(.bottom)：它同时作用于 sizeChanges，
            // 每多一行字就在单帧内硬跳 ~25pt。之后由「贴底跟随」状态机以动画接管。
            .defaultScrollAnchor(.bottom, for: .initialOffset)
            .scrollPosition($chatScrollPosition)
            .scrollDismissesKeyboard(.interactively)
            .refreshable {
                async let agent: Void = store.loadAgentState(incremental: true)
                async let research: Void = store.refreshResearchReports()
                _ = await (agent, research)
            }
            .onScrollPhaseChange { old, next, context in
                chatScrollPhase = next
                if next == .interacting {
                    followBottomTask?.cancel()
                }
                // 手势结束（拖动 → 惯性 / 静止）时按最终位置判定是否继续贴底跟随。
                // 不能只依赖下方几何回调：首帧拖动的位移可能早于 phase 变为 .interacting 到达。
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
            // 用户手势离开底部 → 暂停跟随（便于回看历史）；重新滑到底部 → 恢复跟随。
            // 内容增长导致的「离底」不算用户意图，只在拖动 / 惯性阶段才取消跟随。
            .onScrollGeometryChange(for: Bool.self) { geo in
                Self.distanceFromBottom(geo) < 56
            } action: { _, isNearBottom in
                if isNearBottom {
                    isFollowingBottom = true
                } else if chatScrollPhase == .interacting || chatScrollPhase == .decelerating {
                    isFollowingBottom = false
                }
            }
            // 内容增长（流式文字换行、新气泡 / 卡片）或可视区域变化（键盘升降、输入框增高）时保持贴底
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
                    // 首次加载 / 整段同步等大幅增长：直接对齐，避免长距离滚动动画
                    followBottomTask?.cancel()
                    scrollChatToBottom(nil)
                } else if viewportShrank {
                    // 键盘弹出：用贴近系统键盘的弹簧曲线，与键盘同步上移
                    followBottomTask?.cancel()
                    scrollChatToBottom(.interpolatingSpring(mass: 3, stiffness: 1000, damping: 500))
                } else {
                    // 流式文字换行 / 新气泡 / 新卡片：短促平滑滚动；连续触发时系统无缝重定向到新底部
                    scheduleFollowBottom(.smooth(duration: 0.28))
                }
            }
            .onChange(of: isComposerFocused) { _, focused in
                // 唤起键盘即表示要继续对话：回到最新消息并恢复跟随
                guard focused else { return }
                isFollowingBottom = true
                scrollChatToBottom(reduceMotion ? nil : DesignTokens.Motion.chatInsert)
            }
            .onChange(of: store.streamingClientMessageId) { _, newId in
                // 用户发出新消息时，即使正在回看历史也平滑回到底部并恢复跟随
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
        case .agentBubble(_, let bubble, let isLive):
            StreamingMarkdownBubble(text: bubble.text, isMuted: bubble.isMuted, revealsProgressively: isLive)
        case .agentCard(_, let card, let isLive):
            HomeAgentCardView(card: card) { followUp in
                store.sendAgentMessage(text: followUp)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.top, 2)
            .modifier(ChatRowAppearModifier(shouldAnimate: isLive))
        case .report(let summary):
            pushedReportRow(summary)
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

    /// 宏观 / 行业研报以「Spontra 推送」的形式进入对话流，复用现成的研报直达卡片。
    private func pushedReportRow(_ summary: PublicReportSummaryDTO) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Image(systemName: summary.researchKind == .macro ? "globe.asia.australia.fill" : "square.grid.2x2.fill")
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.techCyan)
                Text("Spontra 为你推送了最新\(summary.researchKind.reportTitle)")
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }

            HomeAgentCardView(
                card: .reportLink(ReportLinkCardDTO(
                    cardId: "push_\(summary.id)",
                    badge: "\(summary.researchKind.reportTitle) · \(summary.scopeLine)",
                    title: summary.title,
                    summary: summary.summary,
                    ticker: nil,
                    publishedAt: summary.asOf ?? summary.publishedAt,
                    target: .marketReport(researchKind: summary.type, reportId: summary.reportId)
                ))
            ) { followUp in
                store.sendAgentMessage(text: followUp)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(.vertical, 4)
    }

    private func dotsAgentBubble(_ bubble: UserAgentBubbleDTO) -> some View {
        StreamingMarkdownBubble(text: bubble.text, isMuted: bubble.isMuted, revealsProgressively: false)
    }

    // MARK: - 底部悬浮输入胶囊（Dots Composer Bar）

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
                // 左侧「+」快捷上下文菜单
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
    /// 模拟器真机调试脚本：`-agentFocusComposer` 唤起键盘，`-agentAutoSend <文本>` 自动输入并发送。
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

    // MARK: - 时间戳分隔

    private func timestampDivider(_ label: String) -> some View {
        Text(label)
            .font(.caption2.monospacedDigit())
            .foregroundStyle(DesignTokens.Colors.textTertiary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
    }

    private static func parseReportDate(_ report: PublicReportSummaryDTO) -> Date? {
        for raw in [report.publishedAt, report.asOf].compactMap({ $0 }) where !raw.isEmpty {
            if let date = FinanceFormat.parseISO(raw) ?? FinanceFormat.parseDay(raw) {
                return date
            }
        }
        return nil
    }
}

// MARK: - 用户消息行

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

// MARK: - 单行独立入场动效（不作用在 LazyVStack 容器上，避免影响相邻流式气泡重绘）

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

// MARK: - 流式 Markdown 气泡（VSync 同步帧节奏 + 尾部柔光渐显，抹平服务端分块跳变）

/// 纯时钟积分器（非 @Observable），在 TimelineView(.animation) 回调中按真实帧间隔推进字符进度，
/// 避免在视图求值期间写 @State，同时自动锁定屏幕 60/120Hz VSync。
@MainActor
private final class StreamingRevealPacer {
    static let fadeTrail: Double = 4.0

    private(set) var progress: Double
    private var lastDate: Date?

    init(initiallyComplete: Bool) {
        self.progress = initiallyComplete ? .greatestFiniteMagnitude : 1.0
    }

    func isComplete(target: Int) -> Bool {
        progress >= Double(target) + Self.fadeTrail
    }

    func advance(to date: Date, target: Int) -> Double {
        let cap = Double(target) + Self.fadeTrail
        guard progress < cap else {
            lastDate = nil
            return cap
        }
        guard let prev = lastDate else {
            lastDate = date
            return progress
        }
        let dt = min(max(date.timeIntervalSince(prev), 0), 0.05)
        lastDate = date

        let remaining = Double(target) - progress
        // 速度随积压量自适应：保留约 0.42s 缓冲吸收服务端 4~10Hz 分块间隔，
        // 最低 20 字/秒，大量积压时平滑提速追平；字符全部到达后快速完成尾部渐显。
        let charsPerSecond: Double = remaining > 0
            ? min(max(remaining / 0.42, 20), 900)
            : 28
        progress = min(cap, progress + charsPerSecond * dt)
        return progress
    }

    func snapToEnd(target: Int) {
        progress = Double(target) + Self.fadeTrail
        lastDate = nil
    }
}

private struct StreamingMarkdownBubble: View {
    let text: String
    let isMuted: Bool

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    /// 仅在 text 变化时重解析 Markdown，避免 60/120fps 每帧重复解析
    @State private var cachedAttributed: AttributedString
    @State private var pacer: StreamingRevealPacer
    @State private var isAnimatingReveal: Bool

    init(text: String, isMuted: Bool, revealsProgressively: Bool) {
        self.text = text
        self.isMuted = isMuted
        _cachedAttributed = State(initialValue: Self.attributed(text))
        _pacer = State(initialValue: StreamingRevealPacer(initiallyComplete: !revealsProgressively))
        _isAnimatingReveal = State(initialValue: revealsProgressively)
    }

    private var baseTextColor: Color {
        isMuted ? DesignTokens.Colors.textSecondary : DesignTokens.Colors.textPrimary
    }

    var body: some View {
        let total = cachedAttributed.characters.count

        TimelineView(.animation(paused: !isAnimatingReveal || reduceMotion)) { context in
            let displayed = renderedAttributed(at: context.date, total: total)
            Text(displayed)
                .font(.body)
                .lineSpacing(4.5)
                .foregroundStyle(baseTextColor)
                .frame(maxWidth: .infinity, minHeight: 22, alignment: .topLeading)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
        }
        .onChange(of: text) { _, newValue in
            let parsed = Self.attributed(newValue)
            cachedAttributed = parsed
            if reduceMotion {
                pacer.snapToEnd(target: parsed.characters.count)
                isAnimatingReveal = false
            } else if !pacer.isComplete(target: parsed.characters.count) {
                isAnimatingReveal = true
            }
        }
        .onChange(of: reduceMotion) { _, reduced in
            if reduced {
                pacer.snapToEnd(target: cachedAttributed.characters.count)
                isAnimatingReveal = false
            }
        }
    }

    private func renderedAttributed(at date: Date, total: Int) -> AttributedString {
        guard isAnimatingReveal, !reduceMotion, total > 0 else {
            return cachedAttributed
        }
        let progress = pacer.advance(to: date, target: total)
        if pacer.isComplete(target: total) {
            Task { @MainActor in
                if pacer.isComplete(target: cachedAttributed.characters.count) {
                    isAnimatingReveal = false
                }
            }
            return cachedAttributed
        }

        let visibleCount = min(total, max(1, Int(ceil(progress))))
        let endIdx = cachedAttributed.index(cachedAttributed.startIndex, offsetByCharacters: visibleCount)
        var slice = AttributedString(cachedAttributed[cachedAttributed.startIndex..<endIdx])

        // 仅对最前沿 4 个字符施加平滑透明度梯度，不改变字体度量与换行，彻底消除逐字硬跳感
        let trail = Int(StreamingRevealPacer.fadeTrail)
        let fadeStart = max(0, visibleCount - trail)
        for charOffset in fadeStart..<visibleCount {
            let alpha = min(max((progress - Double(charOffset)) / StreamingRevealPacer.fadeTrail, 0.12), 1.0)
            guard alpha < 0.99 else { continue }
            let lo = slice.index(slice.startIndex, offsetByCharacters: charOffset)
            let hi = slice.index(afterCharacter: lo)
            slice[lo..<hi].foregroundColor = baseTextColor.opacity(alpha)
        }
        return slice
    }

    private static func attributed(_ raw: String) -> AttributedString {
        (try? AttributedString(
            markdown: raw,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )) ?? AttributedString(raw)
    }
}
