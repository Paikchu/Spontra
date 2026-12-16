import SwiftUI

/// 主页舞台：ChatGPT Dots 风格单用户唯一持久 Agent 对话流 + 顶部离线简报通知窗 + 底部悬浮输入条。
struct HomeStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    @State private var draftText: String = ""
    @State private var pendingAttachments: [UserChatAttachmentDTO] = []
    @State private var isBriefingCollapsed: Bool = false
    @State private var activeBriefingIndex: Int = 0
    @State private var isNearBottom: Bool = true
    @State private var dictation = SpeechDictationController()
    @FocusState private var isComposerFocused: Bool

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

            // 顶部柔和渐隐遮罩，避免滚动消息与悬浮顶栏、简报胶囊视觉重叠
            LinearGradient(
                stops: [
                    .init(color: DesignTokens.Colors.canvas, location: 0),
                    .init(color: DesignTokens.Colors.canvas.opacity(0.92), location: 0.52),
                    .init(color: DesignTokens.Colors.canvas.opacity(0), location: 1)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .frame(height: unreadBriefings.isEmpty ? 104 : (isBriefingCollapsed ? 148 : 112))
            .ignoresSafeArea(edges: .top)
            .allowsHitTesting(false)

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
        .sheet(item: $bindableStore.homeMarketReportSummary) { summary in
            ResearchReader(summary: summary)
                .environment(store)
                .presentationDragIndicator(.visible)
        }
        .task {
            if store.account.isSignedIn {
                await store.loadAgentState(incremental: !store.agentItems.isEmpty)
            }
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
                    ),
                    isFirstInGroup: true,
                    isLastInGroup: false
                )

                dotsAgentBubble(
                    UserAgentBubbleDTO(
                        bubbleId: "guest_2",
                        text: "你可以随时在这里发起**美股财报、估值、宏观行业与实时市场分析**，也可以在离线期间接收新财报与风控红线简报。",
                        emphasis: "normal"
                    ),
                    isFirstInGroup: false,
                    isLastInGroup: true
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
                .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
                }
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
                    let accent = briefingAccent(for: current)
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

    private func briefingAccent(for item: UserBriefingItemDTO) -> Color {
        if item.severity == "high" || item.category == "guardrail_breach" {
            return DesignTokens.Colors.financialDown
        }
        if item.category == "filing" || item.category == "valuation" {
            return DesignTokens.Colors.techCyan
        }
        return DesignTokens.Colors.techBlue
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

    // MARK: - Dots 对话流

    private var chatStreamStage: some View {
        let topBriefingOffset: CGFloat = unreadBriefings.isEmpty
            ? 0
            : (isBriefingCollapsed ? 46 : 158)

        return ScrollViewReader { proxy in
            ScrollView(showsIndicators: false) {
                LazyVStack(alignment: .leading, spacing: 10) {
                    if store.isLoadingAgentState && store.agentItems.isEmpty {
                        HStack(spacing: 10) {
                            ProgressView().tint(DesignTokens.Colors.techCyan)
                            Text("正在同步你的专属金融对话流…")
                                .font(.footnote)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        .padding(.top, 16)
                    }

                    if let error = store.agentError {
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

                    ForEach(Array(store.agentItems.enumerated()), id: \.element.id) { index, item in
                        let previous = index > 0 ? store.agentItems[index - 1] : nil
                        if shouldShowTimestamp(current: item, previous: previous) {
                            timestampDivider(item.createdAt)
                        }

                        threadItemView(item, isLastItem: index == store.agentItems.count - 1)
                            .id(item.itemId)
                    }

                    if store.isAgentStreaming {
                        liveStreamingSection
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
            .scrollDismissesKeyboard(.interactively)
            .refreshable {
                await store.loadAgentState(incremental: true)
            }
            .onScrollPhaseChange { _, next, _ in
                if next == .interacting, !isBriefingCollapsed, !unreadBriefings.isEmpty {
                    withAnimation(DesignTokens.Motion.transitionSpring) {
                        isBriefingCollapsed = true
                    }
                }
            }
            .onScrollGeometryChange(for: Bool.self) { geo in
                let distance = geo.contentSize.height - (geo.contentOffset.y + geo.containerSize.height)
                return distance <= 120
            } action: { _, nearBottom in
                isNearBottom = nearBottom
            }
            .onAppear {
                scrollToBottom(proxy: proxy, animated: false)
            }
            .onChange(of: store.agentItems.count) { _, _ in
                if isNearBottom || store.isAgentStreaming {
                    scrollToBottom(proxy: proxy, animated: !reduceMotion)
                }
            }
            .onChange(of: store.agentItems.last?.id) { _, _ in
                if isNearBottom || store.isAgentStreaming {
                    scrollToBottom(proxy: proxy, animated: !reduceMotion)
                }
            }
            .onChange(of: store.streamingBubbles.last?.text) { _, _ in
                if isNearBottom {
                    scrollToBottom(proxy: proxy, animated: false)
                }
            }
            .onChange(of: store.streamingCards.count) { _, _ in
                if isNearBottom {
                    scrollToBottom(proxy: proxy, animated: !reduceMotion)
                }
            }
            .onChange(of: store.scrollToThreadItemId) { _, targetId in
                guard let targetId else { return }
                withAnimation(DesignTokens.Motion.transitionSpring) {
                    proxy.scrollTo(targetId, anchor: .center)
                }
                store.scrollToThreadItemId = nil
            }
        }
    }

    private func scrollToBottom(proxy: ScrollViewProxy, animated: Bool) {
        if animated {
            withAnimation(.easeOut(duration: 0.24)) {
                proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
            }
        } else {
            proxy.scrollTo(Self.bottomAnchorId, anchor: .bottom)
        }
    }

    @ViewBuilder
    private func threadItemView(_ item: UserThreadItemDTO, isLastItem: Bool) -> some View {
        if item.isUser {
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

                if isLastItem || item.status == "streaming" {
                    Text(item.status == "streaming" ? "发送中" : "已读")
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                        .padding(.trailing, 4)
                }
            }
            .frame(maxWidth: .infinity, alignment: .trailing)
            .padding(.vertical, 2)
        } else {
            VStack(alignment: .leading, spacing: 12) {
                ForEach(Array(item.bubbles.enumerated()), id: \.element.id) { idx, bubble in
                    dotsAgentBubble(
                        bubble,
                        isFirstInGroup: idx == 0,
                        isLastInGroup: idx == item.bubbles.count - 1 && item.cards.isEmpty
                    )
                }

                ForEach(item.cards) { card in
                    HomeAgentCardView(card: card) { followUp in
                        store.sendAgentMessage(text: followUp)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.top, 2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.vertical, 4)
        }
    }

    private func dotsAgentBubble(
        _ bubble: UserAgentBubbleDTO,
        isFirstInGroup _: Bool,
        isLastInGroup _: Bool
    ) -> some View {
        markdownBubbleText(bubble.text)
            .font(.body)
            .lineSpacing(4.5)
            .foregroundStyle(
                bubble.isMuted
                    ? DesignTokens.Colors.textSecondary
                    : DesignTokens.Colors.textPrimary
            )
            .frame(maxWidth: .infinity, alignment: .leading)
            .fixedSize(horizontal: false, vertical: true)
            .textSelection(.enabled)
    }

    private func markdownBubbleText(_ raw: String) -> Text {
        if let attributed = try? AttributedString(
            markdown: raw,
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) {
            return Text(attributed)
        }
        return Text(raw)
    }

    private var liveStreamingSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            if let toolStatus = store.agentActiveToolStatus {
                HStack(spacing: 8) {
                    ProgressView()
                        .controlSize(.mini)
                        .tint(DesignTokens.Colors.techCyan)
                    Text(toolStatus)
                        .font(.caption.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .padding(.vertical, 2)
            }

            ForEach(Array(store.streamingBubbles.enumerated()), id: \.element.id) { idx, bubble in
                dotsAgentBubble(
                    bubble,
                    isFirstInGroup: idx == 0,
                    isLastInGroup: idx == store.streamingBubbles.count - 1
                )
            }

            ForEach(store.streamingCards) { card in
                HomeAgentCardView(card: card) { followUp in
                    store.sendAgentMessage(text: followUp)
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }

            if store.streamingBubbles.isEmpty && store.agentActiveToolStatus == nil {
                HStack(spacing: 8) {
                    ProgressView().controlSize(.mini).tint(DesignTokens.Colors.textSecondary)
                    Text("Spontra 正在思考…")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .padding(.vertical, 2)
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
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
        isComposerFocused = false
        store.sendAgentMessage(text: text, attachments: attachments)
    }

    // MARK: - 时间戳分隔

    private func shouldShowTimestamp(current: UserThreadItemDTO, previous: UserThreadItemDTO?) -> Bool {
        guard let previous else { return true }
        guard let curDate = Self.parseISO(current.createdAt),
              let prevDate = Self.parseISO(previous.createdAt) else { return false }
        return curDate.timeIntervalSince(prevDate) >= 15 * 60
    }

    private func timestampDivider(_ iso: String) -> some View {
        Text(Self.formatDotsTimestamp(iso))
            .font(.caption2.monospacedDigit())
            .foregroundStyle(DesignTokens.Colors.textTertiary)
            .frame(maxWidth: .infinity)
            .padding(.vertical, 6)
    }

    private static let isoWithFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let isoStandard = ISO8601DateFormatter()

    private static func parseISO(_ raw: String) -> Date? {
        isoWithFractional.date(from: raw) ?? isoStandard.date(from: raw)
    }

    private static let todayTimeFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "'今天' HH:mm"
        return f
    }()

    private static let yesterdayTimeFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "'昨天' HH:mm"
        return f
    }()

    private static let dateTimeFmt: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M月d日 HH:mm"
        return f
    }()

    private static func formatDotsTimestamp(_ raw: String) -> String {
        guard let date = parseISO(raw) else { return String(raw.prefix(16)) }
        let cal = Calendar.current
        if cal.isDateInToday(date) {
            return todayTimeFmt.string(from: date)
        } else if cal.isDateInYesterday(date) {
            return yesterdayTimeFmt.string(from: date)
        } else {
            return dateTimeFmt.string(from: date)
        }
    }
}
