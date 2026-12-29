import Foundation
import Testing
@testable import Spontra

@MainActor
struct ChatSurfaceTests {
    private typealias Object = [String: Any]
    private let reportID = "pr_d6d9e8897c149be8961babb1be3e5906"

    // Reduced from the local dual-agent acceptance run. Keep the wire contract
    // independent of the iOS model and preserve the server's component ordering.
    private func surface(_ id: String, _ fields: [(String, String)]) -> Object {
        let root: Object = ["id": "root", "component": "Column", "children": fields.map { $0.0 }]
        let labels: [Object] = fields.map { ["id": $0.0, "component": "Text", "text": ["@path": "/" + $0.0]] }
        return [
            "surfaceId": id, "catalogId": "https://businessview.info/a2ui/chat/v1.json", "sendDataModel": false,
            "components": [root] + labels, "dataModel": Dictionary(uniqueKeysWithValues: fields)
        ]
    }

    private func research(driver: Bool = true, fixed: Bool = true, edit: (inout Object) -> Void = { _ in }) -> Object {
        let title = "零售行业的提价能力是否可持续？"
        var preview: Object = ["target": "独立零售商", "horizon": "下一季", "metric": "收入", "unit": "美元",
                               "base": 2400, "stress": 2000]
        var fields = [("title", title), ("target", "独立零售商"), ("horizon", "下一季"),
                      ("metric", "收入"), ("unit", "美元"), ("base", "2400"), ("stress", "2000")]
        if driver {
            preview["driver"] = ["label": "单价", "unit": "美元", "base": 24, "stress": 20] as Object
            fields += [("driverLabel", "单价"), ("driverUnit", "美元"), ("driverBase", "24"), ("driverStress", "20")]
        }
        if fixed {
            preview["fixed"] = ["label": "销量", "unit": "件", "value": 100] as Object
            fields += [("fixedLabel", "销量"), ("fixedUnit", "件"), ("fixedValue", "100")]
        }
        var spec = surface(reportID, fields)
        edit(&spec)
        return [
            "kind": "report_link", "cardId": reportID, "title": title, "badge": "深度研究",
            "target": ["kind": "private_research", "reportId": reportID], "impactPreview": preview,
            "ui": ["version": "1.0", "createSurface": spec] as Object
        ]
    }

    private func rebalance(stress: Bool = true, edit: (inout Object) -> Void = { _ in }) -> Object {
        let title = "DEMO 调仓推演"
        let id = "sim_328c1366"
        var fields = [("title", title), ("top1WeightPct", "30"), ("cashWeightPct", "20"),
                      ("netExposure", "80000"), ("leverageRatio", "0.8")]
        var scenarios: [Object] = [
            ["scenarioId": "growth_tech_25", "label": "成长股回撤", "beforeDrawdownPct": -23.62,
             "afterDrawdownPct": -20.62, "deltaPnl": 3000]
        ]
        if stress {
            fields += [("stressBefore", "-16.17"), ("stressAfter", "-14.22")]
            scenarios.append(["scenarioId": "market_pullback_15", "label": "大盘回调", "beforeDrawdownPct": -16.17,
                              "afterDrawdownPct": -14.22, "deltaPnl": 1950])
        }
        let simulation: Object = [
            "baseCurrency": "USD", "actions": [["ticker": "DEMO", "action": "trim_pct", "value": 25] as Object],
            "stressComparison": scenarios,
            "before": ["top1WeightPct": 40, "cashWeightPct": 10, "netExposure": 90000, "leverageRatio": 0.9],
            "after": ["top1WeightPct": 30, "cashWeightPct": 20, "netExposure": 80000, "leverageRatio": 0.8]
        ]
        var spec = surface(id, fields)
        edit(&spec)
        return [
            "kind": "rebalance_sim", "cardId": id, "title": title,
            "simulation": simulation, "editable": true, "ui": ["version": "1.0", "createSurface": spec] as Object
        ]
    }

    private func decode(_ card: Object) throws -> UserAgentCardDTO {
        try JSONDecoder().decode(UserAgentCardDTO.self, from: JSONSerialization.data(withJSONObject: card))
    }

    @Test func privateResearchReadsOnlyTheVerifiedImpactAndOptionalDriver() throws {
        for (driver, fixed) in [(true, true), (true, false), (false, false)] {
            let card = try decode(research(driver: driver, fixed: fixed))
            guard case let .research(report, impact) = ChatSurfaceSession(card).visual else {
                Issue.record("深研卡未能解析")
                continue
            }
            #expect(report.target == .privateResearch(reportId: reportID))
            #expect(impact.metric == "收入" && impact.unit == "美元")
            #expect(impact.base == 2400 && impact.stress == 2000)
            #expect(impact.driver?.label == (driver ? "单价" : nil))
            #expect(impact.driver?.stress == (driver ? 20 : nil))
            #expect(impact.fixed?.value == (fixed ? 100 : nil))
        }
    }

    @Test func rebalanceMatchesTheMarketScenarioByIDOrOmitsIt() throws {
        for stress in [true, false] {
            let card = try decode(rebalance(stress: stress))
            guard case let .rebalance(result, scenario) = ChatSurfaceSession(card).visual else {
                Issue.record("调仓卡未能解析")
                continue
            }
            #expect(result.simulation.before.top1WeightPct == 40)
            #expect(result.simulation.after.top1WeightPct == 30)
            #expect(result.simulation.after.cashWeightPct == 20)
            #expect(result.simulation.after.netExposure == 80000)
            #expect(result.simulation.after.leverageRatio == 0.8)
            #expect(scenario?.beforeDrawdownPct == (stress ? -16.17 : nil))
            #expect(scenario?.afterDrawdownPct == (stress ? -14.22 : nil))
        }
    }

    @Test func oldChartCaptionsAreIgnoredWhenRestoringHistory() throws {
        var old = rebalance()
        old["summary"] = "旧调仓说明"
        var result = try #require(old["simulation"] as? Object)
        result["appliedSummary"] = ["旧说明"]
        old["simulation"] = result
        let restored = try decode(old)
        #expect(ChatSurfaceSession(restored).visual != nil)
        #expect(try decode(rebalance()) == restored)

        var report = research { spec in
            var nodes = spec["components"] as? [Object] ?? []
            var keys = nodes[0]["children"] as? [String] ?? []
            keys.insert("summary", at: 1)
            nodes[0]["children"] = keys
            nodes.insert(["id": "summary", "component": "Text", "text": ["@path": "/summary"]], at: 2)
            spec["components"] = nodes
            var values = spec["dataModel"] as? [String: String] ?? [:]
            values["summary"] = "旧研究说明"
            spec["dataModel"] = values
        }
        report["summary"] = "旧研究说明"
        let cached = try decode(report)
        guard case let .research(link, _) = ChatSurfaceSession(cached).visual else {
            Issue.record("旧版深研卡未能解析")
            return
        }
        #expect(link.summary.isEmpty)
    }

    @Test func readOnlyCatalogRejectsActiveContentAndUntrustedBindingsWithoutLosingTheReport() throws {
        let invalid: [Object] = [
            research(driver: false, fixed: true),
            research { $0["sendDataModel"] = true },
            research { $0["catalogId"] = "https://example.invalid/other.json" },
            research { $0["surfaceId"] = "other" },
            research { $0["components"] = [] as [Object] },
            research { spec in
                var nodes = spec["components"] as? [Object] ?? []
                nodes[1]["component"] = "Button"
                nodes[1]["action"] = ["event": ["name": "simulate"]]
                spec["components"] = nodes
            },
            research { spec in
                var nodes = spec["components"] as? [Object] ?? []
                nodes[1]["text"] = ["@path": "/summary"]
                spec["components"] = nodes
            }
        ]
        for payload in invalid {
            let card = try decode(payload)
            #expect(ChatSurfaceSession(card).visual == nil)
            guard case let .reportLink(report) = card else { Issue.record("丢失原始报告卡"); continue }
            #expect(report.target == .privateResearch(reportId: reportID))
        }
    }

    @Test func malformedOptionalPreviewKeepsTheOriginalPrivateReport() throws {
        var payload = research()
        payload["impactPreview"] = 123
        let card = try decode(payload)
        guard case let .reportLink(report) = card else {
            Issue.record("损坏的图表字段不应影响原报告入口")
            return
        }
        #expect(report.impactPreview == nil)
        #expect(report.target == .privateResearch(reportId: reportID))
        #expect(ChatSurfaceSession(card).visual == nil)
    }

    @Test func mismatchedReportOrBusinessDataNeverBecomesAChart() throws {
        var other = research()
        other["target"] = ["kind": "private_research", "reportId": "pr_other"]
        var publicCard = research()
        publicCard["target"] = ["kind": "valuation", "ticker": "DEMO"]
        publicCard["summary"] = "公开报告"
        var legacy = research()
        legacy["ui"] = nil
        for payload in [other, publicCard, legacy] {
            let card = try decode(payload)
            #expect(ChatSurfaceSession(card).visual == nil)
        }
        for key in ["base", "driverStress", "fixedValue", "netExposure", "stressAfter"] {
            func tamper(_ spec: inout Object) {
                var values = spec["dataModel"] as? [String: String] ?? [:]
                values[key] = "999"
                spec["dataModel"] = values
            }
            let payload = ["netExposure", "stressAfter"].contains(key) ? rebalance(edit: tamper) : research(edit: tamper)
            let card = try decode(payload)
            #expect(ChatSurfaceSession(card).visual == nil)
        }
    }

    @Test func streamingAndCompletedTurnsShareOneStableCardAfterTheAnswer() throws {
        let payload = rebalance()
        let event = try JSONSerialization.data(withJSONObject: ["type": "card", "operationId": "qa-sim", "card": payload] as Object)
        guard case let .card(card) = try UserAgentSseEventDTO.decode(from: event) else {
            Issue.record("调仓流式消息缺失")
            return
        }
        let turn = UserThreadItemDTO(seq: 6, itemId: "ast_6", clientMessageId: "qa-sim", role: "assistant",
                                     status: "completed", bubbles: [.init(bubbleId: "b", text: "模拟结果", emphasis: nil)],
                                     cards: [card], attachments: [], createdAt: "2026-12-28T18:39:02Z")
        let prior = HomeChatTimeline(items: [])
        let text = prior.appendingTail(streamingKey: "qa-sim", streamingBubbles: turn.bubbles)
        #expect(text.rows.count == 1 && text.rows[0].isAgentMessage)
        let live = prior.appendingTail(streamingKey: "qa-sim", streamingBubbles: turn.bubbles, streamingCards: [card])
        #expect(live.rows.count == 2 && live.rows[0].isAgentMessage)
        let cached = try JSONDecoder().decode(UserThreadItemDTO.self, from: JSONEncoder().encode(turn))
        let final = HomeChatTimeline(items: [cached]).appendingTail(streamingKey: "qa-sim",
                                                                   streamingBubbles: turn.bubbles, streamingCards: [card])
        let content = final.rows.filter {
            if case .timestamp = $0 { return false }
            return true
        }
        #expect(content.map(\.id) == live.rows.map(\.id))
        guard case let .agentCard(_, restored, false) = content.last else {
            Issue.record("历史消息没有接管流式卡片")
            return
        }
        #expect(ChatSurfaceSession(restored).visual != nil)
    }

    @Test func scaleKeepsACommonZeroAcrossNegativeCashAndLosses() {
        let mixed = ComparisonScale([-10, 30])
        #expect(mixed.position(-10) == 0 && mixed.position(0) == 0.25 && mixed.position(30) == 1)
        let loss = ComparisonScale([-20, -5])
        #expect(loss.position(-20) == 0 && loss.position(-5) == 0.75 && loss.position(0) == 1)
        #expect(ComparisonScale([10, 20]).position(10) == 0.5)
        #expect(ComparisonScale([0, 0]).position(0) == 0)
    }
}
