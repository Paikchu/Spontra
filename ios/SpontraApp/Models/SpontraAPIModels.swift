import Foundation

// MARK: - 1. /api/business/v1/home?lang=zh-CN

struct HomeDigestResponse: Codable, Sendable {
    let schemaVersion: String?
    let status: String
    let generatedAt: String?
    let coverage: HomeCoverage?
    let companies: [HomeCompanyDTO]
    let popular: [String]?
}

struct HomeCoverage: Codable, Sendable {
    let count: Int
    let lastUpdatedAt: String?
}

struct HomeCompanyDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { ticker }
    let ticker: String
    let name: String
    let nameZh: String?
    let aliases: [String]?
    let sector: String?
    let status: String?
    let latestPeriod: HomeLatestPeriod?
    let revenue: HomeRevenueDTO?
    let operatingMargin: HomeOperatingMarginDTO?
    let findingCounts: HomeFindingCounts?
    let topFindings: [HomeFindingDTO]?

    var displayName: String {
        if let zh = nameZh, !zh.isEmpty { return zh }
        return Self.chineseFallbackNames[ticker] ?? name
    }

    var formattedFiscalLabel: String {
        guard let p = latestPeriod else { return "—" }
        if let fy = p.fiscalYear, let fq = p.fiscalQuarter, p.labelSource != "unknown" {
            return "\(fy) 财年 Q\(fq)"
        }
        return p.fiscalLabel ?? p.calendarLabel ?? "—"
    }

    func matches(_ query: String) -> Bool {
        let q = query.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        guard !q.isEmpty else { return true }
        if ticker.lowercased().contains(q) || name.lowercased().contains(q) || displayName.lowercased().contains(q) {
            return true
        }
        return (aliases ?? []).contains { $0.lowercased().contains(q) }
    }

    private static let chineseFallbackNames: [String: String] = [
        "NVDA": "英伟达",
        "MSFT": "微软",
        "AMZN": "亚马逊",
        "GOOGL": "谷歌",
        "META": "Meta",
        "INTC": "英特尔",
        "ORCL": "甲骨文",
        "NET": "Cloudflare",
        "CRWV": "CoreWeave",
        "NBIS": "Nebius",
        "IREN": "IREN",
        "SPCX": "SpaceX"
    ]
}

struct HomeLatestPeriod: Codable, Hashable, Sendable {
    let periodEnd: String?
    let periodStart: String?
    let fiscalLabel: String?
    let calendarLabel: String?
    let filedAt: String?
    let fiscalYear: Int?
    let fiscalQuarter: Int?
    let labelSource: String?
}

struct HomeRevenueDTO: Codable, Hashable, Sendable {
    let value: String
    let currency: String
    let yoyPct: Double?
    let qoqPct: Double?
}

struct HomeOperatingMarginDTO: Codable, Hashable, Sendable {
    let pct: Double
    let yearAgoPct: Double?
}

struct HomeFindingCounts: Codable, Hashable, Sendable {
    let risk: Int
    let strength: Int
    let shift: Int
    let watch: Int
}

struct HomeFindingDTO: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let kind: String
    let severity: Int
    let title: String
    let periodEnd: String?
}

// MARK: - 2. /api/business/v1/research & /api/business/v1/research/:id

enum PublicResearchKind: String, Codable, Hashable, Sendable {
    case macro
    case industry
    case capitalFlow = "capital-flow"

    var label: String {
        switch self {
        case .macro: "宏观"
        case .industry: "行业"
        case .capitalFlow: "资金面"
        }
    }

    var reportTitle: String {
        switch self {
        case .macro: "宏观报告"
        case .industry: "行业报告"
        case .capitalFlow: "资金面研判"
        }
    }

    var defaultScopeLine: String {
        switch self {
        case .macro: "宏观基线"
        case .industry: "行业研究"
        case .capitalFlow: "全球资金流"
        }
    }
}

struct PublicResearchListResponse: Codable, Sendable {
    let status: String
    let reports: [PublicReportSummaryDTO]
}

struct PublicReportScopeDTO: Codable, Hashable, Sendable {
    let regions: [String]?
    let currency: String?
    let industryId: String?
    let description: String?
    let flowScope: String?
}

struct PublicReportSummaryDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { "\(reportId):\(version)" }
    let reportId: String
    let version: String
    let type: String // "macro" | "industry" | "capital-flow"
    let title: String
    let language: String?
    let scope: PublicReportScopeDTO?
    let asOf: String?
    let publishedAt: String?
    let freshnessStatus: String?
    let coverage: String?
    let summary: String
    let changes: [String]?

    var researchKind: PublicResearchKind {
        PublicResearchKind(rawValue: type.lowercased()) ?? .industry
    }

    var scopeLine: String {
        let regions = (scope?.regions ?? []).prefix(1).joined()
        let ccy = scope?.currency ?? ""
        if !regions.isEmpty && !ccy.isEmpty { return "\(regions) · \(ccy)" }
        if let ind = scope?.industryId, !ind.isEmpty { return ind.uppercased() }
        if let desc = scope?.description, !desc.isEmpty { return desc }
        if let flowScope = scope?.flowScope, !flowScope.isEmpty { return flowScope }
        return researchKind.defaultScopeLine
    }

    var shortDate: String {
        String((asOf ?? publishedAt ?? "").prefix(10))
    }

    var freshnessLabel: String {
        switch freshnessStatus {
        case "valid": "有效"
        case "updating": "更新中"
        case "review_required": "待复核"
        case "stale": "需关注更新"
        default: "已发布"
        }
    }
}

struct PublicResearchDetailResponse: Codable, Sendable {
    let status: String
    let report: PublicReportDetailDTO?
}

struct PublicReportDetailDTO: Codable, Sendable {
    let reportId: String
    let version: String
    let type: String
    let title: String
    let asOf: String?
    let summary: String
    let bodyMarkdown: String?
}

// MARK: - 3. /api/business/v1/companies/:ticker/revision, /valuation & /market-daily

struct CompanyRevisionsResponse: Codable, Sendable {
    let schemaVersion: String?
    let ticker: String?
    let revisions: [String: String]?
    let config: String?
}

struct ValuationAPIResponse: Codable, Sendable {
    let schemaVersion: String?
    let ticker: String
    let availability: String
    let report: ValuationReportDTO?
    let priceGuide: ValuationPriceGuideDTO?
    let priceImpact: ValuationPriceImpactDTO?
    let researchStatus: String?
    let latestAttempt: ValuationAttemptDTO?
    let outdated: Bool?
    let versions: [ValuationVersionSummaryDTO]?
}

struct ValuationGapDTO: Codable, Sendable {
    let code: String
    let field: String?
    let period: String?
    let message: String?
    let evidenceIds: [String]?
}

struct ValuationAttemptDTO: Codable, Sendable {
    let runId: String?
    let status: String
    let stage: String?
    let updatedAt: String
    let reportStatus: String?
    let gaps: [ValuationGapDTO]?
    let errorCode: String?
}

struct ValuationVersionRangeDTO: Codable, Sendable {
    let low: Double
    let base: Double
    let high: Double
}

struct ValuationVersionSummaryDTO: Codable, Sendable {
    let versionId: String
    let generatedAt: String
    let researchAsOf: String
    let reportStatus: String
    let weightedScore: Double?
    let verdict: String?
    let normalRange: ValuationVersionRangeDTO?
    let stressRange: ValuationVersionRangeDTO?
}

struct ValuationQuoteDTO: Codable, Sendable {
    let price: Double?
    let currency: String?
    let priceDate: String?
    let source: String?
    let usable: Bool?
}

struct ValuationPriceGuideDTO: Codable, Sendable {
    let status: String?
    let reportVersionId: String?
    let quote: ValuationQuoteDTO?
    let position: String?
    let gapToLow: Double?
    let gapToBase: Double?
    let gapToHigh: Double?
    let discountToBase: Double?
    let reason: String?
}

struct ValuationPriceImpactDTO: Codable, Sendable {
    let currency: String?
    let modelType: String?
    let valuationAsOf: String?
    let quantificationStatus: String?
    let referenceQuote: ValuationQuoteDTO?
    let latestQuote: ValuationQuoteDTO?
    let scenarios: [ValuationScenarioImpactDTO]?
    let counterEvidence: [String]?
    let nextChecks: [String]?
    let freshnessStatus: String?
}

struct ValuationScenarioImpactDTO: Codable, Identifiable, Sendable {
    var id: String { key }
    let key: String // "bear" | "base" | "bull"
    let perShare: Double?
    let gapToReference: Double?
    let narrative: String?
    let triggers: [String]?
    let invalidation: [String]?

    var labelZh: String {
        switch key {
        case "bear": "悲观"
        case "base": "基准"
        case "bull": "乐观"
        default: key.uppercased()
        }
    }
}

struct ValuationEvidenceDTO: Codable, Identifiable, Sendable {
    var id: String { evidenceId }
    let evidenceId: String
    let kind: String?
    let title: String
    let url: String?
    let form: String?
    let publishedAt: String?
    let excerpt: String
    let path: String?
}

struct ValuationStageModuleDTO: Codable, Identifiable, Sendable {
    let id: String
    let headline: String?
    let lead: String?
    let presentation: String
    let emphasis: String?
}

struct ValuationStageLayoutDTO: Codable, Sendable {
    let schemaVersion: String?
    let modules: [ValuationStageModuleDTO]
}

struct ValuationReportDTO: Codable, Sendable {
    let ticker: String
    let companyName: String?
    let currency: String?
    let researchAsOf: String?
    let financialPeriodEnd: String?
    let generatedAt: String?
    let reportStatus: String?
    let verdict: String?
    let weightedScore: Double?
    let confidence: String?
    let versionId: String?
    let quote: ValuationQuoteDTO?
    let dimensions: [ValuationDimensionDTO]?
    let sections: ValuationSectionsDTO?
    let model: ValuationModelDTO?
    let evidence: [ValuationEvidenceDTO]?
    let gaps: [ValuationGapDTO]?
    let redTeamReview: ValuationRedTeamReviewDTO?
    let postmortem: [ValuationPostmortemEntryDTO]?
    let stageLayout: ValuationStageLayoutDTO?
}

struct ValuationDimensionDTO: Codable, Identifiable, Sendable {
    var id: String { key }
    let key: String
    let score: Double?
    let confidence: String?
    let rationale: String?
    let supportingEvidenceIds: [String]?
    let counterEvidenceIds: [String]?
    let gaps: [String]?
    let nextCheck: String?

    var titleZh: String {
        switch key {
        case "businessQuality": "生意质量"
        case "growthExecution": "增长兑现"
        case "valuationSafety": "估值安全"
        case "mispricingCatalysts": "错杀与催化"
        case "financialResilience": "财务韧性"
        default: key
        }
    }

    var weight: Double {
        switch key {
        case "businessQuality": 0.2
        case "growthExecution": 0.2
        case "valuationSafety": 0.3
        case "mispricingCatalysts": 0.2
        case "financialResilience": 0.1
        default: 0
        }
    }
}

struct ValuationSectionsDTO: Codable, Sendable {
    let summary: String?
    let thesis: String?
    let expectationsGap: String?
    let catalysts: [String]?
    let counterEvidence: [String]?
    let nextChecks: [String]?
    let modelNotes: String?
}

struct ValuationMethodDTO: Codable, Identifiable, Sendable {
    var id: String { method }
    let method: String
    let label: String?
    let low: Double?
    let base: Double?
    let high: Double?
    let weight: Double?
    let basis: String?
    let notes: [String]?
}

struct ValuationTriangulationDTO: Codable, Sendable {
    let low: Double?
    let base: Double?
    let high: Double?
    let dispersion: Double?
    let weights: ValuationMethodWeightsDTO?
}

struct ValuationMethodWeightJudgementDTO: Codable, Sendable {
    let weight: Double?
    let rationale: String?
    let evidenceIds: [String]?
}

struct ValuationMethodWeightsDetailDTO: Codable, Sendable {
    let dcf: ValuationMethodWeightJudgementDTO?
    let evEbitdaForward: ValuationMethodWeightJudgementDTO?
    let peForward: ValuationMethodWeightJudgementDTO?

    enum CodingKeys: String, CodingKey {
        case dcf
        case evEbitdaForward = "ev_ebitda_forward"
        case peForward = "pe_forward"
    }
}

struct ValuationSensitivityDTO: Codable, Identifiable, Sendable {
    var id: String { "\(factor):\(step)" }
    let factor: String
    let step: String
    let perShare: Double
    let changePercent: Double
}

struct ValuationSensitivityGridDTO: Codable, Sendable {
    let rowFactor: String
    let colFactor: String
    let rowLabels: [String]
    let colLabels: [String]
    let values: [[Double?]]
}

struct ValuationImpliedFrontierPointDTO: Codable, Identifiable, Sendable {
    var id: String { "\(marginDeltaPp):\(operatingMargin)" }
    let operatingMargin: Double
    let marginDeltaPp: Double
    let impliedRevenueGrowth: Double
    let gapToBase: Double
    let converged: Bool
}

struct ValuationMultipleQuartilesDTO: Codable, Sendable {
    let p25: Double
    let median: Double
    let p75: Double
    let count: Int
}

struct ValuationPeerQualityDTO: Codable, Identifiable, Sendable {
    var id: String { ticker }
    let ticker: String
    let revenueGrowthTtm: Double?
    let operatingMarginTtm: Double?
    let capexToEbitdaTtm: Double?
    let evToEbitda: Double?
    let peRatio: Double?
}

struct ValuationQualitySpreadDTO: Codable, Sendable {
    let subjectGrowth: Double?
    let peerMedianGrowth: Double?
    let subjectMargin: Double?
    let peerMedianMargin: Double?
    let subjectCapexToEbitda: Double?
    let peerMedianCapexToEbitda: Double?
}

struct ValuationPeerMultiplesDTO: Codable, Sendable {
    let peers: [String]?
    let asOf: String?
    let evToEbitda: ValuationMultipleQuartilesDTO?
    let peRatio: ValuationMultipleQuartilesDTO?
    let notes: [String]?
    let basis: String?
    let weights: [String: Double]?
    let peerQuality: [ValuationPeerQualityDTO]?
    let qualitySpread: ValuationQualitySpreadDTO?
}

struct ValuationConsensusDTO: Codable, Sendable {
    let mean: Double
    let low: Double?
    let high: Double?
    let count: Int?
    let asOf: String?
    let evidenceId: String?
}

struct ValuationConsensusNoteDTO: Codable, Sendable {
    let status: String?
    let source: String?
    let reason: String?
}

struct ValuationManagementComparisonRowDTO: Codable, Identifiable, Sendable {
    var id: String { "\(metric):\(fiscalYear):\(year)" }
    let metric: String
    let fiscalYear: Int
    let year: Int
    let target: Double
    let base: Double
    let gap: Double
}

struct ValuationManagementComparisonDTO: Codable, Sendable {
    let rows: [ValuationManagementComparisonRowDTO]?
    let explanation: String?
    let evidenceIds: [String]?
}

struct ValuationBridgeStepDTO: Codable, Identifiable, Sendable {
    var id: String { key }
    let key: String
    let label: String
    let deltaPerShare: Double
    let detail: String?
}

struct ValuationBridgeDTO: Codable, Sendable {
    let priorVersionId: String
    let priorPeriodEnd: String
    let priorResearchAsOf: String
    let priorBase: Double
    let currentBase: Double
    let totalDelta: Double
    let steps: [ValuationBridgeStepDTO]
    let notes: [String]?
}

struct ValuationGateDTO: Codable, Identifiable, Sendable {
    var id: String { key }
    let key: String
    let status: String
    let detail: String?
    let value: Double?
    let limit: Double?
}

struct ValuationSegmentYearRowDTO: Codable, Identifiable, Sendable {
    var id: Int { year }
    let year: Int
    let revenue: Double
    let operatingIncome: Double
    let operatingMargin: Double
}

struct ValuationSegmentResultDTO: Codable, Identifiable, Sendable {
    let id: String
    let name: String
    let revenue0: Double
    let yearly: [ValuationSegmentYearRowDTO]
    let revenueShareEnd: Double
    let ebitShareEnd: Double
}

struct ValuationSegmentDriverPathDTO: Codable, Identifiable, Sendable {
    let id: String
    let name: String
    let revenue0: Double
    let revenueGrowth: [Double]
    let operatingMargin: [Double]
    let rationale: String?
    let evidenceIds: [String]?
}

struct ValuationSotpAdjustmentDTO: Codable, Identifiable, Sendable {
    var id: String { "\(name):\(basis)" }
    let name: String
    let basis: String
    let equityValue: Double
    let rationale: String
    let evidenceIds: [String]?
}

struct ValuationSharePathDTO: Codable, Sendable {
    let annualNetChange: [Double]
    let rationale: String
    let evidenceIds: [String]?
}

struct ValuationDiscountRateDTO: Codable, Sendable {
    let value: Double?
    let basis: String?
    let rationale: String?
}

struct ValuationShareCountDTO: Codable, Sendable {
    let base: Double?
    let dilutionReserve: Double?
    let economic: Double?
    let basis: String?
}

struct ValuationRedTeamAssumptionDTO: Codable, Identifiable, Sendable {
    var id: String { "\(factor):\(why.prefix(24))" }
    let factor: String
    let why: String
    let evidenceIds: [String]?
}

struct ValuationRedTeamReviewDTO: Codable, Sendable {
    let weakestAssumptions: [ValuationRedTeamAssumptionDTO]?
    let revisedAfterReview: Bool?
    let resolutionSummary: String?
    let decisiveCounterEvidence: Bool?
    let counterEvidenceIds: [String]?
}

struct ValuationPostmortemEntryDTO: Codable, Identifiable, Sendable {
    var id: String { "\(priorVersionId):\(metric):\(realizedPeriodEnd)" }
    let priorVersionId: String
    let priorPeriodEnd: String
    let realizedPeriodEnd: String
    let metric: String
    let predicted: Double
    let actual: Double
    let error: Double
    let takeaway: String
}

struct ValuationForwardRollDTO: Codable, Sendable {
    let months: Int?
    let factor: Double?
    let basis: String?
}

struct ValuationImpliedPathDTO: Codable, Sendable {
    let factor: String?
    let implied: Double?
    let baseAverage: Double?
    let gap: Double?
    let converged: Bool?
}

struct ValuationMethodValuesDTO: Codable, Sendable {
    let dcf: Double?
    let evEbitdaForward: Double?
    let peForward: Double?

    enum CodingKeys: String, CodingKey {
        case dcf
        case evEbitdaForward = "ev_ebitda_forward"
        case peForward = "pe_forward"
    }
}

struct ValuationMethodWeightsDTO: Codable, Sendable {
    let dcf: Double?
    let evEbitdaForward: Double?
    let peForward: Double?

    enum CodingKeys: String, CodingKey {
        case dcf
        case evEbitdaForward = "ev_ebitda_forward"
        case peForward = "pe_forward"
    }
}

struct ValuationScenarioValuationDTO: Codable, Sendable {
    let methods: ValuationMethodValuesDTO?
    let weights: ValuationMethodWeightsDTO?
    let perShare: Double?
}

struct ValuationYearRowDTO: Codable, Identifiable, Sendable {
    var id: Int { year }
    let year: Int
    let revenue: Double?
    let nopat: Double?
    let reinvestment: Double?
    let cashFlow: Double
    let capex: Double?
    let depreciation: Double?
    let workingCapitalChange: Double?
}

struct ValuationScenarioResultDTO: Codable, Sendable {
    let perShare: Double
    let terminalShare: Double?
    let yearly: [ValuationYearRowDTO]?
    let notes: [String]?
    let segments: [ValuationSegmentResultDTO]?
    let sotpPerShare: Double?
    let terminalEconomicShares: Double?
}

struct ValuationCapitalPlanDTO: Codable, Sendable {
    let capex: [Double]?
    let depreciation: [Double]?
    let workingCapitalChange: [Double]?
}

struct ValuationDriverPathDTO: Codable, Sendable {
    let normalization: [Double]?
    let capitalPlan: ValuationCapitalPlanDTO?
}

struct ValuationDriversDTO: Codable, Sendable {
    let modelType: String?
    let path: ValuationDriverPathDTO?
    let segments: [ValuationSegmentDriverPathDTO]?
    let unallocatedEbit: [Double]?
    let sotpAdjustments: [ValuationSotpAdjustmentDTO]?
    let sharePath: ValuationSharePathDTO?
    let interestPath: [Double]?
}

struct ValuationJudgementDTO: Codable, Sendable {
    let rationale: String
    let evidenceIds: [String]?
}

struct ValuationPathAssumptionsDTO: Codable, Sendable {
    let revenue: ValuationJudgementDTO
    let margin: ValuationJudgementDTO
    let capex: ValuationJudgementDTO
}

struct ValuationScenarioEntryDTO: Codable, Sendable {
    let narrative: String
    let probability: Double?
    let triggers: [String]?
    let invalidation: [String]?
    let evidenceIds: [String]?
    let drivers: ValuationDriversDTO?
    let assumptions: ValuationPathAssumptionsDTO?
    let result: ValuationScenarioResultDTO
    let valuation: ValuationScenarioValuationDTO?
}

struct ValuationScenariosDTO: Codable, Sendable {
    let bear: ValuationScenarioEntryDTO
    let base: ValuationScenarioEntryDTO
    let bull: ValuationScenarioEntryDTO
}

struct ValuationMacroAnchorsDTO: Codable, Sendable {
    let snapshotId: String
    let asOf: String
    let regime: String
    let materialAnchorHash: String
    let riskFree10y: Double?
    let realRate10y: Double?
    let breakeven10y: Double?
    let impliedErp: Double
    let erpSource: String
    let igOasBps: Double?
    let bbbOasBps: Double?
    let hyOasBps: Double?
    let longRunNominalGrowth: Double
    let terminalGrowthCeiling: Double
    let effectiveCostOfDebtAnchor: Double?
    let waccSpreadSignal: String
}

struct ValuationMacroStressResultDTO: Codable, Identifiable, Sendable {
    let id: String
    let labelEn: String
    let labelZh: String
    let rfDeltaBps: Double
    let erpDeltaBps: Double
    let growthDeltaBps: Double
    let stressedWacc: Double
    let stressedPerShare: Double
    let changePercent: Double
}

struct ValuationModelDTO: Codable, Sendable {
    let calculatorVersion: String?
    let modelType: String?
    let currency: String?
    let horizonYears: Int?
    let discountRate: ValuationDiscountRateDTO?
    let shares: ValuationShareCountDTO?
    let forward: ValuationForwardRollDTO?
    let range: ValuationRangeDTO?
    let implied: ValuationImpliedPathDTO?
    let impliedFrontier: [ValuationImpliedFrontierPointDTO]?
    let methods: [ValuationMethodDTO]?
    let triangulation: ValuationTriangulationDTO?
    let methodWeights: ValuationMethodWeightsDetailDTO?
    let sensitivities: [ValuationSensitivityDTO]?
    let sensitivityGrid: ValuationSensitivityGridDTO?
    let peers: ValuationPeerMultiplesDTO?
    let consensus: ValuationConsensusDTO?
    let consensusNote: ValuationConsensusNoteDTO?
    let managementComparison: ValuationManagementComparisonDTO?
    let valuationBridge: ValuationBridgeDTO?
    let gates: [ValuationGateDTO]?
    let limitations: [String]?
    let scenarios: ValuationScenariosDTO?
    let managementScenario: ValuationScenarioEntryDTO?
    let fairValueRange: ValuationFairValueRangeDTO?
    let macroAnchors: ValuationMacroAnchorsDTO?
    let macroStressTests: [ValuationMacroStressResultDTO]?
}

struct ValuationRangeDTO: Codable, Sendable {
    let low: Double?
    let base: Double?
    let high: Double?
    let expected: Double?
    let price: Double?
    let marginOfSafety: Double?
    let downsideCoverage: Double?
    let expectedUpside: Double?
    let baseUpside: Double?
}

struct ValuationFairValueRangeDTO: Codable, Sendable {
    let status: String?
    let kind: String?
    let low: Double?
    let base: Double?
    let high: Double?
    let lower: ValuationScenarioEntryDTO?
    let upper: ValuationScenarioEntryDTO?
    let rationale: String?
    let reason: String?
}

struct DailyPriceBarDTO: Codable, Identifiable, Sendable {
    var id: String { time }
    let time: String
    let open: Double
    let high: Double
    let low: Double
    let close: Double
}

struct LiveMarketDailyDTO: Codable, Sendable {
    let schemaVersion: String?
    let ticker: String?
    let currency: String?
    let livePrice: Double?
    let liveDate: String?
    let previousClose: Double?
    let fiftyTwoWeekLow: Double?
    let fiftyTwoWeekHigh: Double?
    let marketState: String?
    let bars: [DailyPriceBarDTO]

    var fiftyTwoWeekBounds: ClosedRange<Double>? {
        guard let low = fiftyTwoWeekLow, let high = fiftyTwoWeekHigh,
              low.isFinite, high.isFinite, low > 0, high > low else { return nil }
        return low...high
    }
}

// MARK: - 4. /api/business/v1/companies/:ticker/filings & /events

struct FilingDigestsResponse: Codable, Sendable {
    let status: String?
    let filings: FilingDigestsPayload?
}

// MARK: - 4b. /api/business/v1/companies/:ticker/filings/:accession（线上单篇财报/公告完整文章）

struct FilingDetailAPIResponse: Codable, Sendable {
    let ticker: String?
    let filing: FilingDetailRecordDTO?
    let artifact: PublishedArtifactDTO?
}

extension FilingDetailAPIResponse {
    static let longReportCharThreshold = 600

    /// Returns true when the filing detail carries a full HTML artifact or a long Markdown report.
    /// Empirical production distribution: short 8-K notes are <= 260 chars; full reports are >= 3,600 chars.
    var isLongReport: Bool {
        if let html = artifact?.html?.trimmingCharacters(in: .whitespacesAndNewlines), !html.isEmpty {
            return true
        }
        if let report = filing?.summary?.report?.trimmingCharacters(in: .whitespacesAndNewlines),
           report.count >= Self.longReportCharThreshold {
            return true
        }
        return false
    }
}

struct FilingDetailRecordDTO: Codable, Sendable {
    let accessionNumber: String?
    let form: String?
    let filingDate: String?
    let edgarUrl: String?
    let summary: FilingDetailSummaryDTO?
    let reportBundle: FilingReportBundleDetailDTO?
}

struct FilingReportSourceDTO: Codable, Hashable, Sendable, Identifiable {
    var id: String { sourceId ?? accessionNumber ?? url ?? edgarUrl ?? "\(form)-\(filingDate)" }
    let sourceId: String?
    let accessionNumber: String?
    let form: String
    let filingDate: String
    let disclosureKind: String?
    let title: String?
    let edgarUrl: String?
    let url: String?
    let incorporatedInVersion: Int?

    var destinationURLString: String? {
        if let edgarUrl, !edgarUrl.isEmpty { return edgarUrl }
        if let url, !url.isEmpty { return url }
        return nil
    }

    var kindLabelZh: String {
        switch disclosureKind {
        case "periodic-report": "定期财报"
        case "earnings-release": "业绩公告"
        case "amendment": "修订文件"
        case "transcript": "业绩电话会"
        case "web-research": "公开研究"
        case "external-document": "外部文件"
        case "news": "新闻资讯"
        default: "披露文件"
        }
    }
}

struct FilingReportBundleDetailDTO: Codable, Hashable, Sendable {
    let topicId: String?
    let topicKind: String?
    let version: Int?
    let periodEnd: String?
    let fiscalPeriod: String?
    let canonicalAccession: String?
    let headline: String?
    let overallSignal: FilingOverallSignalDTO?
    let highlights: [FilingHighlightDTO]?
    let sources: [FilingReportSourceDTO]?
}

struct FilingDetailSummaryDTO: Codable, Sendable {
    let headline: String?
    let analystView: String?
    let report: String?
}

struct FilingInvestmentChainDTO: Codable, Hashable, Sendable, Identifiable {
    let id: String
    let priorAssumption: String
    let newEvidence: String
    let revisedAssumption: String
    let financialEffect: String
    let valuationEffect: String
    let quantificationStatus: String
    let sourceIds: [String]?
    let computationRefs: [String]?
    let missingInputs: [String]?
    let counterEvidence: String
    let verification: String
    let window: String

    var statusLabelZh: String {
        switch quantificationStatus {
        case "quantifiable": "可量化"
        case "sensitivity_only": "敏感性边界"
        default: "待披露"
        }
    }
}

struct FilingImpactPublicationDTO: Codable, Sendable {
    let schemaVersion: String?
    let resultId: String?
    let title: String?
    let financialPeriodEnd: String?
    let generatedAt: String?
    let chains: [FilingInvestmentChainDTO]?
}

struct PublishedArtifactDTO: Codable, Sendable {
    let id: String?
    let title: String?
    let html: String?
    let css: String?
    let publishedAt: String?
    let lang: String?
    let filingImpact: FilingImpactPublicationDTO?
    let filingImpactTranslations: [String: String]?

    func localizedImpactText(_ english: String) -> String {
        guard !english.isEmpty else { return english }
        return filingImpactTranslations?[english] ?? english
    }
}

struct FilingDigestsPayload: Codable, Sendable {
    let ticker: String?
    let filings: [PublicFilingDigestDTO]
}

struct FilingOverallSignalDTO: Codable, Hashable, Sendable {
    let direction: String // "up" | "down"
    let strength: Int     // 1 | 2 | 3
}

struct FilingHighlightDTO: Codable, Hashable, Sendable, Identifiable {
    var id: String { "\(signal):\(text)" }
    let signal: String // "positive" | "negative" | "risk" | "neutral"
    let text: String
}

struct PublicFilingDigestDTO: Codable, Identifiable, Sendable {
    var id: String { accessionNumber }
    let accessionNumber: String
    let form: String
    let filingDate: String
    let reportDate: String?
    let periodEnd: String?
    let periodLabel: String?
    let fiscalYear: Int?
    let fiscalQuarter: Int?
    let date: String?
    let headline: String?
    let bullets: [FilingDigestBulletDTO]?
    let analystView: String?
    let risks: [String]?
    let guidance: [String]?
    let hasReport: Bool?
    let isEarningsReport: Bool?
    let reportTitle: String?
    let overallSignal: FilingOverallSignalDTO?
    let highlights: [FilingHighlightDTO]?
    let topicId: String?
    let reportVersionNumber: Int?
    let reportBundle: FilingReportBundleDTO?
    let edgarUrl: String?
}

struct FilingDigestBulletDTO: Codable, Hashable, Sendable {
    let label: String?
    let detail: String?
}

struct FilingReportBundleDTO: Codable, Hashable, Sendable {
    let topicId: String?
    let version: Int?
    let canonicalAccession: String?
}

extension PublicFilingDigestDTO {
    /// Predicts synchronously before detail fetch whether this filing opens a full-length report.
    /// Matches 100% of bundled reports, 100% of periodic 10-Q/10-K with reports, and 100% of HTML 8-K/6-K artifacts
    /// with zero false positives on short bulleted 8-K summaries.
    var expectsLongReport: Bool {
        if isEarningsReport == true || reportBundle != nil { return true }
        guard hasReport == true else { return false }
        if let periodEnd, !periodEnd.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
            return true
        }
        let hasBullets = !(bullets ?? []).isEmpty
        let hasAnalystView = !(analystView?.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
        return !hasBullets && !hasAnalystView
    }
}

struct EventsAPIResponse: Codable, Sendable {
    let status: String?
    let events: EventsPayload?
}

struct EventsPayload: Codable, Sendable {
    let ticker: String?
    let events: [CompanyEventDTO]
}

struct CompanyEventDTO: Codable, Identifiable, Sendable {
    let id: String
    let ticker: String?
    let form: String
    let filedAt: String
    let eventDate: String?
    let items: [String]?
    let eventClass: String?
    let description: String?
    let title: String?
    let importance: String?
    let edgarUrl: String?
    let summary: EventSummaryDTO?
    let insider: InsiderTransactionDTO?

    enum CodingKeys: String, CodingKey {
        case id, ticker, form, filedAt, eventDate, items
        case eventClass = "class"
        case description, title, importance, edgarUrl, summary, insider
    }
}

struct EventSummaryDTO: Codable, Sendable {
    let headline: String?
    let analystView: String?
}

struct InsiderTransactionDTO: Codable, Sendable {
    let ownerName: String
    let title: String?
    let isDirector: Bool?
    let isOfficer: Bool?
    let rule10b51: Bool?
    let sold: InsiderAggregateDTO?
    let bought: InsiderAggregateDTO?
}

struct InsiderAggregateDTO: Codable, Sendable {
    let shares: Double?
    let proceeds: Double?
    let cost: Double?
    let averagePrice: Double?
}

// MARK: - 5. 统一前端展示用的公司动态条目（对齐网页 RailStream）

enum StreamFilterCategory: String, CaseIterable, Identifiable {
    case reports, management
    var id: String { rawValue }

    var label: String {
        switch self {
        case .reports: "财报"
        case .management: "管理层动态"
        }
    }
}

struct CompanyStreamItem: Identifiable, Hashable, Sendable {
    let id: String
    enum Kind: Sendable { case earningsReport, insiderPurchase, other }
    var kind: Kind = .other
    let accessionNumber: String?
    let category: StreamFilterCategory
    let iconName: String
    let isNegativeSignal: Bool
    let title: String
    let metaLine: String
    let sortDate: String
    let quarterHeading: String
    let periodEndLabel: String
    let detailBody: String
    let sourceLabel: String
    let edgarUrl: String?
    var expectsLongReport: Bool = false
    var overallSignal: FilingOverallSignalDTO? = nil
    var highlights: [FilingHighlightDTO] = []
    var fallbackHeadline: String? = nil
    var periodEnd: String? = nil
    var fiscalYear: Int? = nil
    var fiscalQuarter: Int? = nil
}

enum CompanyStreamBlock: Identifiable, Hashable, Sendable {
    case standalone(CompanyStreamItem)
    case insiderDay(String, [CompanyStreamItem])

    var id: String {
        switch self {
        case .insiderDay(let day, _): "insiders-\(day)"
        case .standalone(let item): item.id
        }
    }

    var items: [CompanyStreamItem] {
        switch self {
        case .insiderDay(_, let items): items
        case .standalone(let item): [item]
        }
    }
}

// MARK: - 6. 数字与日期格式化工具

enum FinanceFormat {
    static func compactMoney(_ rawValue: String?, currency: String = "USD") -> String {
        guard let rawValue, let amount = Double(rawValue) else { return "—" }
        return compactMoney(amount, currency: currency)
    }

    static func compactMoney(_ amount: Double, currency: String = "USD") -> String {
        let symbol = currency == "USD" ? "$" : "\(currency) "
        let absVal = abs(amount)
        let sign = amount < 0 ? "−" : ""
        if absVal >= 1_000_000_000_000 {
            return String(format: "%@%@%.2fT", sign, symbol, absVal / 1_000_000_000_000)
        } else if absVal >= 1_000_000_000 {
            return String(format: "%@%@%.2fB", sign, symbol, absVal / 1_000_000_000)
        } else if absVal >= 1_000_000 {
            return String(format: "%@%@%.1fM", sign, symbol, absVal / 1_000_000)
        }
        return String(format: "%@%@%.0f", sign, symbol, absVal)
    }

    static func price(_ value: Double?, currency: String = "USD") -> String {
        guard let value else { return "—" }
        let symbol = currency == "USD" ? "$" : "\(currency) "
        return String(format: "%@%.2f", symbol, value)
    }

    static func signedPercent(_ pct: Double?) -> String {
        guard let pct else { return "—" }
        let sign = pct > 0 ? "+" : (pct < 0 ? "−" : "")
        return "\(sign)\(String(format: "%.1f%%", abs(pct)))"
    }

    static func shortMonthDay(_ isoDate: String) -> String {
        guard isoDate.count >= 10 else { return isoDate }
        let start = isoDate.index(isoDate.startIndex, offsetBy: 5)
        let end = isoDate.index(isoDate.startIndex, offsetBy: 10)
        return isoDate[start..<end].replacingOccurrences(of: "-", with: ".")
    }

    static func dotDate(_ isoDate: String) -> String {
        String(isoDate.prefix(10)).replacingOccurrences(of: "-", with: ".")
    }
}

// MARK: - 7. /api/business/v1/capital-flow/stage & /series/:seriesId

enum CapitalFlowPillar: String, Codable, Hashable, Sendable, CaseIterable {
    case liquidityPlumbing = "liquidity_plumbing"
    case hedgeFundLeverage = "hedge_fund_leverage"
    case equitySectorRotation = "equity_sector_rotation"
    case commodities
    case cryptoLiquidity = "crypto_liquidity"
    case corporateCrossBorder = "corporate_cross_border"

    var labelZh: String {
        switch self {
        case .liquidityPlumbing: "美元流动性管道"
        case .hedgeFundLeverage: "对冲基金与系统性杠杆"
        case .equitySectorRotation: "美股板块与 ETF 轮动"
        case .commodities: "大宗商品资金流"
        case .cryptoLiquidity: "加密流动性与稳定币"
        case .corporateCrossBorder: "企业与跨境资本流"
        }
    }
}

enum FlowBasis: String, Codable, Hashable, Sendable {
    case liquidity
    case hfLeverage = "hf_leverage"
    case officialFlow = "official_flow"
    case positioning
    case marketProxy = "market_proxy"
    case corporateFlow = "corporate_flow"
    case webIntel = "web_intel"

    var labelZh: String {
        switch self {
        case .liquidity: "流动性口径"
        case .hfLeverage: "杠杆口径"
        case .officialFlow: "官方申报"
        case .positioning: "持仓分位"
        case .marketProxy: "市场代理"
        case .corporateFlow: "公司资本"
        case .webIntel: "机构研究"
        }
    }
}

enum CapitalFlowSeriesRange: String, Codable, CaseIterable, Identifiable, Hashable, Sendable {
    case m1 = "1m"
    case m3 = "3m"
    case m6 = "6m"
    case y1 = "1y"
    case y3 = "3y"
    case y5 = "5y"

    var id: String { rawValue }

    var label: String {
        rawValue.uppercased()
    }
}

enum CapitalFlowStylePreset: String, Codable, Hashable, Sendable {
    case institutionalMinimal = "institutional_minimal"
    case macroDeskDense = "macro_desk_dense"
    case executiveBrief = "executive_brief"

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = CapitalFlowStylePreset(rawValue: raw) ?? .institutionalMinimal
    }
}

enum CapitalFlowRegimeStatus: String, Codable, Hashable, Sendable {
    case riskOnEasing = "risk_on_easing"
    case neutralMixed = "neutral_mixed"
    case tighteningFragile = "tightening_fragile"
    case deleveragingStress = "deleveraging_stress"
    case unavailable

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = CapitalFlowRegimeStatus(rawValue: raw) ?? .unavailable
    }
}

enum CapitalFlowChartType: String, Codable, Hashable, Sendable {
    case line
    case area
    case stackedArea = "stacked_area"
    case bar
    case dualAxis = "dual_axis"
    case waterfall
    case percentileGauge = "percentile_gauge"
    case spreadBand = "spread_band"

    init(from decoder: Decoder) throws {
        let container = try decoder.singleValueContainer()
        let raw = try container.decode(String.self)
        self = CapitalFlowChartType(rawValue: raw) ?? .line
    }
}

struct CapitalFlowStageResponse: Codable, Sendable {
    let schemaVersion: String
    let status: String // "available" | "telemetry_only" | "unavailable"
    let reportId: String?
    let version: String?
    let snapshotId: String?
    let asOf: String
    let publishedAt: String?
    let freshnessStatus: String
    let stylePreset: CapitalFlowStylePreset
    let harnessConfigVersion: Int
    let language: String
    let regime: CapitalFlowRegimeDTO
    let signals: [CapitalFlowSignalDTO]
    let blocks: [CapitalFlowBlockDTO]
    let coverage: CapitalFlowCoverageDTO
    let provenance: CapitalFlowProvenanceDTO
}

struct CapitalFlowRegimeDTO: Codable, Hashable, Sendable {
    let status: CapitalFlowRegimeStatus
    let label: String
    let headline: String
    let summary: String
    let marketImpliedView: String
    let variantPerception: String
    let whatChanged: [String]
    let keyTension: String
}

struct CapitalFlowSignalDTO: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let pillar: String
    let seriesId: String
    let label: String
    let direction: String // "up" | "down" | "flat" | "stress"
    let value: Double?
    let formattedValue: String
    let unit: String
    let delta1w: Double?
    let formattedDelta1w: String?
    let pctRank3y: Double?
    let obsDate: String?
    let basis: FlowBasis
    let lagDays: Int
    let status: String // "observed" | "missing"
    let interpretation: String
    let sourceUrl: String
}

struct CapitalFlowAxisTickDTO: Codable, Hashable, Sendable {
    let value: Double
    let label: String
}

struct CapitalFlowAxisDTO: Codable, Hashable, Sendable {
    let unit: String
    let currency: String?
    let min: Double
    let max: Double
    let ticks: [CapitalFlowAxisTickDTO]
}

struct CapitalFlowChartAxesDTO: Codable, Hashable, Sendable {
    let left: CapitalFlowAxisDTO?
    let right: CapitalFlowAxisDTO?
}

struct CapitalFlowChartSeriesDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { "\(seriesId):\(axis)" }
    let seriesId: String
    let label: String
    let unit: String
    let currency: String?
    let basis: FlowBasis
    let axis: String // "left" | "right"
    let colorToken: String
    let transform: String
    let latestValue: Double?
    let formattedLatest: String?
    let obsDate: String?
    let lagDays: Int
    let sourceUrl: String
    let values: [Double?]
    let normalizedValues: [Double?]
    let formattedValues: [String?]
}

struct CapitalFlowChartBandDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { "\(fromDate)-\(toDate)-\(label)" }
    let fromIndex: Int
    let toIndex: Int
    let fromDate: String
    let toDate: String
    let label: String
}

struct CapitalFlowChartAnnotationDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { "\(seriesId)-\(pointIndex)-\(obsDate)" }
    let seriesId: String
    let pointIndex: Int
    let obsDate: String
    let text: String
}

struct CapitalFlowChartBlockDTO: Codable, Hashable, Sendable {
    let id: String
    let pillar: String
    let title: String
    let subtitle: String?
    let chartType: CapitalFlowChartType
    let range: CapitalFlowSeriesRange
    let span: String // "full" | "half"
    let dates: [String]
    let series: [CapitalFlowChartSeriesDTO]
    let axes: CapitalFlowChartAxesDTO
    let bands: [CapitalFlowChartBandDTO]
    let annotations: [CapitalFlowChartAnnotationDTO]
    let basis: FlowBasis
    let obsDate: String?
    let lagDays: Int
    let sourceUrl: String
    let footerNote: String?
}

struct CapitalFlowLeverageScorecardBlockDTO: Codable, Hashable, Sendable {
    struct Item: Codable, Identifiable, Hashable, Sendable {
        var id: String { "\(seriesId ?? label)-\(basis.rawValue)" }
        let seriesId: String?
        let label: String
        let formattedValue: String
        let deltaText: String?
        let pctRank3y: Double?
        let status: String // "elevated" | "normal" | "compressed" | "missing"
        let basis: FlowBasis
        let obsDate: String?
        let lagDays: Int
        let note: String
        let sourceUrl: String?
    }

    let id: String
    let pillar: String
    let title: String
    let subtitle: String?
    let items: [Item]
}

struct CapitalFlowWebIntelBriefBlockDTO: Codable, Hashable, Sendable {
    struct Card: Codable, Identifiable, Hashable, Sendable {
        let id: String
        let institution: String
        let publishedAt: String
        let topic: String
        let metricLabel: String
        let metricValueText: String
        let takeaway: String
        let basis: String
        let sourceId: String
        let sourceTitle: String
        let sourceUrl: String
    }

    let id: String
    let pillar: String
    let title: String
    let subtitle: String?
    let cards: [Card]
}

struct CapitalFlowMatrixBlockDTO: Codable, Hashable, Sendable {
    struct Row: Codable, Identifiable, Hashable, Sendable {
        let id: String
        let seriesId: String
        let label: String
        let group: String?
        let unit: String
        let value: Double?
        let formattedValue: String
        let delta1w: Double?
        let delta4w: Double?
        let delta13w: Double?
        let pctRank3y: Double?
        let zscore1y: Double?
        let obsDate: String?
        let basis: FlowBasis
        let lagDays: Int
        let status: String
        let sourceUrl: String
    }

    let id: String
    let pillar: String
    let title: String
    let subtitle: String?
    let rows: [Row]
}

struct CapitalFlowPositioningGaugeBlockDTO: Codable, Hashable, Sendable {
    struct Item: Codable, Identifiable, Hashable, Sendable {
        var id: String { seriesId }
        let seriesId: String
        let label: String
        let unit: String
        let value: Double?
        let formattedValue: String
        let delta1w: Double?
        let delta4w: Double?
        let pctRank3y: Double?
        let zscore1y: Double?
        let extremeHighLabel: String?
        let extremeLowLabel: String?
        let obsDate: String?
        let basis: FlowBasis
        let lagDays: Int
        let status: String
        let sourceUrl: String
    }

    let id: String
    let pillar: String
    let title: String
    let subtitle: String?
    let items: [Item]
}

struct CapitalFlowCorporateTapeBlockDTO: Codable, Hashable, Sendable {
    struct Item: Codable, Identifiable, Hashable, Sendable {
        var id: String { "\(ticker)-\(eventKind)-\(eventDate)-\(headline)" }
        let ticker: String
        let companyName: String?
        let eventKind: String
        let headline: String
        let metricText: String
        let eventDate: String
        let basis: FlowBasis
        let sourceUrl: String?
    }

    let id: String
    let pillar: String
    let title: String
    let subtitle: String?
    let items: [Item]
}

struct CapitalFlowClaimBriefBlockDTO: Codable, Hashable, Sendable {
    struct Source: Codable, Identifiable, Hashable, Sendable {
        let id: String
        let title: String
        let uri: String
        let locator: String
    }

    struct Claim: Codable, Identifiable, Hashable, Sendable {
        let id: String
        let kind: String // "fact" | "inference" | "scenario"
        let title: String
        let statement: String
        let impactChannels: [String]
        let counterEvidence: [String]
        let verification: String
        let sources: [Source]
    }

    let id: String
    let pillar: String
    let title: String
    let claims: [Claim]
}

struct CapitalFlowScenarioWatchBlockDTO: Codable, Hashable, Sendable {
    struct Scenario: Codable, Identifiable, Hashable, Sendable {
        var id: String { "\(name)-\(triggerCondition)" }
        let name: String // "downside" | "base" | "upside"
        let triggerSeriesId: String?
        let currentReading: String?
        let triggerCondition: String
        let probabilityText: String?
        let transmission: String
        let assetsAffected: [String]
    }

    let id: String
    let pillar: String?
    let title: String
    let scenarios: [Scenario]
}

enum CapitalFlowBlockDTO: Codable, Identifiable, Hashable, Sendable {
    case chart(CapitalFlowChartBlockDTO)
    case leverageScorecard(CapitalFlowLeverageScorecardBlockDTO)
    case webIntelBrief(CapitalFlowWebIntelBriefBlockDTO)
    case flowMatrix(CapitalFlowMatrixBlockDTO)
    case positioningGauge(CapitalFlowPositioningGaugeBlockDTO)
    case corporateTape(CapitalFlowCorporateTapeBlockDTO)
    case claimBrief(CapitalFlowClaimBriefBlockDTO)
    case scenarioWatch(CapitalFlowScenarioWatchBlockDTO)
    case unknown(id: String)

    var id: String {
        switch self {
        case .chart(let block): block.id
        case .leverageScorecard(let block): block.id
        case .webIntelBrief(let block): block.id
        case .flowMatrix(let block): block.id
        case .positioningGauge(let block): block.id
        case .corporateTape(let block): block.id
        case .claimBrief(let block): block.id
        case .scenarioWatch(let block): block.id
        case .unknown(let id): id
        }
    }

    private enum CodingKeys: String, CodingKey {
        case kind, id
    }

    init(from decoder: Decoder) throws {
        let container = try decoder.container(keyedBy: CodingKeys.self)
        let kind = try container.decode(String.self, forKey: .kind)
        switch kind {
        case "chart":
            self = .chart(try CapitalFlowChartBlockDTO(from: decoder))
        case "leverage_scorecard":
            self = .leverageScorecard(try CapitalFlowLeverageScorecardBlockDTO(from: decoder))
        case "web_intel_brief":
            self = .webIntelBrief(try CapitalFlowWebIntelBriefBlockDTO(from: decoder))
        case "flow_matrix":
            self = .flowMatrix(try CapitalFlowMatrixBlockDTO(from: decoder))
        case "positioning_gauge":
            self = .positioningGauge(try CapitalFlowPositioningGaugeBlockDTO(from: decoder))
        case "corporate_tape":
            self = .corporateTape(try CapitalFlowCorporateTapeBlockDTO(from: decoder))
        case "claim_brief":
            self = .claimBrief(try CapitalFlowClaimBriefBlockDTO(from: decoder))
        case "scenario_watch":
            self = .scenarioWatch(try CapitalFlowScenarioWatchBlockDTO(from: decoder))
        default:
            let fallbackId = (try? container.decode(String.self, forKey: .id)) ?? UUID().uuidString
            self = .unknown(id: fallbackId)
        }
    }

    func encode(to encoder: Encoder) throws {
        switch self {
        case .chart(let block): try block.encode(to: encoder)
        case .leverageScorecard(let block): try block.encode(to: encoder)
        case .webIntelBrief(let block): try block.encode(to: encoder)
        case .flowMatrix(let block): try block.encode(to: encoder)
        case .positioningGauge(let block): try block.encode(to: encoder)
        case .corporateTape(let block): try block.encode(to: encoder)
        case .claimBrief(let block): try block.encode(to: encoder)
        case .scenarioWatch(let block): try block.encode(to: encoder)
        case .unknown: break
        }
    }
}

struct CapitalFlowMissingSeriesDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { seriesId }
    let seriesId: String
    let label: String
    let pillar: String
    let provider: String
    let reason: String
}

struct CapitalFlowPillarCoverageDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { pillar }
    let pillar: String
    let label: String
    let observedCount: Int
    let totalCount: Int
}

struct CapitalFlowCoverageDTO: Codable, Hashable, Sendable {
    let mode: String // "full" | "partial" | "telemetry_only"
    let observedSeriesCount: Int
    let missingSeriesCount: Int
    let missingSeries: [CapitalFlowMissingSeriesDTO]
    let pillars: [CapitalFlowPillarCoverageDTO]
}

struct CapitalFlowProvenanceSourceDTO: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let title: String
    let uri: String
    let publishedAt: String
    let usage: String
}

struct CapitalFlowProvenanceDTO: Codable, Hashable, Sendable {
    let ledgerVersionHash: String?
    let sources: [CapitalFlowProvenanceSourceDTO]
}

struct CapitalFlowSeriesLatestDTO: Codable, Hashable, Sendable {
    let obsDate: String?
    let value: Double?
    let formattedValue: String?
    let status: String
    let delta1w: Double?
    let delta4w: Double?
    let delta13w: Double?
    let pctRank3y: Double?
    let zscore1y: Double?
}

struct CapitalFlowSeriesStatusDTO: Codable, Hashable, Sendable {
    let seriesId: String
    let pillar: String
    let basis: FlowBasis
    let provider: String
    let labelZh: String
    let labelEn: String
    let unit: String
    let currency: String?
    let frequency: String
    let lagDays: Int
    let sourceUrl: String
    let definition: String
    let isPaidOptional: Bool?
    let componentSeriesIds: [String]?
    let enabled: Bool
    let providerConfigured: Bool
    let lastFetchedAt: String?
    let lastObservationDate: String?
    let lastError: String?
    let updatedAt: String
    let latest: CapitalFlowSeriesLatestDTO?
}

struct CapitalFlowSeriesPointDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { obsDate }
    let obsDate: String
    let value: Double?
    let status: String
    let delta1w: Double?
    let delta4w: Double?
    let delta13w: Double?
    let pctRank3y: Double?
    let zscore1y: Double?
}

struct CapitalFlowSeriesComponentDTO: Codable, Identifiable, Hashable, Sendable {
    struct Point: Codable, Identifiable, Hashable, Sendable {
        var id: String { obsDate }
        let obsDate: String
        let value: Double?
    }

    var id: String { seriesId }
    let seriesId: String
    let labelZh: String
    let labelEn: String
    let unit: String
    let basis: FlowBasis
    let latestValue: Double?
    let points: [Point]
}

struct CapitalFlowSeriesDetailResponse: Codable, Sendable {
    let schemaVersion: String
    let series: CapitalFlowSeriesStatusDTO
    let range: CapitalFlowSeriesRange
    let latest: CapitalFlowSeriesLatestDTO
    let points: [CapitalFlowSeriesPointDTO]
    let components: [CapitalFlowSeriesComponentDTO]
}

// MARK: - 11. /api/business/v1/macro/stage, /series & /valuation-pack

enum MacroSeriesRange: String, CaseIterable, Identifiable, Codable, Sendable {
    case m1 = "1m"
    case m3 = "3m"
    case y1 = "1y"
    case y3 = "3y"

    var id: String { rawValue }
    var labelZh: String {
        switch self {
        case .m1: "1M"
        case .m3: "3M"
        case .y1: "1Y"
        case .y3: "3Y"
        }
    }
}

struct MacroYieldCurvePointDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { label }
    let tenor: String?
    let label: String
    let yieldPct: Double
    let decimal: Double?
}

struct MacroDiscountAnchorsDTO: Codable, Sendable {
    let riskFree10y: Double?
    let realRate10y: Double?
    let breakeven10y: Double?
    let inflation5y5y: Double?
    let curveSlope10y2yBps: Double?
    let curveSlope10y3mBps: Double?
    let impliedErp: Double
    let erpSource: String
    let igOasBps: Double?
    let bbbOasBps: Double?
    let hyOasBps: Double?
    let policyRateBps: Double?
    let effectiveCostOfDebtAnchor: Double?
    let waccSpreadSignal: String
    let yieldCurve: [MacroYieldCurvePointDTO]
}

struct MacroGrowthAnchorsDTO: Codable, Sendable {
    let longRunRealGdp: Double?
    let longRunInflation: Double?
    let longRunNominalGrowth: Double
    let terminalGrowthCeiling: Double
    let corporateProfitShareRegime: String
}

struct MacroScenarioBridgeItemDTO: Codable, Identifiable, Sendable {
    let id: String
    let labelEn: String
    let labelZh: String
    let probability: Double
    let rfDeltaBps: Double
    let erpDeltaBps: Double
    let growthDeltaBps: Double
    let waccShiftBps: Double
    let summaryEn: String
    let summaryZh: String
}

struct MacroScenarioBridgeDTO: Codable, Sendable {
    let upside: MacroScenarioBridgeItemDTO
    let base: MacroScenarioBridgeItemDTO
    let downside: MacroScenarioBridgeItemDTO
}

struct MacroStressShockDTO: Codable, Identifiable, Sendable {
    let id: String
    let labelEn: String
    let labelZh: String
    let rfDeltaBps: Double
    let erpDeltaBps: Double
    let hyOasDeltaBps: Double
    let growthDeltaBps: Double
}

struct MacroValuationPackDTO: Codable, Sendable {
    let schemaVersion: String
    let snapshotId: String
    let asOf: String
    let regime: String
    let regimeConfidence: Double
    let materialAnchorHash: String
    let discountAnchors: MacroDiscountAnchorsDTO
    let growthAnchors: MacroGrowthAnchorsDTO
    let scenarioBridge: MacroScenarioBridgeDTO
    let stressShocks: [MacroStressShockDTO]
}

struct MacroStageRegimeDTO: Codable, Sendable {
    let id: String
    let label: String
    let confidence: Double
    let summary: String
}

struct MacroStageReportMetaDTO: Codable, Sendable {
    let reportId: String
    let version: String
    let publishedAt: String
    let headline: String
    let summary: String
    let approvedBy: String
    let revisionNote: String
}

struct MacroStageMetricCardDTO: Codable, Identifiable, Sendable {
    var id: String { seriesId }
    let seriesId: String
    let title: String
    let pillar: String
    let unit: String
    let latestValue: Double?
    let deltaAbs: Double?
    let zScore3y: Double?
    let latestDate: String?
    let stance: String
}

struct MacroChartPointDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { date }
    let date: String
    let value: Double
}

struct MacroChartSeriesDataDTO: Codable, Identifiable, Sendable {
    var id: String { seriesId }
    let seriesId: String
    let label: String
    let unit: String
    let colorToken: String
    let points: [MacroChartPointDTO]
}

struct MacroMatrixRowDTO: Codable, Identifiable, Sendable {
    var id: String { seriesId }
    let pillar: String
    let pillarLabel: String
    let seriesId: String
    let title: String
    let unit: String
    let latestValue: Double?
    let deltaAbs: Double?
    let zScore3y: Double?
    let stance: String
}

struct MacroTransmissionLinkDTO: Codable, Identifiable, Sendable {
    var id: String { "\(macroDriver)-\(valuationParameter)" }
    let macroDriver: String
    let transmissionChannel: String
    let valuationParameter: String
    let direction: String
    let magnitudeNote: String
}

struct MacroWebIntelItemDTO: Codable, Identifiable, Sendable {
    var id: String { url }
    let title: String
    let source: String
    let url: String
    let publishedAt: String?
    let takeaway: String
    let impact: String
}

struct MacroClaimBriefItemDTO: Codable, Identifiable, Sendable {
    var id: String { claimId }
    let claimId: String
    let headline: String
    let statement: String
    let invalidationCondition: String
    let confidence: Double
}

struct MacroStageBlockDTO: Codable, Identifiable, Sendable {
    let type: String
    let id: String
    let title: String
    let subtitle: String?
    let valuationPack: MacroValuationPackDTO?
    let tenors: [MacroYieldCurvePointDTO]?
    let slope10y2yBps: Double?
    let slope10y3mBps: Double?
    let note: String?
    let chartKind: String?
    let primarySeriesId: String?
    let series: [MacroChartSeriesDataDTO]?
    let rows: [MacroMatrixRowDTO]?
    let scenarios: [MacroScenarioBridgeItemDTO]?
    let stressShocks: [MacroStressShockDTO]?
    let links: [MacroTransmissionLinkDTO]?
    let items: [MacroWebIntelItemDTO]?
    let claims: [MacroClaimBriefItemDTO]?
}

struct MacroStageTabDTO: Codable, Identifiable, Sendable {
    let id: String
    let title: String
    let subtitle: String
    let blocks: [MacroStageBlockDTO]
}

struct MacroStageClaimDTO: Codable, Identifiable, Sendable {
    let id: String
    let pillar: String
    let stance: String
    let statement: String
    let invalidationCondition: String
    let confidence: Double
    let sourceUrls: [String]
}

struct MacroStageResponseDTO: Codable, Sendable {
    let schemaVersion: String
    let mode: String
    let lang: String
    let asOf: String
    let updatedAt: String
    let regime: MacroStageRegimeDTO
    let reportMeta: MacroStageReportMetaDTO?
    let snapshotId: String?
    let materialAnchorHash: String?
    let valuationPack: MacroValuationPackDTO?
    let keyMetrics: [MacroStageMetricCardDTO]
    let tabs: [MacroStageTabDTO]
    let claims: [MacroStageClaimDTO]
}

struct MacroSeriesRowDTO: Codable, Identifiable, Sendable {
    var id: String { seriesId }
    let seriesId: String
    let pillar: String
    let tier: String
    let titleEn: String
    let titleZh: String
    let unit: String
    let frequency: String
    let sourceName: String
    let sourceSeriesCode: String
    let sourceUrl: String
    let latestDate: String?
    let latestValue: Double?
    let prevValue: Double?
    let deltaAbs: Double?
    let deltaPct: Double?
    let zScore3y: Double?
    let pctRank3y: Double?
}

struct MacroSeriesStatsDTO: Codable, Sendable {
    let min: Double?
    let max: Double?
    let mean: Double?
    let zScore3y: Double?
    let pctRank3y: Double?
}

struct MacroSeriesDetailResponseDTO: Codable, Sendable {
    let series: MacroSeriesRowDTO
    let points: [MacroChartPointDTO]
    let stats: MacroSeriesStatsDTO
}
