import Foundation
import CryptoKit

/// 保留实际提交内容，尤其是「只有附件」时不能把气泡显示文字当成用户原文重发。
struct AgentOutgoingMessage: Identifiable, Codable, Equatable, Sendable {
    static let maxTextUTF16 = 6_000
    static let maxAttachments = 6

    let id: String
    let text: String
    fileprivate(set) var attachments: [UserChatAttachmentDTO]
    let createdAt: String
    fileprivate(set) var replyTo: UserChatReplyDTO?
    fileprivate(set) var failure: String?
    fileprivate var needsReply = false
    fileprivate var invalidReply: Bool?

    var hasInvalidReply: Bool { invalidReply == true && replyTo != nil }

    static func validationError(text: String, attachments: [UserChatAttachmentDTO]) -> String? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.utf16.count > maxTextUTF16 { return "消息过长，请分段发送（每条最多 \(maxTextUTF16) 个字符）。" }
        if attachments.count > maxAttachments { return "每条消息最多附加 \(maxAttachments) 项内容。" }
        return nil
    }

    init(text: String, attachments: [UserChatAttachmentDTO], createdAt: String, replyTo: UserChatReplyDTO? = nil) {
        id = "ios_\(UUID().uuidString.lowercased())"
        self.text = text
        self.attachments = attachments
        self.createdAt = createdAt
        self.replyTo = replyTo
    }

    // 本地预览用于排队与失败重试。发给服务端的只有来源 ID，原文由服务端读取。
    var request: UserChatMessageRequest {
        UserChatMessageRequest(clientMessageId: id, text: text, attachments: attachments, replyToItemId: replyTo?.itemId)
    }

    var displayText: String { text.isEmpty ? attachments.map(\.label).joined(separator: " · ") : text }
    var pendingId: String { "pending_\(id)" }
    var item: UserThreadItemDTO { makeItem(seq: 0, status: failure == nil ? "queued" : "failed") }

    func makeItem(seq: Int, status: String) -> UserThreadItemDTO {
        UserThreadItemDTO(
            seq: seq, itemId: pendingId, clientMessageId: id, role: "user", status: status,
            bubbles: [.init(bubbleId: "ub_\(id)", text: displayText, emphasis: "normal")],
            cards: [], attachments: attachments, createdAt: createdAt, replyTo: replyTo
        )
    }
}

/// 同一 clientMessageId 可被手动重试。每次尝试另有唯一 token，迟到的事件不能操作下一轮。
struct AgentOutbox {
    // 不把邮箱放进文件名。登录自然过期只清理内存，用户主动退出时再删除该账号的备份。
    static func cacheKey(owner: String) -> String {
        let key = owner.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        let digest = SHA256.hash(data: Data(key.utf8))
        return "agent_outbox_v1_" + digest.map { String(format: "%02x", $0) }.joined()
    }

    struct Attempt {
        let token = UUID()
        let message: AgentOutgoingMessage
    }

    struct Snapshot: Codable {
        let owner: String
        let messages: [AgentOutgoingMessage]
        var unconfirmedStops: Set<String>? = nil
    }

    private(set) var messages: [AgentOutgoingMessage] = []
    // Send in order, but wait only for acknowledgement, not the previous answer.
    private(set) var inFlight: [Attempt] = []
    private var awaitingAck: UUID?
    var active: Attempt? { inFlight.first }

    mutating func acknowledge(_ token: UUID) {
        if awaitingAck == token { awaitingAck = nil }
    }
    private(set) var aborting: UUID?
    private(set) var stoppingMessageId: String?

    mutating func enqueue(_ message: AgentOutgoingMessage) {
        messages.append(message)
    }

    mutating func startNext() -> Attempt? {
        guard awaitingAck == nil, aborting == nil,
              let index = messages.firstIndex(where: { $0.failure == nil }) else { return nil }
        let attempt = Attempt(message: messages.remove(at: index))
        inFlight.append(attempt)
        awaitingAck = attempt.token
        return attempt
    }

    @discardableResult
    mutating func finish(
        _ token: UUID, failure: String? = nil, cancelled: Bool = false,
        needsReply: Bool = false, invalidReply: Bool = false
    ) -> Bool {
        guard let index = inFlight.firstIndex(where: { $0.token == token }) else { return false }
        let active = inFlight.remove(at: index)
        acknowledge(token)
        if cancelled {
            aborting = token
            stoppingMessageId = active.message.id
        }
        if let failure {
            var failed = active.message
            failed.failure = failure
            failed.needsReply = needsReply
            if invalidReply { failed.invalidReply = true }
            messages.insert(failed, at: 0)
        }
        return true
    }

    mutating func finishAbort(_ token: UUID, confirmed: Bool = true) -> Bool {
        guard aborting == token else { return false }
        if let index = messages.firstIndex(where: { $0.id == stoppingMessageId }) {
            messages[index].failure = confirmed ? "发送已取消" : "未确认送达，请检查网络后重试"
        }
        aborting = nil
        stoppingMessageId = nil
        return true
    }

    mutating func retry(_ id: String) {
        guard id != stoppingMessageId,
              let index = messages.firstIndex(where: { $0.id == id && $0.failure != nil }) else { return }
        var message = messages.remove(at: index)
        // 只有服务端明确拒绝该引用、用户点击「去掉引用重发」时才丢弃引用。
        if message.hasInvalidReply {
            message.replyTo = nil
            message.invalidReply = nil
        }
        // 断连或取消时服务端可能已收到消息。沿用原 ID 重试，每次尝试仍有独立 token。
        message.failure = nil
        enqueue(message)
    }

    mutating func removeRestrictedContext() {
        for i in messages.indices {
            let restricted = messages[i].replyTo?.requiresPortfolioAccess == true
                || messages[i].attachments.contains(where: \.requiresPortfolio)
            guard restricted else { continue }
            if messages[i].replyTo?.requiresPortfolioAccess == true { messages[i].replyTo = nil }
            messages[i].attachments.removeAll(where: \.requiresPortfolio)
            messages[i].failure = "持仓权限已变更，相关附件已移除"
        }
        messages.removeAll { $0.text.isEmpty && $0.attachments.isEmpty }
    }

    mutating func discard(_ id: String) {
        messages.removeAll { $0.id == id }
    }

    mutating func reconcile(_ items: [UserThreadItemDTO]) {
        guard !messages.isEmpty else { return }
        let confirmed = Set(items.compactMap { $0.itemId.hasPrefix("pending_") ? nil : $0.clientMessageId })
        let answered = Set(items.compactMap { $0.isUser ? nil : $0.clientMessageId })
        // 收到 ACK 后若服务端报错，该用户消息会留在历史里。此时只有回复到账才能撤下重试入口。
        messages.removeAll { ($0.needsReply ? answered : confirmed).contains($0.id) }
    }

    func snapshot(owner: String) -> Snapshot {
        let unsent = inFlight.map(\.message)
        return Snapshot(owner: owner, messages: unsent + messages)
    }

    mutating func restore(_ snapshot: Snapshot, owner: String, items: [UserThreadItemDTO]) {
        guard snapshot.owner == owner, !owner.isEmpty else { return }
        var known = Set(messages.map(\.id))
        known.formUnion(inFlight.map { $0.message.id })
        let recovered = snapshot.messages.compactMap { original -> AgentOutgoingMessage? in
            guard known.insert(original.id).inserted else { return nil }
            var entry = original
            if entry.failure == nil { entry.failure = "上次未确认发送" }
            return entry
        }
        messages.insert(contentsOf: recovered, at: 0)
        reconcile(items)
    }
}

extension UserChatAttachmentDTO {
    var requiresPortfolio: Bool {
        ["portfolio_snapshot", "rebalance_request", "guardrail_review"].contains(kind)
    }
}

extension UserThreadItemDTO {
    var withoutPortfolioNews: Self? {
        guard !itemId.hasPrefix("news_") else { return nil }
        var copy = self
        if replyTo?.requiresPortfolioAccess == true { copy.replyTo = nil }
        return copy
    }
}
