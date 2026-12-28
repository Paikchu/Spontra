import Foundation
import SwiftUI

struct SidebarPosition {
    let weightPct: Double
    let limitPct: Double?

    var isOverLimit: Bool { limitPct.map { abs(weightPct) > $0 } ?? false }

    static func percent(_ value: Double) -> String {
        let magnitude = abs(value).formatted(.number.precision(.fractionLength(0...2)))
        return (value < 0 ? "−" : "") + magnitude + "%"
    }

    var accessibilityDescription: String {
        let direction = weightPct < 0 ? "空头仓位占比" : "仓位占比"
        let current = "\(direction) \(Self.percent(weightPct))"
        guard let limitPct else { return current }
        return current + "，上限 \(Self.percent(limitPct))" + (isOverLimit ? "，已超限" : "")
    }
}

struct SidebarPositions {
    let byTicker: [String: SidebarPosition]
    let scaleMax: Double

    init(
        weights: [String: Double],
        underlyingExposures: [PortfolioUnderlyingExposureDTO]? = nil,
        guardrails: [UserRiskGuardrailDTO]
    ) {
        let limits = guardrails.filter {
            $0.enabled && $0.unit == "pct" && $0.threshold.isFinite && $0.threshold >= 0
                && ($0.kind == "max_single_weight" || $0.kind == "max_underlying_weight")
        }
        var exposures: [String: PortfolioUnderlyingExposureDTO] = [:]
        for exposure in underlyingExposures ?? [] where exposure.weightPct.isFinite {
            exposures[exposure.ticker.uppercased()] = exposure
        }

        var positions: [String: SidebarPosition] = [:]
        var maximum = 0.0
        for (ticker, weight) in weights where weight.isFinite {
            let signed = (weight * 100).rounded() / 100
            let exposure = exposures[ticker]
            let magnitude = abs(exposure?.weightPct ?? signed)
            let aggregate = (exposure?.combinedValue ?? signed) < 0 ? -magnitude : magnitude
            var position = SidebarPosition(weightPct: aggregate, limitPct: nil)
            var headroom = Double.infinity
            for rule in limits {
                let target = rule.ticker?.trimmingCharacters(in: .whitespacesAndNewlines).uppercased() ?? ""
                guard target.isEmpty || target == ticker else { continue }
                // 与 evaluateRiskGuardrails 保持一致。指定单票按有符号的逐笔权重求和，
                // 全局或底层上限按合并市值的绝对占比比较，二者舍入可能相差 0.01。
                let longOnly = !target.isEmpty && rule.kind == "max_single_weight"
                if longOnly && (signed < 0 || aggregate < 0) { continue }
                let current = longOnly ? signed : aggregate
                let remaining = rule.threshold - abs(current)
                if remaining < headroom {
                    position = SidebarPosition(weightPct: current, limitPct: rule.threshold)
                    headroom = remaining
                }
            }
            positions[ticker] = position
            maximum = max(maximum, abs(position.weightPct), position.limitPct ?? 0)
        }
        byTicker = positions
        // 长度用于横向比较，所有股票和上限共用相同的比例尺。
        let step = maximum < 10 ? 1.0 : 5.0
        scaleMax = max(1, ceil(maximum / step)) * step
    }
}

extension SpontraStore {
    func clearPortfolioState() {
        inFlightPortfolioTask?.cancel()
        inFlightPortfolioTask = nil
        inFlightPortfolioDiagnosisId = nil
        inFlightPortfolioRemoteRefresh = false
        portfolioFollowUpTask?.cancel()
        portfolioFollowUpTask = nil
        portfolioFollowUpAttempts = 0
        portfolioRequestToken += 1
        isLoadingPortfolio = false
        isRefreshingPortfolioInBackground = false
        portfolioDashboard = nil
        portfolioError = nil
        portfolioSyncFailed = false
        portfolioLoadedAt = nil
        portfolioETag = nil
        privateCache.remove(forKey: Self.portfolioCacheKey)
    }

    func handleAccountSignInChanged(_ signedIn: Bool) {
        sidebarListSelection = nil
        if !signedIn {
            clearPortfolioState()
            clearAgentState()
        } else {
            Task { await loadPortfolio(force: false) }
            Task { await loadAgentState(incremental: false) }
        }
    }

    func handleSceneDidBecomeActive() async {
        async let push: Void = account.macroPush.refresh(account: account)
        async let reloadAccount: Void = account.reload()
        async let refreshPortfolio: Void = account.isSignedIn ? loadPortfolio(force: false) : ()
        async let syncAgent: Void = refreshAgentIfSignedIn()
        _ = await (reloadAccount, refreshPortfolio, syncAgent, push)
    }

    func refreshAgentIfSignedIn() async {
        guard account.isSignedIn, !isAgentStreaming else { return }
        await loadAgentState(incremental: !agentItems.isEmpty)
    }

    func loadPortfolio(
        force: Bool = false,
        diagnosisId: String? = nil,
        bypassLocalTTLOnly: Bool = false
    ) async {
        guard !isPortfolioPreviewActive else { return }
        guard account.isSignedIn else {
            clearPortfolioState()
            return
        }

        let shouldRequestRemoteRefresh = force && !bypassLocalTTLOnly && diagnosisId == nil
        if shouldRequestRemoteRefresh || !bypassLocalTTLOnly {
            portfolioFollowUpAttempts = 0
        }
        if shouldRequestRemoteRefresh {
            portfolioFollowUpTask?.cancel()
            portfolioFollowUpTask = nil
            isRefreshingPortfolioInBackground = false
        }

        if let existing = inFlightPortfolioTask {
            if !shouldRequestRemoteRefresh && diagnosisId == inFlightPortfolioDiagnosisId {
                await existing.value
                return
            }
            if shouldRequestRemoteRefresh && inFlightPortfolioRemoteRefresh && diagnosisId == nil {
                await existing.value
                return
            }
            existing.cancel()
        }

        if !force,
           !bypassLocalTTLOnly,
           !portfolioSyncFailed,
           diagnosisId == nil,
           let existing = portfolioDashboard,
           let loadedAt = portfolioLoadedAt {
            let ttl = existing.accounts.isEmpty ? portfolioEmptyRefreshTTL : portfolioRefreshTTL
            if Date().timeIntervalSince(loadedAt) < ttl {
                return
            }
        }

        let isForegroundLoad = portfolioDashboard == nil || shouldRequestRemoteRefresh || diagnosisId != nil
        let previousETag = (!shouldRequestRemoteRefresh && diagnosisId == nil) ? portfolioETag : nil

        portfolioRequestToken += 1
        let token = portfolioRequestToken
        if isForegroundLoad {
            isLoadingPortfolio = true
            portfolioError = nil
        } else {
            isRefreshingPortfolioInBackground = true
        }
        inFlightPortfolioDiagnosisId = diagnosisId
        inFlightPortfolioRemoteRefresh = shouldRequestRemoteRefresh

        let task = Task<Void, Never> { @MainActor [weak self] in
            guard let self else { return }
            defer {
                if self.portfolioRequestToken == token {
                    self.isLoadingPortfolio = false
                    self.inFlightPortfolioTask = nil
                    self.inFlightPortfolioDiagnosisId = nil
                    self.inFlightPortfolioRemoteRefresh = false
                    if self.portfolioFollowUpTask == nil {
                        self.isRefreshingPortfolioInBackground = false
                    }
                }
            }
            do {
                let result = try await self.account.fetchPortfolio(
                    diagnosisId: diagnosisId,
                    refresh: shouldRequestRemoteRefresh,
                    ifNoneMatch: previousETag
                )
                guard self.portfolioRequestToken == token, self.account.isSignedIn else { return }
                switch result {
                case .modified(let dashboard, let rawData, let etag, let serverRefreshing):
                    self.portfolioDashboard = dashboard
                    self.portfolioLoadedAt = Date()
                    self.portfolioError = nil
                    let hasServerSyncError = !(dashboard.cache?.lastSyncError?
                        .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                    self.portfolioSyncFailed = hasServerSyncError
                    if diagnosisId == nil {
                        self.portfolioETag = etag
                        self.privateCache.saveRaw(
                            rawData,
                            forKey: Self.portfolioCacheKey,
                            etag: etag,
                            owner: self.normalizedAccountOwner
                        )
                        let tickers = dashboard.snapshot?.positions.map(Self.resolvedPositionTicker) ?? []
                        if !tickers.isEmpty {
                            TickerIconCache.shared.prefetch(tickers: tickers)
                        }
                        if self.activeDestination == .company,
                           !self.selectedTicker.isEmpty,
                           self.isExcludedFromStockLists(self.selectedTicker),
                           let fallback = self.sidebarCompanies.first?.company.ticker ?? self.companies.first?.ticker {
                            self.selectedTicker = fallback
                        }
                        if serverRefreshing {
                            self.schedulePortfolioSWRFollowUp()
                        } else {
                            self.portfolioFollowUpTask?.cancel()
                            self.portfolioFollowUpTask = nil
                            self.portfolioFollowUpAttempts = 0
                            self.isRefreshingPortfolioInBackground = false
                        }
                    } else {
                        self.portfolioFollowUpTask?.cancel()
                        self.portfolioFollowUpTask = nil
                        self.portfolioFollowUpAttempts = 0
                        self.isRefreshingPortfolioInBackground = false
                    }
                case .notModified(let etag, let serverRefreshing):
                    self.portfolioLoadedAt = Date()
                    self.portfolioError = nil
                    let hasServerSyncError = !(self.portfolioDashboard?.cache?.lastSyncError?
                        .trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ?? true)
                    self.portfolioSyncFailed = hasServerSyncError
                    if let etag {
                        self.portfolioETag = etag
                    }
                    self.privateCache.touch(
                        forKey: Self.portfolioCacheKey,
                        etag: etag,
                        owner: self.normalizedAccountOwner
                    )
                    if serverRefreshing && diagnosisId == nil {
                        self.schedulePortfolioSWRFollowUp()
                    } else {
                        self.portfolioFollowUpTask?.cancel()
                        self.portfolioFollowUpTask = nil
                        self.portfolioFollowUpAttempts = 0
                        self.isRefreshingPortfolioInBackground = false
                    }
                }
            } catch is CancellationError {
                return
            } catch let error as URLError where error.code == .cancelled {
                return
            } catch {
                guard self.portfolioRequestToken == token else { return }
                if !self.account.isSignedIn {
                    self.clearPortfolioState()
                } else {
                    self.portfolioSyncFailed = true
                    self.portfolioError = error.localizedDescription
                }
            }
        }
        inFlightPortfolioTask = task
        await task.value
    }

    func schedulePortfolioSWRFollowUp() {
        guard portfolioFollowUpAttempts < 2 else {
            portfolioFollowUpTask = nil
            isRefreshingPortfolioInBackground = false
            return
        }
        portfolioFollowUpAttempts += 1
        let delaySeconds: TimeInterval = portfolioFollowUpAttempts == 1 ? 3.5 : 5.0
        portfolioFollowUpTask?.cancel()
        isRefreshingPortfolioInBackground = true
        portfolioFollowUpTask = Task<Void, Never> { @MainActor [weak self] in
            try? await Task.sleep(for: .seconds(delaySeconds))
            guard let self, !Task.isCancelled else { return }
            self.portfolioFollowUpTask = nil
            guard self.account.isSignedIn,
                  self.activeDestination == .portfolio || self.activeDestination == .home else {
                self.portfolioFollowUpAttempts = 0
                self.isRefreshingPortfolioInBackground = false
                return
            }
            await self.loadPortfolio(force: false, diagnosisId: nil, bypassLocalTTLOnly: true)
        }
    }

    func diagnosePortfolio() async {
        guard account.isSignedIn, !isDiagnosingPortfolio else { return }
        isDiagnosingPortfolio = true
        portfolioError = nil
        defer { isDiagnosingPortfolio = false }
        do {
            let result = try await account.diagnosePortfolio()
            if var updated = portfolioDashboard {
                updated.retrievedAt = result.retrievedAt
                updated.partialFailures = result.partialFailures
                updated.diagnosis = result.diagnosis
                updated.diagnosisHistory = result.diagnosisHistory
                portfolioDashboard = updated
                portfolioLoadedAt = Date()
                portfolioETag = nil
                privateCache.saveValue(
                    updated,
                    forKey: Self.portfolioCacheKey,
                    etag: nil,
                    owner: normalizedAccountOwner
                )
            } else {
                await loadPortfolio(force: true)
            }
            DesignTokens.lightImpact()
        } catch is CancellationError {
            return
        } catch let error as URLError where error.code == .cancelled {
            return
        } catch {
            portfolioError = error.localizedDescription
        }
    }

}
