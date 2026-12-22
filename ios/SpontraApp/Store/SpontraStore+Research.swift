import Foundation
import SwiftUI

extension SpontraStore {
    // MARK: 宏观 / 行业底层研报（推送到主页 UserAgent 对话流，不再作为侧边栏舞台）

    /// 主页对话流中以「报告推送」形式展示的最新宏观 / 行业研报（每类取最新若干篇）。
    var pushedResearchReports: [PublicReportSummaryDTO] {
        var result: [PublicReportSummaryDTO] = []
        for kind in PublicResearchKind.allCases {
            let latest = researchReports
                .filter { $0.researchKind == kind }
                .sorted { ($0.asOf ?? $0.publishedAt ?? "") > ($1.asOf ?? $1.publishedAt ?? "") }
                .prefix(2)
            result.append(contentsOf: latest)
        }
        return result
    }

    func latestResearchReport(kind: PublicResearchKind) -> PublicReportSummaryDTO? {
        researchReports
            .filter { $0.researchKind == kind }
            .max { ($0.asOf ?? $0.publishedAt ?? "") < ($1.asOf ?? $1.publishedAt ?? "") }
    }

    /// 打开某一类最新研报（例如估值页「宏观定锚」入口），以全文阅读器呈现。
    func openLatestResearchReport(kind: PublicResearchKind) {
        DesignTokens.selectionTick()
        if let report = latestResearchReport(kind: kind) {
            homeMarketReportSummary = report
            return
        }
        Task {
            await refreshResearchReports()
            homeMarketReportSummary = latestResearchReport(kind: kind)
        }
    }

    func refreshResearchReports() async {
        await loadResearchList(force: true)
    }

    func loadResearchList(force: Bool = false) async {
        let meta = await diskCache.metaAsync(forKey: researchListCacheKey)
        if !force,
           !researchReports.isEmpty,
           let meta,
           Date().timeIntervalSince(meta.savedAt) < catalogRefreshTTL {
            return
        }
        if let (research, data) = try? await api.fetchResearchList() {
            researchReports = research.reports
            diskCache.saveRaw(data, forKey: researchListCacheKey)
        }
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


    func loadResearchDetail(for summary: PublicReportSummaryDTO) async -> PublicReportDetailDTO? {
        if let cached = researchDetails[summary.id] {
            return cached
        }
        let cacheKey = researchDetailCacheKey(summary.id)
        if let diskEntry = await diskCache.loadAsync(PublicResearchDetailResponse.self, forKey: cacheKey),
           let detail = diskEntry.value.report {
            researchDetails[summary.id] = detail
            return detail
        }
        if let (resp, data) = try? await api.fetchResearchDetail(
            reportId: summary.reportId,
            version: summary.version
        ), let detail = resp.report {
            researchDetails[summary.id] = detail
            diskCache.saveRaw(data, forKey: cacheKey)
            return detail
        }
        return nil
    }
}
