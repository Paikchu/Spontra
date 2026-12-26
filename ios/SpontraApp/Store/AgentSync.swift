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

/// 用户操作即时反映到界面，按顺序提交。每次应答后在服务器快照上重放尚未确认的操作。
struct AgentBriefingChanges {
    enum Action: Equatable {
        case read(String)
        case dismiss(String)
        case readAll

        func applying(to items: [UserBriefingItemDTO], at time: String) -> [UserBriefingItemDTO] {
            switch self {
            case .dismiss(let id):
                return items.filter { $0.id != id }
            case .read, .readAll:
                return items.map { item in
                    guard item.isUnread else { return item }
                    if case .read(let id) = self, item.id != id { return item }
                    var updated = item
                    updated.readAt = time
                    return updated
                }
            }
        }
    }

    private var queue: [(action: Action, time: String)] = []
    private(set) var confirmed: [UserBriefingItemDTO]?
    private(set) var revision = 0
    var next: Action? { queue.first?.action }

    mutating func enqueue(_ action: Action, current: [UserBriefingItemDTO], at time: String) -> [UserBriefingItemDTO] {
        if queue.isEmpty { confirmed = current }
        queue.append((action, time))
        revision += 1
        return action.applying(to: current, at: time)
    }

    /// nil 表示请求失败，只回滚失败动作，不清除后续乐观变更。
    mutating func finish(response: [UserBriefingItemDTO]?) -> [UserBriefingItemDTO] {
        precondition(!queue.isEmpty)
        queue.removeFirst()
        revision += 1
        let base = response ?? confirmed ?? []
        confirmed = queue.isEmpty ? nil : base
        return queue.reduce(base) { $1.action.applying(to: $0, at: $1.time) }
    }

    func acceptsSnapshot(startedAt version: Int) -> Bool {
        queue.isEmpty && revision == version
    }
}
