import SwiftUI
import UIKit

struct ChatReplyActions {
    struct Selection {
        let itemId: String
        let bubbleId: String?
        let y: CGFloat
    }

    @Binding var selection: Selection?
    let showOriginal: (UserChatReplyDTO) -> Void
    let quote: (UserChatReplyDTO) -> Void
}

struct ChatBubbleReply<MenuItems: View>: ViewModifier {
    let reference: UserChatReplyDTO?
    let actions: ChatReplyActions?
    var bubbleId: String?
    @ViewBuilder var menuItems: () -> MenuItems

    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func body(content: Content) -> some View {
        let selection = actions?.selection
        let selected = reference != nil && selection?.itemId == reference?.itemId && selection?.bubbleId == bubbleId
        // 用户气泡靠右，借用左侧留白为按钮腾出位置，不改变文字换行或列表高度。
        let shift: CGFloat = selected && reference?.role == "user" ? -44 : 0

        // 系统菜单也会捕获长按。第一次显示回复按钮，再按选中的气泡才打开原菜单。
        Group {
            if reference == nil || selected {
                content.contextMenu(menuItems: menuItems)
            } else {
                content
            }
        }
        .contentShape(RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .gesture(BubbleLongPress(enabled: reference != nil && actions != nil && !selected) { y in
            guard let reference, let actions else { return }
            DesignTokens.lightImpact()
            actions.selection = .init(itemId: reference.itemId, bubbleId: bubbleId, y: y)
        })
        .overlay {
            if selected {
                RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.techBlue.opacity(0.38), lineWidth: 1.5)
                    .allowsHitTesting(false)
            }
        }
        .offset(x: shift)
        .animation(reduceMotion ? nil : DesignTokens.Motion.snappySpring, value: shift)
        .overlay(alignment: .trailing) {
            if selected, let selection, let actions, let reference {
                GeometryReader { proxy in
                    // 长回复可能超过一屏。让按钮跟随按下的位置，短气泡则垂直居中。
                    let height = proxy.size.height
                    let y = height < 88 ? height / 2 : min(max(selection.y, 22), height - 22)
                    Button {
                        actions.quote(reference)
                    } label: {
                        Image(systemName: "arrowshape.turn.up.left.fill")
                            .font(DesignTokens.Typography.cardTitle)
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                            .frame(width: 36, height: 36)
                            .background(DesignTokens.Colors.card, in: Circle())
                            .shadow(color: DesignTokens.Colors.ambientShadow, radius: 5, y: 2)
                            .frame(width: 44, height: 44)
                            .contentShape(Circle())
                    }
                    .buttonStyle(LiquidGlassPressStyle())
                    .accessibilityLabel("引用回复")
                    .position(x: 22, y: y)
                }
                .frame(width: 44)
                .offset(x: 44 + shift)
                .transition(reduceMotion ? .opacity : .offset(x: -10).combined(with: .opacity))
            }
        }
        .animation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion), value: selected)
        .accessibilityActions {
            if let actions, let reference {
                Button("引用回复") { actions.quote(reference) }
            }
        }
    }
}

private struct BubbleLongPress: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let onPress: (CGFloat) -> Void

    func makeUIGestureRecognizer(context: Context) -> UILongPressGestureRecognizer {
        let press = UILongPressGestureRecognizer()
        press.minimumPressDuration = 0.38
        press.isEnabled = enabled
        return press
    }

    func updateUIGestureRecognizer(_ press: UILongPressGestureRecognizer, context: Context) {
        press.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ press: UILongPressGestureRecognizer, context: Context) {
        guard press.state == .began else { return }
        onPress(context.converter.location(in: .local).y)
    }
}

struct ChatDraftReplyBar: View {
    let reply: UserChatReplyDTO
    let showOriginal: () -> Void
    let cancel: () -> Void

    var body: some View {
        HStack(spacing: 0) {
            Button(action: showOriginal) {
                ChatReplyPreview(reply: reply)
                    .equatable()
                    .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                    .padding(.leading, 13)
                    .padding(.vertical, 5)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("跳转到引用消息")
            .accessibilityValue("\(reply.role == "user" ? "我" : "Spontra")，\(reply.text)")

            Button(action: cancel) {
                Image(systemName: "xmark.circle.fill")
                    .symbolRenderingMode(.hierarchical)
                    .font(.title3)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .frame(width: 44, height: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel("取消引用")
        }
        .padding(.trailing, 3)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.sheetFieldRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.sheetFieldRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.5)
                .allowsHitTesting(false)
        }
    }
}

struct ChatReplyPreview: View, Equatable {
    let reply: UserChatReplyDTO
    var sent = false
    @Environment(\.dynamicTypeSize) private var typeSize

    nonisolated static func == (lhs: Self, rhs: Self) -> Bool {
        lhs.reply == rhs.reply && lhs.sent == rhs.sent
    }

    private var preview: String {
        let text = reply.text.split(whereSeparator: \.isNewline).joined(separator: " ")
        guard reply.role == "assistant", let attributed = try? AttributedString(
            markdown: text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        ) else { return text }
        return String(attributed.characters)
    }

    var body: some View {
        let accent = sent ? Color.white : DesignTokens.Colors.techBlue
        VStack(alignment: .leading, spacing: 3) {
            HStack(spacing: 4) {
                if !sent { Image(systemName: "quote.opening") }
                Text(reply.role == "user" ? "我" : "Spontra")
                Image(systemName: "arrow.up.left").imageScale(.small)
            }
            .font(DesignTokens.Typography.metaEmphasis)
            .foregroundStyle(accent)
            Text(verbatim: preview)
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(sent ? .white : DesignTokens.Colors.textPrimary)
                .lineLimit(sent && !typeSize.isAccessibilitySize ? 2 : 1)
        }
        .padding(.leading, 10)
        .overlay(alignment: .leading) {
            Capsule().fill(accent.opacity(0.8)).frame(width: 3)
        }
        .accessibilityElement(children: .combine)
    }
}
