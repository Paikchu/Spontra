import Foundation

struct CompanyBusinessMap: Sendable {
    struct Source: Decodable, Sendable {
        let id: String
        let title: String
        let url: URL
    }

    struct RevenueModel: Decodable, Sendable {
        let label: String
        let text: String
        let sourceIds: [String]
    }

    struct Node: Identifiable, Sendable {
        let id: String
        let name: String
        var gloss: String? = nil
        var summary: String? = nil
        var revenue: Double? = nil
        var revenueModels: [RevenueModel] = []
        var children: [Node] = []
        var sources: [Source] = []

        var hasDetails: Bool {
            summary != nil || !revenueModels.isEmpty || !children.isEmpty || !sources.isEmpty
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

struct BusinessMapPublication: Decodable {
    private struct Claim: Decodable {
        let text: String
        let sourceIds: [String]
    }

    private struct Tree: Decodable {
        let periodEnd: String
        let branches: [TreeNode]
        let sources: [CompanyBusinessMap.Source]
    }

    private struct TreeNode: Decodable {
        let id: String?
        let flowNodeId: String?
        let name: String
        let gloss: String?
        let summary: Claim?
        let revenue: [CompanyBusinessMap.RevenueModel]?
        let children: [TreeNode]
    }

    private struct Amount: Decodable {
        let value: String?
        let sourceIds: [String]
    }

    private struct Disclosure: Decodable {
        let id: String
        let name: String
        let parentId: String?
        let revenue: Amount?
        let children: [Disclosure]?
    }

    private struct Breakdown: Decodable {
        let kind: String
        let complete: Bool
        let nodes: [Disclosure]
    }

    private struct Quarter: Decodable {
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

    private struct Flow: Decodable {
        let quarters: [Quarter]
    }

    private let status: String
    private let layers: [String: Bool]?
    private let flow: Flow?
    private let reports: Flow?
    private let tree: Tree?

    var businessMap: CompanyBusinessMap? {
        guard status == "ready", layers?["map"] != false else { return nil }

        let tree = layers?["tree"] == false ? nil : tree
        let quarters = (flow?.quarters ?? []) + (reports?.quarters ?? [])
        let quarter = if let tree {
            quarters.first { $0.periodEnd == tree.periodEnd }
        } else {
            quarters.max { $0.periodEnd < $1.periodEnd }
        }
        guard let periodEnd = tree?.periodEnd ?? quarter?.periodEnd else { return nil }

        let breakdown = quarter?.revenueBreakdowns?.first {
            $0.complete && ["business", "product_service", "end_market", "segment"].contains($0.kind)
        }
        let legacy = quarter?.segments ?? []
        let segments = legacy.isEmpty ? breakdown?.nodes.filter { $0.parentId == nil } ?? [] : legacy
        let childrenByParent = Dictionary(grouping: breakdown?.nodes ?? [], by: \.parentId)
        let disclosed = Dictionary(
            (legacy + legacy.flatMap { $0.children ?? [] } + (breakdown?.nodes ?? [])).map { ($0.id, $0) },
            uniquingKeysWith: { first, _ in first }
        )
        let financialSources = quarter?.sources ?? []
        let treeSources = tree?.sources ?? []

        func sources(_ ids: [String], from index: [CompanyBusinessMap.Source]) -> [CompanyBusinessMap.Source] {
            let ids = Set(ids)
            return index.filter { ids.contains($0.id) && $0.url.scheme == "https" }
        }

        func makeDisclosedNode(_ item: Disclosure) -> CompanyBusinessMap.Node {
            let children = legacy.isEmpty ? childrenByParent[item.id] : item.children
            return CompanyBusinessMap.Node(
                id: item.id,
                name: item.name,
                revenue: quarter?.value(item.revenue),
                children: (children ?? []).map(makeDisclosedNode),
                sources: sources(item.revenue?.sourceIds ?? [], from: financialSources)
            )
        }

        func makeTreeNode(_ node: TreeNode) -> CompanyBusinessMap.Node {
            let item = node.flowNodeId.flatMap { disclosed[$0] }
            let models = node.revenue ?? []
            let claimIds = (node.summary?.sourceIds ?? []) + models.flatMap(\.sourceIds)
            var seen = Set<URL>()
            let links = sources(claimIds, from: treeSources) + sources(item?.revenue?.sourceIds ?? [], from: financialSources)
            return CompanyBusinessMap.Node(
                id: node.id ?? node.flowNodeId ?? node.name,
                name: node.name,
                gloss: node.gloss,
                summary: node.summary?.text,
                revenue: quarter?.value(item?.revenue),
                revenueModels: models,
                children: node.children.map(makeTreeNode),
                sources: links.filter { seen.insert($0.url).inserted }
            )
        }

        let branches = tree?.branches ?? []
        let researched = Set(branches.compactMap(\.flowNodeId))
        let nodes = branches.map(makeTreeNode) + segments.filter { !researched.contains($0.id) }.map(makeDisclosedNode)
        guard !nodes.isEmpty else { return nil }
        let revenue = quarter?.figures["revenue"]
        return CompanyBusinessMap(
            periodEnd: periodEnd,
            fiscalYear: quarter?.fiscalYear,
            fiscalQuarter: quarter?.fiscalQuarter,
            currency: quarter?.currency,
            totalRevenue: quarter?.value(revenue),
            nodes: nodes,
            sources: sources(revenue?.sourceIds ?? [], from: financialSources)
        )
    }
}
