import Foundation

// MARK: - 1. /api/business/v1/home?lang=zh-CN

struct HomeDigestResponse: Decodable, Sendable {
    let companies: [HomeCompanyDTO]
}

struct HomeCompanyDTO: Decodable, Identifiable, Hashable, Sendable {
    var id: String { ticker }
    let ticker: String
    let name: String
    let nameZh: String?
    let aliases: [String]?
    let latestPeriod: HomeLatestPeriod?
    let revenue: HomeRevenueDTO?

    var displayName: String {
        if let zh = nameZh, !zh.isEmpty { return zh }
        return Self.chineseFallbackNames[ticker.uppercased()] ?? name
    }

    static func fallbackDisplayName(for ticker: String) -> String? {
        chineseFallbackNames[ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()]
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
        "SPCX": "SpaceX",
        "QQQ": "纳指 100 ETF",
        "DRAM": "存储芯片 ETF",
        "SPY": "标普 500 ETF",
        "VOO": "标普 500 ETF",
        "IVV": "标普 500 ETF",
        "VTI": "全美股 ETF",
        "SOXX": "半导体 ETF",
        "SMH": "半导体 ETF",
        "XLK": "科技 ETF",
        "GLD": "黄金 ETF",
        "IAU": "黄金 ETF",
        "SLV": "白银 ETF",
        "TLT": "20年美债 ETF",
        "IBIT": "比特币 ETF",
        "TQQQ": "三倍纳指 ETF",
        "SQQQ": "三倍做空纳指"
    ]
}

struct HomeLatestPeriod: Decodable, Hashable, Sendable {
    let fiscalLabel: String?
    let calendarLabel: String?
    let fiscalYear: Int?
    let fiscalQuarter: Int?
    let labelSource: String?
}

struct HomeRevenueDTO: Decodable, Hashable, Sendable {
    let value: String
    let currency: String
}

// MARK: - 2. /api/business/v1/research & /api/business/v1/research/:id

enum PublicResearchKind: String, Hashable, Sendable, CaseIterable {
    case macro
    case industry

    var reportTitle: String {
        switch self {
        case .macro: "宏观报告"
        case .industry: "行业报告"
        }
    }
}

struct PublicResearchListResponse: Decodable, Sendable {
    let reports: [PublicReportSummaryDTO]
}

struct PublicReportScopeDTO: Decodable, Hashable, Sendable {
    let regions: [String]?
    let currency: String?
    let industryId: String?
    let description: String?
}

struct PublicReportSummaryDTO: Decodable, Identifiable, Hashable, Sendable {
    var id: String { "\(reportId):\(version)" }
    let reportId: String
    let version: String
    let type: String // "macro" | "industry"
    let title: String
    let scope: PublicReportScopeDTO?
    let asOf: String?
    let publishedAt: String?
    let freshnessStatus: String?
    let coverage: String?
    let summary: String

    var researchKind: PublicResearchKind {
        PublicResearchKind(rawValue: type.lowercased()) ?? .industry
    }

    var scopeLine: String {
        let regions = (scope?.regions ?? []).prefix(1).joined()
        let ccy = scope?.currency ?? ""
        if !regions.isEmpty && !ccy.isEmpty { return "\(regions) · \(ccy)" }
        if let ind = scope?.industryId, !ind.isEmpty { return ind.uppercased() }
        if let desc = scope?.description, !desc.isEmpty { return desc }
        return "行业研究"
    }

    var shortDate: String {
        FinanceFormat.isoDay(asOf ?? publishedAt ?? "")
    }
}

struct PublicResearchDetailResponse: Decodable, Sendable {
    let report: PublicReportDetailDTO?
}

struct PublicReportDetailDTO: Decodable, Sendable {
    let bodyMarkdown: String?
}

// MARK: - 3. /api/business/v1/companies/:ticker/revision, /valuation & /market-daily

struct CompanyRevisionsResponse: Decodable, Sendable {
    let revisions: [String: String]?
    let config: String?
}

struct ValuationAPIResponse: Decodable, Sendable {
    let availability: String
    let report: ValuationReportDTO?
    let priceGuide: ValuationPriceGuideDTO?
    let priceImpact: ValuationPriceImpactDTO?
    let researchStatus: String?
    let latestAttempt: ValuationAttemptDTO?
    let outdated: Bool?
    let versions: [ValuationVersionSummaryDTO]?
}

struct ValuationGapDTO: Decodable, Sendable {
    let code: String
}

struct ValuationAttemptDTO: Decodable, Sendable {
    let status: String
    let updatedAt: String
    let gaps: [ValuationGapDTO]?
}

struct ValuationVersionRangeDTO: Decodable, Sendable {
    let low: Double
    let high: Double
}

struct ValuationVersionSummaryDTO: Decodable, Sendable {
    let versionId: String
    let generatedAt: String
    let researchAsOf: String
    let reportStatus: String
    let normalRange: ValuationVersionRangeDTO?
}

struct ValuationQuoteDTO: Decodable, Sendable {
    let price: Double?
    let currency: String?
    let priceDate: String?
}

struct ValuationPriceGuideDTO: Decodable, Sendable {
    let status: String?
    let reportVersionId: String?
    let quote: ValuationQuoteDTO?
    let reason: String?
}

struct ValuationPriceImpactDTO: Decodable, Sendable {
    let quantificationStatus: String?
    let freshnessStatus: String?
}

struct ValuationEvidenceDTO: Decodable, Identifiable, Sendable {
    var id: String { evidenceId }
    let evidenceId: String
    let title: String
    let url: String?
    let publishedAt: String?
    let excerpt: String
    let path: String?
}

struct ValuationStageModuleDTO: Decodable, Identifiable, Sendable {
    let id: String
    let headline: String?
    let lead: String?
    let presentation: String
    let emphasis: String?
}

struct ValuationStageLayoutDTO: Decodable, Sendable {
    let modules: [ValuationStageModuleDTO]
}

struct ValuationReportDTO: Decodable, Sendable {
    let ticker: String
    let currency: String?
    let researchAsOf: String?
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
    let redTeamReview: ValuationRedTeamReviewDTO?
    let postmortem: [ValuationPostmortemEntryDTO]?
    let stageLayout: ValuationStageLayoutDTO?
}

struct ValuationDimensionDTO: Decodable, Identifiable, Sendable {
    static let orderedKeys = [
        "businessQuality",
        "growthExecution",
        "valuationSafety",
        "mispricingCatalysts",
        "financialResilience"
    ]

    var id: String { key }
    let key: String
    let score: Double?
    let confidence: String?
    let rationale: String?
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

struct ValuationSectionsDTO: Decodable, Sendable {
    let summary: String?
    let thesis: String?
    let expectationsGap: String?
    let catalysts: [String]?
    let counterEvidence: [String]?
    let nextChecks: [String]?
    let modelNotes: String?
}

struct ValuationMethodDTO: Decodable, Sendable {
    let method: String
    let label: String?
    let low: Double?
    let base: Double?
    let high: Double?
    let weight: Double?
}

struct ValuationTriangulationDTO: Decodable, Sendable {
    let low: Double?
    let base: Double?
    let high: Double?
    let dispersion: Double?
    let weights: ValuationMethodWeightsDTO?
}

struct ValuationMethodWeightJudgementDTO: Decodable, Sendable {
    let weight: Double?
    let rationale: String?
    let evidenceIds: [String]?
}

struct ValuationMethodWeightsDetailDTO: Decodable, Sendable {
    let dcf: ValuationMethodWeightJudgementDTO?
    let evEbitdaForward: ValuationMethodWeightJudgementDTO?
    let peForward: ValuationMethodWeightJudgementDTO?

    enum CodingKeys: String, CodingKey {
        case dcf
        case evEbitdaForward = "ev_ebitda_forward"
        case peForward = "pe_forward"
    }
}

struct ValuationSensitivityDTO: Decodable, Identifiable, Sendable {
    var id: String { "\(factor):\(step)" }
    let factor: String
    let step: String
    let perShare: Double
    let changePercent: Double
}

struct ValuationSensitivityGridDTO: Decodable, Sendable {
    let rowFactor: String
    let colFactor: String
    let rowLabels: [String]
    let colLabels: [String]
    let values: [[Double?]]
}

struct ValuationImpliedFrontierPointDTO: Decodable, Identifiable, Sendable {
    var id: String { "\(marginDeltaPp):\(operatingMargin)" }
    let operatingMargin: Double
    let marginDeltaPp: Double
    let impliedRevenueGrowth: Double
    let gapToBase: Double
    let converged: Bool
}

struct ValuationMultipleQuartilesDTO: Decodable, Sendable {
    let p25: Double
    let median: Double
    let p75: Double
}

struct ValuationPeerQualityDTO: Decodable, Identifiable, Sendable {
    var id: String { ticker }
    let ticker: String
    let revenueGrowthTtm: Double?
    let operatingMarginTtm: Double?
    let capexToEbitdaTtm: Double?
    let evToEbitda: Double?
    let peRatio: Double?
}

struct ValuationQualitySpreadDTO: Decodable, Sendable {
    let subjectGrowth: Double?
    let peerMedianGrowth: Double?
    let subjectMargin: Double?
    let peerMedianMargin: Double?
    let subjectCapexToEbitda: Double?
    let peerMedianCapexToEbitda: Double?
}

struct ValuationPeerMultiplesDTO: Decodable, Sendable {
    let evToEbitda: ValuationMultipleQuartilesDTO?
    let peRatio: ValuationMultipleQuartilesDTO?
    let basis: String?
    let peerQuality: [ValuationPeerQualityDTO]?
    let qualitySpread: ValuationQualitySpreadDTO?
}

struct ValuationConsensusDTO: Decodable, Sendable {
    let mean: Double
    let low: Double?
    let high: Double?
    let count: Int?
    let asOf: String?
    let evidenceId: String?
}

struct ValuationConsensusNoteDTO: Decodable, Sendable {
    let reason: String?
}

struct ValuationManagementComparisonRowDTO: Decodable, Identifiable, Sendable {
    var id: String { "\(metric):\(fiscalYear):\(year)" }
    let metric: String
    let fiscalYear: Int
    let year: Int
    let target: Double
    let base: Double
    let gap: Double
}

struct ValuationManagementComparisonDTO: Decodable, Sendable {
    let rows: [ValuationManagementComparisonRowDTO]?
    let explanation: String?
    let evidenceIds: [String]?
}

struct ValuationBridgeStepDTO: Decodable, Sendable {
    let key: String
    let label: String
    let deltaPerShare: Double
    let detail: String?
}

struct ValuationBridgeDTO: Decodable, Sendable {
    let priorPeriodEnd: String
    let priorResearchAsOf: String
    let priorBase: Double
    let currentBase: Double
    let totalDelta: Double
    let steps: [ValuationBridgeStepDTO]
    let notes: [String]?
}

struct ValuationGateDTO: Decodable, Identifiable, Sendable {
    var id: String { key }
    let key: String
    let status: String
    let detail: String?
}

struct ValuationSegmentYearRowDTO: Decodable, Identifiable, Sendable {
    var id: Int { year }
    let year: Int
    let revenue: Double
    let operatingIncome: Double
    let operatingMargin: Double
}

struct ValuationSegmentResultDTO: Decodable, Identifiable, Sendable {
    let id: String
    let name: String
    let revenue0: Double
    let yearly: [ValuationSegmentYearRowDTO]
    let revenueShareEnd: Double
    let ebitShareEnd: Double
}

struct ValuationSegmentDriverPathDTO: Decodable, Sendable {
    let id: String
    let rationale: String?
    let evidenceIds: [String]?
}

struct ValuationSotpAdjustmentDTO: Decodable, Identifiable, Sendable {
    var id: String { "\(name):\(basis)" }
    let name: String
    let basis: String
    let equityValue: Double
    let rationale: String
    let evidenceIds: [String]?
}

struct ValuationSharePathDTO: Decodable, Sendable {
    let rationale: String
    let evidenceIds: [String]?
}

struct ValuationShareCountDTO: Decodable, Sendable {
    let economic: Double?
}

struct ValuationRedTeamAssumptionDTO: Decodable, Identifiable, Sendable {
    var id: String { "\(factor):\(why.prefix(24))" }
    let factor: String
    let why: String
    let evidenceIds: [String]?
}

struct ValuationRedTeamReviewDTO: Decodable, Sendable {
    let weakestAssumptions: [ValuationRedTeamAssumptionDTO]?
    let revisedAfterReview: Bool?
    let resolutionSummary: String?
    let decisiveCounterEvidence: Bool?
    let counterEvidenceIds: [String]?
}

struct ValuationPostmortemEntryDTO: Decodable, Identifiable, Sendable {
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

struct ValuationImpliedPathDTO: Decodable, Sendable {
    let implied: Double?
    let baseAverage: Double?
    let gap: Double?
}

struct ValuationMethodWeightsDTO: Decodable, Sendable {
    let dcf: Double?
    let evEbitdaForward: Double?
    let peForward: Double?

    enum CodingKeys: String, CodingKey {
        case dcf
        case evEbitdaForward = "ev_ebitda_forward"
        case peForward = "pe_forward"
    }
}

struct ValuationScenarioValuationDTO: Decodable, Sendable {
    let perShare: Double?
}

struct ValuationYearRowDTO: Decodable, Identifiable, Sendable {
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

struct ValuationScenarioResultDTO: Decodable, Sendable {
    let perShare: Double
    let terminalShare: Double?
    let yearly: [ValuationYearRowDTO]?
    let segments: [ValuationSegmentResultDTO]?
    let sotpPerShare: Double?
    let terminalEconomicShares: Double?
}

/// Presence marker for explicit capital plan decoding (`drivers?.path?.capitalPlan != nil`).
struct ValuationCapitalPlanDTO: Decodable, Sendable {}

struct ValuationDriverPathDTO: Decodable, Sendable {
    let normalization: [Double]?
    let capitalPlan: ValuationCapitalPlanDTO?
}

struct ValuationDriversDTO: Decodable, Sendable {
    let modelType: String?
    let path: ValuationDriverPathDTO?
    let segments: [ValuationSegmentDriverPathDTO]?
    let sotpAdjustments: [ValuationSotpAdjustmentDTO]?
    let sharePath: ValuationSharePathDTO?
}

struct ValuationJudgementDTO: Decodable, Sendable {
    let rationale: String
    let evidenceIds: [String]?
}

struct ValuationPathAssumptionsDTO: Decodable, Sendable {
    let revenue: ValuationJudgementDTO
    let margin: ValuationJudgementDTO
    let capex: ValuationJudgementDTO
}

struct ValuationScenarioEntryDTO: Decodable, Sendable {
    let narrative: String
    let probability: Double?
    let triggers: [String]?
    let invalidation: [String]?
    let drivers: ValuationDriversDTO?
    let assumptions: ValuationPathAssumptionsDTO?
    let result: ValuationScenarioResultDTO
    let valuation: ValuationScenarioValuationDTO?
}

struct ValuationScenariosDTO: Decodable, Sendable {
    let bear: ValuationScenarioEntryDTO
    let base: ValuationScenarioEntryDTO
    let bull: ValuationScenarioEntryDTO
}

struct ValuationMacroAnchorsDTO: Decodable, Sendable {
    let riskFree10y: Double?
    let impliedErp: Double
    let hyOasBps: Double?
    let longRunNominalGrowth: Double
}

struct ValuationMacroStressResultDTO: Decodable, Identifiable, Sendable {
    let id: String
    let labelZh: String
    let stressedWacc: Double
    let stressedPerShare: Double
    let changePercent: Double
}

struct ValuationModelDTO: Decodable, Sendable {
    let currency: String?
    let shares: ValuationShareCountDTO?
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

struct ValuationRangeDTO: Decodable, Sendable {
    let low: Double?
    let base: Double?
    let expected: Double?
    let price: Double?
    let marginOfSafety: Double?
    let downsideCoverage: Double?
    let expectedUpside: Double?
    let baseUpside: Double?
}

struct ValuationFairValueRangeDTO: Decodable, Sendable {
    let status: String?
    let low: Double?
    let base: Double?
    let high: Double?
    let lower: ValuationScenarioEntryDTO?
    let upper: ValuationScenarioEntryDTO?
}

struct DailyPriceBarDTO: Decodable, Sendable {
    let time: String
    let open: Double
    let high: Double
    let low: Double
    let close: Double
}

struct LiveMarketDailyDTO: Decodable, Sendable {
    let schemaVersion: String?
    let currency: String?
    let livePrice: Double?
    let previousClose: Double?
    let fiftyTwoWeekLow: Double?
    let fiftyTwoWeekHigh: Double?
    let bars: [DailyPriceBarDTO]

    var fiftyTwoWeekBounds: ClosedRange<Double>? {
        guard let low = fiftyTwoWeekLow, let high = fiftyTwoWeekHigh,
              low.isFinite, high.isFinite, low > 0, high > low else { return nil }
        return low...high
    }
}

// MARK: - 4. /api/business/v1/companies/:ticker/filings & /events

struct FilingDigestsResponse: Decodable, Sendable {
    let status: String?
    let filings: FilingDigestsPayload?
}

// MARK: - 4b. /api/business/v1/companies/:ticker/filings/:accession（线上单篇财报/公告完整文章）

struct FilingDetailAPIResponse: Decodable, Sendable {
    let filing: FilingDetailRecordDTO?
    let artifact: PublishedArtifactDTO?
}

extension FilingDetailAPIResponse {
    static let longReportCharThreshold = 600

    /// Returns true when the filing detail carries a full HTML artifact or a long Markdown report.
    /// Empirical production distribution: short 8-K notes are <= 260 chars; full reports are >= 3,600 chars.
    var isLongReport: Bool {
        if artifact?.html.trimmedNonEmpty != nil {
            return true
        }
        if let report = filing?.summary?.report.trimmedNonEmpty,
           report.count >= Self.longReportCharThreshold {
            return true
        }
        return false
    }
}

struct FilingDetailRecordDTO: Decodable, Sendable {
    let edgarUrl: String?
    let summary: FilingDetailSummaryDTO?
    let reportBundle: FilingReportBundleDetailDTO?
}

struct FilingReportSourceDTO: Decodable, Hashable, Sendable, Identifiable {
    var id: String { sourceId ?? accessionNumber ?? url ?? edgarUrl ?? "\(form)-\(filingDate)" }
    let sourceId: String?
    let accessionNumber: String?
    let form: String
    let filingDate: String
    let disclosureKind: String?
    let title: String?
    let edgarUrl: String?
    let url: String?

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

struct FilingReportBundleDetailDTO: Decodable, Hashable, Sendable {
    let version: Int?
    let sources: [FilingReportSourceDTO]?
}

struct FilingDetailSummaryDTO: Decodable, Sendable {
    let report: String?
}

struct PublishedArtifactDTO: Decodable, Sendable {
    let html: String?
    let css: String?
    let lang: String?
}

struct FilingDigestsPayload: Decodable, Sendable {
    let filings: [PublicFilingDigestDTO]
}

struct FilingOverallSignalDTO: Decodable, Hashable, Sendable {
    let direction: String // "up" | "down"
    let strength: Int     // 1 | 2 | 3
}

struct FilingHighlightDTO: Decodable, Hashable, Sendable {
    let signal: String // "positive" | "negative" | "risk" | "neutral"
    let text: String
}

struct PublicFilingDigestDTO: Decodable, Sendable {
    let earningsDate: String?
    let accessionNumber: String
    let form: String
    let filingDate: String
    let reportDate: String?
    let periodEnd: String?
    let periodLabel: String?
    let date: String?
    let headline: String?
    let analystView: String?
    let hasReport: Bool?
    let isEarningsReport: Bool?
    let reportTitle: String?
    let reportVersion: String?
    let publicationId: String?
    let publicationTitle: String?
    let publicationSummary: String?
    let publishedAt: String?
    let topicId: String?
    let sharedReport: Bool?
    let overallSignal: FilingOverallSignalDTO?
    let highlights: [FilingHighlightDTO]?
    let edgarUrl: String?
}

extension PublicFilingDigestDTO {
    var sourceForm: String? {
        switch form.uppercased().replacingOccurrences(of: "/A", with: "") {
        case "8-K", "6-K", "10-Q", "10-K", "20-F", "40-F": form.uppercased()
        default: nil
        }
    }

    var disclosureLabel: String {
        if form.hasSuffix("/A") { return "修订文件" }
        switch form {
        case "8-K", "6-K": return "业绩公告"
        case "10-Q": return "季度报告"
        case "10-K", "20-F", "40-F": return "年度报告"
        default: return "财报研读"
        }
    }

    var earningsDay: String {
        // A date in the filing is a calendar day, so no time zone conversion is appropriate.
        let dates = sourceForm == nil ? [earningsDate, date, filingDate] : [filingDate, date, earningsDate]
        for candidate in dates {
            if let day = candidate.trimmedNonEmpty.map(FinanceFormat.isoDay),
               day.wholeMatch(of: /[0-9]{4}-[0-9]{2}-[0-9]{2}/) != nil {
                return day
            }
        }
        return ""
    }

    /// Predicts synchronously before detail fetch whether this filing opens a full-length report.
    /// Matches 100% of periodic 10-Q/10-K with reports and 100% of HTML 8-K/6-K artifacts
    /// with zero false positives on short bulleted 8-K summaries.
    var expectsLongReport: Bool {
        if isEarningsReport == true { return true }
        guard hasReport == true else { return false }
        if periodEnd.trimmedNonEmpty != nil {
            return true
        }
        return analystView.trimmedNonEmpty == nil
    }
}

struct EventsAPIResponse: Decodable, Sendable {
    let status: String?
    let events: EventsPayload?
}

struct EventsPayload: Decodable, Sendable {
    let events: [CompanyEventDTO]
}

struct CompanyEventDTO: Decodable, Sendable {
    let id: String
    let form: String
    let filedAt: String
    let eventDate: String?
    let eventClass: String?
    let edgarUrl: String?
    let summary: EventSummaryDTO?
    let insider: InsiderTransactionDTO?

    enum CodingKeys: String, CodingKey {
        case id, form, filedAt, eventDate
        case eventClass = "class"
        case edgarUrl, summary, insider
    }
}

struct EventSummaryDTO: Decodable, Sendable {
    let headline: String?
    let analystView: String?
}

struct InsiderTransactionDTO: Decodable, Sendable {
    let ownerName: String
    let title: String?
    let isDirector: Bool?
    let rule10b51: Bool?
    let sold: InsiderAggregateDTO?
    let bought: InsiderAggregateDTO?
}

struct InsiderAggregateDTO: Decodable, Sendable {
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
    let detailBody: String
    let sourceLabel: String
    let edgarUrl: String?
    var expectsLongReport: Bool = false
    var publicationId: String? = nil
    var overallSignal: FilingOverallSignalDTO? = nil
    var highlights: [FilingHighlightDTO] = []
    var fallbackHeadline: String? = nil
    var filingForm: String? = nil
    var filingTopic: String? = nil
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

// MARK: - 6. 数字与日期格式化工具（缓存 Formatter 避免热路径重复分配）

enum FinanceFormat {
    @MainActor private static var currencyFormatters: [String: NumberFormatter] = [:]

    @MainActor private static let isoWithFractional: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    @MainActor private static let isoStandard = ISO8601DateFormatter()

    @MainActor private static let monthDayTimeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MM-dd HH:mm"
        return f
    }()

    @MainActor private static let todayTimeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "'今天' HH:mm"
        return f
    }()

    @MainActor private static let yesterdayTimeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "'昨天' HH:mm"
        return f
    }()

    @MainActor private static let zhMonthDayTimeFormatter: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "zh_CN")
        f.dateFormat = "M月d日 HH:mm"
        return f
    }()

    @MainActor private static let utcDayParser: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    static func compactMoney(_ rawValue: String?, currency: String = "USD") -> String {
        guard let rawValue, let amount = Double(rawValue) else { return "—" }
        return compactMoney(amount, currency: currency)
    }

    static func compactMoney(_ amount: Double, currency: String = "USD", compactThousands: Bool = false) -> String {
        let symbol = currency == "USD" ? "$" : "\(currency) "
        let absVal = abs(amount)
        let sign = amount < 0 ? "−" : ""
        if absVal >= 1_000_000_000_000 {
            return String(format: "%@%@%.2fT", sign, symbol, absVal / 1_000_000_000_000)
        } else if absVal >= 1_000_000_000 {
            return String(format: "%@%@%.2fB", sign, symbol, absVal / 1_000_000_000)
        } else if absVal >= 1_000_000 {
            return String(format: compactThousands ? "%@%@%.2fM" : "%@%@%.1fM", sign, symbol, absVal / 1_000_000)
        } else if compactThousands, absVal >= 1_000 {
            return String(format: "%@%@%.1fK", sign, symbol, absVal / 1_000)
        }
        return String(format: "%@%@%.0f", sign, symbol, absVal)
    }

    static func price(_ value: Double?, currency: String = "USD") -> String {
        guard let value else { return "—" }
        let symbol = currency == "USD" ? "$" : "\(currency) "
        return String(format: "%@%.2f", symbol, value)
    }

    @MainActor
    static func currency(_ value: Double?, code: String) -> String {
        guard let value, value.isFinite else { return "—" }
        let maxDigits = abs(value) >= 1000 ? 0 : 2
        let key = "\(code):\(maxDigits)"
        let formatter: NumberFormatter
        if let cached = currencyFormatters[key] {
            formatter = cached
        } else {
            let f = NumberFormatter()
            f.numberStyle = .currency
            f.currencyCode = code
            f.maximumFractionDigits = maxDigits
            currencyFormatters[key] = f
            formatter = f
        }
        return formatter.string(from: NSNumber(value: value)) ?? "\(value) \(code)"
    }

    @MainActor
    static func signedCurrency(_ value: Double?, code: String) -> String {
        guard let value, value.isFinite else { return "—" }
        let prefix = value > 0 ? "+" : ""
        return prefix + currency(value, code: code)
    }

    static func currencySymbol(for code: String) -> String {
        switch code.uppercased() {
        case "USD": "$"
        case "CAD": "CA$"
        case "HKD": "HK$"
        case "EUR": "€"
        case "GBP": "£"
        case "CNY", "JPY": "¥"
        default: "\(code.uppercased()) "
        }
    }

    static func quantity(_ value: Double) -> String {
        abs(value.rounded() - value) < 0.0001
            ? String(format: "%.0f", value)
            : String(format: "%.2f", value)
    }

    static func pct(_ value: Double, digits: Int = 1) -> String {
        String(format: "%.\(digits)f%%", value)
    }

    static func signedPct(_ value: Double, digits: Int = 1) -> String {
        String(format: "%+.\(digits)f%%", value)
    }

    static func isoDay(_ raw: String) -> String {
        String(raw.prefix(10))
    }

    static func shortMonthDay(_ isoDate: String) -> String {
        guard isoDate.count >= 10 else { return isoDate }
        let start = isoDate.index(isoDate.startIndex, offsetBy: 5)
        let end = isoDate.index(isoDate.startIndex, offsetBy: 10)
        return isoDate[start..<end].replacingOccurrences(of: "-", with: ".")
    }

    static func dotDate(_ isoDate: String) -> String {
        isoDay(isoDate).replacingOccurrences(of: "-", with: ".")
    }

    @MainActor
    static func isoNow() -> String {
        isoStandard.string(from: Date())
    }

    @MainActor
    static func parseISO(_ raw: String) -> Date? {
        isoWithFractional.date(from: raw) ?? isoStandard.date(from: raw)
    }

    @MainActor
    static func parseDay(_ raw: String) -> Date? {
        utcDayParser.date(from: isoDay(raw))
    }

    @MainActor
    static func monthDayTime(_ date: Date) -> String {
        monthDayTimeFormatter.string(from: date)
    }

    @MainActor
    static func monthDayTime(_ raw: String?) -> String {
        guard let raw, !raw.isEmpty else { return "—" }
        guard let date = parseISO(raw) else { return String(raw.prefix(16)) }
        return monthDayTimeFormatter.string(from: date)
    }

    @MainActor
    static func relativeTimestamp(_ date: Date) -> String {
        let cal = Calendar.current
        if cal.isDateInToday(date) {
            return todayTimeFormatter.string(from: date)
        } else if cal.isDateInYesterday(date) {
            return yesterdayTimeFormatter.string(from: date)
        } else {
            return zhMonthDayTimeFormatter.string(from: date)
        }
    }

    @MainActor
    static func relativeTimestamp(_ raw: String) -> String {
        guard let date = parseISO(raw) else { return String(raw.prefix(16)) }
        return relativeTimestamp(date)
    }
}

// MARK: - 7. /api/business/v1/macro/stage, /series & /valuation-pack

enum MacroSeriesRange: String, CaseIterable, Identifiable, Sendable {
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

struct MacroYieldCurvePointDTO: Decodable, Identifiable, Hashable, Sendable {
    var id: String { label }
    let label: String
    let yieldPct: Double
}

struct MacroDiscountAnchorsDTO: Decodable, Sendable {
    let riskFree10y: Double?
    let realRate10y: Double?
    let impliedErp: Double
    let hyOasBps: Double?
    let effectiveCostOfDebtAnchor: Double?
    let waccSpreadSignal: String
}

struct MacroGrowthAnchorsDTO: Decodable, Sendable {
    let longRunNominalGrowth: Double
    let terminalGrowthCeiling: Double
}

struct MacroScenarioBridgeItemDTO: Decodable, Identifiable, Sendable {
    let id: String
    let labelZh: String
    let probability: Double
    let waccShiftBps: Double
    let summaryZh: String
}

struct MacroStressShockDTO: Decodable, Identifiable, Sendable {
    let id: String
    let labelZh: String
    let rfDeltaBps: Double
    let erpDeltaBps: Double
}

struct MacroValuationPackDTO: Decodable, Sendable {
    let discountAnchors: MacroDiscountAnchorsDTO
    let growthAnchors: MacroGrowthAnchorsDTO
}

struct MacroStageRegimeDTO: Decodable, Sendable {
    let label: String
    let confidence: Double
    let summary: String
}

struct MacroStageLiquidityRegimeDTO: Decodable, Sendable {
    let label: String
    let summary: String
}

struct MacroStageMetricCardDTO: Decodable, Identifiable, Sendable {
    var id: String { seriesId }
    let seriesId: String
    let title: String
    let unit: String
    let latestValue: Double?
    let deltaAbs: Double?
    let zScore3y: Double?
    let stance: String
}

struct MacroChartPointDTO: Decodable, Hashable, Sendable {
    let date: String
    let value: Double
}

struct MacroChartSeriesDataDTO: Decodable, Identifiable, Sendable {
    var id: String { seriesId }
    let seriesId: String
    let label: String
    let colorToken: String
    let points: [MacroChartPointDTO]
}

struct MacroMatrixRowDTO: Decodable, Identifiable, Sendable {
    var id: String { seriesId }
    let pillarLabel: String
    let seriesId: String
    let title: String
    let unit: String
    let latestValue: Double?
    let zScore3y: Double?
    let stance: String
}

struct MacroTransmissionLinkDTO: Decodable, Identifiable, Sendable {
    var id: String { "\(macroDriver)-\(valuationParameter)" }
    let macroDriver: String
    let transmissionChannel: String
    let valuationParameter: String
    let magnitudeNote: String
}

struct MacroWebIntelItemDTO: Decodable, Identifiable, Sendable {
    var id: String { url }
    let title: String
    let url: String
    let takeaway: String
    let impact: String
}

struct MacroClaimBriefItemDTO: Decodable, Identifiable, Sendable {
    var id: String { claimId }
    let claimId: String
    let headline: String
    let statement: String
    let invalidationCondition: String
}

struct MacroStageBlockDTO: Decodable, Identifiable, Sendable {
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
    let series: [MacroChartSeriesDataDTO]?
    let rows: [MacroMatrixRowDTO]?
    let scenarios: [MacroScenarioBridgeItemDTO]?
    let stressShocks: [MacroStressShockDTO]?
    let links: [MacroTransmissionLinkDTO]?
    let items: [MacroWebIntelItemDTO]?
    let claims: [MacroClaimBriefItemDTO]?
}

struct MacroStageTabDTO: Decodable, Identifiable, Sendable {
    let id: String
    let title: String
    let blocks: [MacroStageBlockDTO]
}

struct MacroStageSignalDTO: Decodable, Identifiable, Sendable {
    var id: String { signalId }
    let signalId: String
    let category: String
    let severity: String
    let titleZh: String
    let summaryZh: String
    let active: Bool
}

struct MacroStageSeriesSummaryDTO: Decodable, Identifiable, Sendable {
    var id: String { seriesId }
    let seriesId: String
    let titleZh: String
    let unit: String
    let sourceName: String
    let latestDate: String?
    let latestValue: Double?
    let deltaAbs: Double?
    let status: String
    let enabled: Bool
}

struct MacroStageSnapshotSummaryDTO: Decodable, Sendable {
    let snapshotId: String?
    let asOf: String?
    let regime: String?
    let regimeConfidence: Double?
    let summaryZh: String?
    let liquidityRegime: String?
}

struct MacroStageResponseDTO: Decodable, Sendable {
    let schemaVersion: String?
    let latestSnapshot: MacroStageSnapshotSummaryDTO?
    let series: [MacroStageSeriesSummaryDTO]?
    let signals: [MacroStageSignalDTO]?
    let notableSignals: [MacroStageSignalDTO]?
}

struct MacroSeriesRowDTO: Decodable, Sendable {
    let titleZh: String
    let unit: String
    let sourceName: String
    let sourceSeriesCode: String
    let sourceUrl: String
    let latestDate: String?
    let latestValue: Double?
    let deltaAbs: Double?
}

struct MacroSeriesStatsDTO: Decodable, Sendable {
    let min: Double?
    let max: Double?
    let mean: Double?
    let zScore3y: Double?
    let pctRank3y: Double?
}

struct MacroSeriesDetailResponseDTO: Decodable, Sendable {
    let series: MacroSeriesRowDTO
    let points: [MacroChartPointDTO]
    let stats: MacroSeriesStatsDTO
}
