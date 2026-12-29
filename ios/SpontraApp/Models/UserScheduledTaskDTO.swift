import Foundation

/// 只保留列表需要的字段。任务标题由 UserAgent 根据实际保存的条件生成。
struct UserScheduledTaskDTO: Codable, Equatable, Sendable, Identifiable {
    struct Source: Codable, Equatable, Sendable {
        let kind: String
        let query: String?
    }

    struct Schedule: Codable, Equatable, Sendable {
        let kind: String
        let minutes: Int?
        let weekdays: [Int]?
        let time: String?
        let at: String?

        var frequency: String {
            switch kind {
            case "once":
                return "仅一次"
            case "interval":
                guard let minutes, minutes > 0 else { return "定期检查" }
                if minutes == 60 { return "每小时" }
                if minutes.isMultiple(of: 60) { return "每 \(minutes / 60) 小时" }
                return "每 \(minutes) 分钟"
            case "calendar":
                guard let weekdays, !weekdays.isEmpty else { return "每天" }
                let days = Set(weekdays.filter { (1...7).contains($0) })
                if days.count == 7 { return "每天" }
                if days == [1, 2, 3, 4, 5] { return "周一至周五" }
                if days == [6, 7] { return "周末" }
                let names = ["一", "二", "三", "四", "五", "六", "日"]
                return days.isEmpty ? "每周" : "每周" + days.sorted().map { names[$0 - 1] }.joined(separator: "、")
            default:
                return "定期检查"
            }
        }
    }

    let taskId: String
    let title: String
    let source: Source
    let schedule: Schedule
    let status: String
    let timezone: String
    let notify: String
    let stopAfterMatch: Bool
    let until: String?
    let nextRunAt: String?
    let lastRunAt: String?
    let lastNotifiedAt: String?
    let lastOutcome: String?

    var id: String { taskId }
    var isPaused: Bool { status == "paused" }

    var notificationRule: String {
        if source.kind == "reminder" { return "到时提醒" }
        let condition = notify == "always" ? "每次检查后通知" : "仅有新进展时通知"
        return stopAfterMatch && schedule.kind != "once" ? condition + "，首次命中后停止" : condition
    }

    var outcome: String? {
        switch lastOutcome {
        case "notified": "已发送提醒"
        case "quiet": "无新提醒"
        case "error": "检查或调度失败"
        default: nil
        }
    }

    func latestBriefing(in briefings: [UserBriefingItemDTO]) -> UserBriefingItemDTO? {
        guard let lastNotifiedAt else { return nil }
        return briefings.first {
            $0.eventKey?.hasPrefix("scheduled-task:\(id)_") == true && $0.analysisTopic == .companionAlerts
                && $0.createdAt >= lastNotifiedAt && $0.dismissedAt == nil && $0.threadItemUnavailable != true
        }
    }

    static func current(_ tasks: [Self]) -> [Self] {
        tasks.filter { $0.status == "active" || $0.status == "paused" }.sorted { lhs, rhs in
            if lhs.isPaused != rhs.isPaused { return !lhs.isPaused }
            // 服务端统一使用带毫秒的 UTC 时间。相同时按编号稳定排序。
            if lhs.nextRunAt == rhs.nextRunAt { return lhs.id < rhs.id }
            guard let first = lhs.nextRunAt else { return false }
            guard let second = rhs.nextRunAt else { return true }
            return first < second
        }
    }
}

extension UserAgentStateResponseDTO {
    // 旧版服务端和磁盘快照没有这个字段，不能据此断言没有任务。
    var currentTasks: [UserScheduledTaskDTO]? { scheduledTasks.map(UserScheduledTaskDTO.current) }
}

#if DEBUG
extension AgentPreviewFixtures {
    static var scheduledTasks: [UserScheduledTaskDTO] {
        guard let data = ProcessInfo.processInfo.environment["SPONTRA_PREVIEW_TASKS"]?.data(using: .utf8),
              let tasks = try? JSONDecoder().decode([UserScheduledTaskDTO].self, from: data) else { return [] }
        return UserScheduledTaskDTO.current(tasks)
    }
}
#endif
