import Foundation

struct CompanyBusinessMap: Sendable {
    struct Source: Decodable, Sendable {
        let id: String
        let title: String
        let url: URL
    }

    struct Node: Identifiable, Sendable {
        let id: String
        let name: String
        var revenue: Double? = nil
        var children: [Node] = []
        var sources: [Source] = []

        var hasDetails: Bool {
            !children.isEmpty || !sources.isEmpty
        }
    }

    let periodEnd: String
    let fiscalYear: Int?
    let fiscalQuarter: Int?
    let currency: String?
    let totalRevenue: Double?
    let nodes: [Node]
    let sources: [Source]
}

struct BusinessMapPublication: Decodable, Sendable {
    private struct Amount: Decodable, Sendable {
        let value: String?
        let sourceIds: [String]
    }

    private struct Disclosure: Decodable, Sendable {
        let id: String
        let name: String
        let parentId: String?
        let revenue: Amount?
        let children: [Disclosure]?
    }

    private struct Breakdown: Decodable, Sendable {
        let kind: String
        let complete: Bool
        let nodes: [Disclosure]
    }

    private struct Quarter: Decodable, Sendable {
        let periodEnd: String
        let fiscalYear: Int?
        let fiscalQuarter: Int?
        let currency: String
        let scale: Double
        let figures: [String: Amount]
        let segments: [Disclosure]
        let revenueBreakdowns: [Breakdown]?
        let sources: [CompanyBusinessMap.Source]

        func value(_ amount: Amount?) -> Double? {
            amount?.value.flatMap(Double.init).map { $0 * scale }
        }
    }

    private struct Flow: Decodable, Sendable {
        let quarters: [Quarter]
    }

    private let status: String
    private let layers: [String: Bool]?
    private let flow: Flow?
    private let reports: Flow?

    var businessMap: CompanyBusinessMap? {
        guard status == "ready", layers?["map"] != false else { return nil }

        let quarters = (flow?.quarters ?? []) + (reports?.quarters ?? [])
        for quarter in quarters.sorted(by: { $0.periodEnd > $1.periodEnd }) {
            if let result = makeMap(quarter) { return result }
        }
        return nil
    }

    private func makeMap(_ quarter: Quarter) -> CompanyBusinessMap? {
        let breakdown = quarter.revenueBreakdowns?.first {
            $0.complete && ["business", "product_service", "end_market", "segment"].contains($0.kind)
                && $0.nodes.contains { $0.parentId == nil }
        }
        let legacy = quarter.segments
        let segments = legacy.isEmpty ? breakdown?.nodes.filter { $0.parentId == nil } ?? [] : legacy
        let childrenByParent = Dictionary(grouping: breakdown?.nodes ?? [], by: \.parentId)
        let financialSources = quarter.sources

        func sources(_ ids: [String], from index: [CompanyBusinessMap.Source]) -> [CompanyBusinessMap.Source] {
            let ids = Set(ids)
            return index.filter { ids.contains($0.id) && $0.url.scheme == "https" }
        }

        func makeDisclosedNode(_ item: Disclosure) -> CompanyBusinessMap.Node {
            let children = legacy.isEmpty ? childrenByParent[item.id] : item.children
            return CompanyBusinessMap.Node(
                id: item.id,
                name: item.name,
                revenue: quarter.value(item.revenue),
                children: (children ?? []).map(makeDisclosedNode),
                sources: sources(item.revenue?.sourceIds ?? [], from: financialSources)
            )
        }

        let nodes = segments.map(makeDisclosedNode)
        guard !nodes.isEmpty else { return nil }
        let revenue = quarter.figures["revenue"]
        return CompanyBusinessMap(
            periodEnd: quarter.periodEnd,
            fiscalYear: quarter.fiscalYear,
            fiscalQuarter: quarter.fiscalQuarter,
            currency: quarter.currency,
            totalRevenue: quarter.value(revenue),
            nodes: nodes,
            sources: sources(revenue?.sourceIds ?? [], from: financialSources)
        )
    }
}
