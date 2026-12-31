import SwiftUI

struct HomeScheduledTasksView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let showBriefing: (UserBriefingItemDTO) -> Void

    var body: some View {
        NavigationStack {
            Group {
                if let tasks = store.agentScheduledTasks, !tasks.isEmpty {
                    ScheduledTaskList(tasks: tasks, cached: store.agentTaskSyncFailed, briefings: store.agentBriefings) { item in
                        showBriefing(item)
                        dismiss()
                    }
                    .refreshable { await store.loadAgentState() }
                } else if store.agentTaskSyncFailed {
                    ContentUnavailableView {
                        Label("暂时无法获取任务", systemImage: "arrow.triangle.2.circlepath")
                    } description: {
                        Text("请稍后再试。")
                    } actions: {
                        SpontraRetryAction("重新加载", style: .bordered) { Task { await store.loadAgentState() } }
                    }
                } else if store.agentScheduledTasks == nil {
                    ProgressView("正在获取任务…")
                } else {
                    EmptyScheduledTasks {
                        dismiss()
                        store.shouldFocusHomeComposer = true
                    }
                }
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity)
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle("定时任务")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackTitle: "完成") { dismiss() }
                }
            }
        }
        .task { await store.loadAgentState() }
    }
}

private struct EmptyScheduledTasks: View {
    let focusChat: () -> Void

    var body: some View {
        ContentUnavailableView {
            Label("暂无定时任务", systemImage: "clock")
        } description: {
            Text("在主页告诉 Spontra 你想跟踪什么，比如“每周一早上九点告诉我十年期美债收益率”。")
        } actions: {
            Button("回到对话", action: focusChat)
        }
    }
}

private struct ScheduledTaskList: View {
    let tasks: [UserScheduledTaskDTO]
    let cached: Bool
    let briefings: [UserBriefingItemDTO]
    let showBriefing: (UserBriefingItemDTO) -> Void

    var body: some View {
        List {
            if cached {
                Label("刷新失败，以下为上次同步的任务", systemImage: "exclamationmark.circle")
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.financialShift)
                    .listRowBackground(Color.clear)
            }
            section("跟踪中", tasks.filter { !$0.isPaused })
            section("已暂停", tasks.filter(\.isPaused))
        }
        .listStyle(.insetGrouped)
        .scrollContentBackground(.hidden)
        .accessibilityIdentifier("home.scheduledTasks.list")
    }

    @ViewBuilder
    private func section(_ title: String, _ items: [UserScheduledTaskDTO]) -> some View {
        if !items.isEmpty {
            Section {
                ForEach(items) { task in
                    ScheduledTaskRow(task: task, briefing: task.latestBriefing(in: briefings), showBriefing: showBriefing)
                        .listRowBackground(DesignTokens.Colors.card)
                }
            } header: {
                Text("\(title) · \(items.count)")
                    .font(DesignTokens.Typography.sectionEyebrow)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
        }
    }
}

private struct ScheduledTaskRow: View {
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    let task: UserScheduledTaskDTO
    let briefing: UserBriefingItemDTO?
    let showBriefing: (UserBriefingItemDTO) -> Void

    private var icon: String {
        switch task.source.kind {
        case "price": "chart.line.uptrend.xyaxis"
        case "sec": "doc.text"
        case "macro": "chart.bar.xaxis"
        case "web": "globe"
        case "reminder": "bell"
        default: "clock"
        }
    }

    @ViewBuilder
    private var scheduleLabel: some View {
        let frequency = task.schedule.frequency
        if !task.isPaused, let next = task.nextRunAt {
            let action = task.lastOutcome == "error" ? "重试" : task.source.kind == "reminder" ? "提醒" : "检查"
            let when = "\(task.formattedTime(next)) \(action)" + task.timezoneSuffix
            ViewThatFits(in: .horizontal) {
                Text("\(frequency) · \(when)").fixedSize(horizontal: true, vertical: true)
                VStack(alignment: .leading, spacing: 3) {
                    Text(frequency)
                    Text(when)
                }
            }
        } else if let time = task.schedule.time {
            Text("\(frequency) \(time)\(task.timezoneSuffix)")
        } else {
            Text(frequency)
        }
    }

    var body: some View {
        DisclosureGroup {
            VStack(alignment: .leading, spacing: 12) {
                if let query = task.source.query {
                    LabeledContent("检索词", value: query)
                }
                if task.source.kind == "price" {
                    LabeledContent("行情范围", value: "常规交易时段报价")
                }
                if let time = task.schedule.time {
                    LabeledContent("计划时间", value: "\(task.schedule.frequency) \(time)")
                } else if let at = task.schedule.at {
                    LabeledContent("计划时间", value: task.formattedTime(at))
                }
                LabeledContent("提醒方式", value: task.notificationRule)
                if let last = task.lastRunAt {
                    LabeledContent("上次检查", value: [task.formattedTime(last), task.outcome].compactMap { $0 }.joined(separator: " · "))
                } else if task.source.kind != "reminder" {
                    LabeledContent("上次检查", value: "尚未执行")
                }
                if let notified = task.lastNotifiedAt {
                    LabeledContent("上次提醒", value: task.formattedTime(notified))
                }
                if let until = task.until {
                    LabeledContent("截止时间", value: task.formattedTime(until))
                }
                LabeledContent("任务编号") {
                    Text(task.taskId).textSelection(.enabled)
                }
                if let briefing {
                    Button {
                        showBriefing(briefing)
                    } label: {
                        Label("查看最近提醒", systemImage: "bell")
                            .font(DesignTokens.Typography.bodyCompactEmphasis)
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .font(DesignTokens.Typography.bodyCompactNumeric)
            .foregroundStyle(DesignTokens.Colors.textPrimary)
            .padding(.vertical, 6)
        } label: {
            HStack(alignment: .top, spacing: 12) {
                if !dynamicTypeSize.isAccessibilitySize {
                    let accent = task.isPaused ? DesignTokens.Colors.textSecondary : DesignTokens.Colors.techBlue
                    Image(systemName: icon)
                        .scaledFont(size: 16, relativeTo: .callout, weight: .medium)
                        .foregroundStyle(accent)
                        .frame(width: 34, height: 34)
                        .background(accent.opacity(0.09), in: Circle())
                        .accessibilityHidden(true)
                }
                VStack(alignment: .leading, spacing: 5) {
                    Text(task.title)
                        .font(DesignTokens.Typography.cardTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    scheduleLabel
                        .font(DesignTokens.Typography.bodyCompactNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    if task.lastOutcome == "error" {
                        Text("上次检查或调度失败")
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(DesignTokens.Colors.financialShift)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.vertical, 7)
            .accessibilityElement(children: .combine)
        }
        .tint(DesignTokens.Colors.textTertiary)
    }
}

#if DEBUG
#Preview("定时任务") {
    let example = UserScheduledTaskDTO(
        taskId: "tsk_123456789abc", title: "美债 10 年期收益率高于 4.5%",
        source: .init(kind: "macro", query: nil),
        schedule: .init(kind: "calendar", minutes: nil, weekdays: [1, 2, 3, 4, 5], time: "09:00", at: nil),
        status: "active", timezone: "America/New_York", notify: "on_change", stopAfterMatch: false,
        until: nil, nextRunAt: AgentPreviewFixtures.iso(minutesAgo: -60),
        lastRunAt: AgentPreviewFixtures.iso(minutesAgo: 60), lastNotifiedAt: nil, lastOutcome: "quiet"
    )
    ScheduledTaskList(tasks: [example], cached: false, briefings: [], showBriefing: { _ in })
        .background(DesignTokens.Colors.canvas)
}

#Preview("暂无定时任务") {
    EmptyScheduledTasks {}
        .background(DesignTokens.Colors.canvas)
}
#endif

private extension UserScheduledTaskDTO {
    var zone: TimeZone { TimeZone(identifier: timezone) ?? .current }

    var timezoneSuffix: String {
        guard zone != .current else { return "" }
        let name = zone.localizedName(for: .shortGeneric, locale: Locale(identifier: "zh_CN")) ?? timezone
        return "（\(name)）"
    }

    @MainActor
    func formattedTime(_ raw: String) -> String {
        guard let date = FinanceFormat.parseISO(raw) else { return "时间待确认" }
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        let format = Date.FormatStyle(date: .omitted, time: .shortened, locale: Locale(identifier: "zh_CN"), timeZone: zone)
        if calendar.isDateInToday(date) { return "今天 " + date.formatted(format) }
        if calendar.isDateInTomorrow(date) { return "明天 " + date.formatted(format) }
        if calendar.isDateInYesterday(date) { return "昨天 " + date.formatted(format) }
        let dated = format.month().day()
        return date.formatted(calendar.isDate(date, equalTo: Date(), toGranularity: .year) ? dated : dated.year())
    }
}
