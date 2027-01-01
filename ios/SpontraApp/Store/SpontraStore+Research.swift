import Foundation
import Observation

/// A specific edition must never populate the latest valuation or another company's page.
enum ResearchKey: Hashable, Sendable {
    case publication(String)
    case business(String)
    case expectations(String)
    case valuation(String, Int?)

    var identifier: String {
        switch self {
        case .publication(let id): id
        case .business(let ticker): "business:\(ticker)"
        case .expectations(let ticker): "expectations:\(ticker)"
        case .valuation(let ticker, let version): "valuation:\(ticker):\(version.map(String.init) ?? "latest")"
        }
    }

    var diskKey: String {
        if case .valuation = self { return "valuation_screen_\(identifier)" }
        return "research_v2_\(identifier)"
    }

    func accepts(_ report: ResearchPublicationDetailDTO) -> Bool {
        switch self {
        case .publication(let id):
            return report.publicationId == id || (report.subjectKey == id && report.isCurrent)
        case .business(let ticker):
            return report.matchesCompanyResearch(ticker: ticker, skill: "business", version: nil)
        case .expectations(let ticker):
            return report.matchesCompanyResearch(ticker: ticker, skill: "expectations", version: nil)
        case .valuation(let ticker, let version):
            return report.matchesCompanyResearch(ticker: ticker, skill: "valuation", version: version)
        }
    }
}

@MainActor @Observable
final class ResearchPage {
    typealias Response = (value: ResearchPublicationDetailDTO, data: Data)
    let key: ResearchKey
    private(set) var document: ResearchPublicationDetailDTO?
    private(set) var error: String?
    private(set) var missing = false
    @ObservationIgnored private var request: Task<Void, Never>?
    @ObservationIgnored private var checkedAt: Date?
    private let disk: LocalDiskCache
    private let fetch: @Sendable (ResearchKey) async throws -> Response

    init(key: ResearchKey, disk: LocalDiskCache, fetch: @escaping @Sendable (ResearchKey) async throws -> Response) {
        self.key = key
        self.disk = disk
        self.fetch = fetch
    }

    func cancel() { request?.cancel() }

    func load(force: Bool = false) async {
        if let request { await request.value; return }
        if !force, let checkedAt, Date().timeIntervalSince(checkedAt) < 30 { return }
        // Owned by this page, so switching tabs does not cancel a shared prefetch.
        let task = Task {
            defer { self.request = nil }
            if document == nil && !missing {
                let cached = await disk.loadAsync(ResearchPublicationDetailDTO.self, forKey: key.diskKey)
                guard !Task.isCancelled else { return }
                if let cached, key.accepts(cached.value) {
                    document = cached.value
                } else if case .business(let ticker) = key,
                          await disk.metaAsync(forKey: key.diskKey) == nil {
                    // Older builds saved business reports by publication ID only.
                    let old = await disk.latestBusinessReport(ticker: ticker)
                    guard !Task.isCancelled else { return }
                    if let old, key.accepts(old) { document = old }
                }
            }
            if document == nil { error = nil; missing = false }
            do {
                let (report, raw) = try await fetch(key)
                guard !Task.isCancelled else { return }
                guard key.accepts(report) else { throw SpontraAPIError.decodingFailed("公司或报告版本不匹配") }
                document = report
                error = nil
                missing = false
                checkedAt = Date()
                disk.saveRaw(raw, forKey: key.diskKey)
            } catch SpontraAPIError.httpStatus(404) {
                guard !Task.isCancelled else { return }
                document = nil
                missing = true
                error = nil
                checkedAt = Date()
                if case .business = key {
                    // A withdrawn report must not be reimported from an older edition on next launch.
                    disk.saveValue(["missing": true], forKey: key.diskKey)
                } else {
                    disk.remove(forKey: key.diskKey)
                }
            } catch {
                guard !Task.isCancelled else { return }
                checkedAt = nil
                self.error = error.localizedDescription
            }
        }
        request = task
        await task.value
    }
}

extension SpontraStore {
    func researchPage(_ key: ResearchKey) -> ResearchPage {
        _ = researchCacheGeneration
        if let page = researchPages[key] { return page }
        let page = ResearchPage(key: key, disk: diskCache) { [api] key in
            if case .valuation(let ticker, let version) = key {
                return try await api.fetchValuation(ticker: ticker, version: version)
            }
            return try await api.fetchResearchPublicationDetail(publicationId: key.identifier)
        }
        if researchPages.count >= 24 {
            researchPages.removeValue(forKey: researchPageOrder.removeFirst())?.cancel()
        }
        researchPages[key] = page
        researchPageOrder.append(key)
        return page
    }
}
