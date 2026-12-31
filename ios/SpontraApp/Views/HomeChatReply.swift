import SwiftUI
import UIKit

struct ChatReplyActions {
    let showOriginal: (UserChatReplyDTO) -> Void
    let quote: (UserChatReplyDTO) -> Void
}

struct ChatReplySwipe: Equatable, Sendable {
    static let activationDistance: CGFloat = 12
    static let triggerThreshold: CGFloat = 56
    static let maxVisualOffset: CGFloat = 68
    static let horizontalDominanceRatio: CGFloat = 1.25
    static let leadingEdgeExclusion: CGFloat = 44

    struct Evaluation: Equatable, Sendable {
        let isActive: Bool
        let isTriggered: Bool
        let progress: CGFloat
        let visualOffset: CGFloat

        static let idle = Evaluation(isActive: false, isTriggered: false, progress: 0, visualOffset: 0)
    }

    static func shouldBegin(velocity: CGSize, startLocationX: CGFloat? = nil) -> Bool {
        if let startLocationX, startLocationX <= leadingEdgeExclusion, velocity.width >= 0 {
            return false
        }
        guard velocity.width < 0 else { return false }
        return abs(velocity.width) > abs(velocity.height) * horizontalDominanceRatio
    }

    static func evaluate(
        translation: CGSize,
        startLocationX: CGFloat? = nil,
        reduceMotion: Bool
    ) -> Evaluation {
        if let startLocationX, startLocationX <= leadingEdgeExclusion, translation.width >= 0 {
            return .idle
        }
        let horizontal = -translation.width
        let vertical = abs(translation.height)
        guard horizontal >= activationDistance,
              horizontal > vertical * horizontalDominanceRatio else {
            return .idle
        }

        let effectiveDistance = horizontal - activationDistance
        let triggerSpan = max(triggerThreshold - activationDistance, 1)
        let progress = min(max(effectiveDistance / triggerSpan, 0), 1)
        let isTriggered = horizontal >= triggerThreshold

        let visualOffset: CGFloat
        if reduceMotion {
            visualOffset = 0
        } else {
            let rawOffset: CGFloat
            if horizontal <= triggerThreshold {
                rawOffset = horizontal
            } else {
                rawOffset = triggerThreshold + (horizontal - triggerThreshold) * 0.25
            }
            visualOffset = -min(rawOffset, maxVisualOffset)
        }

        return Evaluation(
            isActive: true,
            isTriggered: isTriggered,
            progress: progress,
            visualOffset: visualOffset
        )
    }
}

@MainActor
struct ChatBubbleReply<MenuItems: View>: ViewModifier {
    let reference: UserChatReplyDTO?
    let actions: ChatReplyActions?
    @ViewBuilder var menuItems: () -> MenuItems

    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var swipeEvaluation: ChatReplySwipe.Evaluation = .idle
    @State private var didTriggerHaptic = false

    private var canReply: Bool {
        reference != nil && actions != nil
    }

    private var swipeIndicator: some View {
        Image(systemName: "arrowshape.turn.up.left.fill")
            .font(.system(size: 15, weight: .semibold))
            .foregroundStyle(swipeEvaluation.isTriggered ? Color.white : DesignTokens.Colors.techBlue)
            .frame(width: 34, height: 34)
            .background(
                swipeEvaluation.isTriggered ? DesignTokens.Colors.techBlue : DesignTokens.Colors.card,
                in: Circle()
            )
            .shadow(color: DesignTokens.Colors.ambientShadow, radius: 4, y: 2)
            .scaleEffect(reduceMotion ? 1 : (0.75 + 0.25 * swipeEvaluation.progress))
            .opacity(swipeEvaluation.progress)
            .allowsHitTesting(false)
            .accessibilityHidden(true)
    }

    private func handleSwipeChanged(translation: CGSize, startLocationX: CGFloat?) {
        let evaluation = ChatReplySwipe.evaluate(
            translation: translation,
            startLocationX: startLocationX,
            reduceMotion: reduceMotion
        )
        swipeEvaluation = evaluation
        if evaluation.isTriggered {
            if !didTriggerHaptic {
                didTriggerHaptic = true
                DesignTokens.lightImpact()
            }
        } else {
            didTriggerHaptic = false
        }
    }

    private func handleSwipeEnded(translation: CGSize, startLocationX: CGFloat?) {
        let evaluation = ChatReplySwipe.evaluate(
            translation: translation,
            startLocationX: startLocationX,
            reduceMotion: reduceMotion
        )
        let shouldQuote = evaluation.isTriggered
        if shouldQuote && !didTriggerHaptic {
            DesignTokens.lightImpact()
        }
        resetSwipe(animated: true)
        guard shouldQuote, let reference, let actions else { return }
        actions.quote(reference)
    }

    private func handleSwipeCancelled() {
        resetSwipe(animated: true)
    }

    private func resetSwipe(animated: Bool) {
        didTriggerHaptic = false
        if animated {
            withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                swipeEvaluation = .idle
            }
        } else {
            swipeEvaluation = .idle
        }
    }

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: 20, style: .continuous)

        content
            .contentShape(shape)
            .contentShape(.contextMenuPreview, shape)
            .contextMenu {
                if let reference, let actions {
                    Button("引用回复", systemImage: "arrowshape.turn.up.left") {
                        actions.quote(reference)
                    }
                }
                menuItems()
            }
            .offset(x: swipeEvaluation.visualOffset)
            .background(alignment: .trailing) {
                if canReply && !reduceMotion && swipeEvaluation.progress > 0 {
                    swipeIndicator
                        .padding(.trailing, 6)
                }
            }
            .overlay(alignment: .trailing) {
                if canReply && reduceMotion && swipeEvaluation.progress > 0 {
                    swipeIndicator
                        .padding(.trailing, 10)
                }
            }
            .gesture(BubbleSwipeReplyGesture(
                enabled: canReply,
                onChanged: handleSwipeChanged,
                onEnded: handleSwipeEnded,
                onCancelled: handleSwipeCancelled
            ))
            .onChange(of: canReply) { _, enabled in
                if !enabled {
                    resetSwipe(animated: false)
                }
            }
            .accessibilityActions {
                if let actions, let reference {
                    Button("引用回复") { actions.quote(reference) }
                }
            }
    }
}

private struct BubbleSwipeReplyGesture: UIGestureRecognizerRepresentable {
    let enabled: Bool
    let onChanged: (CGSize, CGFloat?) -> Void
    let onEnded: (CGSize, CGFloat?) -> Void
    let onCancelled: () -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator {
        Coordinator()
    }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.delegate = context.coordinator
        pan.isEnabled = enabled
        pan.maximumNumberOfTouches = 1
        pan.cancelsTouchesInView = true
        return pan
    }

    func updateUIGestureRecognizer(_ recognizer: UIPanGestureRecognizer, context: Context) {
        recognizer.isEnabled = enabled
    }

    func handleUIGestureRecognizerAction(_ recognizer: UIPanGestureRecognizer, context: Context) {
        let translation = recognizer.translation(in: recognizer.view)
        let size = CGSize(width: translation.x, height: translation.y)
        let startX = context.coordinator.startWindowX

        switch recognizer.state {
        case .began, .changed:
            onChanged(size, startX)
        case .ended:
            onEnded(size, startX)
            context.coordinator.startWindowX = nil
        case .cancelled, .failed:
            onCancelled()
            context.coordinator.startWindowX = nil
        default:
            break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var startWindowX: CGFloat?

        func gestureRecognizerShouldBegin(_ gestureRecognizer: UIGestureRecognizer) -> Bool {
            guard let pan = gestureRecognizer as? UIPanGestureRecognizer else { return false }
            let velocity = pan.velocity(in: pan.view)
            let startX = pan.view?.window.map { pan.location(in: $0).x }
            let shouldBegin = ChatReplySwipe.shouldBegin(
                velocity: CGSize(width: velocity.x, height: velocity.y),
                startLocationX: startX
            )
            startWindowX = shouldBegin ? startX : nil
            return shouldBegin
        }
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
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 16, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: 16, style: .continuous)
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
