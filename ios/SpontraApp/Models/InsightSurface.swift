import A2UICore
import A2UIJSON
import BasicCatalog
import Foundation
import JSONSchema
import OrderedJSON

/// The agent chooses a small ordered set of native charts. Only data bindings
/// can cross this boundary. Invalid charts leave the text answer intact.
struct InsightSurface {
    struct Weight: Decodable { let label: String; let weight: Double }
    struct Holdings: Decodable { let rows: [Weight] }
    struct Shock: Decodable { let label: String; let pct, amount: Double }
    struct Stress: Decodable { let currency: String; let rows: [Shock] }
    struct Limit: Decodable {
        enum Direction: String, Decodable { case floor, ceiling }
        let label: String
        let value, limit: Double
        let direction: Direction
        var room: Double { direction == .floor ? value - limit : limit - value }
    }
    struct PriceBand: Decodable { let currency: String; let price, bear, base, bull: Double }
    struct Observation: Decodable { let date: String; let value: Double }
    struct Series: Decodable { let unit: String; let points: [Observation] }
    struct Yield: Decodable { let tenor: String; let value: Double }
    struct Curve: Decodable { let points: [Yield] }
    struct Metrics: Decodable {
        let title: String?
        let leftLabel, leftValue, rightLabel, rightValue: String
    }

    enum Widget {
        case allocation([Weight]), exposure([Weight]), stress(Stress), limit(Limit)
        case trend(Series), curve([Yield]), valuation(PriceBand), metrics(Metrics)
    }

    let title: String
    let widgets: [Widget]

    var needsPortfolio: Bool {
        switch widgets.first {
        case .allocation, .exposure, .stress, .limit: true
        default: false
        }
    }

    private static let catalogID = "https://businessview.info/a2ui/charts/v1.json"
    private enum Kind: String, CaseIterable {
        case ring = "AllocationRing", exposure = "ExposureBars", stress = "StressBars"
        case gauge = "LimitGauge", line = "TrendLine", curve = "YieldCurve"
        case band = "ValuationBand", pair = "MetricPair"

        func api() throws -> AnyComponentAPI {
            let schema = try Schema(instance: """
                {
                  "type":"object",
                  "properties":{
                    "id":{"type":"string"},
                    "component":{"const":"\(rawValue)"},
                    "data":{"$ref":"https://a2ui.org/specification/v1_0/common_types.json#/$defs/DataBinding"}
                  },
                  "required":["component","data"],
                  "additionalProperties":false
                }
                """, remoteSchemas: A2UICommonSchema.allSchemas)
            return AnyComponentAPI(name: rawValue, schema: schema, allowedParents: ["Column"])
        }
    }

    @MainActor private static let catalog: AnyCatalog? = {
        do {
            let custom = try Kind.allCases.map { DerivedCatalogEntry.add(try $0.api()) }
            return try BasicCatalog.makeCatalog(version: .v10).derive(
                id: catalogID, components: ["Column", "Text"] + custom, functions: []
            )
        } catch { return nil }
    }()

    @MainActor init?(id: String, message: JSONValue) {
        guard let catalog = Self.catalog, !id.isEmpty, id.count <= 96,
              let envelope = message.objectValue, envelope.count == 2, envelope["version"] == "1.0",
              let spec = envelope["createSurface"]?.objectValue, spec.count == 5,
              spec["surfaceId"] == .string(id), spec["catalogId"] == .string(Self.catalogID),
              spec["sendDataModel"] == false, let nodes = spec["components"]?.arrayValue,
              (3...8).contains(nodes.count), let model = spec["dataModel"]?.objectValue,
              model.count == nodes.count - 1,
              let encoded = try? JSONEncoder().encode(message), encoded.count <= 8192 else { return nil }

        // Older cached surfaces included two extra text nodes. Validate their
        // bindings like any other node, but never render them or require them.
        let header = model["asOf"] == nil ? ["title"] : ["title", "asOf"]
        let footer = model["note"] == nil ? [] : ["note"]
        let plotCount = model.count - header.count - footer.count
        guard (1...4).contains(plotCount) else { return nil }
        let keys = header + (0..<plotCount).map { "plot\($0)" } + footer
        guard nodes[0] == ["id":"root", "component":"Column", "children": .array(keys.map(JSONValue.string))] else { return nil }
        var kinds = [Kind]()
        for (key, node) in zip(keys, nodes.dropFirst()) {
            let binding: JSONValue = ["@path": .string("/" + key)]
            if key.hasPrefix("plot") {
                guard let name = node.objectValue?["component"]?.stringValue, let kind = Kind(rawValue: name),
                      node == ["id":.string(key), "component":.string(name), "data":binding],
                      model[key]?.objectValue != nil else { return nil }
                kinds.append(kind)
            } else {
                guard node == ["id":.string(key), "component":"Text", "text":binding],
                      let text = model[key]?.stringValue,
                      key != "title" || (!text.isEmpty && text.count <= 100) else { return nil }
            }
        }
        switch kinds.first {
        case .gauge: guard kinds.allSatisfy({ $0 == .gauge }) else { return nil }
        case .line, .curve, .band: guard kinds.count == 1 || kinds.dropFirst() == [.pair] else { return nil }
        case .ring, .exposure, .stress: guard kinds.count == 1 else { return nil }
        default: return nil
        }

        let processor = MessageProcessor(catalogs: [catalog], validationConfig: .strict)
        do { try processor.processMessages(message) } catch { return nil }
        guard let children = processor.surfaceGroupModel.surfacesMap[id]?.rootNode?.children(for: "children"),
              children.map(\.id) == keys, let title = children[0].string(for: "text") else { return nil }
        let legacyDate = model["asOf"]?.stringValue
        if let legacyDate, !Self.validDay(legacyDate) { return nil }

        var plots = [Widget]()
        for node in children.dropFirst(header.count).prefix(plotCount) {
            guard let kind = Kind(rawValue: node.type), let value = node.jsonValue(for: "data"),
                  let widget = try? Self.decode(kind, value: value, legacyDate: legacyDate) else { return nil }
            plots.append(widget)
        }
        self.title = title
        self.widgets = plots
    }

    private static func validDay(_ day: String) -> Bool {
        let style = Date.ISO8601FormatStyle().year().month().day()
        guard day.count == 10, let date = try? style.parse(day) else { return false }
        return style.format(date) == day
    }

    private static func decode(_ kind: Kind, value: JSONValue, legacyDate: String?) throws -> Widget? {
        let data = try JSONEncoder().encode(value)
        let decoder = JSONDecoder()
        func label(_ s: String) -> Bool {
            !s.isEmpty && s.count <= 64 && !s.contains(where: \.isNewline)
        }
        func currency(_ c: String) -> Bool { c.count == 3 && c.allSatisfy { $0.isASCII && $0.isUppercase } }
        switch kind {
        case .ring, .exposure:
            let rows = try decoder.decode(Holdings.self, from: data).rows
            guard (2...6).contains(rows.count), rows.allSatisfy({ label($0.label) && $0.weight.isFinite }),
                  Set(rows.map(\.label)).count == rows.count else { return nil }
            if kind == .exposure { return .exposure(rows) }
            guard rows.allSatisfy({ $0.weight >= 0 }), abs(rows.reduce(0) { $0 + $1.weight } - 100) <= 0.02 else { return nil }
            return .allocation(rows)
        case .stress:
            let group = try decoder.decode(Stress.self, from: data)
            guard (2...4).contains(group.rows.count), currency(group.currency),
                  group.rows.allSatisfy({ label($0.label) && $0.pct.isFinite && $0.amount.isFinite }) else { return nil }
            return .stress(group)
        case .gauge:
            let rule = try decoder.decode(Limit.self, from: data)
            guard label(rule.label), rule.limit >= 0, rule.room.isFinite else { return nil }
            return .limit(rule)
        case .line:
            let series = try decoder.decode(Series.self, from: data)
            guard label(series.unit), (3...48).contains(series.points.count), legacyDate == nil || series.points.last?.date == legacyDate,
                  series.points.allSatisfy({ validDay($0.date) && $0.value.isFinite }),
                  zip(series.points, series.points.dropFirst()).allSatisfy({ $0.date < $1.date }) else { return nil }
            return .trend(series)
        case .curve:
            let points = try decoder.decode(Curve.self, from: data).points
            let tenors = ["3m","6m","1y","2y","5y","10y","20y","30y"]
            guard (3...8).contains(points.count), points.allSatisfy({ $0.value.isFinite }),
                  tenors.filter({ points.map(\.tenor).contains($0) }) == points.map(\.tenor) else { return nil }
            return .curve(points)
        case .band:
            let band = try decoder.decode(PriceBand.self, from: data)
            guard currency(band.currency), band.price > 0, band.bear >= 0, band.bear < band.base, band.base < band.bull else { return nil }
            return .valuation(band)
        case .pair:
            let pair = try decoder.decode(Metrics.self, from: data)
            guard pair.title.map(label) != false, [pair.leftLabel,pair.rightLabel,pair.leftValue,pair.rightValue].allSatisfy(label) else { return nil }
            return .metrics(pair)
        }
    }
}
