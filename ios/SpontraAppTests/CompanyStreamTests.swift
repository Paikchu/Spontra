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

    @Test func publishedCardPreservesAllSevenGradesAndEachHighlightWhileRejectingInvalidArrows() throws {
        for grade in -3...3 {
            let direction = grade < 0 ? "down" : "up"
            let signal = grade == 0 ? "null" : #"{"direction":"\#(direction)","strength":\#(abs(grade))}"#
            let json = #"""
            {"accessionNumber":"recent","form":"10-Q","filingDate":"2026-12-15","isEarningsReport":true,
             "publicationId":"pub-current","overallSignal":\#(signal),"highlights":[
             {"signal":"positive","text":"主营收入增长"},{"signal":"negative","text":"经营现金流减少"},
             {"signal":"risk","text":"注意回款周期"},{"signal":"neutral","text":"指引持平"}]}
            """#
            let digest = try JSONDecoder().decode(PublicFilingDigestDTO.self, from: Data(json.utf8))
            let entries = SpontraStore.buildStreamBlocks(filings: [digest], events: [], companyName: "Example").flatMap(\.items)
            let row = try #require(entries.first)
            #expect(row.overallSignal?.direction == (grade == 0 ? nil : direction))
            #expect(row.overallSignal?.strength == (grade == 0 ? nil : abs(grade)))
            #expect(row.highlights.map(\.signal) == ["positive", "negative", "risk", "neutral"])
            #expect(row.highlights.last?.text == "指引持平")
        }
        #expect(!FilingOverallSignalDTO(direction: "neutral", strength: 1).isValid)
        #expect(!FilingOverallSignalDTO(direction: "up", strength: 0).isValid)
        #expect(!FilingOverallSignalDTO(direction: "down", strength: 4).isValid)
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
