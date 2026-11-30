import Foundation
import CoreGraphics

// MARK: - 1. 利润表 Flow API DTO (/api/business/v1/companies/:ticker)

struct CompanyFlowAPIResponse: Decodable {
    let status: String?
    let flow: PublicBusinessFlowDTO?
    let reports: PublicBusinessFlowDTO?
    let history: RevenueHistoryDTO?

    var allFlowQuarters: [BusinessFlowQuarterDTO] {
        var byPeriod: [String: BusinessFlowQuarterDTO] = [:]
        for quarter in reports?.quarters ?? [] {
            byPeriod[quarter.periodEnd] = quarter
        }
        for quarter in flow?.quarters ?? [] {
            byPeriod[quarter.periodEnd] = quarter
        }
        return byPeriod.values.sorted { $0.periodEnd > $1.periodEnd }
    }
}

struct StatementPeriodTarget: Hashable, Sendable {
    let periodEnd: String?
    let fiscalYear: Int?
    let fiscalQuarter: Int?

    var normalizedPeriodEnd: String? {
        guard let raw = periodEnd?.trimmingCharacters(in: .whitespacesAndNewlines),
              raw.count >= 10 else { return nil }
        return String(raw.prefix(10))
    }

    var hasCriteria: Bool {
        normalizedPeriodEnd != nil || (fiscalYear != nil && fiscalQuarter != nil)
    }

    /// Matches a quarter in priority order:
    /// 1) Exact ISO YYYY-MM-DD periodEnd
    /// 2) Exact (fiscalYear, fiscalQuarter)
    /// 3) Nearest periodEnd within ±14 calendar days
    func match<T>(
        in candidates: [T],
        periodEnd: (T) -> String,
        fiscalYear: (T) -> Int? = { _ in nil },
        fiscalQuarter: (T) -> Int? = { _ in nil }
    ) -> T? {
        let targetDate = normalizedPeriodEnd
        if let targetDate,
           let exact = candidates.first(where: { String(periodEnd($0).prefix(10)) == targetDate }) {
            return exact
        }
        if let fy = self.fiscalYear, let fq = self.fiscalQuarter,
           let fiscalMatch = candidates.first(where: { fiscalYear($0) == fy && fiscalQuarter($0) == fq }) {
            return fiscalMatch
        }
        if let targetDay = targetDate.flatMap(Self.dayNumber) {
            let nearest = candidates.compactMap { item -> (T, Int)? in
                guard let day = Self.dayNumber(String(periodEnd(item).prefix(10))) else { return nil }
                let diff = abs(day - targetDay)
                return diff <= 14 ? (item, diff) : nil
            }.min { $0.1 < $1.1 }
            return nearest?.0
        }
        return nil
    }

    private static func dayNumber(_ isoDate: String) -> Int? {
        let parts = isoDate.split(separator: "-")
        guard parts.count == 3,
              let year = Int(parts[0]),
              let month = Int(parts[1]),
              let day = Int(parts[2]) else { return nil }
        var comps = DateComponents()
        comps.calendar = Calendar(identifier: .gregorian)
        comps.timeZone = TimeZone(secondsFromGMT: 0)
        comps.year = year
        comps.month = month
        comps.day = day
        guard let date = comps.date else { return nil }
        return Int(floor(date.timeIntervalSince1970 / 86_400))
    }
}

struct RevenueHistoryDTO: Decodable {
    let ticker: String?
    let quarters: [RevenueHistoryQuarterDTO]

    func growthRates(for comparison: StatementComparison) -> [String: Double] {
        var quartersByFiscalIndex: [Int: RevenueHistoryQuarterDTO] = [:]
        for quarter in quarters.sorted(by: { $0.periodEnd < $1.periodEnd }) {
            if let index = quarter.fiscalPeriod?.index {
                quartersByFiscalIndex[index] = quarter
            }
        }
        return quarters.reduce(into: [:]) { rates, quarter in
            guard let index = quarter.fiscalPeriod?.index,
                  let prior = quartersByFiscalIndex[index - comparison.rawValue],
                  prior.currency == quarter.currency,
                  let revenue = Double(quarter.revenue),
                  let priorRevenue = Double(prior.revenue) else { return }
            let current = revenue * quarter.scale
            let previous = priorRevenue * prior.scale
            guard previous > 0, previous.isFinite, current.isFinite else { return }
            rates[quarter.periodEnd] = (current / previous - 1) * 100
        }
    }
}

struct StatementFiscalPeriod {
    let year: Int
    let quarter: Int

    init?(year: Int?, quarter: Int?) {
        guard let year, let quarter, (1...4).contains(quarter) else { return nil }
        self.year = year
        self.quarter = quarter
    }

    var index: Int { year * 4 + quarter - 1 }
    var shortLabel: String { "\(String(String(year).suffix(2)))Q\(quarter)" }
}

struct RevenueHistoryNodeDTO: Decodable {
    let id: String
    let name: String
    let value: String

    var numericValue: Double { Double(value) ?? 0 }
}

struct RevenueHistoryQuarterDTO: Decodable {
    let periodStart: String?
    let periodEnd: String
    let fiscalYear: Int?
    let fiscalQuarter: Int?
    let currency: String
    let scale: Double
    let revenue: String
    let segments: [RevenueHistoryNodeDTO]?

    var numericRevenue: Double { Double(revenue) ?? 0 }
    var fiscalPeriod: StatementFiscalPeriod? {
        StatementFiscalPeriod(year: fiscalYear, quarter: fiscalQuarter)
    }
}

struct PublicBusinessFlowDTO: Decodable {
    let ticker: String?
    let quarters: [BusinessFlowQuarterDTO]
}

struct FlowAmountDTO: Decodable {
    let value: String?
    let basis: String?
    let definition: String?
    let formula: String?

    var numericValue: Double? {
        guard let value, let num = Double(value), num.isFinite else { return nil }
        return num
    }
}

struct BusinessSegmentDTO: Decodable {
    let id: String
    let name: String
    let revenue: FlowAmountDTO?
    let description: String?
}

struct RevenueBreakdownNodeDTO: Decodable {
    let id: String
    let name: String
    let parentId: String?
    let revenue: FlowAmountDTO?
    let childrenComplete: Bool?
}

struct RevenueBreakdownDTO: Decodable {
    let id: String
    let label: String
    let kind: String
    let complete: Bool
    let nodes: [RevenueBreakdownNodeDTO]
}

struct StatementComponentDTO: Decodable {
    let id: String
    let name: String
    let group: String?
    let amount: FlowAmountDTO
}

struct BusinessFlowQuarterDTO: Decodable {
    let id: String
    let incomeModel: String?
    let label: String?
    let periodStart: String?
    let periodEnd: String
    let fiscalYear: Int?
    let fiscalQuarter: Int?
    let currency: String
    let scale: Double
    let figures: [String: FlowAmountDTO]
    let segments: [BusinessSegmentDTO]?
    let segmentsComplete: Bool?
    let revenueAdjustments: [StatementComponentDTO]?
    let revenueBreakdowns: [RevenueBreakdownDTO]?
    let expenseComponents: [StatementComponentDTO]?
    let otherComponents: [StatementComponentDTO]?
    let afterTaxComponents: [StatementComponentDTO]?

    var fiscalPeriod: StatementFiscalPeriod? {
        StatementFiscalPeriod(year: fiscalYear, quarter: fiscalQuarter)
    }

    func figure(_ key: String) -> Double? {
        figures[key]?.numericValue
    }
}

struct StatementRevenueSegment {
    let id: String
    let name: String
    let value: Double
    var colorSlot = 0
    var details: [(String, Double)] = []
}

enum StatementRevenueSegments {
    static func byPeriod(
        flow: [BusinessFlowQuarterDTO],
        history: [RevenueHistoryQuarterDTO]
    ) -> [String: [StatementRevenueSegment]] {
        let historyByPeriod = Dictionary(uniqueKeysWithValues: history.map { ($0.periodEnd, $0) })
        var splits = historyByPeriod.mapValues { quarter in
            let segments = (quarter.segments ?? []).map {
                StatementRevenueSegment(id: $0.id, name: $0.name, value: $0.numericValue * quarter.scale)
            }
            return grouped(segments)
        }

        for quarter in flow {
            let disclosed = flowSegments(quarter)
            if !disclosed.isEmpty {
                splits[quarter.periodEnd] = disclosed
            } else if historyByPeriod[quarter.periodEnd]?.currency != quarter.currency {
                splits.removeValue(forKey: quarter.periodEnd)
            }
        }

        var slots: [String: Int] = [:]
        return splits.sorted { $0.key > $1.key }.reduce(into: [:]) { result, entry in
            result[entry.key] = entry.value.map { segment in
                guard segment.details.isEmpty else { return segment }
                let name = segment.name.split(whereSeparator: \.isWhitespace).joined(separator: " ").lowercased()
                let nextSlot = slots.count + 1
                let slot = slots[name, default: nextSlot]
                slots[name] = slot
                var colored = segment
                colored.colorSlot = slot
                return colored
            }
        }
    }

    private static func flowSegments(_ quarter: BusinessFlowQuarterDTO) -> [StatementRevenueSegment] {
        if let breakdown = quarter.revenueBreakdowns?.first(where: \.complete) {
            let roots = breakdown.nodes.filter { $0.parentId == nil }.compactMap { node in
                node.revenue?.numericValue.map {
                    StatementRevenueSegment(id: node.id, name: node.name, value: $0 * quarter.scale)
                }
            }
            let segments = grouped(roots)
            if !segments.isEmpty { return segments }
        }
        guard quarter.segmentsComplete == true else { return [] }
        let segments = (quarter.segments ?? []).compactMap { segment in
            segment.revenue?.numericValue.map {
                StatementRevenueSegment(id: segment.id, name: segment.name, value: $0 * quarter.scale)
            }
        }
        return grouped(segments)
    }

    private static func grouped(_ segments: [StatementRevenueSegment]) -> [StatementRevenueSegment] {
        let sorted = segments.filter { $0.value > 0 }.sorted {
            if $0.value == $1.value { return $0.id < $1.id }
            return $0.value > $1.value
        }
        guard sorted.count >= 2 else { return [] }
        let rest = sorted.dropFirst(4)
        let leading = Array(sorted.prefix(4))
        guard !rest.isEmpty else { return leading }
        return leading + [
            StatementRevenueSegment(
                id: "grouped-other",
                name: "其他业务",
                value: rest.reduce(0) { $0 + $1.value },
                details: rest.map { ($0.name, $0.value) }
            )
        ]
    }

}

// MARK: - 2. 资金结构 Capital API DTO (/api/business/v1/companies/:ticker/capital)

struct CapitalAPIResponse: Decodable {
    let status: String?
    let capital: PublicCapitalStructureDTO?
}

struct PublicCapitalStructureDTO: Decodable {
    let ticker: String?
    let quarters: [CapitalQuarterDTO]
}

struct CapitalLineDTO: Decodable {
    let id: String
    let label: String
    let concept: String?
    let group: String
    let value: String

    var numericValue: Double {
        Double(value) ?? 0
    }
}

struct BalanceSheetTotalsDTO: Decodable {
    let assets: String
    let liabilities: String
    let equity: String
}

struct BalanceSheetDTO: Decodable {
    let asOf: String
    let currency: String
    let assets: [CapitalLineDTO]
    let liabilities: [CapitalLineDTO]
    let equity: [CapitalLineDTO]
    let totals: BalanceSheetTotalsDTO
}

struct CashFlowSectionDTO: Decodable {
    let total: String
    let lines: [CapitalLineDTO]?

    var numericTotal: Double {
        Double(total) ?? 0
    }
}

struct CashFlowStatementDTO: Decodable {
    let periodStart: String
    let periodEnd: String
    let currency: String
    let operating: CashFlowSectionDTO
    let investing: CashFlowSectionDTO
    let financing: CashFlowSectionDTO
    let fxEffect: String?
    let netChange: String

    var numericNetChange: Double { Double(netChange) ?? 0 }
    var numericFxEffect: Double { fxEffect.flatMap(Double.init) ?? 0 }
}

struct CapitalQuarterDTO: Decodable {
    let periodEnd: String
    let fiscalYear: Int?
    let fiscalQuarter: Int?
    let balanceSheet: BalanceSheetDTO?
    let cashFlow: CashFlowStatementDTO?
    let yearToDate: CashFlowStatementDTO?

    var fiscalPeriod: StatementFiscalPeriod? {
        StatementFiscalPeriod(year: fiscalYear, quarter: fiscalQuarter)
    }
}

// MARK: - 3. 中文金额格式化（对齐 Web 端 compactFlowValue / compactMoney）

enum StatementFormatter {
    static func compactPeriodEnd(_ iso: String) -> String {
        String(iso.dropFirst(2).prefix(8))
    }

    static func currencyWord(_ currency: String) -> String {
        switch currency.uppercased() {
        case "USD": "美元"
        case "EUR": "欧元"
        case "GBP": "英镑"
        case "JPY": "日元"
        case "CNY": "人民币"
        case "HKD": "港元"
        case "TWD": "新台币"
        default: currency
        }
    }

    static func compactMoney(_ baseAmount: Double, currency: String = "USD", showsCurrency: Bool = true) -> String {
        guard baseAmount.isFinite else { return "—" }
        let sign = baseAmount < 0 ? "−" : ""
        let absVal = abs(baseAmount)
        let unit = showsCurrency ? currencyWord(currency) : ""
        if absVal >= 1e12 {
            return "\(sign)\(formatDecimal(absVal / 1e12))万亿\(unit)"
        }
        if absVal >= 1e8 {
            return "\(sign)\(formatDecimal(absVal / 1e8))亿\(unit)"
        }
        if absVal >= 1e4 {
            return "\(sign)\(formatDecimal(absVal / 1e4))万\(unit)"
        }
        return "\(sign)\(Int(absVal.rounded()))\(unit)"
    }

    static func compactFlowValue(_ scaledValue: Double, currency: String, scale: Double) -> String {
        compactMoney(scaledValue * scale, currency: currency)
    }

    private static func formatDecimal(_ value: Double) -> String {
        if value >= 100 {
            return String(format: "%.0f", value)
        } else if value >= 10 {
            return String(format: "%.1f", value)
        } else {
            return String(format: "%.2f", value)
        }
    }

    static func formatDate(_ iso: String) -> String {
        iso.replacingOccurrences(of: "-", with: ".")
    }

    static func translateLineLabel(_ raw: String) -> String {
        let map: [String: String] = [
            "depreciation and amortization": "折旧与摊销",
            "research and development": "研发费用",
            "selling, general and administrative": "销售及管理费用",
            "sales, general and administrative": "销售及管理费用",
            "general and administrative": "管理费用",
            "sales and marketing": "销售及市场费用",
            "income / (loss) from equity method investments": "权益法投资损益",
            "interest income": "利息收入",
            "interest expense": "利息费用",
            "interest expense, net": "净利息费用",
            "other income, net": "其他收入净额",
            "other expense, net": "其他支出净额",
            "income tax expense": "所得税费用",
            "income tax benefit": "所得税收益",
            "technology and infrastructure": "技术与基础设施",
            "cost of revenue": "营业成本",
        ]
        return map[raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()] ?? raw
    }

    static func estimateTextWidth(_ text: String, size: CGFloat, bold: Bool = false) -> CGFloat {
        var em: CGFloat = 0
        for scalar in text.unicodeScalars {
            let v = scalar.value
            if (0x2E80...0x9FFF).contains(v) || (0xF900...0xFAFF).contains(v) || (0xFF00...0xFFEF).contains(v) {
                em += 1.0
            } else if scalar == " " {
                em += 0.28
            } else if "ilj.,:;'|!()[]".unicodeScalars.contains(scalar) {
                em += 0.28
            } else if "ftrI".unicodeScalars.contains(scalar) {
                em += 0.36
            } else if "mwMW".unicodeScalars.contains(scalar) {
                em += 0.86
            } else if (0x41...0x5A).contains(v) {
                em += 0.66
            } else if (0x61...0x7A).contains(v) {
                em += 0.54
            } else {
                em += 0.60
            }
        }
        return em * size * (bold ? 1.06 : 1.0)
    }

    static func wrapText(_ text: String, maxWidth: CGFloat, size: CGFloat, bold: Bool) -> [String] {
        guard !text.isEmpty else { return [] }
        // 英文优先按词切分，CJK 按单字切分，避免把英文单词从中间折断
        var tokens: [String] = []
        var latinWord = ""
        for ch in text {
            let isCJK = ch.unicodeScalars.first.map { (0x2E80...0x9FFF).contains($0.value) } ?? false
            if isCJK {
                if !latinWord.isEmpty { tokens.append(latinWord); latinWord = "" }
                tokens.append(String(ch))
            } else if ch == " " {
                if !latinWord.isEmpty { tokens.append(latinWord); latinWord = "" }
                tokens.append(" ")
            } else {
                latinWord.append(ch)
            }
        }
        if !latinWord.isEmpty { tokens.append(latinWord) }

        var lines: [String] = []
        var current = ""
        for token in tokens {
            if token == " " && current.isEmpty { continue }
            let candidate = current + token
            if !current.isEmpty && estimateTextWidth(candidate, size: size, bold: bold) > maxWidth {
                lines.append(current.trimmingCharacters(in: .whitespaces))
                current = token == " " ? "" : token
            } else {
                current = candidate
            }
        }
        if !current.trimmingCharacters(in: .whitespaces).isEmpty {
            lines.append(current.trimmingCharacters(in: .whitespaces))
        }
        return lines
    }
}

// MARK: - 4. 利润表桑基图模型与布局引擎（1:1 移植 business-flow-sankey + business-flow-layout + inlineLayout）

enum FlowTone: String {
    case source, profit, expense, loss
}

enum FlowLabelSide {
    case top, bottom, left, right
}

struct SankeyNodeModel: Identifiable {
    let id: String
    let label: String
    let metric: String?
    let segmentSlot: Int?
    var depth: Int
    let expense: Bool
    let loss: Bool
    let credit: Bool
    let value: Double
    let details: [(String, Double)]
}

struct SankeyLinkModel: Identifiable {
    var id: String { "\(source)>\(target)" }
    let source: String
    let target: String
    let value: Double
}

struct FinancialGraphModel {
    let nodes: [SankeyNodeModel]
    let links: [SankeyLinkModel]
    let isDeficit: Bool
}

struct StackedLabelLine {
    enum Kind { case name, value, share }
    let content: String
    let kind: Kind
    let size: CGFloat
    let advance: CGFloat
}

struct PlacedFlowNode: Identifiable {
    let id: String
    let node: SankeyNodeModel
    let column: Int
    let tone: FlowTone
    let side: FlowLabelSide
    var x: CGFloat
    var y: CGFloat
    var h: CGFloat
    var stackedLines: [StackedLabelLine]

    var labelHeight: CGFloat { stackedLines.reduce(0) { $0 + $1.advance } }
}

struct PlacedFlowLink: Identifiable {
    var id: String { "\(source)>\(target)" }
    let source: String
    let target: String
    let value: Double
    let tone: FlowTone
    let segmentSlot: Int?
    let x0: CGFloat
    let x1: CGFloat
    let sy: CGFloat
    let ty: CGFloat
    let h: CGFloat
}

struct FlowInfographicLayout {
    let width: CGFloat
    let height: CGFloat
    let nodeWidth: CGFloat
    let labelGap: CGFloat
    let nodes: [PlacedFlowNode]
    let links: [PlacedFlowLink]
    let revenueValue: Double
    let currency: String
    let scale: Double
}

enum StatementGraphBuilder {
    static let metricLabels: [String: String] = [
        "revenue": "营收",
        "cost": "营业成本",
        "gross": "毛利",
        "research": "研发费用",
        "sales": "销售及市场费用",
        "administration": "管理费用",
        "operatingExpenses": "营业费用",
        "operating": "营业利润",
        "other": "营业外收支净额",
        "pretax": "税前利润",
        "tax": "所得税",
        "net": "净利润",
    ]

    static func buildFlowGraph(from quarter: BusinessFlowQuarterDTO, segments: [StatementRevenueSegment]) -> FinancialGraphModel {
        let net = quarter.figure("net") ?? 0
        if net < 0, let deficit = buildDeficitGraph(from: quarter, segments: segments) {
            return deficit
        }
        return buildPositiveGraph(from: quarter, segments: segments)
    }

    private static func appendSegments(
        _ segments: [StatementRevenueSegment],
        scale: Double,
        nodes: inout [SankeyNodeModel],
        links: inout [SankeyLinkModel]
    ) {
        for segment in segments {
            let nodeId = "segment:\(segment.id)"
            let value = segment.value / scale
            nodes.append(SankeyNodeModel(
                id: nodeId, label: segment.name, metric: nil, segmentSlot: segment.colorSlot,
                depth: -1, expense: false, loss: false, credit: false,
                value: value, details: segment.details.map { ($0.0, $0.1 / scale) }
            ))
            links.append(SankeyLinkModel(source: nodeId, target: "revenue", value: value))
        }
    }

    private static func buildPositiveGraph(from q: BusinessFlowQuarterDTO, segments: [StatementRevenueSegment]) -> FinancialGraphModel {
        guard let revenue = q.figure("revenue"), revenue > 0 else {
            return FinancialGraphModel(nodes: [], links: [], isDeficit: false)
        }
        let tol = max(1e-3, revenue * 0.005)
        var nodes: [SankeyNodeModel] = []
        var links: [SankeyLinkModel] = []

        func addNode(_ id: String, label: String, metric: String? = nil, depth: Int, expense: Bool = false, value: Double, details: [(String, Double)] = []) {
            if !nodes.contains(where: { $0.id == id }) {
                nodes.append(SankeyNodeModel(id: id, label: label, metric: metric, segmentSlot: nil, depth: depth, expense: expense, loss: false, credit: false, value: value, details: details))
            }
        }

        addNode("revenue", label: "营收", metric: "revenue", depth: 0, value: revenue)
        appendSegments(segments, scale: q.scale, nodes: &nodes, links: &links)

        // 金融/保险模型
        if q.incomeModel == "financial" || q.incomeModel == "insurance" {
            if let opex = q.figure("operatingExpenses"), let pretax = q.figure("pretax"),
               let tax = q.figure("tax"), let net = q.figure("net"),
               opex >= 0, pretax >= 0, tax >= 0, net >= 0 {
                addNode("pretax", label: "税前利润", metric: "pretax", depth: 1, value: pretax)
                links.append(SankeyLinkModel(source: "revenue", target: "pretax", value: pretax))
                if opex > tol {
                    addNode("operatingExpenses", label: "总费用", metric: "operatingExpenses", depth: 1, expense: true, value: opex)
                    links.append(SankeyLinkModel(source: "revenue", target: "operatingExpenses", value: opex))
                }
                if tax > tol {
                    addNode("tax", label: "所得税", metric: "tax", depth: 2, expense: true, value: tax)
                    links.append(SankeyLinkModel(source: "pretax", target: "tax", value: tax))
                }
                if net > tol {
                    addNode("net", label: "净利润", metric: "net", depth: 2, value: net)
                    links.append(SankeyLinkModel(source: "pretax", target: "net", value: net))
                }
                return FinancialGraphModel(nodes: nodes, links: links, isDeficit: false)
            }
        }

        // 标准多步式利润表（营收 -> 毛利/成本 -> 营业利润/营业费用 -> 税前利润/营业外 -> 净利润/所得税）
        var carrierId = "revenue"
        var carrierVal = revenue
        var depth = 0

        if q.incomeModel != "direct_operating",
           let gross = q.figure("gross"), let cost = q.figure("cost"),
           gross >= 0, cost >= 0, abs((gross + cost) - revenue) <= tol {
            depth += 1
            if gross > tol {
                addNode("gross", label: "毛利", metric: "gross", depth: depth, value: gross)
                links.append(SankeyLinkModel(source: "revenue", target: "gross", value: gross))
            }
            if cost > tol {
                addNode("cost", label: "营业成本", metric: "cost", depth: depth, expense: true, value: cost)
                links.append(SankeyLinkModel(source: "revenue", target: "cost", value: cost))
            }
            carrierId = "gross"
            carrierVal = gross
        }

        if let operating = q.figure("operating"), let opex = q.figure("operatingExpenses"),
           operating >= 0, opex >= 0, abs((operating + opex) - carrierVal) <= tol {
            depth += 1
            if operating > tol {
                addNode("operating", label: "营业利润", metric: "operating", depth: depth, value: operating)
                links.append(SankeyLinkModel(source: carrierId, target: "operating", value: operating))
            }
            // 费用细分：优先展示研发/销售/管理，否则用 expenseComponents 或合并为营业费用
            let subKeys: [(String, String)] = [("research", "研发费用"), ("sales", "销售及市场费用"), ("administration", "管理费用")]
            let subVals = subKeys.compactMap { k, lbl -> (String, String, Double)? in
                guard let v = q.figure(k), v > tol else { return nil }
                return (k, lbl, v)
            }
            let subSum = subVals.reduce(0) { $0 + $1.2 }
            if !subVals.isEmpty && abs(subSum - opex) <= tol {
                for (k, lbl, v) in subVals {
                    addNode(k, label: lbl, metric: k, depth: depth, expense: true, value: v)
                    links.append(SankeyLinkModel(source: carrierId, target: k, value: v))
                }
            } else if let comps = q.expenseComponents, !comps.isEmpty {
                let valid = comps.compactMap { c -> (String, String, Double)? in
                    guard let v = c.amount.numericValue, v > tol else { return nil }
                    return ("expense:\(c.id)", StatementFormatter.translateLineLabel(c.name), v)
                }
                if abs(valid.reduce(0) { $0 + $1.2 } - opex) <= tol && valid.count <= 4 {
                    for (cid, lbl, v) in valid {
                        addNode(cid, label: lbl, depth: depth, expense: true, value: v)
                        links.append(SankeyLinkModel(source: carrierId, target: cid, value: v))
                    }
                } else if opex > tol {
                    addNode("operatingExpenses", label: "营业费用", metric: "operatingExpenses", depth: depth, expense: true, value: opex, details: valid.map { ($0.1, $0.2) })
                    links.append(SankeyLinkModel(source: carrierId, target: "operatingExpenses", value: opex))
                }
            } else if opex > tol {
                addNode("operatingExpenses", label: "营业费用", metric: "operatingExpenses", depth: depth, expense: true, value: opex)
                links.append(SankeyLinkModel(source: carrierId, target: "operatingExpenses", value: opex))
            }
            carrierId = "operating"
            carrierVal = operating
        }

        if let pretax = q.figure("pretax"), let other = q.figure("other"),
           pretax >= 0, abs((carrierVal + other) - pretax) <= tol {
            depth += 1
            if other > tol {
                addNode("other", label: "营业外收入", metric: "other", depth: depth - 1, expense: false, value: other)
                addNode("pretax", label: "税前利润", metric: "pretax", depth: depth, value: pretax)
                links.append(SankeyLinkModel(source: carrierId, target: "pretax", value: carrierVal))
                links.append(SankeyLinkModel(source: "other", target: "pretax", value: other))
            } else if other < -tol {
                addNode("pretax", label: "税前利润", metric: "pretax", depth: depth, value: pretax)
                addNode("other", label: "营业外支出", metric: "other", depth: depth, expense: true, value: -other)
                links.append(SankeyLinkModel(source: carrierId, target: "pretax", value: pretax))
                links.append(SankeyLinkModel(source: carrierId, target: "other", value: -other))
            } else {
                // 营业外为 0 时直接跳过税前中继，减少冗余列，或者保留到下一步
                addNode("pretax", label: "税前利润", metric: "pretax", depth: depth, value: pretax)
                links.append(SankeyLinkModel(source: carrierId, target: "pretax", value: pretax))
            }
            carrierId = "pretax"
            carrierVal = pretax
        }

        if let net = q.figure("net"), let tax = q.figure("tax"), net >= 0 {
            let afterTaxSum = (q.afterTaxComponents ?? []).compactMap { $0.amount.numericValue }.reduce(0, +)
            if abs((carrierVal - tax + afterTaxSum) - net) <= tol * 2 {
                depth += 1
                addNode("net", label: "净利润", metric: "net", depth: depth, value: net)
                if tax > tol {
                    addNode("tax", label: "所得税", metric: "tax", depth: depth, expense: true, value: tax)
                    links.append(SankeyLinkModel(source: carrierId, target: "tax", value: tax))
                } else if tax < -tol {
                    addNode("tax", label: "所得税收益", metric: "tax", depth: depth - 1, expense: false, value: -tax)
                    links.append(SankeyLinkModel(source: "tax", target: "net", value: -tax))
                }
                let directToNet = max(0, min(carrierVal - max(0, tax), net))
                if directToNet > tol {
                    links.append(SankeyLinkModel(source: carrierId, target: "net", value: directToNet))
                }
            }
        }

        let connected = nodes.filter { n in links.contains { $0.source == n.id || $0.target == n.id } }
        return FinancialGraphModel(nodes: connected, links: links, isDeficit: false)
    }

    /// 亏损季度流向图（1:1 对应 Web 端 deficitFinancialGraph：营收 + 净亏损共同支付各项成本与费用）
    private static func buildDeficitGraph(from q: BusinessFlowQuarterDTO, segments: [StatementRevenueSegment]) -> FinancialGraphModel? {
        guard let revenue = q.figure("revenue"), revenue > 0,
              let net = q.figure("net"), net < 0 else { return nil }
        let tol = max(1e-3, revenue * 0.005)
        let direct = q.incomeModel == "direct_operating"

        struct Term {
            let id: String
            let label: String
            let metric: String?
            let use: Double // >0 成本/费用，<0 收益/抵免
        }

        var stages: [(terms: [Term], after: String?)] = []
        if !direct, let cost = q.figure("cost"), abs(cost) > tol {
            stages.append(([Term(id: "cost", label: "营业成本", metric: "cost", use: cost)], "gross"))
        }

        if let opex = q.figure("operatingExpenses") {
            var opexTerms: [Term] = []
            if let comps = q.expenseComponents, comps.count > 1, comps.count <= 4 {
                let vals = comps.compactMap { c -> Term? in
                    guard let v = c.amount.numericValue, abs(v) > tol else { return nil }
                    return Term(id: "expense:\(c.id)", label: StatementFormatter.translateLineLabel(c.name), metric: nil, use: v)
                }
                if abs(vals.reduce(0) { $0 + $1.use } - opex) <= tol {
                    opexTerms = vals
                }
            }
            if opexTerms.isEmpty && abs(opex) > tol {
                opexTerms = [Term(id: "operatingExpenses", label: "营业费用", metric: "operatingExpenses", use: opex)]
            }
            stages.append((opexTerms, "operating"))
        }

        if let other = q.figure("other") {
            var otherTerms: [Term] = []
            if let comps = q.otherComponents, comps.count > 1, comps.count <= 3 {
                let vals = comps.compactMap { c -> Term? in
                    guard let v = c.amount.numericValue, abs(v) > tol else { return nil }
                    return Term(id: "other:\(c.id)", label: StatementFormatter.translateLineLabel(c.name), metric: nil, use: -v)
                }
                if abs(vals.reduce(0) { $0 - $1.use } - other) <= tol {
                    otherTerms = vals
                }
            }
            if otherTerms.isEmpty && abs(other) > tol {
                otherTerms = [Term(id: "other", label: other < 0 ? "营业外支出" : "营业外收入", metric: "other", use: -other)]
            }
            stages.append((otherTerms, "pretax"))
        }

        if let tax = q.figure("tax") {
            var taxTerms: [Term] = []
            if abs(tax) > tol {
                taxTerms.append(Term(id: "tax", label: tax > 0 ? "所得税" : "所得税收益", metric: "tax", use: tax))
            }
            for c in q.afterTaxComponents ?? [] {
                if let v = c.amount.numericValue, abs(v) > tol {
                    taxTerms.append(Term(id: "after-tax:\(c.id)", label: StatementFormatter.translateLineLabel(c.name), metric: nil, use: -v))
                }
            }
            stages.append((taxTerms, nil))
        }

        var nodeMap: [String: SankeyNodeModel] = [:]
        var links: [SankeyLinkModel] = []
        func pushLink(_ s: String, _ t: String, _ v: Double) {
            if v > tol { links.append(SankeyLinkModel(source: s, target: t, value: v)) }
        }

        nodeMap["revenue"] = SankeyNodeModel(id: "revenue", label: "营收", metric: "revenue", segmentSlot: nil, depth: 0, expense: false, loss: false, credit: false, value: revenue, details: [])
        var carrier: (name: String, balance: Double)? = ("revenue", revenue)
        var carriers = ["revenue"]
        var gaps: [(target: String, amount: Double)] = []
        var credits: [(name: String, amount: Double)] = []

        for stage in stages {
            for term in stage.terms where term.use < 0 {
                nodeMap[term.id] = SankeyNodeModel(id: term.id, label: term.label, metric: term.metric, segmentSlot: nil, depth: 0, expense: false, loss: false, credit: true, value: -term.use, details: [])
                var amount = -term.use
                for i in gaps.indices {
                    let x = min(gaps[i].amount, amount)
                    pushLink(term.id, gaps[i].target, x)
                    gaps[i].amount -= x
                    amount -= x
                }
                if amount > tol { credits.append((term.id, amount)) }
            }
            for term in stage.terms where term.use > 0 {
                nodeMap[term.id] = SankeyNodeModel(id: term.id, label: term.label, metric: term.metric, segmentSlot: nil, depth: 0, expense: true, loss: false, credit: false, value: term.use, details: [])
                var rest = term.use
                if var c = carrier {
                    let paid = min(c.balance, rest)
                    if paid > tol {
                        pushLink(c.name, term.id, paid)
                        c.balance -= paid
                        rest -= paid
                        carrier = c
                    }
                }
                for i in credits.indices {
                    let x = min(credits[i].amount, rest)
                    if x > tol {
                        pushLink(credits[i].name, term.id, x)
                        credits[i].amount -= x
                        rest -= x
                    }
                }
                if rest > tol { gaps.append((term.id, rest)) }
            }
            let bal = (carrier?.balance ?? 0) + credits.reduce(0) { $0 + $1.amount }
            if let after = stage.after, bal > tol {
                nodeMap[after] = SankeyNodeModel(id: after, label: metricLabels[after] ?? after, metric: after, segmentSlot: nil, depth: 0, expense: false, loss: false, credit: false, value: bal, details: [])
                if let c = carrier, c.balance > tol { pushLink(c.name, after, c.balance) }
                for cr in credits where cr.amount > tol { pushLink(cr.name, after, cr.amount) }
                carrier = (after, bal)
                carriers.append(after)
                credits = []
            } else if stage.after != nil {
                carrier = nil
            }
        }

        let totalGap = gaps.reduce(0) { $0 + $1.amount }
        guard totalGap > tol else { return nil }
        nodeMap["net"] = SankeyNodeModel(id: "net", label: "净亏损", metric: "net", segmentSlot: nil, depth: 0, expense: false, loss: true, credit: false, value: abs(net), details: [])
        for g in gaps where g.amount > tol {
            pushLink("net", g.target, g.amount)
        }

        // 计算列深度（与 deficitFinancialGraph 一致）
        var placed: [String: Int] = ["revenue": 0]
        var changed = true
        while changed {
            changed = false
            for l in links {
                if let sd = placed[l.source], carriers.contains(l.source), (placed[l.target] ?? -1) < sd + 1 {
                    placed[l.target] = sd + 1
                    changed = true
                }
            }
        }
        let lastCarrier = carriers.compactMap { placed[$0] }.max() ?? 0
        for id in nodeMap.keys where placed[id] == nil && links.contains(where: { $0.target == id }) {
            placed[id] = lastCarrier + 1
        }
        changed = true
        while changed {
            changed = false
            for l in links {
                let hasIn = links.contains { $0.target == l.source }
                if hasIn, let sd = placed[l.source], let td = placed[l.target], td <= sd {
                    placed[l.target] = sd + 1
                    changed = true
                }
            }
        }
        for id in nodeMap.keys where !links.contains(where: { $0.target == id }) && id != "revenue" {
            let minTarget = links.filter { $0.source == id }.compactMap { placed[$0.target] }.min() ?? 1
            placed[id] = minTarget - 1
        }

        var nodes = Array(nodeMap.values).map { n -> SankeyNodeModel in
            var copy = n
            copy.depth = placed[n.id] ?? 0
            return copy
        }
        appendSegments(segments, scale: q.scale, nodes: &nodes, links: &links)
        let connected = nodes.filter { n in links.contains { $0.source == n.id || $0.target == n.id } }
        return FinancialGraphModel(nodes: connected, links: links, isDeficit: true)
    }

    // MARK: 按视口和标签尺寸拟合利润流向图

    static func layoutFlow(
        graph: FinancialGraphModel,
        containerWidth: CGFloat,
        containerHeight: CGFloat,
        preferredLabelScale: CGFloat,
        currency: String,
        scale: Double
    ) -> FlowInfographicLayout? {
        guard !graph.nodes.isEmpty, !graph.links.isEmpty, containerWidth > 100, containerHeight > 0 else { return nil }

        let depths = Array(Set(graph.nodes.map(\.depth))).sorted()
        let colCount = max(1, depths.count)
        let colOf = Dictionary(uniqueKeysWithValues: depths.enumerated().map { ($0.element, $0.offset) })
        let revenueNode = graph.nodes.first { $0.id == "revenue" }
        let revenueValue = revenueNode?.value ?? graph.nodes.map(\.value).max() ?? 1
        let revenueCol = revenueNode.flatMap { colOf[$0.depth] } ?? 0

        let nodeWidth = min(12, max(7, containerWidth / 52))
        let edge = min(74, containerWidth / CGFloat(colCount) / 2)
        let step = (containerWidth - edge * 2) / CGFloat(max(1, colCount - 1))
        let stackWidth = min(edge * 2 - 4, step - 4)
        let labelScale = min(1.3, preferredLabelScale * (containerWidth >= 560 ? 1.1 : 1), max(0.76, stackWidth / 55))
        var labelGap: CGFloat = containerHeight < 200 ? 3 : 5
        var columnGap = min(14, max(6, containerHeight * 0.025))
        let showsShare = containerWidth >= 560 && containerHeight >= 350
        let maxValue = max(revenueValue, graph.nodes.map(\.value).max() ?? 1, 1e-9)
        let incoming = Dictionary(grouping: graph.links, by: \.target)
        let outgoing = Dictionary(grouping: graph.links, by: \.source)

        func fittedSize(_ text: String, preferred: CGFloat, bold: Bool = false) -> CGFloat {
            let width = StatementFormatter.estimateTextWidth(text, size: preferred, bold: bold)
            return preferred * min(1, stackWidth / max(1, width))
        }

        func makeStackedLines(for node: SankeyNodeModel, compact: Bool = false) -> [StackedLabelLine] {
            let valText = StatementFormatter.compactMoney(node.value * scale, currency: currency, showsCurrency: false)
            let textScale = compact ? min(0.86, labelScale) : labelScale
            let spacing: CGFloat = compact ? 1 : 2
            let nameSize = 11.5 * textScale
            let nameLines = StatementFormatter.wrapText(node.label, maxWidth: stackWidth, size: nameSize, bold: false)
            let withShare = showsShare && !compact
            let nameLineLimit = withShare ? nameLines.count : (compact ? 1 : 2)
            var out: [StackedLabelLine] = nameLines.prefix(nameLineLimit).enumerated().map { index, line in
                let truncated = index == nameLineLimit - 1 && nameLines.count > nameLineLimit
                let label = truncated ? line + "…" : line
                let size = fittedSize(label, preferred: nameSize)
                return StackedLabelLine(content: label, kind: .name, size: size, advance: nameSize + spacing)
            }
            let valSize = (node.id == "net" ? 13.5 : 12.5) * textScale
            out.append(StackedLabelLine(content: valText, kind: .value, size: fittedSize(valText, preferred: valSize, bold: true), advance: valSize + spacing))
            if withShare && revenueValue > 0 && node.id != "revenue" {
                let pct = String(format: "%.0f%%", node.value / revenueValue * 100)
                let shareSize = 10.5 * labelScale
                out.append(StackedLabelLine(content: pct, kind: .share, size: shareSize, advance: shareSize + 2))
            }
            return out
        }

        var templates: [PlacedFlowNode] = graph.nodes.map { n in
            let col = colOf[n.depth] ?? 0
            let tone: FlowTone = n.loss ? .loss : n.credit ? .source : n.expense ? .expense : (n.segmentSlot != nil || n.id == "revenue" || col < revenueCol) ? .source : .profit
            let deficitSource = tone == .loss && incoming[n.id] == nil
            let side: FlowLabelSide = (tone == .expense || deficitSource) ? .bottom : .top
            let lines = makeStackedLines(for: n)
            return PlacedFlowNode(
                id: n.id, node: n, column: col, tone: tone, side: side,
                x: edge + CGFloat(col) * step - nodeWidth / 2,
                y: 0,
                h: 0,
                stackedLines: lines
            )
        }

        let idxById = Dictionary(uniqueKeysWithValues: templates.enumerated().map { ($0.element.id, $0.offset) })
        let columns = Dictionary(grouping: templates, by: \.column)
        let outgoingByTone = outgoing.mapValues { links in
            links.sorted { a, b in
                let aExpense = templates[idxById[a.target]!].tone == .expense
                let bExpense = templates[idxById[b.target]!].tone == .expense
                return !aExpense && bExpense
            }
        }

        func gapBetween(_ a: PlacedFlowNode, _ b: PlacedFlowNode) -> CGFloat {
            columnGap
                + (a.side == .bottom ? labelGap + a.labelHeight : 0)
                + (b.side == .top ? labelGap + b.labelHeight : 0)
        }

        func placeNodes(at ribbonHeight: CGFloat) -> (nodes: [PlacedFlowNode], top: CGFloat, height: CGFloat) {
            let pxPerUnit = ribbonHeight / CGFloat(maxValue)
            var placedNodes = templates
            for index in placedNodes.indices {
                placedNodes[index].h = max(4, CGFloat(placedNodes[index].node.value) * pxPerUnit)
            }

            func resolveColumn(_ ids: [String], ideal: [String: CGFloat], recentre: Bool) {
                var cursor: CGFloat = -.greatestFiniteMagnitude
                for (i, id) in ids.enumerated() {
                    guard let idx = idxById[id] else { continue }
                    let want = ideal[id] ?? -.greatestFiniteMagnitude
                    let y = i == 0 ? (want.isFinite ? want : 0) : max(want.isFinite ? want : -.greatestFiniteMagnitude, cursor)
                    placedNodes[idx].y = y
                    if i + 1 < ids.count, let nextIdx = idxById[ids[i + 1]] {
                        cursor = y + placedNodes[idx].h + gapBetween(placedNodes[idx], placedNodes[nextIdx])
                    }
                }
                guard recentre else { return }
                let finiteIds = ids.filter { (ideal[$0] ?? .nan).isFinite }
                guard !finiteIds.isEmpty else { return }
                let weight = finiteIds.reduce(CGFloat(0)) { $0 + placedNodes[idxById[$1]!].h }
                guard weight > 0 else { return }
                let shift = finiteIds.reduce(CGFloat(0)) { sum, id in
                    let node = placedNodes[idxById[id]!]
                    return sum + ((ideal[id] ?? node.y) - node.y) * node.h
                } / weight
                for id in ids { placedNodes[idxById[id]!].y += shift }
            }

            // 1. 营收列定位
            if let revIdx = idxById["revenue"] {
                placedNodes[revIdx].y = 0
                var below = placedNodes[revIdx]
                let peers = (columns[revenueCol] ?? []).filter { $0.id != "revenue" }.map(\.id)
                for pid in peers {
                    guard let pIdx = idxById[pid] else { continue }
                    placedNodes[pIdx].y = below.y + below.h + gapBetween(below, placedNodes[pIdx])
                    below = placedNodes[pIdx]
                }
            }

            // 2. 营收左侧分部列定位
            if revenueCol > 0 {
                for c in stride(from: revenueCol - 1, through: 0, by: -1) {
                    var ideal: [String: CGFloat] = [:]
                    let colIds = (columns[c] ?? []).map(\.id)
                    for id in colIds {
                        let leaving = outgoing[id] ?? []
                        guard let widest = leaving.max(by: { $0.value < $1.value }),
                              let tIdx = idxById[widest.target] else { continue }
                        let target = placedNodes[tIdx]
                        let targetIns = incoming[target.id] ?? []
                        let before = targetIns.prefix(while: { $0.source != id }).reduce(CGFloat(0)) { $0 + CGFloat($1.value) * pxPerUnit }
                        ideal[id] = target.y + before
                    }
                    let sorted = colIds.sorted { (ideal[$0] ?? 0) < (ideal[$1] ?? 0) }
                    resolveColumn(sorted, ideal: ideal, recentre: true)
                }
            }

            // 3. 营收右侧各列（利润上扬、成本下沉）
            let lift = columnGap
            let drop = columnGap
            if revenueCol + 1 < colCount {
                for c in (revenueCol + 1)..<colCount {
                    let colNodes = columns[c] ?? []
                    var ideal: [String: CGFloat] = [:]
                    for pn in colNodes {
                        let ins = incoming[pn.id] ?? []
                        if ins.isEmpty { continue }
                        var slots: [CGFloat] = []
                        for l in ins {
                            guard let sIdx = idxById[l.source] else { continue }
                            let src = placedNodes[sIdx]
                            if src.column >= c { continue }
                            let srcOuts = outgoingByTone[src.id] ?? []
                            let offset = srcOuts.prefix(while: { $0.target != pn.id }).reduce(CGFloat(0)) { $0 + CGFloat($1.value) * pxPerUnit }
                            slots.append(src.y + offset)
                        }
                        if let minSlot = slots.min() {
                            ideal[pn.id] = minSlot + (pn.tone == .expense ? drop : -lift)
                        }
                    }
                    let floating = colNodes.filter { $0.tone != .expense && $0.tone != .loss && incoming[$0.id] == nil }
                    let deficits = colNodes.filter { $0.tone == .loss && incoming[$0.id] == nil }
                    let floatingSet = Set(floating.map(\.id))
                    let deficitSet = Set(deficits.map(\.id))
                    let anchored = colNodes
                        .filter { !floatingSet.contains($0.id) && !deficitSet.contains($0.id) }
                        .sorted { a, b in
                            let ra = a.tone == .expense ? 1 : 0
                            let rb = b.tone == .expense ? 1 : 0
                            if ra != rb { return ra < rb }
                            return (ideal[a.id] ?? 0) < (ideal[b.id] ?? 0)
                        }
                    if anchored.isEmpty {
                        resolveColumn(colNodes.map(\.id), ideal: ideal, recentre: false)
                        continue
                    }
                    resolveColumn(anchored.map(\.id), ideal: ideal, recentre: false)
                    if let firstAnchored = anchored.first {
                        var below = placedNodes[idxById[firstAnchored.id]!]
                        for f in floating.reversed() {
                            let fIdx = idxById[f.id]!
                            placedNodes[fIdx].y = below.y - gapBetween(placedNodes[fIdx], below) - placedNodes[fIdx].h
                            below = placedNodes[fIdx]
                        }
                    }
                    if let lastAnchored = anchored.last {
                        var above = placedNodes[idxById[lastAnchored.id]!]
                        for d in deficits {
                            let dIdx = idxById[d.id]!
                            placedNodes[dIdx].y = above.y + above.h + gapBetween(above, placedNodes[dIdx])
                            above = placedNodes[dIdx]
                        }
                    }
                }
            }

            // 4. 计算节点及标签占用的垂直边界
            func verticalExtent(_ n: PlacedFlowNode) -> (CGFloat, CGFloat) {
                if n.side == .top { return (n.y - labelGap - n.labelHeight, n.y + n.h) }
                return (n.y, n.y + n.h + labelGap + n.labelHeight)
            }
            let minTop = placedNodes.map { verticalExtent($0).0 }.min() ?? 0
            let maxBottom = placedNodes.map { verticalExtent($0).1 }.max() ?? 0
            return (placedNodes, minTop, maxBottom - minTop)
        }

        let padding: CGFloat = 5
        let availableHeight = containerHeight - 2 * padding
        var low = containerHeight * 0.16
        var high = containerHeight
        var fitted = placeNodes(at: low)
        if fitted.height > availableHeight {
            labelGap = 2
            columnGap = 4
            for index in templates.indices {
                let node = templates[index].node
                templates[index].stackedLines = makeStackedLines(for: node, compact: true)
            }
            fitted = placeNodes(at: low)
        }
        // Increase proportional ribbons until the outermost labels reach the viewport.
        for _ in 0..<9 {
            let height = (low + high) / 2
            let candidate = placeNodes(at: height)
            if candidate.height <= availableHeight {
                low = height
                fitted = candidate
            } else {
                high = height
            }
        }

        let pxPerUnit = low / CGFloat(maxValue)
        let totalHeight = ceil(fitted.height + 2 * padding)
        let shift = padding - fitted.top
        var placedNodes = fitted.nodes
        for index in placedNodes.indices {
            placedNodes[index].y += shift
        }

        // 5. 计算连线端口（按对端 y 排序防止交叉）
        var outCursor: [String: CGFloat] = [:]
        var inCursor: [String: CGFloat] = [:]
        let byTargetY = graph.links.sorted { placedNodes[idxById[$0.target]!].y < placedNodes[idxById[$1.target]!].y }
        var syMap: [String: CGFloat] = [:]
        for l in byTargetY {
            let s = placedNodes[idxById[l.source]!]
            let used = outCursor[l.source] ?? 0
            syMap[l.id] = s.y + used
            outCursor[l.source] = used + CGFloat(l.value) * pxPerUnit
        }

        let bySourceY = graph.links.sorted { placedNodes[idxById[$0.source]!].y < placedNodes[idxById[$1.source]!].y }
        var placedLinks: [PlacedFlowLink] = []
        for l in bySourceY {
            let s = placedNodes[idxById[l.source]!]
            let t = placedNodes[idxById[l.target]!]
            let used = inCursor[l.target] ?? 0
            let h = max(1.5, CGFloat(l.value) * pxPerUnit)
            let ty = t.y + used
            inCursor[l.target] = used + h
            let tone: FlowTone = (s.tone == .loss || t.tone == .loss) ? .loss : t.tone == .expense ? .expense : t.tone == .profit ? .profit : .source
            placedLinks.append(PlacedFlowLink(
                source: l.source, target: l.target, value: l.value,
                tone: tone, segmentSlot: s.node.segmentSlot,
                x0: s.x + nodeWidth, x1: t.x,
                sy: syMap[l.id] ?? s.y, ty: ty, h: h
            ))
        }

        return FlowInfographicLayout(
            width: containerWidth, height: totalHeight, nodeWidth: nodeWidth, labelGap: labelGap,
            nodes: placedNodes, links: placedLinks,
            revenueValue: revenueValue, currency: currency, scale: scale
        )
    }
}

// MARK: - 5. 资金池模型与布局引擎（1:1 移植 capital-model.ts + PoolChart.tsx）

enum PoolTone: String {
    case own, debt, lease, customer, payable, equity, deficit, returned, productive, cash, invest, other
}

struct PoolItemModel: Identifiable {
    var id: String { key }
    let key: String
    let label: String
    let tone: PoolTone
    let value: Double
    let lines: [(label: String, value: Double)]
}

struct PoolModel {
    let title: String
    let currency: String
    let total: Double
    let sources: [PoolItemModel]
    let uses: [PoolItemModel]
}

struct PlacedPoolNode: Identifiable {
    enum Side { case source, use }
    var id: String { item.key }
    let item: PoolItemModel
    let side: Side
    let x: CGFloat
    let y: CGFloat
    let h: CGFloat
    let poolY: CGFloat
}

struct PoolLayout {
    let width: CGFloat
    let height: CGFloat
    let scale: CGFloat
    let poolH: CGFloat
    let poolY: CGFloat
    let center: CGFloat
    let bar: CGFloat
    let sideWidth: CGFloat
    let inlineLabels: Bool
    let nodes: [PlacedPoolNode]
}

enum PoolModelBuilder {
    static func buildBalancePool(from b: BalanceSheetDTO) -> PoolModel {
        let posEquity = b.equity.filter { $0.numericValue > 0 }
        let negEquity = b.equity.filter { $0.numericValue < 0 }

        func pick(_ lines: [CapitalLineDTO], _ groups: Set<String>) -> [CapitalLineDTO] {
            lines.filter { groups.contains($0.group) }
        }
        func makeItem(_ key: String, _ label: String, _ tone: PoolTone, _ lines: [CapitalLineDTO]) -> PoolItemModel? {
            let total = lines.reduce(0) { $0 + $1.numericValue }
            guard abs(total) > 0 else { return nil }
            return PoolItemModel(key: key, label: label, tone: tone, value: abs(total), lines: lines.map { ($0.label, $0.numericValue) })
        }

        let sources = [
            makeItem("debt", "债务", .debt, pick(b.liabilities, ["debt"])),
            makeItem("leases", "租赁负债", .lease, pick(b.liabilities, ["leases"])),
            makeItem("customer", "客户预付款", .customer, pick(b.liabilities, ["customerAdvances"])),
            makeItem("payables", "应付账款及预提费用", .payable, pick(b.liabilities, ["payables"])),
            makeItem("liabilities-other", "其他负债", .other, pick(b.liabilities, ["deferredTax", "other"])),
            makeItem("paid-in", "实收资本", .equity, posEquity.filter { $0.group == "paidIn" }),
            makeItem("retained", "留存收益", .own, posEquity.filter { $0.group == "retained" }),
            makeItem("equity-other", "其他权益", .equity, posEquity.filter { $0.group != "paidIn" && $0.group != "retained" }),
        ].compactMap { $0 }

        let uses = [
            makeItem("productive", "固定资产", .productive, pick(b.assets, ["productive"])),
            makeItem("lease-assets", "使用权资产", .productive, pick(b.assets, ["leaseAssets"])),
            makeItem("cash", "现金及短期投资", .cash, pick(b.assets, ["cash"])),
            makeItem("receivables", "应收账款", .other, pick(b.assets, ["receivables"])),
            makeItem("inventory", "存货", .other, pick(b.assets, ["inventory"])),
            makeItem("intangibles", "商誉及无形资产", .other, pick(b.assets, ["intangibles"])),
            makeItem("investments", "长期投资", .invest, pick(b.assets, ["investments"])),
            makeItem("assets-other", "其他资产", .other, pick(b.assets, ["other"])),
            makeItem("deficit", "累计亏损", .deficit, negEquity.filter { $0.group == "retained" }),
            makeItem("returned", "库存股", .returned, negEquity.filter { $0.group == "paidIn" }),
            makeItem("equity-loss", "其他权益损失", .other, negEquity.filter { $0.group != "paidIn" && $0.group != "retained" }),
        ].compactMap { $0 }

        let total = sources.reduce(0) { $0 + $1.value }
        return PoolModel(title: "累计资金来源", currency: b.currency, total: total, sources: sources, uses: uses)
    }

    static func buildCashPool(from c: CashFlowStatementDTO) -> PoolModel {
        let operating = c.operating.numericTotal
        let change = c.numericNetChange
        let fx = c.numericFxEffect

        func sectionItems(
            _ section: CashFlowSectionDTO,
            key: String,
            label: String,
            otherIn: String,
            otherOut: String,
            groups: [(group: String, plusLabel: String, plusKey: String, plusTone: PoolTone, minusLabel: String, minusTone: PoolTone)]
        ) -> ([PoolItemModel], [PoolItemModel]) {
            var srcs: [PoolItemModel] = []
            var uses: [PoolItemModel] = []
            guard let lines = section.lines else {
                let total = section.numericTotal
                if abs(total) > 0 {
                    let item = PoolItemModel(key: key, label: label, tone: total >= 0 ? .other : .invest, value: abs(total), lines: [])
                    if total >= 0 { srcs.append(item) } else { uses.append(item) }
                }
                return (srcs, uses)
            }
            var covered = Set<String>()
            for g in groups {
                let matched = lines.filter { $0.group == g.group }
                matched.forEach { covered.insert($0.id) }
                let net = matched.reduce(0) { $0 + $1.numericValue }
                if net > 0 {
                    srcs.append(PoolItemModel(key: g.plusKey, label: g.plusLabel, tone: g.plusTone, value: net, lines: matched.map { ($0.label, $0.numericValue) }))
                } else if net < 0 {
                    uses.append(PoolItemModel(key: "\(g.plusKey)-out", label: g.minusLabel, tone: g.minusTone, value: -net, lines: matched.map { ($0.label, $0.numericValue) }))
                }
            }
            let rest = lines.filter { !covered.contains($0.id) }
            let restNet = rest.reduce(0) { $0 + $1.numericValue }
            if !rest.isEmpty && abs(restNet) > 0 {
                let item = PoolItemModel(key: "\(key)-other", label: restNet > 0 ? otherIn : otherOut, tone: .other, value: abs(restNet), lines: rest.map { ($0.label, $0.numericValue) })
                if restNet > 0 { srcs.append(item) } else { uses.append(item) }
            }
            return (srcs, uses)
        }

        let inv = sectionItems(c.investing, key: "investing", label: "投资活动", otherIn: "其他投资流入", otherOut: "其他投资流出", groups: [
            ("capex", "设备出售", "capex", .invest, "资本开支", .productive),
            ("acquisitions", "业务出售", "acquisitions", .invest, "收购", .invest),
            ("investments", "投资收回", "investments", .invest, "金融及战略投资", .invest),
        ])
        let fin = sectionItems(c.financing, key: "financing", label: "筹资活动", otherIn: "其他筹资流入", otherOut: "其他筹资流出", groups: [
            ("debtIssued", "新增借款", "debt-issued", .debt, "偿还债务", .debt),
            ("debtRepaid", "新增借款", "debt-repaid", .debt, "偿还债务", .debt),
            ("equityIssued", "股权融资", "equity", .equity, "股票相关支出", .returned),
            ("buybacks", "回购流入", "buybacks", .equity, "回购", .returned),
            ("dividends", "分红流入", "dividends", .equity, "分红", .returned),
            ("leasePrincipal", "租赁融资流入", "lease", .lease, "融资租赁付款", .lease),
        ])

        var sources: [PoolItemModel] = []
        if operating > 0 { sources.append(PoolItemModel(key: "operating", label: "经营现金流", tone: .own, value: operating, lines: [])) }
        sources.append(contentsOf: fin.0)
        sources.append(contentsOf: inv.0)
        if fx > 0 { sources.append(PoolItemModel(key: "fx", label: "汇率影响", tone: .other, value: fx, lines: [])) }
        if change < 0 { sources.append(PoolItemModel(key: "cash-used", label: "动用现金储备", tone: .cash, value: -change, lines: [])) }

        var uses: [PoolItemModel] = []
        if operating < 0 { uses.append(PoolItemModel(key: "operating-burn", label: "经营现金消耗", tone: .deficit, value: -operating, lines: [])) }
        uses.append(contentsOf: inv.1)
        uses.append(contentsOf: fin.1)
        if fx < 0 { uses.append(PoolItemModel(key: "fx-out", label: "汇率影响", tone: .other, value: -fx, lines: [])) }
        if change > 0 { uses.append(PoolItemModel(key: "cash-added", label: "现金增加", tone: .cash, value: change, lines: [])) }

        let total = sources.reduce(0) { $0 + $1.value }
        return PoolModel(title: "本期资金来源", currency: c.currency, total: total, sources: sources, uses: uses)
    }

    static func layoutPool(_ pool: PoolModel, width: CGFloat, height targetHeight: CGFloat) -> PoolLayout {
        let top: CGFloat = 28
        let bottom: CGFloat = 6
        let bar: CGFloat = 9
        let maxCount = max(pool.sources.count, pool.uses.count, 1)
        let inlineLabels = targetHeight < 215 && width >= 430
        let minimumLabelHeight: CGFloat = inlineLabels ? 13 : 23
        let gap: CGFloat = inlineLabels ? 2 : 5
        let gapHeight = CGFloat(maxCount - 1) * gap
        let averageSlot = (targetHeight - top - bottom - gapHeight) / CGFloat(maxCount)
        let minSlot = min(44, max(minimumLabelHeight, averageSlot * 0.68))
        let height = max(targetHeight, top + bottom + CGFloat(maxCount + 1) * minSlot + gapHeight)
        let avail = height - top - bottom
        let sideWidth = width * 0.34

        func need(_ items: [PoolItemModel], _ scale: CGFloat) -> CGFloat {
            items.reduce(0) { $0 + max(CGFloat($1.value) * scale, minSlot) } + gap * CGFloat(max(0, items.count - 1))
        }

        var low: CGFloat = 0
        var high: CGFloat = avail / CGFloat(max(pool.total, 1e-9))
        for _ in 0..<30 {
            let mid = (low + high) / 2
            if max(need(pool.sources, mid), need(pool.uses, mid)) <= avail {
                low = mid
            } else {
                high = mid
            }
        }
        let scale = low
        let poolH = CGFloat(pool.total) * scale
        let poolY = top + (avail - poolH) / 2
        let leftX = sideWidth
        let centerX = width / 2 - bar / 2
        let rightX = width - sideWidth - bar

        func stack(_ items: [PoolItemModel], side: PlacedPoolNode.Side, x: CGFloat) -> [PlacedPoolNode] {
            var y = top + (avail - need(items, scale)) / 2
            var into = poolY
            return items.map { item in
                let h = max(3, CGFloat(item.value) * scale)
                let slot = max(h, minSlot)
                let node = PlacedPoolNode(item: item, side: side, x: x, y: y + (slot - h) / 2, h: h, poolY: into)
                y += slot + gap
                into += CGFloat(item.value) * scale
                return node
            }
        }

        let nodes = stack(pool.sources, side: .source, x: leftX) + stack(pool.uses, side: .use, x: rightX)
        return PoolLayout(width: width, height: height, scale: scale, poolH: poolH, poolY: poolY, center: centerX, bar: bar, sideWidth: sideWidth, inlineLabels: inlineLabels, nodes: nodes)
    }
}
