import Foundation

struct ValuationViewDTO: Codable, Hashable, Sendable {
    struct Prices: Codable, Hashable, Sendable {
        let bear: Double
        let base: Double
        let bull: Double
    }

    struct Quote: Codable, Hashable, Sendable {
        let day: String
        let price: Double
        let currency: String
    }

    struct Comparison: Codable, Hashable, Sendable {
        struct Condition: Codable, Hashable, Sendable {
            let condition: String
            let required: Double
        }
        let relative: Double
        let metric: String?
        let required: Double?
        let reference: Double?
        let referenceLabel: String?
        let unit: String
        let sensitivity: [Condition]
    }

    struct Scenario: Codable, Hashable, Sendable {
        let label: String
        let price: Double
        let relative: Double?
        let assumption: String
        let comparison: Comparison?
    }

    struct Attribution: Codable, Hashable, Sendable {
        struct Contribution: Codable, Hashable, Sendable {
            let label: String
            let impact: Double
            let parameter: String?
        }
        let previousId: String?
        let previousVersion: Int
        let previousPrice: Double
        let change: Double?
        let steps: [Contribution]
        let note: String
    }

    struct Driver: Codable, Hashable, Sendable {
        let hypothesis: String
        let indicator: String
        let reviewAt: String
        let upside: String
        let downside: String
        let reason: String
        let watch: Bool
    }

    let schemaVersion: String
    let state: String
    let explanation: String
    let currency: String
    let periodEnd: String
    let reviewOn: String
    let method: String
    let reason: String
    let risks: String
    let businessId: String
    let earningsId: String?
    let prices: Prices
    let previousPublishedAt: String?
    let scenarios: [Scenario]?
    private let analysis: [OptionalAnalysis]?
    let quote: Quote?
    let comparison: Comparison?
    let attribution: Attribution?
    let drivers: [Driver]

    var charts: [ValuationAnalysisDTO] {
        var seen = Set<String>()
        return (analysis ?? []).compactMap(\.value).filter { item in
            item.valid && seen.insert(item.id).inserted
        }.prefix(3).map { $0 }
    }

    var ranges: [Scenario] {
        let amounts = [prices.bear, prices.base, prices.bull]
        let titles = ["保守", "基准", "乐观"]
        let matches = scenarios?.map(\.label) == titles && scenarios?.map(\.price) == amounts
        let price = comparable == nil ? nil : quote?.price
        return amounts.indices.map { index in
            let row = matches ? scenarios?[index] : nil
            return Scenario(
                label: titles[index],
                price: amounts[index],
                relative: price.map { amounts[index] / $0 - 1 },
                assumption: row?.assumption ?? "",
                comparison: price == nil ? nil : row?.comparison ?? (index == 1 ? comparable : nil)
            )
        }
    }

    var comparable: Comparison? {
        guard ["ready", "historical"].contains(state), let quote, quote.currency == currency,
              quote.price.isFinite, quote.price > 0 else { return nil }
        return comparison
    }

    var valid: Bool {
        schemaVersion == "valuation-screen.v1" && !currency.isEmpty
            && prices.bear > 0 && prices.bear <= prices.base && prices.base <= prices.bull
            && prices.bear < prices.bull && prices.bull.isFinite
    }
}

extension ResearchPublicationDetailDTO {
    func valuationPrice(for publication: String) -> Double? {
        guard let view = valuationView else { return nil }
        if publication == publicationId { return view.prices.base }
        guard let prior = view.attribution, prior.previousId == publication, prior.change != nil else { return nil }
        return prior.previousPrice
    }

    func matchesCompanyResearch(ticker expected: String, skill: String, version: Int?) -> Bool {
        guard ticker == expected, skillId == skill, subjectKey == "\(skill):\(expected)",
              version.map({ $0 == versionNumber }) ?? isCurrent else { return false }
        return skill != "valuation" || valuationView?.valid == true
    }
}

// A future component or a malformed row must not hide a verified valuation.
private struct OptionalAnalysis: Codable, Hashable, Sendable {
    let value: ValuationAnalysisDTO?

    init(from decoder: Decoder) throws {
        value = try? ValuationAnalysisDTO(from: decoder)
    }

    func encode(to encoder: Encoder) throws {
        var single = encoder.singleValueContainer()
        try single.encode(value)
    }
}

struct ValuationAnalysisDTO: Codable, Hashable, Identifiable, Sendable {
    enum Plot: String, Codable { case shock, series, comparison, breakdown }
    enum Unit: String, Codable { case price, currency, percent }
    struct Point: Codable, Hashable, Sendable {
        let label: String
        let value: Double
        let source: String?
    }

    let id: String
    let title: String
    let plot: Plot
    let unit: Unit
    let points: [Point]
    let reference: Point?
    let parity: Point?
    let focus: Int
    let reason: String
    let detail: String

    var valid: Bool {
        guard (2...8).contains(points.count), points.indices.contains(focus),
              points.allSatisfy({ !$0.label.isEmpty && $0.value.isFinite }),
              parity?.value.isFinite != false, reference?.value.isFinite != false else { return false }
        if parity != nil && plot != .shock { return false }
        switch id {
        case "discount", "margin": return plot == .shock && unit == .price && reference != nil && points.allSatisfy { $0.value > 0 }
        case "segments": return plot == .breakdown && unit == .percent && points.allSatisfy { (0...1).contains($0.value) }
            && abs(points.reduce(0) { $0 + $1.value } - 1) < 0.000001
        case "crossCheck": return plot == .comparison && unit == .price && points.count == 2 && points.allSatisfy { $0.value > 0 }
        case "cashFlow", "funding": return plot == .series && unit == .currency
        case "utilization", "retention", "orders":
            return plot == .series && unit == .percent && points.allSatisfy { point in
                guard let source = point.source, let url = URL(string: source), url.scheme == "https" else { return false }
                return url.host() != nil && (0...(id == "retention" ? 10 : 1)).contains(point.value)
            }
        case "dilution", "returns", "cycle":
            return plot == .series && unit == .percent
        default: return false
        }
    }
}
