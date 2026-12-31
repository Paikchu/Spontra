import Foundation
import OrderedJSON

/// Only complete, read-only envelopes can enter the renderer. The bundled
/// catalog additionally checks the numeric shape of each individual component.
struct ComposedSurface: Equatable, Sendable {
    static let catalog = "https://businessview.info/a2ui/readonly/v1.json"
    private static let kinds: Set<String> = [
        "LineChart", "AreaChart", "BarChart", "DonutChart", "MetricPair", "Progress", "Table"
    ]

    private struct Dataset: Decodable {
        struct Column: Decodable {
            let name: String
            let unit: String
        }
        struct Row: Decodable {
            let label: String
            let values: [Double?]
        }
        let title, key, axis: String
        let columns: [Column]
        let rows: [Row]
        let partition: Bool?
    }

    struct PlotSummary: Equatable, Sendable {
        struct Row: Equatable, Sendable {
            let label: String
            let readings: String

            var text: String { label + "，" + readings }
        }

        let title: String
        let rows: [Row]
    }

    let id: String
    let message: ChatSurfaceMessage
    let json: String
    let title: String
    let plotCount: Int
    let plots: [PlotSummary]
    let estimatedHeight: CGFloat
    let accessibilityText: String

    init?(id: String, message: ChatSurfaceMessage?) {
        let encoder = JSONEncoder()
        encoder.outputFormatting = [.sortedKeys]
        guard id.hasPrefix("viz_"), (5...90).contains(id.utf8.count),
              id.utf8.allSatisfy({ (48...57).contains($0) || (65...90).contains($0) ||
                  (97...122).contains($0) || $0 == 45 || $0 == 95 }),
              let message, let envelope = message.objectValue, envelope.count == 2,
              envelope["version"] == "1.0", let spec = envelope["createSurface"]?.objectValue,
              spec.count == 5, spec["surfaceId"] == .string(id), spec["catalogId"] == .string(Self.catalog),
              spec["sendDataModel"] == false, let nodes = spec["components"]?.arrayValue,
              (2...3).contains(nodes.count), let data = spec["dataModel"]?.objectValue,
              data.count == nodes.count - 1, let encoded = try? encoder.encode(message),
              encoded.count <= 8192 else { return nil }

        let keys = (0..<data.count).map { "plot\($0)" }
        guard nodes[0] == ["id":"root", "component":"Card", "children": .array(keys.map(JSONValue.string))] else { return nil }
        var height: CGFloat = 49
        var descriptions: [String] = []
        var plotSummaries: [PlotSummary] = []
        var primary: String?
        func safe(_ text: String, _ limit: Int) -> Bool {
            !text.isEmpty && text.utf16.count <= limit && text.rangeOfCharacter(from: .controlCharacters) == nil &&
                !text.contains("<") && !text.contains(">") && !text.contains("$" + "{") && !text.contains("://")
        }
        for (node, key) in zip(nodes.dropFirst(), keys) {
            guard let kind = node.objectValue?["component"]?.stringValue, Self.kinds.contains(kind),
                  node == ["id":.string(key), "component":.string(kind), "data":["@path": .string("/" + key)]],
                  let value = data[key], let fields = value.objectValue, let bytes = try? JSONEncoder().encode(value),
                  let source = try? JSONDecoder().decode(Dataset.self, from: bytes),
                  fields.count == (source.partition == nil ? 5 : 6),
                  ["category", "time", "ordered"].contains(source.axis),
                  safe(source.title, 64), safe(source.key, 20), (1...3).contains(source.columns.count),
                  (2...48).contains(source.rows.count),
                  source.columns.allSatisfy({ safe($0.name, 32) && ($0.unit.isEmpty || safe($0.unit, 16)) }),
                  source.rows.allSatisfy({ safe($0.label, 38) && $0.values.count == source.columns.count &&
                    $0.values.compactMap({ $0 }).allSatisfy({ $0.isFinite && abs($0) <= 1e18 }) }),
                  Set(source.rows.map(\.label)).count == source.rows.count else { return nil }
            if primary == nil { primary = source.title } else { height += 28 }
            if primary != source.title { height += 28 }
            let count = CGFloat(source.rows.count)
            switch kind {
            case "Table":
                guard count <= 8 else { return nil }
                height += 30 + 34 * count
            case "MetricPair":
                guard count == 2 else { return nil }
                height += 66
            case "DonutChart":
                guard count <= 6, source.partition == true else { return nil }
                height += 145
            case "Progress": height += count * 40
            case "BarChart" where source.axis == "category": height += count * 45 + 18
            default: height += 210
            }
            var summaryRows: [PlotSummary.Row] = []
            descriptions.append(source.title)
            for row in source.rows {
                let readings = zip(source.columns, row.values).map { col, number in
                    col.name + " " + (number.map { $0.formatted(.number.precision(.significantDigits(1...7))) + col.unit } ?? "缺失")
                }.joined(separator: "，")
                let summaryRow = PlotSummary.Row(label: row.label, readings: readings)
                summaryRows.append(summaryRow)
                descriptions.append(summaryRow.text)
            }
            plotSummaries.append(PlotSummary(title: source.title, rows: summaryRows))
        }
        self.id = id
        title = primary ?? ""
        self.message = message
        json = String(decoding: encoded, as: UTF8.self)
        estimatedHeight = height
        plotCount = data.count
        plots = plotSummaries
        accessibilityText = descriptions.joined(separator: "。")
    }

    func extends(_ earlier: Self) -> Bool {
        guard id == earlier.id, plotCount > earlier.plotCount,
              let next = message.objectValue?["createSurface"]?.objectValue,
              let previous = earlier.message.objectValue?["createSurface"]?.objectValue else { return false }
        return next["components"]?.arrayValue?[1] == previous["components"]?.arrayValue?[1] &&
            next["dataModel"]?.objectValue?["plot0"] == previous["dataModel"]?.objectValue?["plot0"]
    }
}

extension Array where Element == UserAgentCardDTO {
    /// An SSE preview and its final replacement share the same row.
    mutating func acceptStreamingCard(_ card: UserAgentCardDTO) {
        guard let index = firstIndex(where: { $0.id == card.id }) else {
            if case .composition(_, _, nil) = card { return }
            append(card)
            return
        }
        guard case let .composition(_, privateData, current?) = self[index],
              case let .composition(_, alsoPrivate, next?) = card, privateData == alsoPrivate,
              next.extends(current) else { return }
        self[index] = card
    }
}
