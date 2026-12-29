import SwiftUI

@Observable @MainActor
final class HomeChatDraft {
    var text = ""
    var attachments: [UserChatAttachmentDTO] = []
    var replyTo: UserChatReplyDTO?
    var validationError: String?

    var hasPayload: Bool {
        !attachments.isEmpty || text.contains { !$0.isWhitespace }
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
    @State private var supplementing = false
    @State private var fieldHeight: CGFloat?
    private static let controlSize: CGFloat = 44
    private static let resizeAnimation = Animation.smooth(duration: 0.20)

    var body: some View {
        let hasQuote = draft.replyTo != nil
        VStack(spacing: 8) {
            if !draft.attachments.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 8) {
                        ForEach(draft.attachments) { att in
                            HStack(spacing: 6) {
                                AttachmentBadgeIcon(attachment: att, size: 13)
                                Text(att.label)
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
                                        .frame(minWidth: 32, minHeight: 36)
                                        .contentShape(Rectangle())
                                }
                                .buttonStyle(.plain)
                                .accessibilityLabel("移除 \(att.label)")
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
                    Text("\(draft.utf16Count) / \(AgentOutgoingMessage.maxTextUTF16)")
                        .font(DesignTokens.Typography.badgeNumeric)
                        .foregroundStyle(draft.isOverCharacterLimit ? DesignTokens.Colors.financialDown : DesignTokens.Colors.textTertiary)
                        .padding(.horizontal, 10)
                        .padding(.vertical, 3)
                        .background(DesignTokens.Colors.elevated, in: Capsule())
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
                    .liquidGlass(RoundedRectangle(cornerRadius: Self.controlSize / 2, style: .continuous))
            }
            .animation(reduceMotion ? nil : .smooth(duration: 0.22), value: draft.replyTo?.itemId)
            .padding(.horizontal, 14)
            .padding(.bottom, 8)
            .padding(.top, 4)
        }
        .animation(reduceMotion ? nil : Self.resizeAnimation, value: draft.attachments.count)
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

    private var composerRow: some View {
        HStack(alignment: .bottom, spacing: 8) {
            // 左侧「+」快捷上下文菜单
            Menu {
                Button {
                    draft.append(
                        UserChatAttachmentDTO(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")
                    )
                } label: {
                    Label("附加宏观监控上下文", systemImage: "waveform.path.ecg")
                }

                if store.agentHasPortfolioAccess {
                    Button {
                        draft.append(
                            UserChatAttachmentDTO(kind: "portfolio_snapshot", ticker: nil, label: "当前持仓快照")
                        )
                    } label: {
                        Label("附加当前持仓快照", systemImage: "briefcase.fill")
                    }

                    Button {
                        draft.append(
                            UserChatAttachmentDTO(kind: "rebalance_request", ticker: nil, label: "调仓压测推演")
                        )
                    } label: {
                        Label("发起调仓压测推演", systemImage: "slider.horizontal.3")
                    }

                    Button {
                        draft.append(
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
                                draft.append(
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
                    .frame(width: Self.controlSize, height: Self.controlSize)
                    .contentShape(Circle())
            }
            .accessibilityLabel("附加金融上下文")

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
                if !supplementing { submit() }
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
        let hasPayload = draft.hasPayload
        if hasPayload, draft.attachments.isEmpty, draft.replyTo == nil, let target = store.currentAnalysisReply {
            Button {
                let text = draft.text.trimmingCharacters(in: .whitespacesAndNewlines)
                guard text.utf16.count <= 2000 else {
                    draft.validationError = "每条补充要求最多 2000 字。"
                    return
                }
                supplementing = true
                Task { @MainActor in
                    defer { supplementing = false }
                    await store.supplementAnalysis(text, replyingTo: target)
                }
            } label: {
                Text(supplementing ? "发送中" : "补充")
                    .font(DesignTokens.Typography.pillLabelSelected)
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                    .fixedSize()
                    .frame(minWidth: 44, minHeight: 44)
            }
            .buttonStyle(LiquidGlassPressStyle())
            .disabled(supplementing)
            .accessibilityLabel("立即补充到本轮分析")
        }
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
                    .frame(width: Self.controlSize, height: Self.controlSize)
                    .contentShape(Circle())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("停止生成")
        }
        // 保留按钮位置并在未输入时呈现克制的待机态，避免尾部出现视觉空洞。
        if hasPayload || !store.isAgentStreaming {
            Button(action: submit) {
                Image(systemName: "arrow.up")
                    .font(.system(size: 15, weight: .bold))
                    .foregroundStyle(hasPayload ? .white : DesignTokens.Colors.textTertiary)
                    .frame(width: 34, height: 34)
                    .background(
                        hasPayload ? DesignTokens.Colors.techBlue : DesignTokens.Colors.elevated,
                        in: Circle()
                    )
                    .frame(width: Self.controlSize, height: Self.controlSize)
                    .contentShape(Circle())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .scaleEffect(reduceMotion ? 1 : (hasPayload ? 1 : 0.92))
            .animation(DesignTokens.Motion.resolved(DesignTokens.Motion.pressSpring, reduceMotion: reduceMotion), value: hasPayload)
            .disabled(supplementing || !hasPayload || draft.isOverCharacterLimit)
            .accessibilityLabel(store.isAgentStreaming ? "加入发送队列" : "发送消息")
            .accessibilityHint(hasPayload ? "发送给 Spontra" : "输入消息或附加金融上下文后即可发送")
        }
    }
}
