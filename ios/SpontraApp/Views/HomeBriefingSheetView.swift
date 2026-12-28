import SwiftUI

enum HomeSheetSegment: String, CaseIterable, Identifiable {
    case briefings = "离线简报"
    case guardrails = "风控红线"
    var id: String { rawValue }
}

struct HomeBriefingSheetView: View {
    var unavailableBriefingId: String? = nil
    let locateInConversation: (UserBriefingItemDTO) -> Void

    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var segment: HomeSheetSegment = .briefings
    @State private var isAddingRule = false
    @State private var newRuleKind = "max_single_weight"
    @State private var newRuleTicker = ""
    @State private var newRuleThreshold = "25"
    @State private var isSavingRule = false

    private static let ruleKinds: [(id: String, label: String, needsTicker: Bool, isMacro: Bool, allowNegative: Bool, placeholder: String)] = [
        ("max_single_weight", "单票权重上限 (%)", false, false, false, "25"),
        ("max_underlying_weight", "单底层含期权上限 (%)", false, false, false, "30"),
        ("min_cash_pct", "现金比例下限 (%)", false, false, false, "15"),
        ("min_margin_excess", "保证金缓冲下限 ($)", false, false, false, "50000"),
        ("max_option_notional_pct", "期权名义杠杆上限 (%)", false, false, false, "40"),
        ("price_below", "个股跌破警戒价 ($)", true, false, false, "150"),
        ("price_above", "个股突破目标价 ($)", true, false, false, "220"),
        ("macro_curve_10y_2y_below", "10Y-2Y 利差跌破阈值 (bps)", false, true, true, "0"),
        ("macro_curve_10y_3m_below", "10Y-3M 利差跌破阈值 (bps)", false, true, true, "-25"),
        ("macro_hy_oas_above", "高收益信用利差突破 (bps)", false, true, false, "400"),
        ("macro_real_10y_above", "10Y 实际利率突破 (%)", false, true, false, "2.3"),
    ]

    private var availableRuleKinds: [(id: String, label: String, needsTicker: Bool, isMacro: Bool, allowNegative: Bool, placeholder: String)] {
        if store.agentHasPortfolioAccess {
            return Self.ruleKinds
        }
        return Self.ruleKinds.filter { $0.isMacro || $0.id == "price_below" || $0.id == "price_above" }
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 0) {
                Picker("视图切换", selection: $segment) {
                    ForEach(HomeSheetSegment.allCases) { item in
                        Text(segmentTitle(for: item)).tag(item)
                    }
                }
                .pickerStyle(.segmented)
                .sensoryFeedback(.selection, trigger: segment)
                .padding(.horizontal, 16)
                .padding(.vertical, 10)

                if segment == .briefings {
                    ScrollViewReader { proxy in
                        briefingsList.onAppear {
                            if let unavailableBriefingId {
                                proxy.scrollTo(unavailableBriefingId, anchor: .top)
                            }
                        }
                    }
                } else {
                    guardrailsList
                }
            }
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle(segment == .briefings ? "离线简报" : "个人风控红线")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    if segment == .briefings, !store.unreadAgentBriefings.isEmpty {
                        Button("全部已读") {
                            DesignTokens.notifySuccess()
                            store.markAllBriefingsRead()
                        }
                        .font(DesignTokens.Typography.rowTitle)
                    } else if segment == .guardrails {
                        Button {
                            if !availableRuleKinds.contains(where: { $0.id == newRuleKind }),
                               let first = availableRuleKinds.first {
                                newRuleKind = first.id
                                newRuleThreshold = first.placeholder
                            }
                            withAnimation(.easeOut(duration: 0.2)) {
                                isAddingRule.toggle()
                            }
                        } label: {
                            Image(systemName: isAddingRule ? "minus.circle" : "plus")
                        }
                        .accessibilityLabel("新增风控红线")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackTitle: "完成") { dismiss() }
                }
            }
        }
    }

    private var briefingsList: some View {
        List {
            if store.agentBriefings.isEmpty {
                ContentUnavailableView(
                    "暂无离线简报",
                    systemImage: "bell.slash",
                    description: Text("这里会汇总自选股和持仓公司的财报分析、业务报告，以及宏观和持仓提醒。")
                )
                .listRowBackground(Color.clear)
            } else {
                ForEach(store.agentBriefings) { item in
                    let unavailable = item.id == unavailableBriefingId
                    Button {
                        if item.analysisTopic != nil {
                            locateInConversation(item)
                            dismiss()
                            return
                        }
                        if case .threadItem = item.target {
                            if unavailable {
                                store.markBriefingRead(item)
                            } else {
                                locateInConversation(item)
                            }
                            dismiss()
                            return
                        }
                        store.markBriefingRead(item)
                        store.openBriefingTarget(item.target)
                        dismiss()
                    } label: {
                        VStack(alignment: .leading, spacing: 6) {
                            HStack(spacing: 6) {
                                if item.isUnread {
                                    Circle()
                                        .fill(item.severity == "high" ? DesignTokens.Colors.financialDown : DesignTokens.Colors.techBlue)
                                        .frame(width: 7, height: 7)
                                }
                                Text(item.categoryLabel)
                                    .font(DesignTokens.Typography.badge)
                                    .foregroundStyle(item.accentColor)
                                    .padding(.horizontal, 7)
                                    .padding(.vertical, 2)
                                    .background(item.accentColor.opacity(0.14), in: Capsule())

                                if let ticker = item.ticker, !ticker.isEmpty {
                                    Text(ticker)
                                        .font(DesignTokens.Typography.badgeNumeric)
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                }

                                Spacer()

                                Text(FinanceFormat.monthDayTime(item.createdAt))
                                    .font(DesignTokens.Typography.microNumeric)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }

                            Text(item.title)
                                .font(DesignTokens.Typography.rowTitleStrong)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .multilineTextAlignment(.leading)

                            Text(item.summary)
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(unavailable || item.isRiskBriefing ? nil : 2)
                                .multilineTextAlignment(.leading)
                            if unavailable {
                                Text("暂时无法定位到原消息")
                                    .font(DesignTokens.Typography.meta)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                if item.isUnread, case .threadItem = item.target {
                                    Text("点按标为已读")
                                        .font(DesignTokens.Typography.meta)
                                        .foregroundStyle(DesignTokens.Colors.techBlue)
                                }
                            }
                        }
                        .padding(.vertical, 4)
                    }
                    .buttonStyle(.plain)
                    .listRowBackground(DesignTokens.Colors.card)
                    .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                        Button(role: .destructive) {
                            store.markBriefingRead(item, dismiss: true)
                        } label: {
                            Label("隐藏", systemImage: "eye.slash")
                        }
                    }
                }
            }
        }
        .scrollContentBackground(.hidden)
    }

    private var guardrailsList: some View {
        List {
            PushSettingsSection(showsHeader: false)
                .listRowBackground(DesignTokens.Colors.card)

            if !store.agentHasPortfolioAccess {
                Section {
                    Text("当前账号尚未接入只读持仓连接，仅可添加和监控宏观预警红线；接入持仓后可配置单票与仓位红线。")
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .listRowBackground(DesignTokens.Colors.card)
            }

            if isAddingRule {
                addRuleSection
            }

            Section {
                if store.agentGuardrails.isEmpty {
                    VStack(alignment: .leading, spacing: 10) {
                        Text("尚未设定风控红线。你可以点左上角「+」手动添加，或让 Spontra 按你的组合生成建议。")
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Button {
                            let attachment: UserChatAttachmentDTO = store.agentHasPortfolioAccess
                                ? .init(kind: "guardrail_review", ticker: nil, label: "审查风控红线")
                                : .init(kind: "macro_monitor", ticker: nil, label: "当前宏观市场状态")
                            dismiss()
                            store.askAgent(
                                prompt: "帮我结合当前状态，建议几条最关键的风控红线阈值。",
                                attachments: [attachment],
                                autoSend: true
                            )
                        } label: {
                            Label("让 Spontra 建议风控红线", systemImage: "sparkles")
                                .font(DesignTokens.Typography.ctaLabel)
                                .foregroundStyle(DesignTokens.Colors.techBlue)
                                .frame(minHeight: 44, alignment: .leading)
                        }
                        .buttonStyle(.plain)
                    }
                    .listRowBackground(DesignTokens.Colors.card)
                } else {
                        ForEach(store.agentGuardrails) { rule in
                            HStack(spacing: 12) {
                                VStack(alignment: .leading, spacing: 4) {
                                    HStack(spacing: 6) {
                                        Text(rule.label)
                                            .font(DesignTokens.Typography.rowTitleStrong)
                                            .foregroundStyle(DesignTokens.Colors.textPrimary)

                                        if rule.isBreached {
                                            Text("已触发")
                                                .font(DesignTokens.Typography.badge)
                                                .foregroundStyle(DesignTokens.Colors.financialDown)
                                                .padding(.horizontal, 6)
                                                .padding(.vertical, 2)
                                                .background(DesignTokens.Colors.financialDown.opacity(0.16), in: Capsule())
                                        }
                                    }

                                    if let obs = rule.lastObservedValue {
                                        Text("最新观测：\(formatObserved(obs, unit: rule.unit))")
                                            .font(DesignTokens.Typography.metaNumeric)
                                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    }
                                }

                                Spacer()

                                Toggle(rule.label, isOn: Binding(
                                    get: { rule.enabled },
                                    set: { next in
                                        Task {
                                            await store.saveGuardrail(
                                                UserRiskGuardrailInputDTO(
                                                    ruleId: rule.ruleId,
                                                    kind: rule.kind,
                                                    ticker: rule.ticker,
                                                    label: rule.label,
                                                    threshold: rule.threshold,
                                                    enabled: next
                                                )
                                            )
                                        }
                                    }
                                ))
                                .labelsHidden()
                                .accessibilityLabel("启用\(rule.label)")
                            }
                            .listRowBackground(DesignTokens.Colors.card)
                            .swipeActions(edge: .trailing, allowsFullSwipe: true) {
                                Button(role: .destructive) {
                                    Task { await store.deleteGuardrail(rule.ruleId) }
                                } label: {
                                    Label("删除", systemImage: "trash")
                                }
                            }
                        }
                    }
                } header: {
                    Text("自动监控规则（持仓与宏观数据更新时自动评估）")
                }
        }
        .scrollContentBackground(.hidden)
    }

    private var addRuleSection: some View {
        let kinds = availableRuleKinds
        let meta = kinds.first(where: { $0.id == newRuleKind }) ?? kinds[0]
        let trimmedTicker = newRuleTicker.trimmingCharacters(in: .whitespacesAndNewlines)
        let missingRequiredTicker = meta.needsTicker && trimmedTicker.isEmpty
        return Section("新增风控红线") {
            Picker("规则类型", selection: $newRuleKind) {
                ForEach(kinds, id: \.id) { item in
                    Text(item.label).tag(item.id)
                }
            }

            if meta.needsTicker || newRuleKind == "max_single_weight" || newRuleKind == "max_underlying_weight" {
                TextField(meta.needsTicker ? "标的代码（必填）" : "指定标的代码（留空则监控全组合）", text: $newRuleTicker)
                    .textInputAutocapitalization(.characters)
                    .autocorrectionDisabled(true)
            }

            TextField("阈值（如 \(meta.placeholder)）", text: $newRuleThreshold)
                .keyboardType(meta.allowNegative ? .numbersAndPunctuation : .decimalPad)

            Button {
                submitNewRule()
            } label: {
                HStack {
                    Spacer()
                    if isSavingRule { ProgressView().controlSize(.small) }
                    Text("保存并启用")
                        .font(DesignTokens.Typography.ctaLabel)
                    Spacer()
                }
            }
            .disabled(isSavingRule || missingRequiredTicker || Double(newRuleThreshold.trimmingCharacters(in: .whitespaces)) == nil)
        }
        .listRowBackground(DesignTokens.Colors.card)
    }

    private func submitNewRule() {
        let meta = availableRuleKinds.first(where: { $0.id == newRuleKind }) ?? availableRuleKinds[0]
        let ticker = newRuleTicker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !(meta.needsTicker && ticker.isEmpty) else { return }
        guard let value = Double(newRuleThreshold.trimmingCharacters(in: .whitespaces)) else { return }
        isSavingRule = true
        Task {
            defer { isSavingRule = false }
            let input = UserRiskGuardrailInputDTO(
                ruleId: nil,
                kind: newRuleKind,
                ticker: ticker.isEmpty ? nil : ticker,
                label: nil,
                threshold: value,
                enabled: true
            )
            if await store.saveGuardrail(input) {
                DesignTokens.notifySuccess()
                newRuleTicker = ""
                withAnimation(.easeOut(duration: 0.2)) {
                    isAddingRule = false
                }
            }
        }
    }

    private func segmentTitle(for item: HomeSheetSegment) -> String {
        switch item {
        case .briefings:
            let unread = store.unreadAgentBriefings.count
            return unread > 0 ? "\(item.rawValue) (\(unread))" : item.rawValue
        case .guardrails:
            let breached = store.breachedGuardrailsCount
            return breached > 0 ? "\(item.rawValue) (\(breached))" : item.rawValue
        }
    }

    private func formatObserved(_ value: Double, unit: String) -> String {
        switch unit {
        case "pct": String(format: "%.1f%%", value)
        case "usd": FinanceFormat.currency(value, code: "USD")
        case "bps": String(format: "%.0f bps", value)
        default: FinanceFormat.price(value)
        }
    }
}

extension UserBriefingItemDTO {
    var accentColor: Color {
        if severity == "high" || category == "guardrail_breach" {
            return DesignTokens.Colors.financialDown
        }
        if category == "research" || category == "filing" || category == "valuation" {
            return DesignTokens.Colors.techCyan
        }
        return DesignTokens.Colors.techBlue
    }
}
