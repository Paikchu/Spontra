import SwiftUI

@Observable @MainActor
final class HomeChatDraft {
    var text = ""
    var attachments: [UserChatAttachmentDTO] = []
    var replyTo: UserChatReplyDTO?
    var validationError: String?

    struct Suggestion {
        let text: String
        let attachments: [UserChatAttachmentDTO]
    }

    var pendingSuggestion: Suggestion?

    func suggest(_ prompt: String, attachments incoming: [UserChatAttachmentDTO]) {
        let suggestion = Suggestion(text: prompt, attachments: incoming)
        if hasPayload || replyTo != nil {
            guard text != prompt || attachments != incoming || replyTo != nil else { return }
            pendingSuggestion = suggestion
        } else {
            replace(with: suggestion)
        }
    }

    func replace(with suggestion: Suggestion) {
        pendingSuggestion = nil
        validationError = AgentOutgoingMessage.validationError(text: suggestion.text, attachments: suggestion.attachments)
        guard validationError == nil else { return }
        text = suggestion.text
        attachments = suggestion.attachments
        replyTo = nil
    }

    var hasText: Bool { text.contains { !$0.isWhitespace } }

    var hasPayload: Bool {
        !attachments.isEmpty || hasText
    }

    var utf16Count: Int {
        text.trimmingCharacters(in: .whitespacesAndNewlines).utf16.count
    }

    var showsCharacterCounter: Bool {
        utf16Count >= 4_500
    }

    var isOverCharacterLimit: Bool {
        utf16Count > AgentOutgoingMessage.maxTextUTF16
    }

    func append(_ attachment: UserChatAttachmentDTO) {
        guard !attachments.contains(where: { $0.id == attachment.id }) else { return }
        guard attachments.count < AgentOutgoingMessage.maxAttachments else {
            validationError = "每条消息最多附加 \(AgentOutgoingMessage.maxAttachments) 项内容。"
            return
        }
        attachments.append(attachment)
        DesignTokens.selectionTick()
    }

    // 键盘、发送按钮和测试脚本共用一个提交点。只有本地队列接收后才清空。
    @discardableResult
    func submit(_ accept: (String, [UserChatAttachmentDTO], UserChatReplyDTO?) -> Bool) -> Bool {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty || !attachments.isEmpty else { return false }
        validationError = AgentOutgoingMessage.validationError(text: trimmed, attachments: attachments)
        guard validationError == nil, accept(trimmed, attachments, replyTo) else { return false }
        text = ""
        attachments = []
        replyTo = nil
        return true
    }
}

struct HomeMessageComposer: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Bindable var draft: HomeChatDraft
    @FocusState.Binding var isComposerFocused: Bool
    let showOriginal: (UserChatReplyDTO) -> Void
    let submit: () -> Void
    @State private var fieldHeight: CGFloat?
    @State private var showAttachments = false
    @State private var choosingTicker = false
    @State private var availableHeight: CGFloat = 260
    @ScaledMetric(relativeTo: .body) private var optionHeight: CGFloat = 46
    private static let controlSize: CGFloat = 44
    private static let resizeAnimation = Animation.smooth(duration: 0.20)

    var body: some View {
        let hasQuote = draft.replyTo != nil
        VStack(spacing: 8) {
            if showAttachments {
                attachmentPicker
            }
            if store.agentSendQueue.aborting != nil {
                Label("正在停止生成…", systemImage: "stop.circle")
                    .font(.footnote)
            } else if let id = store.unconfirmedStops.sorted().first {
                HStack {
                    Text("停止未确认，仍可能收到回复。")
                    Spacer()
                    SpontraRetryAction("重试停止", style: .inline(tint: DesignTokens.Colors.techBlue, font: DesignTokens.Typography.bodyCompactEmphasis)) {
                        Task { await store.retryStop(id) }
                    }
                }
                .font(.footnote)
                .padding(.horizontal, 16)
            }
            if !draft.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(draft.attachments) { att in
                            HStack(spacing: 6) {
                                AttachmentBadgeIcon(attachment: att, size: 13)
                                Text(att.displayLabel)
                                    .font(DesignTokens.Typography.pillLabelSelected)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .lineLimit(1)
                                Button {
                                    DesignTokens.selectionTick()
                                    draft.attachments.removeAll { $0.id == att.id }
                                } label: {
                                    Image(systemName: "xmark.circle.fill")
                                        .font(DesignTokens.Typography.meta)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                        .frame(minWidth: 44, minHeight: 44)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("移除 \(att.displayLabel)")
                            }
                            .padding(.leading, 10)
                            .padding(.trailing, 4)
                            .frame(minHeight: 36)
                            .liquidGlass(Capsule(), tint: DesignTokens.Colors.techBlue.opacity(0.16))
                        }
                    }
                    .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                }
            }

            if draft.showsCharacterCounter {
                HStack {
                    Spacer()
                    SpontraCapsuleBadge(
                        "\(draft.utf16Count) / \(AgentOutgoingMessage.maxTextUTF16)",
                        style: .elevated(
                            foreground: draft.isOverCharacterLimit
                                ? DesignTokens.Colors.financialDown
                                : DesignTokens.Colors.textTertiary
                        ),
                        size: .prominent,
                        font: DesignTokens.Typography.badgeNumeric
                    )
                }
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            }

            VStack(spacing: 7) {
                if let reply = draft.replyTo {
                    ChatDraftReplyBar(reply: reply) {
                        showOriginal(reply)
                    } cancel: {
                        DesignTokens.selectionTick()
                        draft.replyTo = nil
                    }
                    .padding(.horizontal, 6)
                    .id(reply.itemId)
                    .transition(reduceMotion ? .opacity : .opacity.combined(with: .offset(y: 6)))
                }

                composerRow
                    .liquidGlass(RoundedRectangle(cornerRadius: Self.controlSize / 2, style: .continuous)) // swiftlint:disable:this hardcoded_corner_radius
            }
            .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: draft.replyTo?.itemId)
            .onGeometryChange(for: CGFloat.self) { proxy in
                proxy.frame(in: .global).minY
            } action: { top in
                availableHeight = max(80, top - 144 - (draft.attachments.isEmpty ? 0 : 56))
            }
            .padding(.horizontal, 14)
            .padding(.bottom, 8)
            .padding(.top, 4)
        }
        .onChange(of: store.isMenuOpen) { _, _ in showAttachments = false }
        .onChange(of: store.activeDestination) { _, _ in showAttachments = false }
        .onChange(of: store.agentHasPortfolioAccess) { _, _ in showAttachments = false }
        .onChange(of: draft.text) { _, _ in showAttachments = false }
        .onChange(of: isComposerFocused) { _, _ in showAttachments = false }
        .animation(reduceMotion ? nil : Self.resizeAnimation, value: draft.attachments.count)
        .alert("替换当前草稿？", isPresented: Binding(
            get: { draft.pendingSuggestion != nil },
            set: { if !$0 { draft.pendingSuggestion = nil } }
        ), presenting: draft.pendingSuggestion) { suggestion in
            Button("保留草稿", role: .cancel) { draft.pendingSuggestion = nil }
            Button("替换草稿", role: .destructive) {
                draft.replace(with: suggestion)
                store.shouldFocusHomeComposer = true
            }
        } message: { suggestion in
            Text("原有文字、引用和附件将被替换。新问题不会自动发送。\n\n\(suggestion.text)")
        }
        .alert("暂时无法发送", isPresented: Binding(
            get: { draft.validationError != nil },
            set: { if !$0 { draft.validationError = nil } }
        )) {
            Button("知道了", role: .cancel) {}
        } message: {
            Text(draft.validationError ?? "")
        }
        .background(
            LinearGradient(
                stops: [
                    .init(color: DesignTokens.Colors.canvas.opacity(0), location: 0),
                    .init(color: DesignTokens.Colors.canvas.opacity(hasQuote ? 1 : 0.85), location: hasQuote ? 0.16 : 0.45),
                    .init(color: DesignTokens.Colors.canvas, location: 1)
                ],
                startPoint: .top,
                endPoint: .bottom
            )
            .padding(.top, hasQuote ? -16 : 0)
            .ignoresSafeArea(edges: .bottom)
            .allowsHitTesting(false)
        )
    }

    private func add(_ item: UserChatAttachmentDTO) {
        showAttachments = false
        draft.append(item)
    }

    private func option(_ title: String, _ icon: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Label(title, systemImage: icon)
                .frame(maxWidth: .infinity, minHeight: optionHeight, alignment: .leading)
                .padding(.horizontal, 16)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var attachmentPicker: some View {
        let items = store.sidebarCompanies
        let count = choosingTicker ? items.count + 1 : (store.agentHasPortfolioAccess ? 4 : 1) + (items.isEmpty ? 0 : 1)
        return ScrollView {
            LazyVStack(alignment: .leading, spacing: 0) {
                if choosingTicker {
                    option("返回附件菜单", "chevron.left") { choosingTicker = false }
                    ForEach(items) { item in
                        let ticker = item.company.ticker
                        option("\(ticker) · \(item.company.displayName)", "chart.line.uptrend.xyaxis") {
                            add(.init(kind: "ticker", ticker: ticker, label: ticker))
                        }
                    }
                } else {
                    if !items.isEmpty {
                        option("附加持仓 / 自选个股", "list.bullet") { choosingTicker = true }
                    }
                    if store.agentHasPortfolioAccess {
                        option("附加当前持仓快照", "briefcase.fill") {
                            add(.init(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照"))
                        }
                        option("发起调仓压测推演", "slider.horizontal.3") {
                            add(.init(kind: "rebalance_request", ticker: nil, label: "调仓压测推演"))
                        }
                        option("审查 / 设定风控红线", "shield.lefthalf.filled") {
                            add(.init(kind: "guardrail_review", ticker: nil, label: "审查风控红线"))
                        }
                    }
                    option("附加宏观监控上下文", "waveform.path.ecg") {
                        add(.init(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态"))
                    }
                }
            }
        }
        .id(choosingTicker)
        .accessibilityIdentifier("attachment.options")
        .scrollBounceBehavior(.basedOnSize)
        .frame(height: min(availableHeight, optionHeight * CGFloat(min(count, 6))))
        .padding(.vertical, 4)
        .background(.regularMaterial, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.popoverRadius, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Layout.popoverRadius, style: .continuous))
        .padding(.horizontal, 14)
        .accessibilityAction(.escape) { showAttachments = false }
    }

    private var composerRow: some View {
        HStack(alignment: .bottom, spacing: 8) {
            Button {
                choosingTicker = false
                showAttachments.toggle()
            } label: {
                Image(systemName: showAttachments ? "xmark" : "plus")
                    .scaledFont(size: 19, relativeTo: .title3, weight: .medium)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(width: Self.controlSize, height: Self.controlSize)
                    .contentShape(Circle())
            }
            .accessibilityLabel(showAttachments ? "关闭附件菜单" : "附加金融上下文")

            TextField(
                "给 Spontra 发消息",
                text: $draft.text,
                axis: .vertical
            )
            .font(DesignTokens.Typography.reportBody)
            .foregroundStyle(DesignTokens.Colors.textPrimary)
            .lineLimit(1...5)
            .focused($isComposerFocused)
            .submitLabel(.send)
            .onSubmit {
                submit()
            }
            .fixedSize(horizontal: false, vertical: true)
            .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { height in
                guard height > 0, fieldHeight != height else { return }
                withAnimation(fieldHeight == nil || reduceMotion ? nil : Self.resizeAnimation) {
                    fieldHeight = height
                }
            }
            .frame(height: fieldHeight, alignment: .bottom)
            .clipped()
            // 字形的视觉中心略高于行框中心。
            .padding(.top, 8)
            .padding(.bottom, 6)
            .frame(minHeight: Self.controlSize)
            .contentShape(Rectangle())
            .onTapGesture { isComposerFocused = true }

            composerActions
        }
        .padding(.horizontal, 6)
        .frame(maxWidth: .infinity)
    }

    @ViewBuilder
    private var composerActions: some View {
        if store.isAgentStreaming {
            Button {
                store.cancelAgentStream()
                DesignTokens.lightImpact()
            } label: {
                Image(systemName: "stop.fill")
                    .font(DesignTokens.Typography.bodyCompactEmphasis)
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(DesignTokens.Colors.financialDown, in: Circle())
                    .frame(width: Self.controlSize, height: Self.controlSize)
                    .contentShape(Circle())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("停止生成")
        }
        if draft.hasText && !draft.isOverCharacterLimit {
            Button(action: submit) {
                Image(systemName: "arrow.up")
                    .font(DesignTokens.Typography.rowTitleStrong)
                    .foregroundStyle(.white)
                    .frame(width: 34, height: 34)
                    .background(DesignTokens.Colors.techBlue, in: Circle())
                    .frame(width: Self.controlSize, height: Self.controlSize)
                    .contentShape(Circle())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("发送消息")
            .accessibilityHint("发送给 Spontra")
        }
    }
}
