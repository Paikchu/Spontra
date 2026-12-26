import Foundation
import SwiftUI

extension SpontraStore {
    // MARK: v2 ResearchAgent Publications

    var pushedResearchReports: [PublicReportSummaryDTO] {
        []
    }

    func latestResearchReport(kind: PublicResearchKind) -> PublicReportSummaryDTO? {
        nil
    }

    func openLatestResearchReport(kind: PublicResearchKind) {
        archivedReportAlertMessage = "历史宏观/行业报告已清理，当前仅保留实时宏观监控数据。"
    }

    func refreshResearchReports() async {
        // Legacy v1 research reports are removed.
    }

    func loadResearchList(force: Bool = false) async {
        // Legacy v1 research reports are removed.
    }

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

    func macroSeriesKey(seriesId: String, range: MacroSeriesRange) -> String {
        "\(seriesId)__\(range.rawValue)"
    }

    func loadMacroStage(force: Bool = false) async {
        if macroStage == nil,
           let cached = await diskCache.loadAsync(MacroStageResponseDTO.self, forKey: macroStageCacheKey),
           macroStage == nil {
            macroStage = cached.value
        }

        let meta = await diskCache.metaAsync(forKey: macroStageCacheKey)
        if !force,
           macroStage != nil,
           let meta,
           Date().timeIntervalSince(meta.savedAt) < catalogRefreshTTL {
            return
        }

        guard !isLoadingMacroStage else { return }
        isLoadingMacroStage = true
        macroStageError = nil
        defer { isLoadingMacroStage = false }

        do {
            let (stage, data) = try await api.fetchMacroStage()
            macroStage = stage
            diskCache.saveRaw(data, forKey: macroStageCacheKey)
        } catch {
            if macroStage == nil {
                macroStageError = "加载宏观数据失败：\(error.localizedDescription)"
            }
        }
    }

    @discardableResult
    func loadMacroSeries(
        seriesId: String,
        range: MacroSeriesRange = .m3,
        force: Bool = false
    ) async -> MacroSeriesDetailResponseDTO? {
        let key = macroSeriesKey(seriesId: seriesId, range: range)
        let cacheKey = "macro_series_\(key)"

        if macroSeriesByKey[key] == nil,
           let cached = await diskCache.loadAsync(MacroSeriesDetailResponseDTO.self, forKey: cacheKey),
           macroSeriesByKey[key] == nil {
            macroSeriesByKey[key] = cached.value
        }

        let meta = await diskCache.metaAsync(forKey: cacheKey)
        if !force,
           let existing = macroSeriesByKey[key],
           let meta,
           Date().timeIntervalSince(meta.savedAt) < catalogRefreshTTL {
            return existing
        }

        loadingMacroSeriesKeys.insert(key)
        macroSeriesErrors[key] = nil
        defer { loadingMacroSeriesKeys.remove(key) }

        do {
            let (detail, data) = try await api.fetchMacroSeries(seriesId: seriesId, range: range)
            macroSeriesByKey[key] = detail
            diskCache.saveRaw(data, forKey: cacheKey)
            return detail
        } catch {
            if macroSeriesByKey[key] == nil {
                macroSeriesErrors[key] = "加载序列失败：\(error.localizedDescription)"
            }
            return macroSeriesByKey[key]
        }
    }
}
