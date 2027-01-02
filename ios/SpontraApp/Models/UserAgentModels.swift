import Foundation

struct UserChatAttachmentDTO: Codable, Equatable, Sendable, Identifiable {
    let kind: String
    let ticker: String?
    let label: String

    var id: String { "\(kind):\(ticker ?? ""):\(label)" }

    var displayLabel: String {
        guard kind == "onboarding_choice" else { return label }
        // The user's bubble already contains the option. Only display its category here.
        switch label.prefix(while: { $0 != ":" }) {
        case "style": return "投资方式"
        case "horizon": return "持有周期"
        case "risk": return "风险偏好"
        case "cadence": return "汇报频率"
        default: return "投资偏好"
        }
    }
}

struct UserChatReplyDTO: Codable, Equatable, Sendable {
    let itemId: String
    let role: String
    let text: String

    var requiresPortfolioAccess: Bool { itemId.hasPrefix("news_") }
}

struct UserChatMessageRequest: Encodable, Sendable {
    let clientMessageId: String
    let text: String
    let attachments: [UserChatAttachmentDTO]
    let replyToItemId: String?
}

struct UserAgentBubbleDTO: Codable, Equatable, Sendable, Identifiable {
    let bubbleId: String
    let text: String
    let emphasis: String?

    var id: String { bubbleId }
    var isMuted: Bool { emphasis == "muted" }
}

/// 只解码进度协议的展示字段，工具参数、原始标签及模型输出均不参与顶栏渲染。
struct UserAgentProgressDTO: Codable, Equatable, Sendable {
    enum Phase: String, Codable, Sendable {
        case waiting, checking, preparing, requesting, thinking, tool, analyzing, writing, layout
        case delegating, retrying, finishing, planning, collecting, drafting, reviewing, revising

        var isResearch: Bool {
            switch self {
            case .planning, .collecting, .analyzing, .drafting, .reviewing, .revising: true
            default: false
            }
        }
    }

    let phase: Phase
    let title: String
    let compactTitle: String

    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        phase = try values.decode(Phase.self, forKey: .phase)
        func caption(_ key: CodingKeys, limit: Int) throws -> String {
            let value = try values.decode(String.self, forKey: key)
            guard (1...limit).contains(value.utf16.count),
                  value == value.trimmingCharacters(in: .whitespacesAndNewlines),
                  value.rangeOfCharacter(from: CharacterSet.controlCharacters.union(.newlines)) == nil else {
                throw DecodingError.dataCorruptedError(forKey: key, in: values, debugDescription: "进度标签无效")
            }
            return value
        }
        title = try caption(.title, limit: 18)
        compactTitle = try caption(.compactTitle, limit: 8)
    }
}

enum AgentActivity: Equatable {
    case syncing, sending, understanding, processing, writing, stopping, tool(String), research(Int)
    case reported(UserAgentProgressDTO)

    var compactTitle: String {
        switch self {
        case .tool("read_sec_filing"): "核对 SEC 原文"
        case .research: "等待研究结果"
        case .reported(let progress): progress.compactTitle
        default: title.hasPrefix("正在") ? String(title.dropFirst(2)) : title
        }
    }

    var title: String {
        switch self {
        case .syncing: "正在同步对话"
        case .sending: "正在发送"
        case .understanding: "正在理解问题"
        case .processing: "正在处理"
        case .writing: "正在回复"
        case .stopping: "正在停止生成"
        case .reported(let progress): progress.title
        case .research(let count): count == 1 ? "等待研究结果" : "\(count) 项研究待完成"
        case .tool(let name):
            switch name {
            case "get_portfolio_snapshot": "正在核对持仓"
            case "read_company_research": "正在查阅公司资料"
            case "read_sec_filing": "正在核对 SEC 申报原文"
            case "read_research_report": "正在阅读研报"
            case "read_macro_monitor": "正在查询宏观数据"
            case "manage_scheduled_task": "正在核对定时任务"
            case "manage_risk_guardrails": "正在检查风险限额"
            case "simulate_position_change": "正在模拟调仓"
            case "attach_report_card": "正在整理报告"
            case "web_search": "正在搜索财经资讯"
            case "web_fetch": "正在阅读网页"
            case "save_investment_profile": "正在保存投资偏好"
            case "manage_watchlist": "正在处理自选股"
            case "prompt_brokerage_connection": "正在准备券商连接"
            case "present_onboarding_choices": "正在整理选项"
            case "deep_research": "正在启动深度研究"
            default: "正在处理"
            }
        }
    }
}

struct UserToolStepDTO: Decodable, Equatable, Sendable {
    var toolName: String? = nil
    let label: String
    let status: String
}

/// 每条消息独立跟踪。工具可以并行，甚至同时调用多次同一个工具。
struct AgentTurnProgress {
    private var runningTools: [String] = []
    private var serverReported = false
    private(set) var activity: AgentActivity = .sending

    mutating func receive(_ event: UserAgentSseEventDTO) {
        switch event {
        case .progress(let progress):
            serverReported = true
            runningTools.removeAll()
            activity = progress.map(AgentActivity.reported) ?? .processing
        case _ where serverReported:
            // 兼容事件仍用于接收回执、正文与卡片，不能覆盖后端已确认的阶段。
            break
        case .ack:
            activity = .processing
        case .toolStatus(let step):
            let name = step.toolName ?? ""
            switch step.status {
            case "running":
                runningTools.append(name)
            case "done", "error":
                if let index = runningTools.firstIndex(of: name) { runningTools.remove(at: index) }
            default:
                return
            }
            switch runningTools.last {
            case "financial_guard": activity = .understanding
            case let tool?: activity = .tool(tool)
            case nil: activity = .processing
            }
        case .bubbleDelta, .bubbleDone, .card:
            if runningTools.isEmpty { activity = .writing }
        case .systemSync, .guardBlocked, .done, .error:
            break
        }
    }
}

enum UserBriefingTargetDTO: Codable, Equatable, Sendable {
    case researchPublication(publicationId: String, skillId: String, ticker: String, accessionNumber: String?)
    case filing(ticker: String, filingKey: String, accessionNumber: String?)
    case valuation(ticker: String)
    case companyStream(ticker: String)
    case privateResearch(reportId: String)
    case marketReport(researchKind: String, reportId: String)
    case macroStage(focusTab: String?, seriesId: String?, signalId: String?)
    case portfolio
    case threadItem(threadItemId: String)

    // 保留服务端及旧缓存的 macro_stage 元数据。宏观分析直接在对话和预警卡中阅读。
    var hasDetailDestination: Bool {
        if case .macroStage = self { return false }
        return true
    }

    private enum CodingKeys: String, CodingKey {
        case kind, publicationId, skillId, ticker, filingKey, accessionNumber, researchKind, reportId, focusTab, seriesId, signalId, threadItemId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "research_publication":
            self = .researchPublication(
                publicationId: try c.decode(String.self, forKey: .publicationId),
                skillId: try c.decodeIfPresent(String.self, forKey: .skillId) ?? "earnings",
                ticker: try c.decode(String.self, forKey: .ticker),
                accessionNumber: try c.decodeIfPresent(String.self, forKey: .accessionNumber)
            )
        case "filing":
            self = .filing(
                ticker: try c.decode(String.self, forKey: .ticker),
                filingKey: try c.decode(String.self, forKey: .filingKey),
                accessionNumber: try c.decodeIfPresent(String.self, forKey: .accessionNumber)
            )
        case "valuation":
            self = .valuation(ticker: try c.decode(String.self, forKey: .ticker))
        case "company_stream":
            self = .companyStream(ticker: try c.decode(String.self, forKey: .ticker))
        case "private_research":
            self = .privateResearch(reportId: try c.decode(String.self, forKey: .reportId))
        case "market_report":
            self = .marketReport(
                researchKind: try c.decodeIfPresent(String.self, forKey: .researchKind) ?? "macro",
                reportId: try c.decode(String.self, forKey: .reportId)
            )
        case "macro_stage":
            self = .macroStage(
                focusTab: try c.decodeIfPresent(String.self, forKey: .focusTab),
                seriesId: try c.decodeIfPresent(String.self, forKey: .seriesId),
                signalId: try c.decodeIfPresent(String.self, forKey: .signalId)
            )
        case "thread_item":
            self = .threadItem(threadItemId: try c.decode(String.self, forKey: .threadItemId))
        default:
            self = .portfolio
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .researchPublication(let publicationId, let skillId, let ticker, let accessionNumber):
            try c.encode("research_publication", forKey: .kind)
            try c.encode(publicationId, forKey: .publicationId)
            try c.encode(skillId, forKey: .skillId)
            try c.encode(ticker, forKey: .ticker)
            try c.encodeIfPresent(accessionNumber, forKey: .accessionNumber)
        case .filing(let ticker, let filingKey, let accessionNumber):
            try c.encode("filing", forKey: .kind)
            try c.encode(ticker, forKey: .ticker)
            try c.encode(filingKey, forKey: .filingKey)
            try c.encodeIfPresent(accessionNumber, forKey: .accessionNumber)
        case .valuation(let ticker):
            try c.encode("valuation", forKey: .kind)
            try c.encode(ticker, forKey: .ticker)
        case .companyStream(let ticker):
            try c.encode("company_stream", forKey: .kind)
            try c.encode(ticker, forKey: .ticker)
        case .privateResearch(let reportId):
            try c.encode("private_research", forKey: .kind)
            try c.encode(reportId, forKey: .reportId)
        case .marketReport(let researchKind, let reportId):
            try c.encode("market_report", forKey: .kind)
            try c.encode(researchKind, forKey: .researchKind)
            try c.encode(reportId, forKey: .reportId)
        case .macroStage(let focusTab, let seriesId, let signalId):
            try c.encode("macro_stage", forKey: .kind)
            try c.encodeIfPresent(focusTab, forKey: .focusTab)
            try c.encodeIfPresent(seriesId, forKey: .seriesId)
            try c.encodeIfPresent(signalId, forKey: .signalId)
        case .portfolio:
            try c.encode("portfolio", forKey: .kind)
        case .threadItem(let threadItemId):
            try c.encode("thread_item", forKey: .kind)
            try c.encode(threadItemId, forKey: .threadItemId)
        }
    }
}

struct UserBriefingItemDTO: Codable, Equatable, Sendable, Identifiable {
    let briefingId: String
    var eventKey: String? = nil
    let category: String
    let severity: String
    let title: String
    let summary: String
    let ticker: String?
    let target: UserBriefingTargetDTO
    let threadItemId: String?
    var threadSeq: Int? = nil
    var threadItemUnavailable: Bool? = nil
    var readAt: String?
    let dismissedAt: String?
    let createdAt: String

    var id: String { briefingId }
    var isUnread: Bool { readAt == nil }
    var isMacroBriefing: Bool {
        category == "macro_signal" || (category == "guardrail_breach" && eventKey?.hasPrefix("macro-guardrail:") == true)
    }

    var isBrokerDisconnectionNotice: Bool {
        guard category == "portfolio_risk", let eventKey else { return false }
        return eventKey.hasPrefix("broker-disabled:") || eventKey.hasPrefix("initial-broker-disabled:")
    }

    var analysisTopic: PushTopic? {
        guard let id = conversationItemId else { return nil }
        if isMacroBriefing { return .macroSignal }
        if id.hasPrefix("cmp_"), id != "cmp_" { return .companionAlerts }
        guard category == "market", id.hasPrefix("news_"), id != "news_",
              case .threadItem(let targetId) = target,
              targetId.trimmingCharacters(in: .whitespacesAndNewlines) == id else { return nil }
        return .portfolioNews
    }

    // 对话定位使用独立的消息 ID。旧缓存只有 target。
    var conversationItemId: String? {
        if let id = threadItemId?.trimmingCharacters(in: .whitespacesAndNewlines), !id.isEmpty {
            return id
        }
        guard case .threadItem(let rawId) = target else { return nil }
        let id = rawId.trimmingCharacters(in: .whitespacesAndNewlines)
        return id.isEmpty ? nil : id
    }

    // 旧服务端曾把首次持仓诊断、连接失效简报都关联到没有风险正文的欢迎语。
    func isUnrelatedWelcome(_ item: UserThreadItemDTO?) -> Bool {
        guard category == "portfolio_risk", let item, item.id == conversationItemId,
              item.cards.isEmpty, !item.bubbles.isEmpty else { return false }
        return item.bubbles.allSatisfy { $0.id == "welcome_1" || $0.id == "welcome_2" }
    }

    var categoryLabel: String {
        switch category {
        case "research": "研究报告"
        case "filing": "新财报"
        case "valuation": "估值更新"
        case "guardrail_breach": "红线预警"
        case "portfolio_risk": "仓位简报"
        case "macro_signal": "宏观预警"
        case "technical_signal": "技术信号"
        case "earnings_preview": "财报前瞻"
        case "option_alert": "期权提醒"
        case "digest": "定期复盘"
        case "market" where eventKey?.hasPrefix("scheduled-task:") == true: "定时任务"
        case "market": analysisTopic == .portfolioNews ? "持仓新闻" : "市场研报"
        default: "简报"
        }
    }
}

struct UserRiskGuardrailDTO: Codable, Equatable, Sendable, Identifiable {
    let ruleId: String
    let kind: String
    let ticker: String?
    let label: String
    let threshold: Double
    let unit: String
    let enabled: Bool
    let lastState: String
    let lastObservedValue: Double?

    var id: String { ruleId }
    var isBreached: Bool { enabled && lastState == "breached" }
}

struct UserRiskGuardrailInputDTO: Codable, Equatable, Sendable {
    let ruleId: String?
    let kind: String
    let ticker: String?
    let label: String?
    let threshold: Double
    let enabled: Bool?
}

struct RebalanceActionInputDTO: Codable, Equatable, Sendable, Identifiable {
    let ticker: String
    let positionId: String?
    let action: String
    let value: Double

    var id: String { "\(ticker):\(positionId ?? ""):\(action):\(value)" }
}

struct RebalanceMetricsSnapshotDTO: Codable, Equatable, Sendable {
    let netExposure: Double
    let cashWeightPct: Double
    let top1WeightPct: Double
    let leverageRatio: Double
}

struct RebalanceStressComparisonDTO: Codable, Equatable, Sendable, Identifiable {
    let scenarioId: String
    let label: String
    let beforeDrawdownPct: Double
    let afterDrawdownPct: Double
    let deltaPnl: Double

    var id: String { scenarioId }
}

struct RebalanceSimulationResultDTO: Codable, Equatable, Sendable {
    let baseCurrency: String
    let actions: [RebalanceActionInputDTO]
    let before: RebalanceMetricsSnapshotDTO
    let after: RebalanceMetricsSnapshotDTO
    let stressComparison: [RebalanceStressComparisonDTO]
}

struct RebalanceSimCardDTO: Codable, Equatable, Sendable {
    var ui: ChatSurfaceMessage? = nil
    let cardId: String
    let title: String
    let simulation: RebalanceSimulationResultDTO
    let editable: Bool
}

struct GuardrailProposalCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let title: String
    let rationale: String
    let guardrail: UserRiskGuardrailInputDTO
    let decision: String

    var confirmation: UserRiskGuardrailInputDTO {
        guard guardrail.ruleId == nil else { return guardrail }
        // Before proposal IDs were persisted, each historical card still had a stable ID.
        return .init(ruleId: "gr_proposal_" + cardId, kind: guardrail.kind, ticker: guardrail.ticker,
                     label: guardrail.label, threshold: guardrail.threshold, enabled: guardrail.enabled)
    }
}

struct PrivateResearchReport: Decodable, Sendable, Identifiable {
    struct Finding: Decodable, Sendable {
        let heading: String
        let analysis: String
        let refs: [Int]
    }

    struct ResearchTest: Decodable, Sendable {
        let claim: String
        let test: String
        let refute: String
    }

    struct Impact: Decodable, Sendable {
        struct Input: Decodable, Sendable {
            let key: String
            let label: String
            let unit: String
            let base: Double
            let stress: Double
            let baseRef: Int?
            let stressRef: Int?
            let basis: String
        }
        let target: String
        let horizon: String
        let metric: String
        let unit: String
        let mechanism: String
        let transmission: String?
        let formula: String
        let inputs: [Input]
        let base: Double
        let stress: Double
        let change: Double
        let changePct: Double?
        let limit: String
    }

    struct Source: Decodable, Sendable, Identifiable {
        let id: Int
        let ticker: String
        let form: String
        let filingDate: String
        let reportDate: String
        let accessionNumber: String
        let url: URL
        let text: String

        var kind: String? = nil
        var title: String? = nil
        var retrievedAt: String? = nil

        var sourceLabel: String {
            let site = url.host ?? ""
            switch kind {
            case "web": return [site, reportDate.isEmpty ? "采集于 " + String((retrievedAt ?? "").prefix(10)) : reportDate]
                .joined(separator: " · ")
            case "transcript": return "\(ticker) · 电话会资料 · \(reportDate)"
            default: return "\(ticker) · \(form) · \(reportDate)"
            }
        }

        var original: URL? {
            guard url.scheme == "https", let host = url.host?.lowercased(), url.user == nil, url.password == nil,
                  url.port == nil else { return nil }
            if kind == "web" || kind == "transcript" {
                guard host.contains("."), !host.contains(":"), host.last?.isNumber == false,
                      ![".local", ".internal", ".localhost", ".test", ".invalid", ".sec.gov"].contains(where: host.hasSuffix),
                      host != "sec.gov" else { return nil }
                return url
            }
            guard host == "www.sec.gov", url.path.hasPrefix("/Archives/edgar/data/"),
                  url.path.contains("/" + accessionNumber.replacingOccurrences(of: "-", with: "") + "/") else { return nil }
            return url
        }
    }

    let id: String
    let title: String
    let asOf: String
    let summary: String
    let findings: [Finding]
    let tests: [ResearchTest]?
    let impact: Impact?
    let counterpoint: Finding
    let unknowns: String
    let watch: String
    let sources: [Source]
    let gaps: [String]
}

struct ReportLinkCardDTO: Codable, Equatable, Sendable {
    var composition: ChatSurfaceMessage? = nil
    var impactPreview: ImpactPreview? = nil
    var ui: ChatSurfaceMessage? = nil
    let cardId: String
    let badge: String
    let title: String
    let summary: String
    let ticker: String?
    let publishedAt: String?
    let target: UserBriefingTargetDTO
}

// A malformed optional chart must never make the private report or the timeline unreadable.
extension ReportLinkCardDTO {
    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        cardId = try c.decode(String.self, forKey: .cardId)
        badge = try c.decode(String.self, forKey: .badge)
        title = try c.decode(String.self, forKey: .title)
        ticker = try c.decodeIfPresent(String.self, forKey: .ticker)
        publishedAt = try c.decodeIfPresent(String.self, forKey: .publishedAt)
        target = try c.decode(UserBriefingTargetDTO.self, forKey: .target)
        if case .privateResearch(let id) = target {
            summary = ""
            if cardId == id {
                composition = try? c.decode(ChatSurfaceMessage.self, forKey: .composition)
                impactPreview = try? c.decode(ImpactPreview.self, forKey: .impactPreview)
                ui = try? c.decode(ChatSurfaceMessage.self, forKey: .ui)
            }
        } else {
            summary = try c.decode(String.self, forKey: .summary)
        }
    }
}

struct BrokerageStatusCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let status: String
    let title: String
    let subtitle: String
    let actionLabel: String
    let actionKind: String
}

struct MacroSignalCardMetricDTO: Codable, Equatable, Sendable {
    let labelZh: String
    let labelEn: String
    let value: String
    let seriesId: String?
}

struct MacroSignalCardHoldingImpactDTO: Codable, Equatable, Sendable, Identifiable {
    let ticker: String
    let weightPct: Double?
    let contributionPctPoints: Double?
    let pricePosition: String?
    let gapToBasePct: Double?
    let note: String

    var id: String { ticker }
}

struct MacroCompanyAnalysisDTO: Codable, Equatable, Sendable {
    struct Company: Codable, Equatable, Sendable, Identifiable {
        let ticker: String
        let weightPct: Double?
        let status: String
        let sourceLabel: String
        let sourceUrl: String?
        let earnings: String
        let valuation: String
        let thesis: String
        let watch: String
        let evidence: String?

        var id: String { ticker }
        var sourceLink: URL? {
            guard let sourceUrl, let url = URL(string: sourceUrl), url.scheme?.lowercased() == "https",
                  let host = url.host, !host.isEmpty, url.user == nil, url.password == nil else { return nil }
            return url
        }
    }

    let summary: String
    let companies: [Company]
}

struct MacroSignalCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let signalId: String
    let category: String
    let severity: String
    let transition: String
    let badge: String
    let title: String
    let asOf: String
    let metrics: [MacroSignalCardMetricDTO]
    let whatItMeans: String
    let portfolioImpact: String
    let valuationImpact: String?
    let companyAnalysis: MacroCompanyAnalysisDTO?
    let affectedHoldings: [MacroSignalCardHoldingImpactDTO]
    let suggestedFollowUps: [String]
    let target: UserBriefingTargetDTO

    static func portfolioSections(_ text: String) -> (summary: String, details: String) {
        var lines = text.split(whereSeparator: \.isNewline).compactMap { String($0).trimmedNonEmpty }
        guard !lines.isEmpty else { return ("", "") }
        let index = lines.firstIndex { $0.contains("假设情景") } ?? 0
        let summary = lines.remove(at: index)
        return (summary, lines.joined(separator: "\n"))
    }
}

struct OnboardingChoiceOptionDTO: Codable, Equatable, Sendable, Identifiable {
    let value: String
    let label: String
    let subtitle: String?
    let badge: String?
    var id: String { value }
}

struct OnboardingChoiceCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let step: String
    let title: String
    let subtitle: String
    let multiSelect: Bool
    let options: [OnboardingChoiceOptionDTO]
    let selectedValues: [String]?
}

struct WatchlistSyncCardItemDTO: Codable, Equatable, Sendable, Identifiable {
    let ticker: String
    let displayName: String
    let isEtf: Bool
    let coverageTier: String
    let action: String
    var id: String { ticker }
}

struct WatchlistSyncCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let title: String
    let summary: String
    let items: [WatchlistSyncCardItemDTO]
    let unresolved: [String]?
}

struct BrokerageConnectCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let mode: String
    let configured: Bool
    let connected: Bool
    let title: String
    let subtitle: String
    let primaryActionLabel: String
    let primaryActionKind: String
    let secondaryActionLabel: String?
}

struct ReportingCadenceCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let title: String
    let primaryStyle: String
    let styleLabelZh: String
    let holdingHorizon: String
    let riskTolerance: String
    let cadence: String
    let cadenceLabelZh: String
    let highPrioritySummary: String
    let mutedSummary: String
    let showPushOptIn: Bool
}

struct ProactiveSignalMetricDTO: Codable, Equatable, Sendable, Identifiable {
    let label: String
    let value: String
    var id: String { "\(label):\(value)" }
}

struct ProactiveSignalCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let signalType: String
    let severity: String
    let badge: String
    let title: String
    let summary: String
    let ticker: String?
    let metrics: [ProactiveSignalMetricDTO]
    let actionLabel: String?
    let suggestedFollowUp: String?
    let target: UserBriefingTargetDTO
}

struct WatchlistItemDetailDTO: Codable, Equatable, Sendable, Identifiable {
    let ticker: String
    let displayName: String
    let isEtf: Bool
    let coverageTier: String
    let source: String
    let note: String?
    let addedAt: String
    var id: String { ticker }
}

struct QuietHoursDTO: Codable, Equatable, Sendable {
    var enabled: Bool
    var startHour: Int
    var endHour: Int
}

struct ReportingPreferencesDTO: Codable, Equatable, Sendable {
    var cadence: String?
    var reportTemplate: String?
    var tonePersona: String?
    var maxDailyP0: Int?
    var pushPrivacyMode: String?
    var quietHours: QuietHoursDTO?
}

struct DecisionFrameworkDTO: Codable, Equatable, Sendable {
    var styleText: String?
    var hurdleRatePct: Double?
    var marginOfSafetyPct: Double?
    var sbcTreatment: String?
}

struct UserInvestmentProfileDTO: Codable, Equatable, Sendable {
    let profileId: String
    var onboardingStatus: String
    var onboardingStep: String
    var primaryStyle: String
    var secondaryStyles: [String]
    var holdingHorizon: String
    var riskTolerance: String
    var maxDrawdownPct: Double?
    var decisionFramework: DecisionFrameworkDTO
    var reportingPrefs: ReportingPreferencesDTO
    var timezone: String
    var profileVersion: Int
}

struct DerivedReportingPolicyDTO: Codable, Equatable, Sendable {
    let primaryStyle: String
    let highPriorityDetectors: [String]
    let mutedDetectors: [String]
    let defaultCadence: String
    let reportTemplate: String
    let tonePersona: String
    let maxDailyP0: Int
    let quietHours: QuietHoursDTO
    let pushPrivacyMode: String
    let styleLabelZh: String
    let cadenceLabelZh: String
    let systemGuidanceZh: String
}

struct InvestmentProfilePatchDTO: Encodable, Sendable {
    static let maximumLength = 2_000
    let decisionFramework: DecisionFrameworkDTO

    init(styleText: String) {
        decisionFramework = .init(styleText: styleText)
    }
}

struct CatalogSearchHitDTO: Codable, Equatable, Sendable, Identifiable {
    let ticker: String
    let name: String
    let exchange: String?
    let isEtf: Bool
    let coverageTier: String
    var id: String { ticker }
}

enum UserAgentCardDTO: Codable, Equatable, Sendable, Identifiable {
    case composition(cardId: String, requiresPortfolio: Bool, ui: ComposedSurface?)
    case insight(cardId: String, ui: ChatSurfaceMessage?)
    case rebalanceSim(RebalanceSimCardDTO)
    case guardrailProposal(GuardrailProposalCardDTO)
    case reportLink(ReportLinkCardDTO)
    case brokerageStatus(BrokerageStatusCardDTO)
    case macroSignal(MacroSignalCardDTO)
    case onboardingChoice(OnboardingChoiceCardDTO)
    case watchlistSync(WatchlistSyncCardDTO)
    case brokerageConnect(BrokerageConnectCardDTO)
    case reportingCadence(ReportingCadenceCardDTO)
    case proactiveSignal(ProactiveSignalCardDTO)
    case unsupportedFallback(cardId: String, title: String)

    var id: String {
        switch self {
        case .composition(let id, _, _): id
        case .insight(let id, _): id
        case .rebalanceSim(let c): c.cardId
        case .guardrailProposal(let c): c.cardId
        case .reportLink(let c): c.cardId
        case .brokerageStatus(let c): c.cardId
        case .macroSignal(let c): c.cardId
        case .onboardingChoice(let c): c.cardId
        case .watchlistSync(let c): c.cardId
        case .brokerageConnect(let c): c.cardId
        case .reportingCadence(let c): c.cardId
        case .proactiveSignal(let c): c.cardId
        case .unsupportedFallback(let id, _): id
        }
    }

    private enum CodingKeys: String, CodingKey { case kind, cardId, title, ui, requiresPortfolio }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "composition":
            let id = (try? c.decode(String.self, forKey: .cardId)) ?? ""
            let restricted = try? c.decode(Bool.self, forKey: .requiresPortfolio)
            let wire = try? c.decode(ChatSurfaceMessage.self, forKey: .ui)
            self = .composition(cardId: id, requiresPortfolio: restricted ?? true,
                                ui: restricted == nil ? nil : ComposedSurface(id: id, message: wire))
        case "insight":
            self = .insight(cardId: try c.decode(String.self, forKey: .cardId), ui: try? c.decode(ChatSurfaceMessage.self, forKey: .ui))
        case "rebalance_sim":
            self = .rebalanceSim(try RebalanceSimCardDTO(from: decoder))
        case "guardrail_proposal":
            self = .guardrailProposal(try GuardrailProposalCardDTO(from: decoder))
        case "report_link":
            self = .reportLink(try ReportLinkCardDTO(from: decoder))
        case "brokerage_status":
            self = .brokerageStatus(try BrokerageStatusCardDTO(from: decoder))
        case "macro_signal":
            self = .macroSignal(try MacroSignalCardDTO(from: decoder))
        case "onboarding_choice":
            self = .onboardingChoice(try OnboardingChoiceCardDTO(from: decoder))
        case "watchlist_sync":
            self = .watchlistSync(try WatchlistSyncCardDTO(from: decoder))
        case "brokerage_connect":
            self = .brokerageConnect(try BrokerageConnectCardDTO(from: decoder))
        case "reporting_cadence":
            self = .reportingCadence(try ReportingCadenceCardDTO(from: decoder))
        case "proactive_signal":
            self = .proactiveSignal(try ProactiveSignalCardDTO(from: decoder))
        default:
            let cid = (try? c.decode(String.self, forKey: .cardId)) ?? UUID().uuidString
            let title = (try? c.decode(String.self, forKey: .title)) ?? "暂不支持的新卡片（请更新应用）"
            self = .unsupportedFallback(cardId: cid, title: title)
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
        case .composition(let cardID, let restricted, let ui):
            try c.encode("composition", forKey: .kind)
            try c.encode(cardID, forKey: .cardId)
            try c.encode(restricted, forKey: .requiresPortfolio)
            try c.encodeIfPresent(ui?.message, forKey: .ui)
        case .insight(let cardID, let ui):
            try c.encode("insight", forKey: .kind)
            try c.encode(cardID, forKey: .cardId)
            try c.encodeIfPresent(ui, forKey: .ui)
        case .rebalanceSim(let card):
            try c.encode("rebalance_sim", forKey: .kind)
            try card.encode(to: encoder)
        case .guardrailProposal(let card):
            try c.encode("guardrail_proposal", forKey: .kind)
            try card.encode(to: encoder)
        case .reportLink(let card):
            try c.encode("report_link", forKey: .kind)
            try card.encode(to: encoder)
        case .brokerageStatus(let card):
            try c.encode("brokerage_status", forKey: .kind)
            try card.encode(to: encoder)
        case .macroSignal(let card):
            try c.encode("macro_signal", forKey: .kind)
            try card.encode(to: encoder)
        case .onboardingChoice(let card):
            try c.encode("onboarding_choice", forKey: .kind)
            try card.encode(to: encoder)
        case .watchlistSync(let card):
            try c.encode("watchlist_sync", forKey: .kind)
            try card.encode(to: encoder)
        case .brokerageConnect(let card):
            try c.encode("brokerage_connect", forKey: .kind)
            try card.encode(to: encoder)
        case .reportingCadence(let card):
            try c.encode("reporting_cadence", forKey: .kind)
            try card.encode(to: encoder)
        case .proactiveSignal(let card):
            try c.encode("proactive_signal", forKey: .kind)
            try card.encode(to: encoder)
        case .unsupportedFallback(let id, let title):
            try c.encode("unsupported", forKey: .kind)
            try c.encode(id, forKey: .cardId)
            try c.encode(title, forKey: .title)
        }
    }
}

struct UserThreadItemDTO: Codable, Equatable, Sendable, Identifiable {
    let seq: Int
    let itemId: String
    let clientMessageId: String?
    let role: String
    let status: String
    let bubbles: [UserAgentBubbleDTO]
    let cards: [UserAgentCardDTO]
    let attachments: [UserChatAttachmentDTO]
    let createdAt: String
    var replyTo: UserChatReplyDTO? = nil

    var id: String { itemId }
    var isUser: Bool { role == "user" }

    var replyReference: UserChatReplyDTO? {
        guard status == "completed", role == "assistant" || isUser,
              !itemId.isEmpty, !itemId.hasPrefix("pending_") else { return nil }
        // 与服务端预览一致，按 Unicode 码点截取当前消息，不递归带上它的引用。
        let text = bubbles.map { $0.text.trimmingCharacters(in: .whitespacesAndNewlines) }
            .filter { !$0.isEmpty }
            .joined(separator: "\n")
        guard !text.isEmpty else { return nil }
        return UserChatReplyDTO(itemId: itemId, role: role, text: String(text.unicodeScalars.prefix(240)))
    }

    // 旧版单独发送的断连提醒用 b_ 气泡。用户问答和风控分析也能附带同类卡片，需保留。
    var isBrokerDisconnectionNotice: Bool {
        guard role == "assistant", clientMessageId == nil, attachments.isEmpty,
              bubbles.count == 1, bubbles[0].bubbleId.hasPrefix("b_"),
              cards.count == 1, case .brokerageStatus(let card) = cards[0] else { return false }
        return card.status == "disconnected"
    }

    var macroCards: [MacroSignalCardDTO] {
        cards.compactMap { card in
            if case .macroSignal(let signal) = card { return signal }
            return nil
        }
    }
}

struct UserAgentStateResponseDTO: Codable, Equatable, Sendable {
    let hasPortfolioAccess: Bool
    let lastSeq: Int
    let items: [UserThreadItemDTO]
    let briefings: [UserBriefingItemDTO]
    let guardrails: [UserRiskGuardrailDTO]
    var scheduledTasks: [UserScheduledTaskDTO]? = nil
    var pendingResearchCount: Int? = nil
    var pendingResearchProgress: UserAgentProgressDTO? = nil
}

extension UserAgentStateResponseDTO {
    init(from decoder: Decoder) throws {
        let values = try decoder.container(keyedBy: CodingKeys.self)
        hasPortfolioAccess = try values.decode(Bool.self, forKey: .hasPortfolioAccess)
        lastSeq = try values.decode(Int.self, forKey: .lastSeq)
        items = try values.decode([UserThreadItemDTO].self, forKey: .items)
        briefings = try values.decode([UserBriefingItemDTO].self, forKey: .briefings)
        guardrails = try values.decode([UserRiskGuardrailDTO].self, forKey: .guardrails)
        // 任务字段缺失或不兼容时，仍然同步对话、简报与风控规则。
        pendingResearchCount = try? values.decode(Int.self, forKey: .pendingResearchCount)
        pendingResearchProgress = try? values.decode(UserAgentProgressDTO.self, forKey: .pendingResearchProgress)
        scheduledTasks = try? values.decode([UserScheduledTaskDTO].self, forKey: .scheduledTasks)
    }
}

struct UserAgentBriefingsResponseDTO: Decodable, Equatable, Sendable {
    let briefings: [UserBriefingItemDTO]
}

struct UserAgentGuardrailsResponseDTO: Decodable, Equatable, Sendable {
    let guardrails: [UserRiskGuardrailDTO]
}

enum UserAgentSseEventDTO: Sendable {
    case progress(UserAgentProgressDTO?)
    case ack(userItem: UserThreadItemDTO, operationId: String?)
    case toolStatus(step: UserToolStepDTO)
    case bubbleDelta
    case bubbleDone(bubbleIndex: Int, bubble: UserAgentBubbleDTO)
    case card(card: UserAgentCardDTO)
    case systemSync(scopes: [String], profile: SpontraProfile?)
    case guardBlocked(assistantItem: UserThreadItemDTO)
    case done(assistantItem: UserThreadItemDTO, lastSeq: Int)
    case error(message: String, assistantItem: UserThreadItemDTO?)

    static func decode(from data: Data, expectedOperationId: String? = nil) throws -> UserAgentSseEventDTO {
        struct ProgressPayload: Decodable {
            let value: UserAgentProgressDTO?
            init(from decoder: Decoder) { value = try? UserAgentProgressDTO(from: decoder) }
        }
        struct Envelope: Decodable {
            let type: String
            let operationId: String?
            let progress: ProgressPayload?
            let userItem: UserThreadItemDTO?
            let step: UserToolStepDTO?
            let bubbleIndex: Int?
            let bubble: UserAgentBubbleDTO?
            let card: UserAgentCardDTO?
            let scopes: [String]?
            let profile: SpontraProfile?
            let assistantItem: UserThreadItemDTO?
            let lastSeq: Int?
            let message: String?
        }
        let env = try JSONDecoder().decode(Envelope.self, from: data)
        if let expectedOperationId, let id = env.operationId, id != expectedOperationId {
            throw ProfileLoginError.invalidResponse
        }
        switch env.type {
        case "progress":
            guard let id = env.operationId, !id.isEmpty else { throw ProfileLoginError.invalidResponse }
            return .progress(env.progress?.value)
        case "ack":
            guard let userItem = env.userItem else { throw ProfileLoginError.invalidResponse }
            return .ack(userItem: userItem, operationId: env.operationId)
        case "tool_status":
            guard let step = env.step else { throw ProfileLoginError.invalidResponse }
            return .toolStatus(step: step)
        case "bubble_delta":
            // 中间草稿可能是工具调用前的操作说明。只记录阶段，不把草稿传给消息列表。
            return .bubbleDelta
        case "bubble_done":
            guard let bubble = env.bubble else { throw ProfileLoginError.invalidResponse }
            return .bubbleDone(bubbleIndex: env.bubbleIndex ?? 0, bubble: bubble)
        case "card":
            guard let card = env.card else { throw ProfileLoginError.invalidResponse }
            return .card(card: card)
        case "system_sync":
            return .systemSync(scopes: env.scopes ?? [], profile: env.profile)
        case "guard_blocked":
            guard let assistantItem = env.assistantItem else { throw ProfileLoginError.invalidResponse }
            return .guardBlocked(assistantItem: assistantItem)
        case "done":
            guard let assistantItem = env.assistantItem else { throw ProfileLoginError.invalidResponse }
            return .done(assistantItem: assistantItem, lastSeq: env.lastSeq ?? assistantItem.seq)
        case "error":
            return .error(message: env.message ?? "请求失败", assistantItem: env.assistantItem)
        default:
            throw ProfileLoginError.invalidResponse
        }
    }
}

struct PendingFilingTarget: Equatable, Sendable {
    let ticker: String
    let accession: String
}

#if DEBUG

enum AgentPreviewFixtures {
    static func iso(minutesAgo: Double) -> String {
        ISO8601DateFormatter().string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    static var research: PrivateResearchReport? {
        guard let data = ProcessInfo.processInfo.environment["SPONTRA_PREVIEW_RESEARCH"]?.data(using: .utf8) else { return nil }
        return try? JSONDecoder().decode(PrivateResearchReport.self, from: data)
    }

    // Debug only. Keep the two unread rows more than a screen apart.
    static func unreadHistory() -> (items: [UserThreadItemDTO], briefings: [UserBriefingItemDTO]) {
        var items: [UserThreadItemDTO] = []
        var briefings: [UserBriefingItemDTO] = []
        for seq in 1...24 {
            let id = "sample_\(seq)"
            let date = iso(minutesAgo: Double(25 - seq))
            let unread = seq == 1 || seq == 14
            let title = unread ? "市场提醒第\(seq)条" : "历史消息第\(seq)条"
            let body = title + "。本周关注通胀、利率与企业盈利变化。比较数据时，请确认时间范围与统计口径一致。"
            items.append(UserThreadItemDTO(
                seq: seq, itemId: id, clientMessageId: nil, role: "assistant", status: "completed",
                bubbles: [.init(bubbleId: id, text: body, emphasis: nil)], cards: [], attachments: [], createdAt: date
            ))
            if unread {
                briefings.append(UserBriefingItemDTO(
                    briefingId: "brief_\(seq)", category: "macro_signal", severity: "high", title: title,
                    summary: body, ticker: nil, target: .threadItem(threadItemId: id), threadItemId: id,
                    threadSeq: seq, readAt: nil, dismissedAt: nil, createdAt: date
                ))
            }
        }
        return (items, briefings)
    }

    static var initialItems: [UserThreadItemDTO] {
        if let report = research {
            let link = ReportLinkCardDTO(cardId: report.id, badge: "深度研究", title: report.title,
                                         summary: "", ticker: nil,
                                         publishedAt: report.asOf, target: .privateResearch(reportId: report.id))
            return [
                UserThreadItemDTO(seq: 1, itemId: "prompt", clientMessageId: "preview", role: "user", status: "completed",
                                  bubbles: [.init(bubbleId: "question", text: "算力过剩论是真是假？", emphasis: nil)],
                                  cards: [], attachments: [], createdAt: iso(minutesAgo: 2)),
                UserThreadItemDTO(seq: 2, itemId: "result", clientMessageId: nil, role: "assistant", status: "completed",
                                  bubbles: [.init(bubbleId: "summary", text: report.summary, emphasis: nil)],
                                  cards: [.reportLink(link)], attachments: [], createdAt: iso(minutesAgo: 1))
            ]
        }
        var items: [UserThreadItemDTO] = []
        let pairs: [(String, [String])] = [
            ("帮我看看 NVDA 现在的估值位置", [
                "**NVDA** 当前前瞻 P/E 约 32x，处于近五年估值区间的中枢偏下位置。",
                "数据中心收入仍是核心驱动，Blackwell 放量后毛利率有望维持在 **73%** 以上。"
            ]),
            ("我的持仓集中度高吗？", [
                "你的前五大持仓合计约占 **68%**，单一标的 NVDA 占比 36%，集中度偏高。",
                "如果希望把单票上限控制在 25%，可以考虑分批减仓约 11 个百分点。"
            ])
        ]
        var seq = 1
        for (idx, pair) in pairs.enumerated() {
            let minutes = Double(240 - idx * 90)
            items.append(UserThreadItemDTO(
                seq: seq, itemId: "u_fixture_\(idx)", clientMessageId: "fixture_\(idx)", role: "user",
                status: "completed",
                bubbles: [UserAgentBubbleDTO(bubbleId: "ub_fixture_\(idx)", text: pair.0, emphasis: "normal")],
                cards: [], attachments: [], createdAt: iso(minutesAgo: minutes)
            ))
            seq += 1
            items.append(UserThreadItemDTO(
                seq: seq, itemId: "a_fixture_\(idx)", clientMessageId: "fixture_\(idx)", role: "assistant",
                status: "completed",
                bubbles: pair.1.enumerated().map { UserAgentBubbleDTO(bubbleId: "ab_fixture_\(idx)_\($0.offset)", text: $0.element, emphasis: "normal") },
                cards: [], attachments: [], createdAt: iso(minutesAgo: minutes - 1)
            ))
            seq += 1
        }
        return items
    }

    static let replyBubbles: [String] = [
        "好的，我先基于你当前的持仓快照做一次快速复盘。整体来看，组合的 **Beta 约为 1.32**，对纳指的敏感度偏高，主要来自半导体和大型科技股的叠加暴露。",
        "具体到个股：NVDA 仓位占比 36%，近一个月贡献了组合约 60% 的波动；AAPL 与 MSFT 合计 22%，属于相对稳健的压舱石。若市场出现 10% 级别的回撤，组合预计回撤在 **13%–15%** 区间。",
        "我的建议是：把 NVDA 单票上限设为 25%，减出来的资金可分配到现金或低相关资产。需要的话，我可以帮你发起一次调仓压测推演。"
    ]

    static func stream(_ message: AgentOutgoingMessage, lastSeq: Int) -> AsyncThrowingStream<UserAgentSseEventDTO, Error> {
        AsyncThrowingStream { continuation in
            let task = Task {
                let op = message.id
                let userItem = UserThreadItemDTO(
                    seq: lastSeq + 1, itemId: "usr_\(op.suffix(8))", clientMessageId: op, role: "user",
                    status: "completed",
                    bubbles: [UserAgentBubbleDTO(bubbleId: "ub_\(op.suffix(8))", text: message.displayText, emphasis: "normal")],
                    cards: [], attachments: message.attachments, createdAt: iso(minutesAgo: 0), replyTo: message.replyTo
                )
                try await Task.sleep(for: .milliseconds(350))
                continuation.yield(.ack(userItem: userItem, operationId: op))
                continuation.yield(.toolStatus(step: UserToolStepDTO(toolName: "get_portfolio_snapshot", label: "正在读取持仓快照…", status: "running")))
                try await Task.sleep(for: .milliseconds(900))
                continuation.yield(.toolStatus(step: UserToolStepDTO(toolName: "get_portfolio_snapshot", label: "正在读取持仓快照…", status: "done")))

                let finalBubbles = replyBubbles.enumerated().map {
                    UserAgentBubbleDTO(bubbleId: "ab_\(op.prefix(6))_\($0.offset + 1)", text: $0.element, emphasis: "normal")
                }
                for (idx, bubble) in finalBubbles.enumerated() {
                    continuation.yield(.bubbleDelta)
                    try await Task.sleep(for: .milliseconds(1_500))
                    continuation.yield(.bubbleDone(bubbleIndex: idx, bubble: bubble))
                }
                let assistant = UserThreadItemDTO(
                    seq: lastSeq + 2, itemId: "ast_\(op.suffix(8))", clientMessageId: op, role: "assistant",
                    status: "completed", bubbles: finalBubbles,
                    cards: [], attachments: [], createdAt: iso(minutesAgo: 0)
                )
                continuation.yield(.done(assistantItem: assistant, lastSeq: lastSeq + 2))
                continuation.finish()
            }
            continuation.onTermination = { _ in task.cancel() }
        }
    }
}
#endif
