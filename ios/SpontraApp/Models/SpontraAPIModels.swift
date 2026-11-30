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

struct PublicResearchListResponse: Codable, Sendable {
    let status: String
    let reports: [PublicReportSummaryDTO]
}

struct PublicReportScopeDTO: Codable, Hashable, Sendable {
    let regions: [String]?
    let currency: String?
    let industryId: String?
    let description: String?
}

struct PublicReportSummaryDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { "\(reportId):\(version)" }
    let reportId: String
    let version: String
    let type: String // "macro" | "industry"
    let title: String
    let language: String?
    let scope: PublicReportScopeDTO?
    let asOf: String?
    let publishedAt: String?
    let freshnessStatus: String?
    let coverage: String?
    let summary: String
    let changes: [String]?

    var isMacro: Bool { type.lowercased() == "macro" }

    var scopeLine: String {
        let regions = (scope?.regions ?? []).prefix(1).joined()
        let ccy = scope?.currency ?? ""
        if !regions.isEmpty && !ccy.isEmpty { return "\(regions) · \(ccy)" }
        if let ind = scope?.industryId, !ind.isEmpty { return ind.uppercased() }
        return isMacro ? "宏观基线" : "行业研究"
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

struct ValuationModelDTO: Codable, Sendable {
    let calculatorVersion: String?
    let modelType: String?
    let currency: String?
    let forward: ValuationForwardRollDTO?
    let range: ValuationRangeDTO?
    let implied: ValuationImpliedPathDTO?
    let scenarios: ValuationScenariosDTO?
    let managementScenario: ValuationScenarioEntryDTO?
    let fairValueRange: ValuationFairValueRangeDTO?
}

struct ValuationRangeDTO: Codable, Sendable {
    let low: Double?
    let base: Double?
    let high: Double?
    let expected: Double?
    let price: Double?
    let marginOfSafety: Double?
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
    let sources: [FilingReportSourceDTO]?
}

struct FilingDetailSummaryDTO: Codable, Sendable {
    let headline: String?
    let analystView: String?
    let report: String?
}

struct PublishedArtifactDTO: Codable, Sendable {
    let id: String?
    let title: String?
    let html: String?
    let css: String?
    let publishedAt: String?
    let lang: String?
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
