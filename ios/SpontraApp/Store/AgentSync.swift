import Foundation

/// 仅分页读取可以推进持久化游标。SSE 回执、历史回填和响应中的 lastSeq 都不保证中间消息已读到。
struct AgentSyncWindow {
    let items: [UserThreadItemDTO]
    let cursor: Int
    let state: UserAgentStateResponseDTO

    @MainActor
    static func read(
        after cursor: Int,
        refresh: Bool,
        fetch: (Int, Int) async throws -> UserAgentStateResponseDTO
    ) async throws -> Self {
        let pageSize = 100
        try Task.checkCancellation()
        var state = try await fetch(refresh ? 0 : cursor, pageSize)
        try Task.checkCancellation()
        // 冷启动刷新最近一页。如果旧游标与最新窗口之间断开，必须从旧游标顺序补齐。
        if refresh, cursor > 0, let first = state.items.first, first.seq - 1 > cursor {
            state = try await fetch(cursor, pageSize)
            try Task.checkCancellation()
        }

        var items = state.items
        var through = max(cursor, items.last?.seq ?? 0)
        // 给单次同步设上限。积压更多时下轮从实际读到的位置继续，不把服务端末尾误记为已同步。
        let goal = state.lastSeq
        var pages = 1
        while through > cursor, through < goal, state.items.count == pageSize, pages < 6 {
            let next = try await fetch(through, pageSize)
            try Task.checkCancellation()
            guard let end = next.items.last?.seq, end > through else { break }
            items.append(contentsOf: next.items)
            through = end
            state = next
            pages += 1
        }
        return Self(items: items, cursor: through, state: state)
    }
}

/// 仅确认实际看到的消息。请求串行提交，每次应答后在服务器快照上重放待确认的已读回执。
struct AgentBriefingChanges {
    struct Read {
        let id: String
        let time: String

        func applying(to items: [UserBriefingItemDTO]) -> [UserBriefingItemDTO] {
            guard let index = items.firstIndex(where: { $0.id == id && $0.isUnread }) else { return items }
            var updated = items
            updated[index].readAt = time
            return updated
        }
    }

    private var queue: [Read] = []
    private(set) var confirmed: [UserBriefingItemDTO]?
    private(set) var revision = 0
    var nextID: String? { queue.first?.id }
    func contains(_ id: String) -> Bool { queue.contains { $0.id == id } }

    mutating func enqueue(_ read: Read, current: [UserBriefingItemDTO]) -> [UserBriefingItemDTO] {
        if queue.isEmpty { confirmed = current }
        queue.append(read)
        revision += 1
        return read.applying(to: current)
    }

    /// nil 表示请求失败，只回滚失败动作，不清除后续乐观变更。
    mutating func finish(response: [UserBriefingItemDTO]?) -> [UserBriefingItemDTO] {
        precondition(!queue.isEmpty)
        queue.removeFirst()
        revision += 1
        let base = response ?? confirmed ?? []
        confirmed = queue.isEmpty ? nil : base
        return queue.reduce(base) { $1.applying(to: $0) }
    }

    func acceptsSnapshot(startedAt version: Int) -> Bool {
        queue.isEmpty && revision == version
    }
}
