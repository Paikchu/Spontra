import Foundation
import Testing
@testable import Spontra

@MainActor
struct CompanyStreamTests {
    @Test func ownershipTitlesDistinguishFilingsWithoutInventingTrades() throws {
        let events = try JSONDecoder().decode([CompanyEventDTO].self, from: Data(#"""
        [
          {"id":"0000000001-26-000123","form":"4","filedAt":"2026-12-11","title":"4 申报"},
          {"id":"0000000002-26-000123","form":"4","filedAt":"2026-12-11","title":"4 申报"},
          {"id":"0000000002-26-000124","form":"4/A","filedAt":"2026-12-11","insider":{"ownerName":"Example"}},
          {"id":"0000000002-26-000125","form":"4","filedAt":"2026-12-11","summary":{"headline":"董事赠出股份"}}
        ]
        """#.utf8))
        let items = SpontraStore.buildStreamBlocks(filings: [], events: events, companyName: "Test").flatMap(\.items)
        #expect(Set(items.map(\.title)).count == 4)
        #expect(items.allSatisfy { $0.category == .management && !$0.title.contains("4 申报") })
        #expect(items.contains { $0.title == "Example · #000124" })
        #expect(items.contains { $0.title == "董事赠出股份" })
    }

    @Test func filterRebuildsGroupsFromVisibleDisclosures() throws {
        let raw = #"""
        [
          {"id":"a","form":"4","filedAt":"2026-12-15","importance":"routine","subtype":"withholding","group":{"key":"F","owner":"1","shares":123.166,"director":false},"summary":{"headline":"甲以股份缴税"}},
          {"id":"b","form":"4","filedAt":"2026-12-15","importance":"routine","subtype":"withholding","group":{"key":"F","owner":"2","shares":35.943,"director":false},"summary":{"headline":"乙以股份缴税"}},
          {"id":"c","form":"4","filedAt":"2026-12-11","importance":"normal","subtype":"gift","summary":{"headline":"高管赠与股份"}},
          {"id":"d","form":"8-K","filedAt":"2026-12-09","importance":"key","summary":{"headline":"公司披露重大收购"}},
          {"id":"e","form":"8-K","filedAt":"2026-12-08","title":"8-K filing","analysisStatus":"unavailable"}
        ]
        """#
        let events = try JSONDecoder().decode([CompanyEventDTO].self, from: Data(raw.utf8))
        let blocks = SpontraStore.buildStreamBlocks(filings: [], events: events + events, companyName: "Example")
        let all = Set(StreamFilterCategory.allCases)
        var filter = StreamFilter()
        let initial = filter.blocks(blocks, categories: all)
        #expect(initial.count == 3)
        #expect(StreamFilter.groupTitle(initial[0].items).contains("159.109"))
        #expect(blocks.flatMap(\.items).filter(\.needsVerification).count == 1)
        filter.hidden = ["withholding"]
        #expect(filter.blocks(blocks, categories: all).count == 2)
        filter.level = .excludeRoutine
        #expect(filter.blocks(blocks, categories: [.management]).count == 1)
        filter.level = .key
        #expect(filter.blocks(blocks, categories: [.management]).isEmpty)
        #expect(filter.blocks(blocks, categories: all).flatMap(\.items).map(\.title) == ["公司披露重大收购"])
        #expect(try JSONDecoder().decode(StreamFilter.self, from: JSONEncoder().encode(filter)) == filter)
    }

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

    private func entry(_ id: String, day: String = "2026-12-09", accepted: String? = nil, purchase: Bool? = nil) throws -> CompanyEventDTO {
        var data: [String: Any] = [
            "id": id, "form": purchase == nil ? "8-K" : "4",
            "filedAt": day, "eventDate": "2025-01-01", "class": "executive",
            "summary": ["headline": "公司公告 \(id)"]
        ]
        data["acceptedAt"] = accepted
        if let purchase {
            data["insider"] = ["ownerName": "Example", "title": "董事", purchase ? "bought" : "sold": ["shares": 100]] as [String: Any]
        }
        return try JSONDecoder().decode(CompanyEventDTO.self, from: JSONSerialization.data(withJSONObject: data))
    }

    @Test func sortsByActualSECDisclosureAcrossTypesAndKeepsOnlyAdjacentPurchasesTogether() throws {
        let raw = #"""
        {"accessionNumber":"046","form":"10-Q","filingDate":"2026-12-09","acceptedAt":"2026-12-09T21:41:29.000Z",
         "reportDate":"2026-10-25","date":"2026-12-29","earningsDate":"2026-12-30","publishedAt":"2027-01-01T00:00:00Z",
         "isEarningsReport":true,"publicationId":"report","reportVersion":"v3","publicationTitle":"例子"}
        """#
        let report = try JSONDecoder().decode(PublicFilingDigestDTO.self, from: Data(raw.utf8))
        let events = try [
            entry("700", accepted: "2026-12-09T21:41:27Z", purchase: true),
            entry("900", accepted: "2026-12-09T21:41:28Z", purchase: true),
            entry("020", accepted: "2026-12-09T16:41:31-05:00", purchase: true),
            entry("010", accepted: "2026-12-09T21:41:32Z", purchase: true),
            entry("100", accepted: "2026-12-09T21:41:30Z", purchase: false),
            entry("000", day: "2026-12-10"),
            entry("500", accepted: "2026-12-09T21:41:28.500Z"),
            entry("998", accepted: "not a time"),
            entry("999"),
            entry("080", day: "2025-12-31", purchase: true),
        ]
        let expected = ["000", "010", "020", "100", "046", "500", "900", "700", "999", "998", "080"]
        for input in [events, Array(events.reversed())] {
            let blocks = SpontraStore.buildStreamBlocks(filings: [report], events: input, companyName: "Example")
            #expect(blocks.count == 9)
            #expect(Set(blocks.map(\.id)).count == blocks.count)
            #expect(blocks.filter { $0.items.count > 1 }.map { $0.items.map(\.disclosure.accession) } == [["010", "020"], ["900", "700"]])
            let items = blocks.flatMap(\.items)
            #expect(items.map(\.disclosure.accession) == expected)
            #expect(items[4].metaLine == "2026.12.09 · 10-Q · 季度报告 · v3")
            #expect(items[3].metaLine == "2026.12.09 · Form 4 · 内部人交易 · 董事")
            #expect(items[5].metaLine == "2026.12.09 · 8-K · 高管变动")
            #expect(items.last?.metaLine.hasPrefix("2025.12.31 · ") == true)
            #expect(items[3].sourceLabel.contains("2026.12.09"))
        }
    }

    @Test func inputOrderCannotDropTheNewestEventOrPreferAnOlderReportOnTies() throws {
        let report = try filing("100", publication: "pub")
        let early = try (0..<125).map { try entry("a\($0)", day: "2026-12-01", purchase: false) }
        let newest = try entry("900", day: "2026-12-15")
        let items = SpontraStore.buildStreamBlocks(
            filings: [report], events: early + [newest, newest], companyName: "Example"
        ).flatMap(\.items)
        #expect(items.prefix(2).map(\.disclosure.accession) == ["900", "100"])
        #expect(items.count == 127)
    }

    @Test func onlyTheSECFilingDayControlsStandaloneNotices() throws {
        let raw = #"""
        {"accessionNumber":"123","form":"8-K","filingDate":"2026-11-03","reportDate":"2026-07-29",
         "date":"2026-11-30","headline":"变动公告","acceptedAt":"2026-11-03T23:20:00Z"}
        """#
        let notice = try JSONDecoder().decode(PublicFilingDigestDTO.self, from: Data(raw.utf8))
        let later = try entry("100", day: "2026-11-04")
        let items = SpontraStore.buildStreamBlocks(filings: [notice], events: [later], companyName: "Example").flatMap(\.items)
        #expect(items.map(\.disclosure.accession) == ["100", "123"])
        #expect(items.last?.metaLine == "2026.11.03 · 8-K · 公告")
    }

    @Test func anIndexedEarningsNoticeOnlyHidesItsEventOnceTheReportIsVisible() throws {
        let notice = try entry("001")
        let row = #"{"accessionNumber":"001","form":"8-K","filingDate":"2026-12-09","acceptedAt":"2026-12-09T23:40:30Z","isEarningsReport":true}"#
        let indexed = try JSONDecoder().decode(PublicFilingDigestDTO.self, from: Data(row.utf8))
        let before = SpontraStore.buildStreamBlocks(filings: [indexed], events: [notice], companyName: "Example").flatMap(\.items)
        #expect(before.map(\.title) == ["公司公告 001"])
        #expect(before.first?.disclosure.acceptedAt != nil)
        let published = try filing("001", publication: "published")
        let after = SpontraStore.buildStreamBlocks(filings: [indexed, published], events: [notice], companyName: "Example").flatMap(\.items)
        #expect(after.map(\.publicationId) == ["published"])
    }

    @Test func ordinaryNoticeStaysVisibleAndUsesThePublishedAnalysis() throws {
        let raw = #"{"id":"001","form":"8-K","filedAt":"2026-12-29","items":["1.05"],"analysisStatus":"pending"}"#
        let pending = try JSONDecoder().decode(CompanyEventDTO.self, from: Data(raw.utf8))
        let initial = SpontraStore.buildStreamBlocks(filings: [], events: [pending], companyName: "Example").flatMap(\.items)
        #expect(initial.first?.title == "重大网络安全事件 · 分析中")
        #expect(initial.first?.category == .notices)
        let json = #"{"id":"001","form":"8-K","filedAt":"2026-12-29","analysisStatus":"ready","summary":{"headline":"测试环境遭入侵","analystView":"披露事实及经营影响"}}"#
        let ready = try JSONDecoder().decode(CompanyEventDTO.self, from: Data(json.utf8))
        let items = SpontraStore.buildStreamBlocks(filings: [], events: [ready], companyName: "Example").flatMap(\.items)
        #expect(items.count == 1)
        #expect(items.first?.id == initial.first?.id)
        #expect(items.first?.detailBody == "披露事实及经营影响")
        #expect(items.first?.embeddedNotice == true)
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
