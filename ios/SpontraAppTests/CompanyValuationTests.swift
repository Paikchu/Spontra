import Foundation
import Testing
@testable import Spontra

struct CompanyValuationTests {
    private func report(state: String = "ready", currency: String = "USD", bull: Double = 62, additional: String = "") throws -> ResearchPublicationDetailDTO {
        let body = """
        {"publicationId":"pub_valuation_TEST_1","subjectKey":"valuation:TEST","skillId":"valuation","ticker":"TEST",
         "versionNumber":1,"runId":"run","title":"估值","summary":"说明","dataAsOf":"2026-12-24",
         "publishedAt":"2026-12-24","isCurrent":true,"bodyMarkdown":"# 估值","contentSha256":"digest",
         "availableVersions":[],"aiDisclaimer":"示例",
         "valuationView":{"schemaVersion":"valuation-screen.v1","state":"\(state)","explanation":"示例比较","currency":"USD",
           "periodEnd":"2026-09-30","reviewOn":"2027-01-01","method":"企业自由现金流折现","reason":"独立预测",
           "risks":"检验融资","businessId":"business-v1","prices":{"bear":42,"base":55,"bull":\(bull)},
           "quote":{"day":"2026-12-23","price":50,"currency":"\(currency)"},
           "comparison":{"relative":0.1,"metric":"五年每年所需收入增速","unit":"percent","required":0.1,"sensitivity":[]},
           "drivers":[]\(additional)}}
        """
        return try JSONDecoder().decode(ResearchPublicationDetailDTO.self, from: Data(body.utf8))
    }

    @Test func publicationMustMatchTickerMethodAndVersion() throws {
        let item = try report()
        #expect(item.matchesCompanyResearch(ticker: "TEST", skill: "valuation", version: nil))
        #expect(!item.matchesCompanyResearch(ticker: "OTHER", skill: "valuation", version: nil))
        #expect(!item.matchesCompanyResearch(ticker: "TEST", skill: "expectations", version: nil))
        #expect(!item.matchesCompanyResearch(ticker: "TEST", skill: "valuation", version: 2))
        #expect(try !report(bull: 1).matchesCompanyResearch(ticker: "TEST", skill: "valuation", version: 1))
    }

    @Test func suppressStaleComparisons() throws {
        #expect(try report().valuationView?.comparable?.required == 0.1)
        for state in ["failed", "pending", "expired", "unknown"] {
            #expect(try report(state: state).valuationView?.comparable == nil)
        }
        #expect(try report(currency: "EUR").valuationView?.comparable == nil)
    }

    @Test func historicalPricesAreMatchedByPublicationAndComparableMethod() throws {
        let prior = """
        ,"attribution":{"previousId":"last","previousVersion":1,"previousPrice":40,"change":15,"note":"更新","steps":[]}
        """
        let row = try report(additional: prior)
        #expect(row.valuationPrice(for: row.publicationId) == 55)
        #expect(row.valuationPrice(for: "last") == 40)
        #expect(row.valuationPrice(for: "older") == nil)
        let changed = try report(additional: prior.replacingOccurrences(of: "\"change\":15", with: "\"change\":null"))
        #expect(changed.valuationPrice(for: "last") == nil)
    }

    @Test func oldReportRetainsCoreAndNeverReusesBaseHurdleForAnotherCase() throws {
        let old = try #require(try report().valuationView)
        #expect(old.charts.isEmpty)
        #expect(old.ranges.map(\.label) == ["保守", "基准", "乐观"])
        #expect(old.ranges.map(\.price) == [42, 55, 62])
        #expect(old.ranges[0].relative == 42.0 / 50.0 - 1)
        #expect(old.ranges[0].comparison == nil)
        #expect(old.ranges[1].comparison?.required == 0.1)
        #expect(old.ranges[2].comparison == nil)
    }

    @Test func scenariosRespectConditionalHurdlesAndHideStaleQuotes() throws {
        let rows = """
        ,"previousPublishedAt":"2026-11-18T09:10:00Z","scenarios":[
          {"label":"保守","price":42,"relative":-0.16,"assumption":"利润率下降",
            "comparison":{"relative":-0.16,"metric":"收入年增速","unit":"percent","required":0.14,"reference":0.04,"sensitivity":[]}},
          {"label":"基准","price":55,"relative":0.1,"assumption":"维持当前水平"},
          {"label":"乐观","price":62,"relative":0.24,"assumption":"规模效应"}]
        """
        let model = try #require(try report(additional: rows).valuationView)
        #expect(model.previousPublishedAt == "2026-11-18T09:10:00Z")
        #expect(model.ranges[0].comparison?.required == 0.14)
        #expect(model.ranges[0].comparison?.reference == 0.04)
        #expect(model.ranges[1].comparison?.required == 0.1)
        #expect(model.ranges[2].assumption == "规模效应")
        for state in ["failed", "pending", "expired"] {
            let blocked = try #require(try report(state: state, additional: rows).valuationView)
            #expect(blocked.ranges.allSatisfy { $0.relative == nil && $0.comparison == nil })
        }
        let invalid = try #require(try report(bull: 66, additional: rows).valuationView)
        #expect(invalid.ranges[0].comparison == nil)
        #expect(invalid.ranges[2].price == 66)
    }

    @Test func optionalChartsFailIndependentlyAndKeepTheAuthorsOrder() throws {
        let plot = """
        {"id":"funding","plot":"series","unit":"currency","focus":1,"points":[
           {"label":"期初","value":45},{"label":"第1年","value":-16}],
         "title":"资金余量","reason":"现金能否覆盖开支","detail":"尚未考虑新增融资"}
        """
        let invalid = [
            "null", "{}", plot.replacingOccurrences(of: "funding", with: "future"),
            plot.replacingOccurrences(of: "series", with: "webview"),
            plot.replacingOccurrences(of: "currency", with: "percent"),
            plot.replacingOccurrences(of: "\"focus\":1", with: "\"focus\":3")
        ]
        let rows = invalid + [plot, plot, plot.replacingOccurrences(of: "funding", with: "cashFlow")]
        let view = try #require(try report(additional: ",\"analysis\":[\(rows.joined(separator: ","))]").valuationView)
        #expect(view.valid)
        #expect(view.charts.map(\.id) == ["funding", "cashFlow"])
        #expect(view.charts.first?.points.last?.value == -16)
        let stored = try JSONEncoder().encode(view)
        let restored = try JSONDecoder().decode(ValuationViewDTO.self, from: stored)
        #expect(restored.charts == view.charts)
    }

    @Test func distributionNeedsAPositiveWholeAndDisclosedMetricsNeedSources() throws {
        let breakdown = """
        {"id":"segments","plot":"breakdown","unit":"percent","focus":0,
         "points":[{"label":"软件","value":0.7},{"label":"硬件","value":0.3}],
         "title":"各分部价值","reason":"不同业务盈利不同","detail":"尚未扣除净债务"}
        """
        let trend = breakdown.replacingOccurrences(of: "segments", with: "utilization")
            .replacingOccurrences(of: "breakdown", with: "series")
        let invalid = breakdown.replacingOccurrences(of: "0.7", with: "1.7")
        let view = try #require(try report(additional: ",\"analysis\":[\(invalid),\(trend),\(breakdown)]").valuationView)
        #expect(view.charts.count == 1)
        #expect(view.charts.first?.points.first?.value == 0.7)
    }
}

@MainActor
struct ResearchCacheTests {
    private func report(_ ticker: String, version: Int = 1) -> ResearchPublicationDetailDTO {
        .init(publicationId: "pub_business_\(ticker)_\(version)_example",
              subjectKey: "business:\(ticker)", skillId: "business", ticker: ticker, accessionNumber: nil,
              versionNumber: version, runId: "test", title: ticker, summary: "", dataAsOf: "2026-12-01",
              publishedAt: "2026-12-01", isCurrent: true, bodyMarkdown: "正文", contentSha256: "test",
              availableVersions: [], aiDisclaimer: "", valuationView: nil)
    }

    private actor Source {
        var calls = 0
        func next(_ value: ResearchPublicationDetailDTO) async throws -> ResearchPage.Response {
            calls += 1
            try await Task.sleep(for: .milliseconds(80))
            return (value, try JSONEncoder().encode(value))
        }
    }

    @Test func concurrentReadersShareOneRefreshAndManualRefreshBypassesCooldown() async {
        let ticker = UUID().uuidString
        let key = ResearchKey.business(ticker)
        defer { LocalDiskCache.shared.remove(forKey: key.diskKey) }
        let fresh = report(ticker, version: 2)
        let source = Source()
        let page = ResearchPage(key: key, disk: .shared) { _ in try await source.next(fresh) }
        async let a: Void = page.load()
        async let b: Void = page.load()
        _ = await (a,b)
        await page.load()
        #expect(await source.calls == 1)
        #expect(page.document?.versionNumber == 2)
        await page.load(force: true)
        #expect(await source.calls == 2)
    }

    @Test func oldBusinessEntryIsVisibleBeforeNetworkAndSurvivesOffline() async {
        let ticker = UUID().uuidString
        let cached = report(ticker)
        let old = ResearchKey.publication(cached.publicationId)
        let key = ResearchKey.business(ticker)
        defer {
            LocalDiskCache.shared.remove(forKey: old.diskKey)
            LocalDiskCache.shared.remove(forKey: key.diskKey)
        }
        LocalDiskCache.shared.saveValue(cached, forKey: old.diskKey)
        let page = ResearchPage(key: key, disk: .shared) { _ in
            try await Task.sleep(for: .milliseconds(400))
            throw URLError(.notConnectedToInternet)
        }
        let task = Task { await page.load() }
        for _ in 0..<30 where page.document == nil { try? await Task.sleep(for: .milliseconds(10)) }
        #expect(page.document?.title == ticker)
        #expect(page.error == nil)
        await task.value
        #expect(page.document?.title == ticker)
        #expect(page.error != nil)
    }

    @Test func wrongCompanyIsRejectedAndWithdrawalInvalidatesCache() async {
        let ticker = UUID().uuidString
        let key = ResearchKey.business(ticker)
        let wrong = report("WRONG")
        let cached = report(ticker)
        #expect(!key.accepts(wrong))
        #expect(!ResearchKey.expectations(ticker).accepts(cached))
        #expect(ResearchKey.valuation(ticker, 1).diskKey != ResearchKey.valuation(ticker, nil).diskKey)
        LocalDiskCache.shared.saveValue(cached, forKey: key.diskKey)
        let mismatch = ResearchPage(key: key, disk: .shared) { _ in (wrong, try JSONEncoder().encode(wrong)) }
        await mismatch.load()
        #expect(mismatch.document?.ticker == ticker && mismatch.error != nil)
        let withdrawn = ResearchPage(key: key, disk: .shared) { _ in throw SpontraAPIError.httpStatus(404) }
        await withdrawn.load()
        #expect(withdrawn.document == nil && withdrawn.missing)
        let old = ResearchKey.publication(cached.publicationId)
        LocalDiskCache.shared.saveValue(cached, forKey: old.diskKey)
        defer {
            LocalDiskCache.shared.remove(forKey: key.diskKey)
            LocalDiskCache.shared.remove(forKey: old.diskKey)
        }
        let reopened = ResearchPage(key: key, disk: .shared) { _ in throw URLError(.notConnectedToInternet) }
        await reopened.load()
        #expect(reopened.document == nil && reopened.error != nil)
    }
}
