import Foundation
import Testing
@testable import Spontra

@MainActor
struct InsightSurfaceTests {
    private typealias Object = [String: Any]
    private typealias Plot = (String, Object)

    private func card(_ plots: [Plot], legacy: Bool = false, edit: (inout Object) -> Void = { _ in }) throws -> UserAgentCardDTO {
        let header = legacy ? ["title", "asOf"] : ["title"]
        let names = header + plots.indices.map { "plot\($0)" } + (legacy ? ["note"] : [])
        var components: [Object] = [["id":"root", "component":"Column", "children":names]]
        var model: Object = ["title":"示例"]
        if legacy {
            model["asOf"] = "2026-12-25"
            model["note"] = "旧版备注"
        }
        for (index, name) in names.enumerated() {
            let path = ["@path":"/" + name]
            if name.hasPrefix("plot") {
                let (kind, data) = plots[index-header.count]
                components.append(["id":name, "component":kind, "data":path])
                model[name] = data
            } else {
                components.append(["id":name, "component":"Text", "text":path])
            }
        }
        var spec: Object = [
            "surfaceId":"viz_demo", "catalogId":"https://businessview.info/a2ui/charts/v1.json",
            "components":components, "dataModel":model, "sendDataModel":false
        ]
        edit(&spec)
        let object: Object = ["kind":"insight", "cardId":"viz_demo", "ui":["version":"1.0","createSurface":spec] as Object]
        return try JSONDecoder().decode(UserAgentCardDTO.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func read(_ plots: [Plot]) throws -> InsightSurface {
        let item = try card(plots)
        let cached = try JSONDecoder().decode(UserAgentCardDTO.self, from: JSONEncoder().encode(item))
        #expect(item == cached)
        guard case let .insight(chart) = ChatSurfaceSession(cached).visual else {
            Issue.record("Valid A2UI surface was discarded")
            throw CancellationError()
        }
        return chart
    }

    private var range: Plot {
        ("ValuationBand", ["currency":"USD","price":18.74,"bear":14.57,"base":22.09,"bull":27.46])
    }
    private var pair: Plot {
        ("MetricPair", ["title":"五年收入年增速","leftLabel":"隐含","leftValue":"1.36%","rightLabel":"基准","rightValue":"5%"])
    }
    private func weights(_ kind: String, _ a: Double, _ b: Double) -> Plot {
        (kind, ["rows":[["label":"DEMO","weight":a] as Object, ["label":"现金","weight":b] as Object]])
    }
    private func series(_ dates: [String]) -> Plot {
        ("TrendLine", ["unit":"基点","points":dates.enumerated().map { i, d in ["date":d,"value":i-1] as Object }])
    }
    private func limit(_ value: Double, _ cutoff: Double, _ direction: String) -> Plot {
        ("LimitGauge", ["label":"比例","value":value,"limit":cutoff,"direction":direction])
    }

    @Test func closedPortfoliosGetARingAndShortsUseSeparateSignedBars() throws {
        let portfolio = try read([weights("AllocationRing", 90, 10)])
        let exposure = try read([weights("ExposureBars", 115, -15)])
        guard case .allocation(let sectors) = portfolio.widgets.first,
              case .exposure(let rows) = exposure.widgets.first else {
            Issue.record("Incorrect weight chart")
            return
        }
        #expect(portfolio.needsPortfolio && exposure.needsPortfolio)
        #expect(sectors.last?.weight == 10 && rows.last?.weight == -15)
        for plot in [weights("AllocationRing", 115, -15), weights("AllocationRing", 75, 10)] {
            #expect(ChatSurfaceSession(try card([plot])).visual == nil)
        }
    }

    @Test func roomIsSignedAgainstTheCorrectSideOfEachLimit() throws {
        let chart = try read([limit(40,30,"ceiling"),limit(10,8,"floor"),limit(0,0,"floor")])
        let rooms = chart.widgets.compactMap { if case .limit(let rule) = $0 { return rule.room }; return nil }
        #expect(rooms == [-10,2,0])
        #expect(chart.needsPortfolio)
    }

    @Test func stressUsesThePairedNumericObservationsFromTheSDK() throws {
        let rows: [Object] = [["label":"冲击", "pct":-15, "amount":-1500], ["label":"反弹","pct":3,"amount":300]]
        let chart = try read([("StressBars", ["currency":"USD","rows":rows])])
        guard case .stress(let group) = chart.widgets.first else { Issue.record("Missing stress chart"); return }
        #expect(chart.needsPortfolio)
        #expect(group.rows.first?.pct == -15 && group.rows.last?.amount == 300)
    }

    @Test func trendRejectsOutOfOrderOrInconsistentDates() throws {
        let valid = try read([series(["2026-10-01","2026-11-10","2026-12-25"]),pair])
        #expect(!valid.needsPortfolio)
        #expect(valid.widgets.count == 2)
        for dates in [["2026-09-01","2026-09-01","2026-12-25"], ["2026-12-26","2026-12-20","2026-12-25"],
                      ["2026-09-01","2026-09-31","2026-12-25"], ["2026-11-01","2026-12-25"]] {
            #expect(ChatSurfaceSession(try card([series(dates)])).visual == nil)
        }
    }

    @Test func cachedChartsStillResolveWithoutRenderingTheLegacyAnnotations() throws {
        let cached = try card([range, pair], legacy: true)
        guard case .insight(let chart) = ChatSurfaceSession(cached).visual else {
            Issue.record("旧版图表没有恢复")
            return
        }
        #expect(chart.title == "示例")
        #expect(chart.widgets.count == 2)
        let inconsistent = try card([series(["2026-09-01","2026-09-02","2026-09-03"])], legacy: true)
        #expect(ChatSurfaceSession(inconsistent).visual == nil)
    }

    @Test func curveUsesTenorOrderAndValuationBindsMetricLabels() throws {
        func curve(_ tenors: [String]) -> Plot {
            ("YieldCurve", ["points":tenors.map { ["tenor":$0,"value":4.18] as Object }])
        }
        let yields = try read([curve(["3m","2y","10y","30y"])])
        #expect(!yields.needsPortfolio)
        #expect(ChatSurfaceSession(try card([curve(["3m","10y","2y"])])).visual == nil)
        let prices = try read([range,pair])
        guard case .valuation(let band) = prices.widgets.first, case .metrics(let data) = prices.widgets.last else {
            Issue.record("Missing estimate or comparable growth metric"); return
        }
        #expect(band.bear < band.price && band.price < band.base)
        #expect(data.title == "五年收入年增速")
    }

    @Test func catalogRejectsCallsMediaAmbiguousLayoutsAndOversizedPayloads() throws {
        for plots: [Plot] in [[("Image",["url":"https://example.invalid/"])], [pair], [range,range],
                              [range,limit(0,0,"floor")], Array(repeating: limit(10,8,"floor"),count:5)] {
            #expect(ChatSurfaceSession(try card(plots)).visual == nil)
        }
        let tampered = try card([range]) { spec in
            var nodes = spec["components"] as? [Object] ?? []
            nodes[2]["data"] = ["@call":"openUrl"]
            spec["components"] = nodes
        }
        #expect(ChatSurfaceSession(tampered).visual == nil)
        let wrongID = try card([range]) { $0["surfaceId"] = "other" }
        let sync = try card([range]) { $0["sendDataModel"] = true }
        let external = try card([range]) { $0["catalogId"] = "https://example.invalid/" }
        let huge = try card([range]) { spec in
            var model = spec["dataModel"] as? Object ?? [:]
            model["plot0"] = ["currency":String(repeating:"x", count:8193)]
            spec["dataModel"] = model
        }
        for invalid in [wrongID,sync,external,huge] { #expect(ChatSurfaceSession(invalid).visual == nil) }
    }
}
