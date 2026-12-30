import Foundation

struct HomeDigestResponse: Decodable, Sendable {
    var status: String? = nil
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

struct StreamGroupInfo: Decodable, Hashable, Sendable {
    let key: String
    let owner: String
    let shares: Decimal
    let director: Bool
}

struct CompanyEventDTO: Decodable, Sendable {
    let id: String
    let form: String
    let filedAt: String
    let acceptedAt: String?
    let eventDate: String?
    let importance: String?
    let subtype: String?
    let group: StreamGroupInfo?
    let reviewStatus: String?
    let documentUrl: String?
    let eventClass: String?
    let title: String?
    let analysisStatus: String?
    let financial: Bool?
    let items: [String]?
    let edgarUrl: String?
    let summary: EventSummaryDTO?
    let insider: InsiderTransactionDTO?

    enum CodingKeys: String, CodingKey {
        case id, form, filedAt, acceptedAt, eventDate, title, analysisStatus, financial, items
        case importance, subtype, group, reviewStatus, documentUrl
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
    case reports, notices, management
    var id: String { rawValue }

    var label: String {
        switch self {
        case .reports: "财报"
        case .notices: "公告"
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
    var embeddedNotice = false
    var importance: String?
    var subtype: String?
    var group: StreamGroupInfo?
    var needsVerification = false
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

struct StreamFilter: Codable, Equatable {
    enum Level: String, Codable, CaseIterable {
        case all = "全部动态"
        case excludeRoutine = "隐藏日常事项"
        case key = "仅看重大动态"

        var hint: String {
            switch self {
            case .all: "包含财报、重大事件和日常事项"
            case .excludeRoutine: "保留财报、重大事件和一般动态"
            case .key: "只保留财报和重大事件"
            }
        }
    }

    var level: Level = .all
    var hidden: Set<String> = []

    func includes(_ item: CompanyStreamItem) -> Bool {
        if item.kind == .earningsReport { return true }
        if item.importance == "routine" {
            return level == .all && !hidden.contains(item.subtype ?? "")
        }
        return level != .key || item.importance == "key"
    }

    func blocks(_ blocks: [CompanyStreamBlock], categories: Set<StreamFilterCategory>) -> [CompanyStreamBlock] {
        var result: [CompanyStreamBlock] = []
        var positions: [String: Int] = [:]
        for block in blocks {
            let items = block.items.filter { !$0.needsVerification && categories.contains($0.category) && includes($0) }
            guard let first = items.first else { continue }
            if items.count > 1 {
                result.append(.insiderDay(first.disclosure.day, items))
            } else if first.importance == "routine", let group = first.group,
                      ["dividend", "withholding"].contains(first.subtype), !first.disclosure.day.isEmpty {
                let key = first.disclosure.day + ":" + group.key
                if let index = positions[key] {
                    result[index] = .insiderDay(first.disclosure.day, result[index].items + items)
                } else {
                    positions[key] = result.count
                    result.append(.standalone(first))
                }
            } else {
                result.append(.standalone(first))
            }
        }
        return result
    }

    static func groupTitle(_ items: [CompanyStreamItem]) -> String {
        let groups = items.compactMap(\.group)
        let people = Set(groups.map(\.owner)).count
        switch items.first?.subtype {
        case "dividend":
            return "\(people) 名" + (groups.allSatisfy(\.director) ? "董事" : "内部人") + "因分红获得额外限制性股票单位"
        case "withholding":
            let total = groups.reduce(Decimal.zero) { $0 + $1.shares }
            return "\(people) 名内部人合计以 \(total.formatted(.number.precision(.fractionLength(0...10)))) 股支付税款或行权款"
        default: return "\(items.count) 条内部人买入"
        }
    }
}
