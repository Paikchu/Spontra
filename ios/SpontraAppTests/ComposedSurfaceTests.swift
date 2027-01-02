import Foundation
import Testing
import WebKit
@testable import Spontra

struct ComposedSurfaceTests {
    private typealias Object = [String: Any]
    private let id = "viz_synthetic"

    private func packet(_ count: Int = 2, change: (inout Object) -> Void = { _ in }) throws -> UserAgentCardDTO {
        let columns = [["name": "甲", "unit": "%"], ["name": "乙", "unit": "%"]]
        let rows: [Object] = [
            ["label": "2025 Q1", "values": [11, 17]],
            ["label": "2025 Q2", "values": [19, NSNull()] as [Any]],
            ["label": "2025 Q3", "values": [23, 22]],
            ["label": "2025 Q4", "values": [26, 25]],
        ]
        let data: Object = ["title": "毛利率", "axis": "time", "key": "季度", "columns": columns, "rows": rows]
        var model: Object = [:]
        let names = (0..<count).map { "plot\($0)" }
        var nodes: [Object] = [["id": "root", "component": "Card", "children": names]]
        for (index, key) in names.enumerated() {
            model[key] = data
            nodes.append(["id": key, "component": index == 0 ? "LineChart" : "Table", "data": ["@path": "/" + key]])
        }
        let spec: Object = ["surfaceId": id, "catalogId": ComposedSurface.catalog, "components": nodes,
                            "dataModel": model, "sendDataModel": false]
        var result: Object = ["cardId": id, "kind": "composition", "requiresPortfolio": false,
                              "ui": ["version": "1.0", "createSurface": spec] as Object]
        change(&result)
        return try JSONDecoder().decode(UserAgentCardDTO.self, from: JSONSerialization.data(withJSONObject: result))
    }

    private func mutate(_ edit: (inout Object) -> Void) throws -> UserAgentCardDTO {
        try packet { card in
            var wire = card["ui"] as! Object
            var spec = wire["createSurface"] as! Object
            edit(&spec)
            wire["createSurface"] = spec
            card["ui"] = wire
        }
    }

    @Test func offlinePageAndBindingsAreBundled() throws {
        let html = try #require(ChatVisualResource.html)
        #expect(html.contains("renderSpontra"))
        #expect(html.contains("connect-src 'none'"))
        #expect(html.contains("script-src 'sha256-"))
        #expect(!html.contains("<script src="))
        let card = try packet()
        let decoded = try JSONDecoder().decode(UserAgentCardDTO.self, from: JSONEncoder().encode(card))
        guard case .composition(let cardId, false, let surface?) = decoded else {
            Issue.record("The final visual was lost when restoring history")
            return
        }
        #expect(cardId == id)
        #expect(surface.plotCount == 2)
        let plot = try #require(surface.plots.first)
        #expect(plot.title == "毛利率")
        #expect(plot.rows == [
            "2025 Q1，甲 11%，乙 17%",
            "2025 Q2，甲 19%，乙 缺失",
            "2025 Q3，甲 23%，乙 22%",
            "2025 Q4，甲 26%，乙 25%",
        ])
        #expect(surface.plots.last == plot)
        #expect(surface.accessibilityText.contains("缺失"))
        #expect(surface.accessibilityText.contains("26%"))
    }

    @Test func equivalentSSEAndSavedPayloadsUseOneRenderKey() throws {
        guard case .composition(_, _, let first?) = try packet(1),
              case .composition(_, _, let appended?) = try packet(2) else {
            Issue.record("Missing valid chart")
            return
        }
        #expect(first.title == "毛利率")
        for _ in 0..<8 {
            guard case .composition(_, _, let same?) = try packet(1) else {
                Issue.record("Missing history copy")
                return
            }
            #expect(same.json == first.json)
        }
        #expect(appended.json != first.json)
        #expect(appended.extends(first))
        #expect(first.plots.count == 1)
        #expect(appended.plots.first == first.plots.first)
    }

    @MainActor @Test func preparedWebPageIsClaimedOnceAndSurvivesBriefLayoutChanges() async throws {
        let pages = ChatVisualPages()
        let host = UIView(frame: CGRect(x: 0, y: 0, width: 366, height: 220))
        pages.host = host
        await pages.prepare()
        await pages.prepare()
        #expect(host.subviews.count == 1)
        let standby = try #require(host.subviews.first as? WKWebView)
        #expect(!standby.isUserInteractionEnabled)
        #expect(standby.accessibilityElementsHidden)
        #expect(!standby.configuration.websiteDataStore.isPersistent)
        let first = ChartSlot()
        await first.show(using: pages)
        let assigned = try #require(first.page)
        #expect(assigned.web === standby)
        #expect(host.subviews.isEmpty)
        #expect(!pages.hasSpare)
        first.hide()
        await first.show(using: pages)
        #expect(first.page === assigned)
        let second = ChartSlot()
        await second.show(using: pages)
        #expect(second.page != nil && second.page !== first.page)
        second.page?.measure?(284)
        second.hide()
        for _ in 0..<30 where second.page != nil {
            try await Task.sleep(for: .milliseconds(50))
        }
        #expect(second.page == nil)
        #expect(!second.ready)
        #expect(second.height == 284)
        await second.show(using: pages)
        #expect(second.height == 284)
        second.page?.measure?(290)
        #expect(second.height == 290)
        #expect(second.ready)
        second.page?.invalidate()
        #expect(first.page === assigned)
        await pages.prepare()
        pages.discard()
        #expect(host.subviews.isEmpty)
        #expect(!pages.hasSpare)
        assigned.invalidate()
    }

    @MainActor @Test func failedChartRequiresRetryAndIgnoresStaleMeasurements() async throws {
        let slot = ChartSlot()
        await slot.show(using: nil)
        let first = try #require(slot.page)
        let previousMeasurement = try #require(first.measure)
        previousMeasurement(nil)
        #expect(slot.failed)
        #expect(!slot.ready)
        #expect(slot.page == nil)
        #expect(first.measure == nil)
        await slot.show(using: nil)
        #expect(slot.page == nil)
        #expect(slot.failed)

        slot.retry()
        await slot.show(using: nil)
        let recovered = try #require(slot.page)
        #expect(recovered !== first)
        recovered.measure?(248)
        previousMeasurement(nil)
        previousMeasurement(800)
        #expect(slot.page === recovered)
        #expect(!slot.failed)
        #expect(slot.ready)
        #expect(slot.height == 248)

        // A later render of an already visible chart can fail too.
        recovered.measure?(nil)
        #expect(slot.failed)
        #expect(!slot.ready)
        #expect(slot.height == nil)
        #expect(slot.page == nil)
        slot.retry()
        await slot.show(using: nil)
        let last = try #require(slot.page)
        last.measure?(260)
        #expect(slot.ready)
        #expect(slot.height == 260)
        #expect(!slot.failed)
        last.invalidate()
    }

    @Test func typedStreamsAppendOnlyAnAuthorizedCompleteWidget() throws {
        var cards: [UserAgentCardDTO] = []
        let first = try packet(1)
        let both = try packet()
        cards.acceptStreamingCard(first)
        cards.acceptStreamingCard(first)
        cards.acceptStreamingCard(try packet { $0["requiresPortfolio"] = true })
        cards.acceptStreamingCard(try mutate { spec in
            var model = spec["dataModel"] as! Object
            var block = model["plot0"] as! Object
            block["title"] = "其他数据"
            model["plot0"] = block
            spec["dataModel"] = model
        })
        #expect(cards == [first])
        cards.acceptStreamingCard(both)
        cards.acceptStreamingCard(first)
        #expect(cards == [both])
        let event = try JSONSerialization.data(withJSONObject: [
            "type": "card", "operationId": "op",
            "card": try JSONSerialization.jsonObject(with: JSONEncoder().encode(both)),
        ])
        guard case .card(let live) = try UserAgentSseEventDTO.decode(from: event) else {
            Issue.record("The SSE event failed to decode")
            return
        }
        #expect(live.id == id)
    }

    @Test func missingScopeForeignBindingsActiveNodesAndInvalidDataFailClosed() throws {
        let invalid = try [
            packet(0), packet(3), packet { $0["requiresPortfolio"] = nil },
            packet { $0["requiresPortfolio"] = "true" }, packet { $0["ui"] = ["unreadable"] },
            mutate { $0["catalogId"] = "https://invalid.example/catalog" },
            mutate { $0["surfaceId"] = "viz_unknown" }, mutate { $0["sendDataModel"] = true },
            mutate { spec in
                var nodes = spec["components"] as! [Object]
                nodes[1]["component"] = "Button"
                spec["components"] = nodes
            },
            mutate { spec in
                var nodes = spec["components"] as! [Object]
                nodes[2]["data"] = ["@path": "/other"]
                spec["components"] = nodes
            },
            mutate { spec in
                var nodes = spec["components"] as! [Object]
                nodes[1]["action"] = "open"
                spec["components"] = nodes
            },
            mutate { spec in
                var model = spec["dataModel"] as! Object
                var plot = model["plot0"] as! Object
                plot["title"] = String(repeating: "x", count: 8193)
                model["plot0"] = plot
                spec["dataModel"] = model
            }
        ]
        var live: [UserAgentCardDTO] = []
        for card in invalid { live.acceptStreamingCard(card) }
        #expect(live.isEmpty)
    }
}
