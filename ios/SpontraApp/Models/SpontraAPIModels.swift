import Foundation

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
        "AAPL": "苹果",
        "AVGO": "博通",
        "TSLA": "特斯拉",
        "INTC": "英特尔",
        "ORCL": "甲骨文",
        "NET": "Cloudflare",
        "CRWV": "CoreWeave",
        "NBIS": "Nebius",
        "IREN": "IREN",
        "SPCX": "SpaceX"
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

struct CompanyRevisionsResponse: Decodable, Sendable {
    let revisions: [String: String]?
    let config: String?
}

struct DailyPriceBarDTO: Decodable, Sendable {
    let time: String
    let open: Double
    let high: Double
    let low: Double
    let close: Double
    let volume: Double?
}

struct LiveMarketDailyDTO: Decodable, Sendable {
    let schemaVersion: String?
    let ticker: String?
    let currency: String?
    let livePrice: Double?
    let liveDate: String?
    let marketState: String?
    let lastBarIsPartial: Bool?
    let previousClose: Double?
    let fiftyTwoWeekLow: Double?
    let fiftyTwoWeekHigh: Double?
    let bars: [DailyPriceBarDTO]

    func isValid(for symbol: String) -> Bool {
        let canonical = symbol.uppercased().replacingOccurrences(of: "-", with: ".")
        guard schemaVersion == "market-daily.v1", !bars.isEmpty,
              ticker == nil || ticker?.uppercased().replacingOccurrences(of: "-", with: ".") == canonical
        else { return false }
        var previous = ""
        for bar in bars {
            guard bar.time.count == 10, bar.time > previous, bar.low > 0,
                  bar.low <= min(bar.open, bar.close), bar.high >= max(bar.open, bar.close),
                  bar.high.isFinite else { return false }
            previous = bar.time
        }
        return true
    }

    var fiftyTwoWeekBounds: ClosedRange<Double>? {
        guard let low = fiftyTwoWeekLow, let high = fiftyTwoWeekHigh,
              low.isFinite, high.isFinite, low > 0, high > low else { return nil }
        return low...high
    }
}

struct FilingDigestsResponse: Decodable, Sendable {
    let status: String?
    let filings: FilingDigestsPayload?
}

struct FilingDetailAPIResponse: Decodable, Sendable {
    let filing: FilingDetailRecordDTO?
    let artifact: PublishedArtifactDTO?
}

extension FilingDetailAPIResponse {
    static let longReportCharThreshold = 600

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
    let direction: String
    let strength: Int

    var isValid: Bool {
        (direction == "up" || direction == "down") && (1...3).contains(strength)
    }
}

struct FilingHighlightDTO: Decodable, Hashable, Sendable {
    let signal: String
    let text: String
}

struct PublicFilingDigestDTO: Decodable, Sendable {
    let earningsDate: String?
    let accessionNumber: String
    let form: String
    let filingDate: String
    let acceptedAt: String?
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
        let dates = [filingDate, date, earningsDate]
        for candidate in dates {
            if let day = candidate.trimmedNonEmpty.map(FinanceFormat.isoDay),
               day.wholeMatch(of: /[0-9]{4}-[0-9]{2}-[0-9]{2}/) != nil {
                return day
            }
        }
        return ""
    }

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
    let acceptedAt: String?
    let eventDate: String?
    let eventClass: String?
    let edgarUrl: String?
    let summary: EventSummaryDTO?
    let insider: InsiderTransactionDTO?

    enum CodingKeys: String, CodingKey {
        case id, form, filedAt, acceptedAt, eventDate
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

struct StreamDisclosure: Hashable, Sendable {
    let day: String
    let acceptedAt: Date?
    let accession: String
    let category: String
    let form: String
    let details: [String]

    @MainActor
    init(filedAt: String, acceptedAt: String?, accession: String, category: String, form: String, details: [String?] = []) {
        let filed = filedAt.trimmingCharacters(in: .whitespacesAndNewlines)
        let timestamp = acceptedAt.flatMap(FinanceFormat.parseISO) ?? FinanceFormat.parseISO(filed)
        self.day = FinanceFormat.parseDay(filed) == nil ? "" : FinanceFormat.isoDay(filed)
        self.acceptedAt = timestamp
        self.accession = accession
        self.category = category
        self.form = form == "4" || form == "4/A" ? "Form \(form)" : form
        self.details = details.compactMap { $0.trimmedNonEmpty }
    }

    var dateLabel: String { FinanceFormat.dotDate(day) }

    var descriptor: String {
        [form, category].filter { !$0.isEmpty }.joined(separator: " · ")
    }

    var line: String {
        ([dateLabel, descriptor] + details).filter { !$0.isEmpty }.joined(separator: " · ")
    }

    // Keep the visible SEC day first. Compare absolute instants inside it,
    // then use accession only for ties or records missing a time.
    func isNewer(than other: Self) -> Bool {
        if day != other.day { return day > other.day }
        if acceptedAt != other.acceptedAt { return (acceptedAt ?? .distantPast) > (other.acceptedAt ?? .distantPast) }
        return accession > other.accession
    }
}

struct CompanyStreamItem: Identifiable, Hashable, Sendable {
    let id: String
    enum Kind: Sendable { case earningsReport, insiderPurchase, insiderSale, executive, other }
    var kind: Kind = .other
    let accessionNumber: String?
    let category: StreamFilterCategory
    let title: String
    let disclosure: StreamDisclosure
    var metaLine: String { disclosure.line }
    let quarterHeading: String
    let detailBody: String
    var sourceLabel: String {
        ["SEC \(disclosure.form)", disclosure.day.isEmpty ? nil : "披露日 \(disclosure.dateLabel)"]
            .compactMap { $0 }.joined(separator: " · ")
    }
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
        case .insiderDay(let day, let trades): "insiders-\(day)-\(trades.first?.id ?? "")"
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

struct MacroChartPointDTO: Decodable, Hashable, Sendable {
    let date: String
    let value: Double
}

struct MacroSignalMetricDTO: Decodable, Hashable, Sendable {
    let labelZh: String
    let labelEn: String
    let value: String
    let seriesId: String?
}

struct MacroStageSignalDTO: Decodable, Identifiable, Sendable {
    var id: String { signalId }
    let signalId: String
    let category: String
    let pillar: String?
    let severity: String
    let transition: String?
    let titleZh: String
    let summaryZh: String
    let whatItMeansZh: String?
    let portfolioImpactZh: String?
    let valuationImpactZh: String?
    let metrics: [MacroSignalMetricDTO]?
    let active: Bool
}

struct MacroStageSeriesSummaryDTO: Decodable, Identifiable, Sendable {
    var id: String { seriesId }
    let seriesId: String
    let pillar: String?
    let tier: String?
    let titleZh: String
    let unit: String
    let sourceName: String
    let latestDate: String?
    let latestValue: Double?
    let deltaAbs: Double?
    let deltaPct: Double?
    let zScore3y: Double?
    let pctRank3y: Double?
    let status: String
    let enabled: Bool
}

struct MacroPillarScoreDTO: Decodable, Hashable, Sendable {
    let score: Double
    let stance: String
    let headlineZh: String?
    let headlineEn: String?
}

struct MacroLiquiditySummaryDTO: Decodable, Hashable, Sendable {
    let netLiquidityUsdBn: Double?
    let netLiquidityDelta4wBn: Double?
    let tgaPlusRrpDrainUsdBn: Double?
    let sofrIorbSpreadBps: Double?
    let vixTermRatio: Double?
    let stablecoinMcapUsdBn: Double?
}

struct MacroYieldCurveSpreadDTO: Decodable, Identifiable, Hashable, Sendable {
    var id: String { pair }
    let pair: String
    let seriesId: String
    let spreadBps: Double?
    let prevSpreadBps: Double?
    let delta5dBps: Double?
    let isInverted: Bool
    let consecutiveInvertedDays: Int?
}

struct MacroYieldCurveAnalysisDTO: Decodable, Hashable, Sendable {
    let status: String
    let isInverted: Bool
    let curveDynamics: String?
    let spreads: [MacroYieldCurveSpreadDTO]?
    let headlineZh: String?
    let whatItMeansZh: String?
    let portfolioImpactZh: String?
}

struct MacroStageSnapshotSummaryDTO: Decodable, Sendable {
    let snapshotId: String?
    let asOf: String?
    let regime: String?
    let regimeConfidence: Double?
    let summaryZh: String?
    let liquidityRegime: String?
    let liquiditySummary: MacroLiquiditySummaryDTO?
    let pillarScores: [String: MacroPillarScoreDTO]?
}

struct MacroStageResponseDTO: Decodable, Sendable {
    let schemaVersion: String?
    let latestSnapshot: MacroStageSnapshotSummaryDTO?
    let series: [MacroStageSeriesSummaryDTO]?
    let yieldCurveAnalysis: MacroYieldCurveAnalysisDTO?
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
