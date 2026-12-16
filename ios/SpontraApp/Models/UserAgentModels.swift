import Foundation

struct UserChatAttachmentDTO: Codable, Equatable, Sendable, Identifiable {
    let kind: String
    let ticker: String?
    let label: String

    var id: String { "\(kind):\(ticker ?? ""):\(label)" }
}

struct UserAgentBubbleDTO: Codable, Equatable, Sendable, Identifiable {
    let bubbleId: String
    let text: String
    let emphasis: String?

    var id: String { bubbleId }
    var isMuted: Bool { emphasis == "muted" }
}

struct UserToolStepDTO: Codable, Equatable, Sendable, Identifiable {
    let toolName: String
    let label: String
    let status: String
    let detail: String?

    var id: String { "\(toolName):\(label):\(status):\(detail ?? "")" }
}

enum UserBriefingTargetDTO: Codable, Equatable, Sendable {
    case filing(ticker: String, filingKey: String, accessionNumber: String?, form: String?, title: String?)
    case valuation(ticker: String)
    case companyStream(ticker: String)
    case marketReport(researchKind: String, reportId: String, title: String?)
    case macroStage(focusTab: String?, seriesId: String?, signalId: String?)
    case portfolio
    case threadItem(threadItemId: String)

    private enum CodingKeys: String, CodingKey {
        case kind, ticker, filingKey, accessionNumber, form, title, researchKind, reportId, focusTab, seriesId, signalId, threadItemId
    }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
        case "filing":
            self = .filing(
                ticker: try c.decode(String.self, forKey: .ticker),
                filingKey: try c.decode(String.self, forKey: .filingKey),
                accessionNumber: try c.decodeIfPresent(String.self, forKey: .accessionNumber),
                form: try c.decodeIfPresent(String.self, forKey: .form),
                title: try c.decodeIfPresent(String.self, forKey: .title)
            )
        case "valuation":
            self = .valuation(ticker: try c.decode(String.self, forKey: .ticker))
        case "company_stream":
            self = .companyStream(ticker: try c.decode(String.self, forKey: .ticker))
        case "market_report":
            self = .marketReport(
                researchKind: try c.decodeIfPresent(String.self, forKey: .researchKind) ?? "macro",
                reportId: try c.decode(String.self, forKey: .reportId),
                title: try c.decodeIfPresent(String.self, forKey: .title)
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
        case .filing(let ticker, let filingKey, let accessionNumber, let form, let title):
            try c.encode("filing", forKey: .kind)
            try c.encode(ticker, forKey: .ticker)
            try c.encode(filingKey, forKey: .filingKey)
            try c.encodeIfPresent(accessionNumber, forKey: .accessionNumber)
            try c.encodeIfPresent(form, forKey: .form)
            try c.encodeIfPresent(title, forKey: .title)
        case .valuation(let ticker):
            try c.encode("valuation", forKey: .kind)
            try c.encode(ticker, forKey: .ticker)
        case .companyStream(let ticker):
            try c.encode("company_stream", forKey: .kind)
            try c.encode(ticker, forKey: .ticker)
        case .marketReport(let researchKind, let reportId, let title):
            try c.encode("market_report", forKey: .kind)
            try c.encode(researchKind, forKey: .researchKind)
            try c.encode(reportId, forKey: .reportId)
            try c.encodeIfPresent(title, forKey: .title)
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
    let eventKey: String
    let category: String
    let severity: String
    let title: String
    let summary: String
    let ticker: String?
    let target: UserBriefingTargetDTO
    let threadItemId: String?
    let readAt: String?
    let dismissedAt: String?
    let createdAt: String

    var id: String { briefingId }
    var isUnread: Bool { readAt == nil }

    var categoryLabel: String {
        switch category {
        case "filing": "新财报"
        case "valuation": "估值更新"
        case "guardrail_breach": "红线预警"
        case "portfolio_risk": "仓位简报"
        case "macro_signal": "宏观预警"
        case "market": "市场研报"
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
    let lastTriggeredAt: String?
    let updatedAt: String

    var id: String { ruleId }
    var isBreached: Bool { enabled && lastState == "breached" }
}

struct UserRiskGuardrailInputDTO: Codable, Equatable, Sendable {
    let ruleId: String?
    let kind: String
    let ticker: String?
    let label: String?
    let threshold: Double
    let unit: String?
    let enabled: Bool?
}

struct RebalanceActionInputDTO: Codable, Equatable, Sendable, Identifiable {
    let ticker: String
    let positionId: String?
    let action: String
    let value: Double
    let note: String?

    var id: String { "\(ticker):\(positionId ?? ""):\(action):\(value)" }
}

struct RebalanceTickerWeightDeltaDTO: Codable, Equatable, Sendable, Identifiable {
    let ticker: String
    let beforeWeightPct: Double
    let afterWeightPct: Double
    let deltaAmountBase: Double

    var id: String { ticker }
}

struct RebalanceMetricsSnapshotDTO: Codable, Equatable, Sendable {
    let netEquity: Double
    let grossExposure: Double
    let netExposure: Double
    let cashTotal: Double
    let cashWeightPct: Double
    let top1WeightPct: Double
    let top5WeightPct: Double
    let hhi: Double
    let optionNotional: Double
    let leverageRatio: Double
    let excessLiquidity: Double?
    let marginStatus: String?
}

struct RebalanceStressComparisonDTO: Codable, Equatable, Sendable, Identifiable {
    let scenarioId: String
    let label: String
    let beforeDrawdownPct: Double
    let afterDrawdownPct: Double
    let beforePnl: Double
    let afterPnl: Double
    let deltaPnl: Double

    var id: String { scenarioId }
}

struct RebalanceSimulationResultDTO: Codable, Equatable, Sendable {
    let baseCurrency: String
    let actions: [RebalanceActionInputDTO]
    let appliedSummary: [String]
    let tickerDeltas: [RebalanceTickerWeightDeltaDTO]
    let before: RebalanceMetricsSnapshotDTO
    let after: RebalanceMetricsSnapshotDTO
    let stressComparison: [RebalanceStressComparisonDTO]
}

struct RebalanceSimCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let title: String
    let summary: String
    let simulation: RebalanceSimulationResultDTO
    let editable: Bool
}

struct GuardrailProposalCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let title: String
    let rationale: String
    let guardrail: UserRiskGuardrailInputDTO
    let appliedRuleId: String?
    let decision: String
}

struct ReportLinkCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let badge: String
    let title: String
    let summary: String
    let ticker: String?
    let publishedAt: String?
    let target: UserBriefingTargetDTO
}

struct BrokerageStatusCardDTO: Codable, Equatable, Sendable {
    let cardId: String
    let brokerageName: String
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
    let pricePosition: String?
    let gapToBasePct: Double?
    let stressDrawdownPct: Double?
    let note: String

    var id: String { ticker }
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
    let valuationImpact: String
    let affectedHoldings: [MacroSignalCardHoldingImpactDTO]
    let suggestedFollowUps: [String]
    let target: UserBriefingTargetDTO
}

enum UserAgentCardDTO: Codable, Equatable, Sendable, Identifiable {
    case rebalanceSim(RebalanceSimCardDTO)
    case guardrailProposal(GuardrailProposalCardDTO)
    case reportLink(ReportLinkCardDTO)
    case brokerageStatus(BrokerageStatusCardDTO)
    case macroSignal(MacroSignalCardDTO)

    var id: String {
        switch self {
        case .rebalanceSim(let c): c.cardId
        case .guardrailProposal(let c): c.cardId
        case .reportLink(let c): c.cardId
        case .brokerageStatus(let c): c.cardId
        case .macroSignal(let c): c.cardId
        }
    }

    private enum CodingKeys: String, CodingKey { case kind }

    init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try c.decode(String.self, forKey: .kind)
        switch kind {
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
        default:
            throw DecodingError.dataCorruptedError(forKey: .kind, in: c, debugDescription: "Unknown card kind \(kind)")
        }
    }

    func encode(to encoder: Encoder) throws {
        var c = encoder.container(keyedBy: CodingKeys.self)
        switch self {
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
        }
    }
}

struct UserThreadItemDTO: Codable, Equatable, Sendable, Identifiable {
    let seq: Int
    let itemId: String
    let clientMessageId: String?
    let role: String
    let origin: String
    let status: String
    let bubbles: [UserAgentBubbleDTO]
    let cards: [UserAgentCardDTO]
    let toolSteps: [UserToolStepDTO]
    let attachments: [UserChatAttachmentDTO]
    let createdAt: String

    var id: String { itemId }
    var isUser: Bool { role == "user" }
    var isGuardBlocked: Bool { origin == "guard_blocked" }
}

struct UserAgentStateResponseDTO: Codable, Equatable, Sendable {
    let schemaVersion: String
    let userId: String
    let displayName: String
    let hasPortfolioAccess: Bool
    let lastSeq: Int
    let activeOperationId: String?
    let items: [UserThreadItemDTO]
    let briefings: [UserBriefingItemDTO]
    let unreadBriefingsCount: Int
    let guardrails: [UserRiskGuardrailDTO]
    let syncedAt: String
}

struct UserAgentBriefingsResponseDTO: Codable, Equatable, Sendable {
    let briefings: [UserBriefingItemDTO]
    let unreadBriefingsCount: Int
}

struct UserAgentUpsertGuardrailResponseDTO: Codable, Equatable, Sendable {
    let guardrail: UserRiskGuardrailDTO
    let guardrails: [UserRiskGuardrailDTO]
}

struct UserAgentDeleteGuardrailResponseDTO: Codable, Equatable, Sendable {
    let removed: Bool
    let guardrails: [UserRiskGuardrailDTO]
}

enum UserAgentSseEventDTO: Sendable {
    case ack(userItem: UserThreadItemDTO, operationId: String)
    case toolStatus(operationId: String, step: UserToolStepDTO)
    case bubbleDelta(operationId: String, bubbleIndex: Int, bubbleId: String, text: String)
    case bubbleDone(operationId: String, bubbleIndex: Int, bubble: UserAgentBubbleDTO)
    case card(operationId: String, card: UserAgentCardDTO)
    case guardBlocked(operationId: String, category: String, assistantItem: UserThreadItemDTO)
    case done(operationId: String, assistantItem: UserThreadItemDTO, lastSeq: Int)
    case error(operationId: String, message: String, assistantItem: UserThreadItemDTO?)

    static func decode(from data: Data) throws -> UserAgentSseEventDTO {
        struct Envelope: Decodable {
            let type: String
            let operationId: String?
            let userItem: UserThreadItemDTO?
            let step: UserToolStepDTO?
            let bubbleIndex: Int?
            let bubbleId: String?
            let text: String?
            let bubble: UserAgentBubbleDTO?
            let card: UserAgentCardDTO?
            let category: String?
            let assistantItem: UserThreadItemDTO?
            let lastSeq: Int?
            let message: String?
        }
        let env = try JSONDecoder().decode(Envelope.self, from: data)
        let opId = env.operationId ?? ""
        switch env.type {
        case "ack":
            guard let userItem = env.userItem else { throw ProfileLoginError.invalidResponse }
            return .ack(userItem: userItem, operationId: opId)
        case "tool_status":
            guard let step = env.step else { throw ProfileLoginError.invalidResponse }
            return .toolStatus(operationId: opId, step: step)
        case "bubble_delta":
            return .bubbleDelta(
                operationId: opId,
                bubbleIndex: env.bubbleIndex ?? 0,
                bubbleId: env.bubbleId ?? "live_0",
                text: env.text ?? ""
            )
        case "bubble_done":
            guard let bubble = env.bubble else { throw ProfileLoginError.invalidResponse }
            return .bubbleDone(operationId: opId, bubbleIndex: env.bubbleIndex ?? 0, bubble: bubble)
        case "card":
            guard let card = env.card else { throw ProfileLoginError.invalidResponse }
            return .card(operationId: opId, card: card)
        case "guard_blocked":
            guard let assistantItem = env.assistantItem else { throw ProfileLoginError.invalidResponse }
            return .guardBlocked(operationId: opId, category: env.category ?? "off_topic", assistantItem: assistantItem)
        case "done":
            guard let assistantItem = env.assistantItem else { throw ProfileLoginError.invalidResponse }
            return .done(operationId: opId, assistantItem: assistantItem, lastSeq: env.lastSeq ?? assistantItem.seq)
        case "error":
            return .error(operationId: opId, message: env.message ?? "请求失败", assistantItem: env.assistantItem)
        default:
            throw ProfileLoginError.invalidResponse
        }
    }
}

struct PendingFilingTarget: Equatable, Sendable {
    let ticker: String
    let accession: String
}
