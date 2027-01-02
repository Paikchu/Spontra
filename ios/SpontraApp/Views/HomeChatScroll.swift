import SwiftUI

struct ChatViewport: Equatable {
    let height: CGFloat
    let content: CGFloat
    let gap: CGFloat

    let lastRowID: String?
    let streamingBubbles: [UserAgentBubbleDTO]

    init(_ geometry: ScrollGeometry, lastRowID: String? = nil, streamingBubbles: [UserAgentBubbleDTO] = []) {
        self.lastRowID = lastRowID
        self.streamingBubbles = streamingBubbles
        height = geometry.containerSize.height.rounded()
        content = geometry.contentSize.height.rounded()
        gap = (max(0, geometry.contentSize.height - geometry.containerSize.height)
               - geometry.contentInsets.top - geometry.contentOffset.y).rounded()
    }

    var nearBottom: Bool { gap < 56 }

    func needsAlignment(after old: ChatViewport?) -> Bool {
        guard let old else { return true }
        // LazyVStack 滚动时会反复修正总高度，不能让 scrollTo 自己触发下一次滚动。
        if lastRowID != old.lastRowID { return lastRowID != nil }
        if height == old.height {
            return streamingBubbles != old.streamingBubbles && content != old.content && gap > 2
        }
        // 键盘和输入框改变视口时，系统已在同一动画里对齐底部。
        // 短对话首次超出视口时可能没有锚点，只补上实际新增的遮挡。
        return gap > max(0, old.gap) + 2
    }
}

// 单独记录滚动状态。位置变化不需要重新计算气泡、解析 Markdown 或更新输入区。
@MainActor @Observable
final class HomeChatScroll {
    static let end = "chat_end"
    private var movement: Task<Void, Never>?
    private var check: Task<Void, Never>?
    private var readingNewMessage = false
    @ObservationIgnored private var phase: ScrollPhase = .idle
    private(set) var isSettled = true
    @ObservationIgnored private var viewport: ChatViewport?
    @ObservationIgnored private var hasShownEnd = false
    private(set) var following = true
    private(set) var showsJumpToBottom = false

    var resizeAnchor: UnitPoint? { following && !readingNewMessage ? .bottom : nil }

    var isDragging: Bool { phase == .interacting || phase == .decelerating || phase == .tracking }

    // The marker appearing, not an estimated zero gap, confirms first alignment.
    func endAppeared() { hasShownEnd = true }

    func cancel() {
        movement?.cancel()
        check?.cancel()
        readingNewMessage = false
    }

    func pause() {
        cancel()
        following = false
    }

    func resumeIfNearEnd() {
        following = viewport?.nearBottom ?? true
    }

    func phaseChanged(from old: ScrollPhase, to next: ScrollPhase, geometry: ScrollGeometry) {
        phase = next
        if isSettled != (next == .idle) { isSettled = next == .idle }
        if next == .interacting {
            pause()
        } else if next == .idle && (old == .interacting || old == .decelerating) {
            let current = ChatViewport(geometry)
            following = current.nearBottom
            updateJumpToBottomVisibility(for: current)
        }
    }

    func revealEnd(_ proxy: ScrollViewProxy, animation: Animation?) {
        cancel()
        following = true
        showsJumpToBottom = false
        alignEnd(proxy, animation: animation)
    }

    func changed(_ new: ChatViewport, proxy: ScrollViewProxy, reduceMotion: Bool) {
        let old = viewport
        viewport = new
        updateJumpToBottomVisibility(for: new)
        guard following, !isDragging, !readingNewMessage, new.needsAlignment(after: old) else { return }
        let resizing = old?.height != new.height
        let initial = !hasShownEnd || old?.lastRowID == nil || (old?.content ?? 0) < 45
        // 输入框本身已逐帧改变高度，列表随每一帧对齐，避免叠加第二段滚动动画。
        let inputFrame = resizing && abs((old?.height ?? 0) - new.height) < 120
        // 流式换行时连续的 scrollTo 动画会在手指仍拖动时报告已停在底部。
        let streamingUpdate = !resizing && !new.streamingBubbles.isEmpty
        let animation: Animation? = initial || reduceMotion || inputFrame || streamingUpdate ? nil :
            .smooth(duration: resizing ? 0.25 : 0.24)
        alignEnd(proxy, animation: animation)
    }

    // WebKit may finish after initial alignment. Only follow the final card
    // when the reader is still at the end, never while reading older messages.
    func lastChartDidLayout(_ proxy: ScrollViewProxy) {
        guard following, !isDragging, !readingNewMessage else { return }
        alignEnd(proxy, animation: nil)
    }

    private func alignEnd(_ proxy: ScrollViewProxy, animation: Animation?) {
        movement?.cancel()
        check?.cancel()
        movement = Task { @MainActor [weak self] in
            // 与消息更新和安全区变化在同一轮布局内合并，不复用上一帧的 y 偏移。
            await Task.yield()
            guard let self, !Task.isCancelled, following, !isDragging, !readingNewMessage else { return }
            withAnimation(animation) { proxy.scrollTo(Self.end, anchor: .bottom) }
        }
        check = Task { @MainActor [weak self] in
            try? await Task.sleep(for: .milliseconds(360))
            guard let self, !Task.isCancelled, following, !isDragging, !readingNewMessage else { return }
            // LazyVStack 估算高度或键盘动画结束后，按实际末行校正。绝不抢用户的拖动。
            if (viewport?.gap ?? 0) > 2 {
                proxy.scrollTo(Self.end, anchor: .bottom)
            }
        }
    }

    func showIncoming(_ row: String, proxy: ScrollViewProxy, reduceMotion: Bool) {
        guard following, !isDragging else { return }
        cancel()
        readingNewMessage = true
        movement = Task { @MainActor [weak self] in
            await Task.yield()
            guard let self, !Task.isCancelled, !isDragging else { return }
            // 短消息自然停在底部；一屏放不下时停在第一条新消息开头，等待用户往下读。
            withAnimation(reduceMotion ? nil : .smooth(duration: 0.26)) {
                proxy.scrollTo(row, anchor: .top)
            }
            try? await Task.sleep(for: .milliseconds(340))
            guard !Task.isCancelled else { return }
            readingNewMessage = false
            resumeIfNearEnd()
            if let viewport {
                updateJumpToBottomVisibility(for: viewport)
            }
        }
    }

    private func updateJumpToBottomVisibility(for current: ChatViewport) {
        let shouldShow = !following && current.gap > 140
        if showsJumpToBottom != shouldShow {
            showsJumpToBottom = shouldShow
        }
    }
}
