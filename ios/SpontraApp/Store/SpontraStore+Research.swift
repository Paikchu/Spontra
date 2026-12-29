import Foundation

extension SpontraStore {
    func loadLatestBusinessPublication(ticker: String) async throws -> ResearchPublicationDetailDTO? {
        let (list, _) = try await api.fetchResearchPublications(skill: "business", ticker: ticker, limit: 1)
        guard let first = list.publications.first else { return nil }
        return try await loadResearchPublicationDetail(publicationId: first.publicationId)
    }

    func loadResearchPublicationDetail(publicationId: String, version: Int? = nil) async throws -> ResearchPublicationDetailDTO {
        let (detail, data) = try await api.fetchResearchPublicationDetail(publicationId: publicationId, version: version)
        if version == nil {
            diskCache.saveRaw(data, forKey: "research_v2_\(publicationId)")
        }
        return detail
    }
}
