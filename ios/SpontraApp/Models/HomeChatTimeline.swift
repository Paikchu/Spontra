import Foundation

// MARK: - 消息与滚动定位

struct HomeChatTimeline {
    private(set) var rows: [Row]
    let firstRowIDs: [String: String]
    let latestSequence: Int?
    private let finishedTurns: Set<String>
    private let rowIDs: Set<String>
    private let lastItemDate: Date?
    private let pushes: [(sequence: Int, rowID: String)]
    private(set) var streamingRowID: String?

    func arrivals(after sequence: Int) -> [String] {
        guard let last = pushes.last, last.sequence > sequence else { return [] }
        // 长时间离线后只为第一屏安排入场，不为几百条历史消息排动画。
        return pushes.lazy.filter { $0.sequence > sequence }.prefix(6).map(\.rowID)
    }

    enum Row: Identifiable {
        case timestamp(id: String, label: String)
        case user(id: String, item: UserThreadItemDTO)
        case agentMessage(id: String, paragraphs: [UserAgentBubbleDTO], replyReference: UserChatReplyDTO? = nil)
        case agentCard(id: String, card: UserAgentCardDTO, isLive: Bool)
        case outgoing(AgentOutgoingMessage)

        var isAgentMessage: Bool {
            if case .agentMessage = self { return true }
            return false
        }

        var id: String {
            switch self {
            case .timestamp(let id, _), .user(let id, _), .agentMessage(let id, _, _), .agentCard(let id, _, _):
                id
            case .outgoing(let message):
                "user_\(message.id)"
            }
        }
    }

    private static func turnKey(_ item: UserThreadItemDTO) -> String {
        if let clientId = item.clientMessageId, !clientId.isEmpty { return clientId }
        return item.itemId
    }

    @MainActor
    init(items: [UserThreadItemDTO], extending base: Self? = nil) {
        var rows: [Row] = base?.rows ?? []
        var firstRowIDs: [String: String] = base?.firstRowIDs ?? [:]
        var usedIds = base?.rowIDs ?? Set<String>()
        var finished = base?.finishedTurns ?? Set<String>()
        var latest = base?.latestSequence
        var pushes: [(Int, String)] = base?.pushes ?? []
        func uniqueId(_ preferred: String, fallback: String) -> String {
            if usedIds.insert(preferred).inserted { return preferred }
            var id = fallback
            var suffix = 1
            while !usedIds.insert(id).inserted {
                id = "\(fallback)_\(suffix)"
                suffix += 1
            }
            return id
        }

        // 一个服务端条目只生成一个文字气泡。流式和最终文本使用同一个行 ID。
        func appendAgentContent(key: String, item: UserThreadItemDTO) {
            let itemId = item.itemId
            let paragraphs = item.bubbles.filter { $0.text.contains { !$0.isWhitespace } }
            if !paragraphs.isEmpty {
                rows.append(.agentMessage(
                    id: uniqueId("agent_\(key)_0", fallback: "agent_\(itemId)_0"),
                    paragraphs: paragraphs, replyReference: item.replyReference
                ))
            }
            for card in item.cards {
                rows.append(.agentCard(
                    id: uniqueId("card_\(key)_\(card.id)", fallback: "card_\(itemId)_\(card.id)"),
                    card: card,
                    isLive: false
                ))
            }
        }

        var previousDate = base?.lastItemDate
        var isFirstEntry = rows.isEmpty

        for item in items where !item.isBrokerDisconnectionNotice {
            let date = Self.messageDate(item.createdAt)
            if !item.itemId.hasPrefix("pending_") { latest = max(latest ?? 0, item.seq) }
            guard item.isUser || (item.role == "assistant" && (item.status == "completed" || item.status == "failed")) else {
                continue
            }
            let showsTimestamp: Bool = {
                if isFirstEntry { return true }
                guard let date, let previousDate else { return false }
                return date.timeIntervalSince(previousDate) >= 15 * 60
            }()

            let key = Self.turnKey(item)
            if showsTimestamp {
                rows.append(.timestamp(
                    id: uniqueId("ts_\(item.isUser ? "u" : "a")_\(key)", fallback: "ts_\(item.itemId)"),
                    label: date.map(FinanceFormat.relativeTimestamp) ?? String(item.createdAt.prefix(16))
                ))
            }
            // 记录最终去重后的首个内容行，兼容纯卡片消息，跳过时间戳和空消息。
            let firstContentIndex = rows.count
            if item.isUser {
                rows.append(.user(
                    id: uniqueId("user_\(key)", fallback: "user_\(item.itemId)"),
                    item: item
                ))
            } else {
                appendAgentContent(key: key, item: item)
                if rows.count > firstContentIndex {
                    if let client = item.clientMessageId, !client.isEmpty {
                        finished.insert(client)
                    } else {
                        pushes.append((item.seq, rows[firstContentIndex].id))
                    }
                }
            }
            if rows.count > firstContentIndex {
                firstRowIDs[item.itemId] = rows[firstContentIndex].id
            }

            if let date { previousDate = date }
            isFirstEntry = false
        }

        self.rows = rows
        self.firstRowIDs = firstRowIDs
        self.lastItemDate = previousDate
        self.finishedTurns = finished
        self.rowIDs = usedIds
        self.latestSequence = latest
        self.pushes = pushes
    }

    // 历史只在存储的消息变化时构造。流式增字只生成末尾几行，正式回复到达后直接接管。
    func appendingTail(
        streamingKey: String?, streamingBubbles: [UserAgentBubbleDTO] = [],
        streamingCards: [UserAgentCardDTO] = [], outgoing: [AgentOutgoingMessage] = []
    ) -> Self {
        guard streamingKey != nil || !outgoing.isEmpty else { return self }
        var timeline = self
        if let key = streamingKey, !finishedTurns.contains(key) {
            let paragraphs = streamingBubbles.filter { $0.text.contains { !$0.isWhitespace } }
            if !paragraphs.isEmpty {
                let id = "agent_\(key)_0"
                let unique = rowIDs.contains(id) ? "stream_\(key)" : id
                timeline.streamingRowID = unique
                timeline.rows.append(.agentMessage(id: unique, paragraphs: paragraphs))
            }
            for card in streamingCards {
                let id = "card_\(key)_\(card.id)"
                timeline.rows.append(.agentCard(
                    id: rowIDs.contains(id) ? "stream_card_\(card.id)" : id, card: card, isLive: true
                ))
            }
        }
        for message in outgoing where !rowIDs.contains("user_\(message.id)") {
            timeline.rows.append(.outgoing(message))
        }
        return timeline
    }

    private static let timestamp = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    private static let seconds = Date.ISO8601FormatStyle()

    @MainActor private static func messageDate(_ raw: String) -> Date? {
        let format = raw.contains(".") ? timestamp : seconds
        return (try? format.parse(raw)) ?? FinanceFormat.parseISO(raw)
    }
}
