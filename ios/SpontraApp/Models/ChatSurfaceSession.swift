import A2UICore
import BasicCatalog
import Combine
import Foundation
import OrderedJSON

typealias ChatSurfaceMessage = JSONValue

struct ImpactPreview: Codable, Equatable, Sendable {
    struct Driver: Codable, Equatable, Sendable {
        let label, unit: String
        let base, stress: Double
    }
    struct Fixed: Codable, Equatable, Sendable {
        let label, unit: String
        let value: Double
    }
    let target, horizon, metric, unit: String
    let base, stress: Double
    let driver: Driver?
    var fixed: Fixed? = nil
}

/// Resolve one immutable A2UI 1.0 snapshot per card. Native charts own all styling.
/// Only authenticated business fields may supply labels and numbers to the renderer.
@MainActor
final class ChatSurfaceSession: ObservableObject {
    enum Visual {
        case insight(InsightSurface)
        case research(ReportLinkCardDTO, ImpactPreview)
        case rebalance(RebalanceSimCardDTO, RebalanceStressComparisonDTO?)
    }

    static let catalogID = "https://businessview.info/a2ui/chat/v1.json"
    private static let catalog = try? BasicCatalog.makeCatalog(version: .v10).derive(
        id: catalogID, components: ["Column", "Text"], functions: []
    )
    let visual: Visual?

    init(_ card: UserAgentCardDTO) {
        visual = Self.resolve(card)
    }

    private static func resolve(_ card: UserAgentCardDTO) -> Visual? {
        switch card {
        case .insight(let id, let message):
            guard let message, let chart = InsightSurface(id: id, message: message) else { return nil }
            return .insight(chart)
        case .reportLink(let report):
            guard case .privateResearch(let id) = report.target, id == report.cardId,
                  let ui = report.ui, let preview = report.impactPreview else { return nil }
            var keys = ["title", "target", "horizon", "metric", "unit", "base", "stress"]
            if ui.objectValue?["createSurface"]?.objectValue?["dataModel"]?.objectValue?["summary"] != nil {
                keys.insert("summary", at: 1) // Previously cached report cards.
            }
            if preview.driver != nil { keys += ["driverLabel", "driverUnit", "driverBase", "driverStress"] }
            if preview.fixed != nil { keys += ["fixedLabel", "fixedUnit", "fixedValue"] }
            guard let v = fields(ui, id: id, keys: keys), v["title"] == report.title,
                  v["target"] == preview.target,
                  v["horizon"] == preview.horizon, v["metric"] == preview.metric, v["unit"] == preview.unit,
                  let base = v["base"].flatMap(Double.init), base == preview.base, base.isFinite,
                  let stress = v["stress"].flatMap(Double.init), stress == preview.stress, stress.isFinite,
                  base != stress, (stress - base).isFinite else { return nil }
            if let driver = preview.driver {
                guard v["driverLabel"] == driver.label, v["driverUnit"] == driver.unit,
                      v["driverBase"].flatMap(Double.init) == driver.base,
                      v["driverStress"].flatMap(Double.init) == driver.stress else { return nil }
            }
            if let fixed = preview.fixed {
                guard preview.driver != nil, v["fixedLabel"] == fixed.label, v["fixedUnit"] == fixed.unit,
                      v["fixedValue"].flatMap(Double.init) == fixed.value else { return nil }
            }
            return .research(report, preview)
        case .rebalanceSim(let sim):
            let result = sim.simulation
            let scenario = result.stressComparison.first { $0.scenarioId == "market_pullback_15" }
            var keys = ["title", "top1WeightPct", "cashWeightPct", "netExposure", "leverageRatio"]
            if scenario != nil { keys += ["stressBefore", "stressAfter"] }
            guard let ui = sim.ui, !result.actions.isEmpty,
                  let v = fields(ui, id: sim.cardId, keys: keys), v["title"] == sim.title,
                  v["top1WeightPct"].flatMap(Double.init) == result.after.top1WeightPct,
                  v["cashWeightPct"].flatMap(Double.init) == result.after.cashWeightPct,
                  v["netExposure"].flatMap(Double.init) == result.after.netExposure,
                  v["leverageRatio"].flatMap(Double.init) == result.after.leverageRatio,
                  v["stressBefore"].flatMap(Double.init) == scenario?.beforeDrawdownPct,
                  v["stressAfter"].flatMap(Double.init) == scenario?.afterDrawdownPct else { return nil }
            return .rebalance(sim, scenario)
        default: return nil
        }
    }

    /// Constrain the graph before invoking the SDK. No remote media, custom functions,
    /// RPCs, arbitrary data paths or event handlers are part of this read-only catalog.
    private static func fields(_ message: JSONValue, id: String, keys: [String]) -> [String: String]? {
        guard let catalog, let envelope = message.objectValue, envelope.count == 2,
              envelope["version"] == "1.0", let spec = envelope["createSurface"]?.objectValue,
              spec.count == 5, spec["catalogId"] == .string(catalogID),
              spec["surfaceId"] == .string(id), spec["sendDataModel"] == false,
              let components = spec["components"]?.arrayValue, components.count == keys.count + 1,
              let values = spec["dataModel"]?.objectValue, values.count == keys.count,
              components.first == ["id": "root", "component": "Column", "children": .array(keys.map(JSONValue.string))],
              let bytes = try? JSONEncoder().encode(message), bytes.count <= 8192 else { return nil }
        for (component, key) in zip(components.dropFirst(), keys) {
            guard component == ["id": .string(key), "component": "Text", "text": ["@path": .string("/" + key)]],
                  let text = values[key]?.stringValue, !text.isEmpty, text.utf8.count <= 2048 else { return nil }
        }
        let processor = MessageProcessor(catalogs: [catalog], validationConfig: .strict)
        do { try processor.processMessages(message) } catch { return nil }
        guard let root = processor.surfaceGroupModel.surfacesMap[id]?.rootNode else { return nil }
        var resolved: [String: String] = [:]
        for child in root.children(for: "children") {
            resolved[child.id] = child.string(for: "text")
        }
        return resolved.count == keys.count ? resolved : nil
    }
}
