import Foundation
import SwiftUI
import Testing
@testable import Spontra

struct AgentSendTests {
    private let attachment = UserChatAttachmentDTO(kind: "ticker", ticker: "EX", label: "测试附件")

    private func message(_ text: String) -> AgentOutgoingMessage {
        AgentOutgoingMessage(text: text, attachments: [attachment], createdAt: "2026-12-26T12:00:00Z")
    }

    private func start(_ queue: inout AgentOutbox) throws -> AgentOutbox.Attempt {
        let next = queue.startNext()
        return try #require(next)
    }

    @Test func sendsInOrderAndLetsTheUserRemoveOnlyTheQueuedMessage() throws {
        var queue = AgentOutbox()
        let first = message("第一轮")
        let second = message("下一轮")
        let third = message("")
        queue.enqueue(first)
        let running = try start(&queue)
        queue.enqueue(second)
        queue.enqueue(third)
        #expect(running.message == first)
        #expect(queue.messages == [second, third])
        #expect(queue.messages.allSatisfy { $0.item.status == "queued" })
        #expect(queue.startNext() == nil)
        queue.discard(second.id)
        #expect(queue.active?.token == running.token)
        let completed = queue.finish(running.token)
        #expect(completed)
        let next = try start(&queue)
        #expect(next.message == third)
        #expect(next.message.text.isEmpty)
        #expect(next.message.item.bubbles.first?.text == attachment.label)
        #expect(next.message.item.attachments == [attachment])
    }

    @Test func offlineFailurePreservesOriginalPayloadAndIdForExplicitRetry() throws {
        var queue = AgentOutbox()
        let first = message("第一行\n第二行")
        let later = message("另一个问题")
        queue.enqueue(first)
        let running = try start(&queue)
        queue.enqueue(later)
        queue.finish(running.token, failure: "网络不可用")
        let next = try start(&queue)
        #expect(next.message.id == later.id)
        #expect(queue.messages.first?.item.status == "failed")
        queue.finish(next.token)
        #expect(queue.startNext() == nil)
        queue.retry(first.id)
        queue.retry(first.id)
        let retry = try start(&queue)
        #expect(retry.message == first)
        #expect(retry.token != running.token)
        let ignored = queue.finish(running.token)
        #expect(!ignored)
        #expect(queue.active?.token == retry.token)
        #expect(queue.messages.isEmpty)
    }

    @Test func cancellationGatesTheNextTurnAndIgnoresStaleCompletion() throws {
        var queue = AgentOutbox()
        let first = message("A")
        let later = message("B")
        queue.enqueue(first)
        let a = try start(&queue)
        queue.finish(a.token, failure: "发送已取消", cancelled: true)
        queue.enqueue(later)
        #expect(queue.startNext() == nil)
        let wrongAbort = queue.finishAbort(UUID())
        #expect(!wrongAbort)
        #expect(queue.startNext() == nil)
        let stopped = queue.finishAbort(a.token)
        #expect(stopped)
        let b = try start(&queue)
        #expect(b.message.id == later.id)
        let staleError = queue.finish(a.token, failure: "迟到的错误")
        #expect(!staleError)
        #expect(queue.active?.token == b.token)
        queue.finish(b.token, cancelled: true)
        let staleAbort = queue.finishAbort(a.token)
        #expect(!staleAbort)
        let secondStop = queue.finishAbort(b.token)
        #expect(secondStop)
        #expect(queue.messages.map(\.id) == [first.id])
        queue.retry(first.id)
        let resend = try start(&queue)
        #expect(resend.message.id == first.id)
        #expect(resend.message.text == first.text)
    }

    @Test func uncertainCancellationNeverResendsWithANewId() throws {
        var queue = AgentOutbox()
        let original = message("取消后避免重复提交")
        queue.enqueue(original)
        let attempt = try start(&queue)
        queue.finish(attempt.token, failure: "送达待确认", cancelled: true)
        queue.retry(original.id)
        #expect(queue.messages.first?.failure != nil)
        let completed = queue.finishAbort(attempt.token, confirmed: false)
        #expect(completed)
        queue.retry(original.id)
        let retried = try start(&queue)
        #expect(retried.message.id == original.id)
        #expect(retried.token != attempt.token)
    }

    @Test func accountCacheKeysAreStableAndIsolated() {
        let a = AgentOutbox.cacheKey(owner: "Person@EXAMPLE.com ")
        #expect(a == AgentOutbox.cacheKey(owner: "person@example.com"))
        #expect(a != AgentOutbox.cacheKey(owner: "other@example.com"))
        #expect(!a.contains("person"))
    }

    @Test func interruptedQueueIsOwnerBoundAndNeverSendsItselfAfterRestart() throws {
        var queue = AgentOutbox()
        let active = message("未确认")
        let waiting = message("排队中")
        queue.enqueue(active)
        _ = try start(&queue)
        queue.enqueue(waiting)
        let data = try JSONEncoder().encode(queue.snapshot(owner: "owner-a"))
        let saved = try JSONDecoder().decode(AgentOutbox.Snapshot.self, from: data)
        var restored = AgentOutbox()
        restored.restore(saved, owner: "owner-b", items: [])
        #expect(restored.messages.isEmpty)
        restored.restore(saved, owner: "owner-a", items: [])
        #expect(restored.messages.map(\.id) == [active.id, waiting.id])
        #expect(restored.messages.allSatisfy { $0.failure != nil })
        #expect(restored.startNext() == nil)
        restored.reconcile([active.makeItem(seq: 1, status: "streaming")])
        #expect(restored.messages.count == 2)
        let ack = UserThreadItemDTO(seq: 1, itemId: "confirmed", clientMessageId: active.id,
                                    role: "user", status: "completed", bubbles: active.item.bubbles,
                                    cards: [], attachments: [attachment], createdAt: active.createdAt)
        restored.reconcile([ack])
        #expect(restored.messages.map(\.id) == [waiting.id])
        #expect(restored.startNext() == nil)
    }

    @Test func validatesServerLimitsBeforeSendingWithoutTruncation() {
        let limit = String(repeating: "😀", count: 3000)
        #expect(AgentOutgoingMessage.validationError(text: limit, attachments: Array(repeating: attachment, count: 6)) == nil)
        #expect(AgentOutgoingMessage.validationError(text: limit + "字", attachments: []) != nil)
        #expect(AgentOutgoingMessage.validationError(text: "", attachments: Array(repeating: attachment, count: 7)) != nil)
    }

    @Test func restoringWhenTheProfileArrivesKeepsLiveAndQueuedInputIntact() throws {
        let saved = message("上次未发完")
        let active = message("刚发送")
        let waiting = message("新问题")
        var queue = AgentOutbox()
        queue.enqueue(active)
        let attempt = try start(&queue)
        queue.enqueue(waiting)
        let snapshot = AgentOutbox.Snapshot(owner: "me", messages: [saved, active, waiting])
        queue.restore(snapshot, owner: "me", items: [])
        #expect(queue.active?.token == attempt.token)
        #expect(queue.messages.map(\.id) == [saved.id, waiting.id])
        #expect(queue.messages.first?.failure != nil)
        #expect(queue.messages.last?.failure == nil)
    }

    @MainActor
    @Test func submittingWhileStreamingKeepsTheNextQuestionBehindTheLiveReply() throws {
        var queue = AgentOutbox()
        queue.enqueue(message("第一轮"))
        let active = try start(&queue)
        let draft = HomeChatDraft()
        draft.text = "第二轮\n保留换行"
        draft.attachments = [attachment]
        let accepted = draft.submit { text, files in
            queue.enqueue(.init(text: text, attachments: files, createdAt: active.message.createdAt))
            return true
        }
        #expect(accepted && draft.text.isEmpty && draft.attachments.isEmpty)
        let pending = try #require(queue.messages.first)
        let timeline = HomeChatTimeline(items: [active.message.makeItem(seq: 1, status: "streaming")])
            .appendingTail(streamingKey: active.message.id, streamingBubbles: [.init(bubbleId: "1", text: "回答", emphasis: nil)],
                           outgoing: queue.messages)
        #expect(timeline.rows.suffix(2).map(\.id) == ["agent_\(active.message.id)_0", "user_\(pending.id)"])
        draft.text = "尚未提交的第三轮"
        queue.finish(active.token)
        let next = try start(&queue)
        #expect(next.message.text == "第二轮\n保留换行" && next.message.attachments == [attachment])
        queue.finish(next.token, failure: "离线")
        #expect(draft.text == "尚未提交的第三轮")
        #expect(queue.messages.first?.text == next.message.text)
    }

    @MainActor
    @Test func retryAfterAcknowledgementKeepsOnlyOneUserRowUntilTheReplyArrives() throws {
        var queue = AgentOutbox()
        let original = message("网络错误")
        queue.enqueue(original)
        let running = try start(&queue)
        let user = UserThreadItemDTO(seq: 102, itemId: "ack", clientMessageId: original.id,
                                     role: "user", status: "completed", bubbles: original.item.bubbles,
                                     cards: [], attachments: [attachment], createdAt: original.createdAt)
        queue.finish(running.token, failure: "回复中断", needsReply: true)
        queue.reconcile([user])
        let timeline = HomeChatTimeline(items: [user]).appendingTail(streamingKey: nil, outgoing: queue.messages)
        #expect(timeline.rows.filter { $0.id == "user_\(original.id)" }.count == 1)
        #expect(queue.messages.first?.failure == "回复中断")
        queue.retry(original.id)
        let retry = try start(&queue)
        #expect(retry.message.id == original.id)
        queue.finish(retry.token, failure: "网络中断", needsReply: true)
        let answer = UserThreadItemDTO(seq: 103, itemId: "answer", clientMessageId: original.id,
                                       role: "assistant", status: "completed", bubbles: [], cards: [],
                                       attachments: [], createdAt: original.createdAt)
        queue.reconcile([user, answer])
        #expect(queue.messages.isEmpty)
    }
}

@MainActor
struct HomeChatScrollTests {
    private func geometry(height: CGFloat, content: CGFloat = 825, offset: CGFloat) -> ScrollGeometry {
        ScrollGeometry(
            contentOffset: CGPoint(x: 0, y: offset),
            contentSize: CGSize(width: 440, height: content),
            contentInsets: EdgeInsets(top: 165, leading: 0, bottom: 791 - height, trailing: 0),
            containerSize: CGSize(width: 440, height: height)
        )
    }

    @Test func keyboardAndComposerResizingDoNotStartASecondScroll() {
        let closed = ChatViewport(geometry(height: 697, offset: -37))
        let opened = ChatViewport(geometry(height: 383, offset: 277))
        let multiline = ChatViewport(geometry(height: 361, offset: 299))
        #expect(!opened.needsAlignment(after: closed))
        #expect(!multiline.needsAlignment(after: opened))
        #expect(!closed.needsAlignment(after: multiline))
        let streamed = ChatViewport(geometry(height: 383, content: 848, offset: 277))
        #expect(streamed.needsAlignment(after: opened))
    }

    @Test func shortChatFirstObscuredByKeyboardStillRevealsTheLastMessage() {
        let closed = ChatViewport(geometry(height: 697, content: 452, offset: -165))
        let opened = ChatViewport(geometry(height: 383, content: 452, offset: -165))
        #expect(opened.gap == 69)
        #expect(opened.needsAlignment(after: closed))
    }

    @Test func scrollingThroughHistorySuspendsAnchoringUntilReturningToTheBottom() {
        let scroll = HomeChatScroll()
        let bottom = geometry(height: 697, offset: -37)
        let history = geometry(height: 697, offset: -165)
        #expect(scroll.resizeAnchor == .bottom)
        scroll.phaseChanged(from: .idle, to: .interacting, geometry: bottom)
        #expect(scroll.resizeAnchor == nil)
        scroll.phaseChanged(from: .interacting, to: .idle, geometry: history)
        #expect(scroll.resizeAnchor == nil)
        scroll.phaseChanged(from: .idle, to: .interacting, geometry: history)
        scroll.phaseChanged(from: .interacting, to: .decelerating, geometry: history)
        scroll.phaseChanged(from: .decelerating, to: .idle, geometry: bottom)
        #expect(scroll.resizeAnchor == .bottom)
    }
}
