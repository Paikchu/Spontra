import Foundation
import Testing
@testable import Spontra

@MainActor
struct CompanyStreamTests {
    private func filing(_ id: String, publication: String? = nil) throws -> PublicFilingDigestDTO {
        var item: [String: Any] = [
            "accessionNumber": id, "form": "10-Q", "filingDate": "2026-12-15",
            "reportDate": "2026-11-30", "isEarningsReport": true
        ]
        if let publication {
            item["publicationId"] = publication
            item["publicationTitle"] = "Quarterly analysis"
        }
        let data = try JSONSerialization.data(withJSONObject: item)
        return try JSONDecoder().decode(PublicFilingDigestDTO.self, from: data)
    }

    private func storeWith(_ filings: [PublicFilingDigestDTO]) -> SpontraStore {
        let store = SpontraStore()
        store.selectedTicker = "TEST"
        store.filingsByTicker["TEST"] = filings
        store.eventsByTicker["TEST"] = []
        store.streamBlocksByTicker["TEST"] = SpontraStore.buildStreamBlocks(
            filings: filings, events: [], companyName: "Example"
        )
        store.phases["TEST"] = [.filings: .ready, .events: .ready]
        store.lastRevisionCheckByTicker["TEST"] = Date()
        return store
    }

    @Test func indexedDocumentsWithoutPublishedAnalysisAreNotCachedReportContent() throws {
        let store = storeWith([try filing("recent"), try filing("prior")])
        #expect(store.currentStreamBlocks.isEmpty)
        #expect(store.needsCompanyCheck(ticker: "TEST"))
        #expect(!store.hasCachedData(.filings))
    }

    @Test func publishedAnalysisBecomesVisibleUnderReportsOnly() throws {
        let store = storeWith([try filing("recent", publication: "pub-a"), try filing("prior")])
        let entries = store.currentStreamBlocks.flatMap(\.items).filter { $0.category == .reports }
        #expect(store.hasCachedData(.filings))
        #expect(!store.needsCompanyCheck(ticker: "TEST"))
        #expect(entries.map(\.publicationId) == ["pub-a"])
        #expect(entries.first?.accessionNumber == "recent")
        store.selectedTicker = "OTHER"
        #expect(!store.hasCachedData(.filings))
    }

    @Test func checksResumeAfterCooldownAndImmediatelyOnFailure() throws {
        let store = storeWith([try filing("recent", publication: "pub-a")])
        let checked = try #require(store.lastRevisionCheckByTicker["TEST"])
        #expect(!store.needsCompanyCheck(ticker: "TEST", now: checked.addingTimeInterval(5)))
        #expect(store.needsCompanyCheck(ticker: "TEST", now: checked.addingTimeInterval(store.revisionCheckCooldown)))
        store.phases["TEST"]?[.filings] = .failed
        #expect(store.needsCompanyCheck(ticker: "TEST", now: checked.addingTimeInterval(1)))
        #expect(store.hasCachedData(.filings))
        #expect(store.needsCompanyCheck(ticker: "OTHER", now: checked))
    }
}
