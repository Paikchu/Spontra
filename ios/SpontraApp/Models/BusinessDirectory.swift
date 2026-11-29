import Foundation

struct BusinessDirectory: Decodable {
    struct Business: Decodable, Identifiable {
        struct Bookmark: Decodable, Identifiable {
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
        var id: String { businessId }
    }
    let ticker: String
    let publicationVersion: String
    let periodEnd: String
    let overview: String
    let currency: String
    let totalRevenue: Double?
    let defaultBusinessId: String
    let businesses: [Business]
}

struct BusinessGuideDocument: Decodable {
    let documentId: String
    let html: String
    let css: String
}
