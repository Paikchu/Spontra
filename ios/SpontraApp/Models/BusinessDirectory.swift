import Foundation

enum OutlookSignal: String, Decodable, Sendable, Equatable, Hashable {
    case positive
    case mixed
    case cautious
}

enum MomentumSignal: String, Decodable, Sendable, Equatable, Hashable {
    case accelerating
    case steady
    case decelerating
    case investing
}

struct BusinessDirectory: Decodable {
    struct CompanyOutlook: Decodable, Sendable, Equatable {
        let verdict: String
        let signal: OutlookSignal
        let signalLabel: String
        let marketImpliedView: String?
        let variantPerception: String?
        let whatChanged: [String]?
        let keyDrivers: [String]
        let keyRisks: [String]
        let watchItems: [String]
    }

    struct Business: Decodable, Identifiable, Equatable, Hashable {
        struct Bookmark: Decodable, Identifiable, Equatable, Hashable {
            let anchor: String
            let title: String
            var id: String { anchor }
        }
        let businessId: String
        let title: String
        let summary: String
        let revenue: Double?
        let documentId: String
        let bookmarks: [Bookmark]
        let revenueSharePct: Double?
        let yoyGrowthPct: Double?
        let qoqGrowthPct: Double?
        let investmentRole: String?
        let outlookSignal: OutlookSignal?
        let outlookLabel: String?
        let outlookHeadline: String?
        let operatingIncome: Double?
        let operatingMarginPct: Double?
        let operatingMarginYoyPts: Double?
        let operatingIncomeSharePct: Double?
        let margin100bpsAnnualEbitImpact: Double?
        let momentumSignal: MomentumSignal?
        let momentumLabel: String?
        var id: String { businessId }
    }

    let ticker: String
    let publicationVersion: String
    let periodEnd: String
    let overview: String
    let currency: String
    let totalRevenue: Double?
    let totalOperatingIncome: Double?
    let defaultBusinessId: String
    let businesses: [Business]
    let companyOutlook: CompanyOutlook?
}

struct BusinessGuideDocument: Decodable {
    let documentId: String
    let html: String
    let css: String
}
