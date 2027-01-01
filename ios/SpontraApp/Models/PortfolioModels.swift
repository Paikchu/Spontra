import Foundation

struct PortfolioCurrencyAmountDTO: Codable, Equatable, Sendable {
    let currency: String
    let amount: Double
}

struct PortfolioPartialFailureDTO: Codable, Equatable, Sendable {
    let scope: String
    let accountName: String?
    let message: String
}

struct PortfolioConnectionDTO: Codable, Equatable, Sendable, Identifiable {
    let connectionId: String
    let brokerageSlug: String
    let brokerageName: String
    let connectionType: String
    let disabled: Bool
    let accountsCount: Int
    var id: String { connectionId }
}

struct PortfolioAccountDTO: Codable, Equatable, Sendable, Identifiable {
    let accountId: String
    let brokerageName: String
    let displayName: String
    let maskedNumber: String
    let cashOrMargin: String
    let reportedNetValue: PortfolioCurrencyAmountDTO?
    let cashBalances: [PortfolioCurrencyAmountDTO]
    let buyingPower: [PortfolioCurrencyAmountDTO]?
    let marginLoans: [PortfolioCurrencyAmountDTO]?
    let estimatedBaseNetValue: Double?
    let allocationPct: Double?
    let positionsCount: Int
    let balancesAsOf: String?
    let positionsAsOf: String?
    let isStale: Bool
    var baseCash: Double? = nil
    var baseMarginDebt: Double? = nil
    var baseNetValueUnavailable: Bool? = nil
    var id: String { accountId }

    struct Liquidity {
        let cash: Double?
        let debt: Double?
        let net: Double?

        var cashRatio: Double? { ratio(cash) }
        var debtRatio: Double? { ratio(debt) }

        private func ratio(_ amount: Double?) -> Double? {
            guard let amount, let net, net > 0, (amount / net).isFinite else { return nil }
            return amount / net
        }
    }

    func liquidity(base: String) -> Liquidity {
        // Old dashboards have only the account's native net value and converted net value.
        func legacyTotal(_ entries: [PortfolioCurrencyAmountDTO]?) -> Double? {
            guard baseNetValueUnavailable == nil, let entries, !entries.isEmpty else { return nil }
            var total = 0.0
            for entry in entries {
                if entry.currency == base { total += entry.amount }
                else if let native = reportedNetValue, native.currency == entry.currency, native.amount > 0,
                        let converted = estimatedBaseNetValue, converted > 0, converted != native.amount {
                    total += entry.amount * (converted / native.amount)
                } else { return nil }
            }
            return total.isFinite ? total : nil
        }
        let net = reportedNetValue?.currency == base ? reportedNetValue?.amount : estimatedBaseNetValue
        let ambiguousRate = baseNetValueUnavailable == nil && reportedNetValue != nil
            && reportedNetValue?.currency != base && estimatedBaseNetValue == reportedNetValue?.amount
        return Liquidity(cash: baseCash ?? legacyTotal(cashBalances),
                         debt: baseMarginDebt ?? legacyTotal(marginLoans),
                         net: baseNetValueUnavailable == true || ambiguousRate ? nil : net)
    }
}

struct PortfolioOptionDetailsDTO: Codable, Equatable, Sendable {
    let underlyingTicker: String
    let optionType: String
    let strikePrice: Double?
    let expirationDate: String
    var multiplier: Double? = nil
    var notionalValue: Double? = nil
}

struct PortfolioResearchLinkDTO: Codable, Equatable, Sendable {
    let covered: Bool
    let pricePosition: String?
    let gapToBasePct: Double?
    var valuationVerdict: String? = nil
    var fairValueBase: Double? = nil
    var latestFilingForm: String? = nil
    var latestFilingDate: String? = nil
}

struct PortfolioPositionDTO: Codable, Equatable, Sendable, Identifiable {
    let positionId: String
    let accountId: String
    let accountName: String
    let ticker: String
    let displaySymbol: String
    let description: String?
    let assetType: String
    let quantity: Double
    let marketValue: Double
    let estimatedBaseMarketValue: Double
    let unrealizedPnl: Double?
    let weightPct: Double
    let currency: String
    let sector: String?
    let cashEquivalent: Bool
    let optionDetails: PortfolioOptionDetailsDTO?
    let researchLink: PortfolioResearchLinkDTO?
    var price: Double? = nil
    var costBasis: Double? = nil
    var unrealizedPnlPct: Double? = nil
    var dayPnl: Double? = nil
    var dayChangePct: Double? = nil
    var fxRateToBase: Double? = nil
    var fxRateUnavailable: Bool? = nil
    var id: String { positionId }
}

struct PortfolioUnderlyingExposureDTO: Codable, Equatable, Sendable {
    let ticker: String
    let weightPct: Double
    var combinedValue: Double?
}

struct PortfolioExposureDTO: Codable, Equatable, Sendable {
    let netEquity: Double
    let grossExposure: Double
    let cashWeightPct: Double
    let dayPnl: Double?
    let dayChangePct: Double?
    let top1WeightPct: Double
    let top5WeightPct: Double
    let factorExposures: [String: Double]
    var netExposure: Double? = nil
    var longExposure: Double? = nil
    var shortExposure: Double? = nil
    var cashTotal: Double? = nil
    var optionNotional: Double? = nil
    var underlyingExposures: [PortfolioUnderlyingExposureDTO]? = nil
}

struct PortfolioStressTestDTO: Codable, Equatable, Sendable, Identifiable {
    let scenarioId: String
    let label: String
    let estimatedDrawdownPct: Double
    let estimatedPnl: Double
    var id: String { scenarioId }
}

struct PortfolioMarginDTO: Codable, Equatable, Sendable {
    let excessLiquidity: Double
    let leverageRatio: Double
    let status: String
    var marginDebt: Double? = nil
    var maintenanceRequirement: Double? = nil
}

struct PortfolioRiskSnapshotDTO: Codable, Equatable, Sendable {
    let positions: [PortfolioPositionDTO]
    let exposure: PortfolioExposureDTO
    let margin: PortfolioMarginDTO?
    let stressTests: [PortfolioStressTestDTO]
}

struct PortfolioRecentOrderDTO: Codable, Equatable, Sendable, Identifiable {
    let orderId: String
    let accountName: String
    let status: String
    let action: String
    let symbol: String
    let orderType: String
    let totalQuantity: Double?
    let filledQuantity: Double?
    let timePlaced: String?
    var executionPrice: Double? = nil
    var limitPrice: Double? = nil
    var currency: String? = nil
    var id: String { orderId }
}

struct PortfolioTransactionDTO: Codable, Equatable, Sendable, Identifiable {
    let transactionId: String
    let accountName: String
    let type: String
    let date: String
    let description: String
    let symbol: String?
    let amount: Double?
    let currency: String?
    var units: Double? = nil
    var price: Double? = nil
    var id: String { transactionId }
}

struct PortfolioMarketContextDTO: Codable, Equatable, Sendable {
    let macroRegime: String?
    let liquidityRegime: String?
}

struct PortfolioDiagnosisRiskDTO: Codable, Equatable, Sendable, Identifiable {
    let severity: String
    let title: String
    let detail: String
    var id: String { "\(severity):\(title)" }
}

struct PortfolioDiagnosisActionDTO: Codable, Equatable, Sendable, Identifiable {
    let priority: String
    let action: String
    let rationale: String
    var id: String { "\(priority):\(action)" }
}

struct PortfolioAiDiagnosisDTO: Codable, Equatable, Sendable {
    let createdAt: String
    let model: String
    let riskRating: String
    let headline: String
    let summary: String
    let topRisks: [PortfolioDiagnosisRiskDTO]
    let optionAndMarginReview: String
    let valuationAlignmentNotes: String
    let suggestedActions: [PortfolioDiagnosisActionDTO]
}

struct PortfolioDiagnosisSummaryDTO: Codable, Equatable, Sendable, Identifiable {
    let diagnosisId: String
    let headline: String
    let createdAt: String
    var id: String { diagnosisId }
}

struct PortfolioCacheMetaDTO: Codable, Equatable, Sendable {
    let syncedAt: String?
    let refreshing: Bool
    let lastSyncError: String?
}

struct PortfolioDashboardDTO: Codable, Equatable, Sendable {
    let configured: Bool
    var retrievedAt: String
    let baseCurrency: String
    let fxNote: String
    var partialFailures: [PortfolioPartialFailureDTO]
    let connections: [PortfolioConnectionDTO]
    let accounts: [PortfolioAccountDTO]
    let snapshot: PortfolioRiskSnapshotDTO?
    let recentOrders: [PortfolioRecentOrderDTO]
    let transactions: [PortfolioTransactionDTO]
    var diagnosis: PortfolioAiDiagnosisDTO?
    var diagnosisHistory: [PortfolioDiagnosisSummaryDTO]
    let marketContext: PortfolioMarketContextDTO
    let cache: PortfolioCacheMetaDTO?

    var brokerDisconnectionLabel: String? {
        guard configured, connections.contains(where: \.disabled) else { return nil }
        return connections.allSatisfy(\.disabled) ? "已断开" : "部分断开"
    }
}

struct PortfolioDiagnoseResponseDTO: Decodable, Equatable, Sendable {
    let diagnosis: PortfolioAiDiagnosisDTO
    let diagnosisHistory: [PortfolioDiagnosisSummaryDTO]
    let retrievedAt: String
    let partialFailures: [PortfolioPartialFailureDTO]
}

// MARK: - Holdings Analytics & Presentation Helpers

enum PortfolioHoldingsFilter: String, CaseIterable, Identifiable, Sendable {
    case all = "全部"
    case stock = "个股"
    case etf = "ETF"
    case option = "期权"
    case grouped = "按标的"

    var id: String { rawValue }
}

enum PortfolioHoldingsSort: String, CaseIterable, Identifiable, Sendable {
    case weight = "按仓位"
    case pnl = "按盈亏"
    case dayChange = "按今日"
    case symbol = "按代码"

    var id: String { rawValue }
}

struct PortfolioAllocationBucket: Identifiable, Equatable, Sendable {
    enum Kind: String, Sendable {
        case stock
        case etf
        case option
        case other
        case cash
    }

    let kind: Kind
    let label: String
    let weightPct: Double
    let baseAmount: Double

    var id: String { kind.rawValue }
}

struct PortfolioUnderlyingGroup: Identifiable, Equatable, Sendable {
    let ticker: String
    let displayName: String?
    let isETF: Bool
    let isIndividualStock: Bool
    let researchLink: PortfolioResearchLinkDTO?
    let legs: [PortfolioPositionDTO]
    let equityShares: Double
    let optionLegsCount: Int
    let netOptionContracts: Double
    let totalOptionNotionalBase: Double?
    let netBaseMarketValue: Double
    let netWeightPct: Double
    let totalBaseUnrealizedPnl: Double?
    let totalBaseUnrealizedPnlPct: Double?
    let totalBaseDayPnl: Double?
    let weightedDayChangePct: Double?

    var id: String { ticker }
    var isShort: Bool { netWeightPct < -0.05 || netBaseMarketValue < -0.01 }
}

struct PortfolioNotionalSummary: Equatable, Sendable {
    let grossNotionalBase: Double
    let grossNotionalRatio: Double
    let directionalNetNotionalBase: Double
    let directionalNetPct: Double
    let optionNotionalBaseAbs: Double
    let shortOptionNotionalBaseAbs: Double

    var hasOptionOverlay: Bool { optionNotionalBaseAbs > 0.01 }
}

struct PortfolioRiskLookthroughItem: Identifiable, Equatable, Sendable {
    let ticker: String
    let displayName: String?
    let isETF: Bool
    let isIndividualStock: Bool
    let sector: String?
    let researchLink: PortfolioResearchLinkDTO?
    let legs: [PortfolioPositionDTO]
    let equityShares: Double
    let equityBaseAbs: Double
    let optionPremiumBaseAbs: Double
    let bookBaseExposure: Double
    let bookWeightPct: Double
    let optionNotionalBaseAbs: Double
    let shortOptionNotionalBaseAbs: Double
    let effectiveNotionalBase: Double
    let effectiveWeightPct: Double
    let optionLegsCount: Int
    let netOptionContracts: Double
    let hasShortOption: Bool
    let hasShortEquity: Bool
    let primaryOptionContract: String?
    let nearestExpirationDate: String?
    let optionLeverageMultiple: Double?
    let crossCategoryOptionOverlayPct: Double

    var id: String { ticker }
    var hasOptionOverlay: Bool { optionNotionalBaseAbs > 0.01 }
    var hasEquityAndOptionStack: Bool { equityBaseAbs > 0.01 && optionNotionalBaseAbs > 0.01 }
}

@MainActor
enum PortfolioHoldingsMetrics {
    static func isOption(_ pos: PortfolioPositionDTO) -> Bool {
        pos.assetType.trimmingCharacters(in: .whitespacesAndNewlines).lowercased() == "option"
            || pos.optionDetails != nil
    }

    static func isShort(_ pos: PortfolioPositionDTO) -> Bool {
        pos.quantity < 0 || pos.estimatedBaseMarketValue < 0 || pos.weightPct < 0
    }

    static func fxRateToBase(for pos: PortfolioPositionDTO) -> Double {
        if let rate = pos.fxRateToBase, rate.isFinite, rate > 0 {
            return rate
        }
        if abs(pos.marketValue) > 0.01, pos.estimatedBaseMarketValue.isFinite {
            let inferred = abs(pos.estimatedBaseMarketValue / pos.marketValue)
            if inferred.isFinite, inferred > 0 {
                return inferred
            }
        }
        return 1.0
    }

    static func resolvedUnitPrice(for pos: PortfolioPositionDTO) -> Double? {
        if let price = pos.price, price.isFinite, price > 0 {
            return abs(price)
        }
        guard abs(pos.quantity) > 1e-9, pos.marketValue.isFinite else { return nil }
        let multiplier = isOption(pos) ? (pos.optionDetails?.multiplier ?? 100) : 1
        guard multiplier > 0 else { return nil }
        let computed = abs(pos.marketValue) / (abs(pos.quantity) * multiplier)
        return computed.isFinite && computed > 0 ? computed : nil
    }

    static func resolvedCostBasisUnit(for pos: PortfolioPositionDTO) -> Double? {
        if let cost = pos.costBasis, cost.isFinite, abs(cost) > 0 {
            return abs(cost)
        }
        guard let pnl = pos.unrealizedPnl, pnl.isFinite, abs(pos.quantity) > 1e-9 else { return nil }
        let totalCost = pos.marketValue - pnl
        let multiplier = isOption(pos) ? (pos.optionDetails?.multiplier ?? 100) : 1
        guard multiplier > 0 else { return nil }
        let unitCost = abs(totalCost) / (abs(pos.quantity) * multiplier)
        return unitCost.isFinite && unitCost > 0 ? unitCost : nil
    }

    static func resolvedUnrealizedPnlPct(for pos: PortfolioPositionDTO) -> Double? {
        if let pct = pos.unrealizedPnlPct, pct.isFinite {
            return pct
        }
        guard let pnl = pos.unrealizedPnl, pnl.isFinite else { return nil }
        let totalCost = pos.marketValue - pnl
        guard abs(totalCost) > 0.01 else { return nil }
        let pct = (pnl / abs(totalCost)) * 100
        return pct.isFinite ? pct : nil
    }

    static func totalUnrealizedPnl(_ positions: [PortfolioPositionDTO], base: String) -> Double? {
        guard !positions.isEmpty else { return nil }
        var sum = 0.0
        for position in positions {
            guard let pnl = position.unrealizedPnl, pnl.isFinite else { return nil }
            if position.currency == base { sum += pnl }
            else {
                guard position.fxRateUnavailable != true,
                      let rate = position.fxRateToBase, rate.isFinite, rate > 0,
                      rate != 1 || position.fxRateUnavailable == false else { return nil }
                sum += pnl * rate
            }
        }
        return sum.isFinite ? sum : nil
    }

    static func baseUnrealizedPnl(for pos: PortfolioPositionDTO) -> Double? {
        guard let pnl = pos.unrealizedPnl, pnl.isFinite else { return nil }
        return pnl * fxRateToBase(for: pos)
    }

    static func baseCostBasisTotal(for pos: PortfolioPositionDTO) -> Double? {
        guard let pnl = pos.unrealizedPnl, pnl.isFinite else { return nil }
        let nativeCost = abs(pos.marketValue - pnl)
        guard nativeCost > 0.01 else { return nil }
        return nativeCost * fxRateToBase(for: pos)
    }

    static func portfolioUnrealizedSummary(
        positions: [PortfolioPositionDTO]
    ) -> (basePnl: Double, pnlPct: Double?)? {
        var totalPnl: Double = 0
        var totalCost: Double = 0
        var hasPnl = false
        for pos in positions where !pos.cashEquivalent {
            if let pnl = baseUnrealizedPnl(for: pos) {
                totalPnl += pnl
                hasPnl = true
                if let cost = baseCostBasisTotal(for: pos) {
                    totalCost += cost
                }
            }
        }
        guard hasPnl else { return nil }
        let pct = totalCost > 0.01 ? (totalPnl / totalCost) * 100 : nil
        return (totalPnl, pct)
    }

    static func resolvedPositionDayChange(
        for pos: PortfolioPositionDTO,
        marketDailyByTicker: [String: LiveMarketDailyDTO] = [:]
    ) -> (nativePnl: Double?, basePnl: Double?, changePct: Double?) {
        let rate = fxRateToBase(for: pos)
        if pos.dayPnl != nil || pos.dayChangePct != nil {
            let native = pos.dayPnl
            let base = native.map { $0 * rate }
            return (native, base, pos.dayChangePct)
        }
        guard !pos.cashEquivalent, !isOption(pos) else {
            return (nil, nil, nil)
        }
        let ticker = SpontraStore.resolvedPositionTicker(pos)
        guard let daily = marketDailyByTicker[ticker],
              let live = daily.livePrice ?? daily.bars.last?.close,
              let prev = daily.previousClose,
              live.isFinite, prev.isFinite, live > 0, prev > 0 else {
            return (nil, nil, nil)
        }
        let r = (live - prev) / prev
        guard 1 + r > 0.01 else { return (nil, nil, nil) }
        let nativePnl = pos.marketValue * (r / (1 + r))
        let basePnl = pos.estimatedBaseMarketValue * (r / (1 + r))
        return (nativePnl, basePnl, r * 100)
    }

    @MainActor
    static func matchesFilter(
        _ pos: PortfolioPositionDTO,
        filter: PortfolioHoldingsFilter,
        excludedStockTickers: Set<String>
    ) -> Bool {
        switch filter {
        case .all, .grouped:
            return true
        case .stock:
            return !isOption(pos)
                && !pos.cashEquivalent
                && SpontraStore.isIndividualStockPosition(pos, excludedTickers: excludedStockTickers)
        case .etf:
            return !isOption(pos) && SpontraStore.isETFPosition(pos)
        case .option:
            return isOption(pos)
        }
    }

    @MainActor
    static func sortedPositions(
        _ positions: [PortfolioPositionDTO],
        by sort: PortfolioHoldingsSort,
        marketDailyByTicker: [String: LiveMarketDailyDTO] = [:]
    ) -> [PortfolioPositionDTO] {
        positions.sorted { lhs, rhs in
            switch sort {
            case .weight:
                let lw = abs(lhs.estimatedBaseMarketValue)
                let rw = abs(rhs.estimatedBaseMarketValue)
                if abs(lw - rw) > 0.01 { return lw > rw }
                return lhs.displaySymbol < rhs.displaySymbol
            case .pnl:
                let lp = baseUnrealizedPnl(for: lhs) ?? -.infinity
                let rp = baseUnrealizedPnl(for: rhs) ?? -.infinity
                if abs(lp - rp) > 0.01 { return lp > rp }
                return abs(lhs.estimatedBaseMarketValue) > abs(rhs.estimatedBaseMarketValue)
            case .dayChange:
                let ld = resolvedPositionDayChange(for: lhs, marketDailyByTicker: marketDailyByTicker).basePnl ?? -.infinity
                let rd = resolvedPositionDayChange(for: rhs, marketDailyByTicker: marketDailyByTicker).basePnl ?? -.infinity
                if abs(ld - rd) > 0.01 { return ld > rd }
                return abs(lhs.estimatedBaseMarketValue) > abs(rhs.estimatedBaseMarketValue)
            case .symbol:
                let lt = SpontraStore.resolvedPositionTicker(lhs)
                let rt = SpontraStore.resolvedPositionTicker(rhs)
                if lt != rt { return lt < rt }
                return lhs.displaySymbol < rhs.displaySymbol
            }
        }
    }

    @MainActor
    static func allocationBuckets(
        snapshot: PortfolioRiskSnapshotDTO,
        excludedStockTickers: Set<String>
    ) -> [PortfolioAllocationBucket] {
        let netEquity = max(snapshot.exposure.netEquity, 1)
        var stockBase: Double = 0
        var etfBase: Double = 0
        var optionBase: Double = 0
        var otherBase: Double = 0
        var cashEqBase: Double = 0

        for pos in snapshot.positions {
            let magnitude = abs(pos.estimatedBaseMarketValue)
            guard magnitude > 0.01 else { continue }
            if pos.cashEquivalent {
                cashEqBase += magnitude
            } else if isOption(pos) {
                optionBase += magnitude
            } else if SpontraStore.isETFPosition(pos) {
                etfBase += magnitude
            } else if SpontraStore.isIndividualStockPosition(pos, excludedTickers: excludedStockTickers) {
                stockBase += magnitude
            } else {
                otherBase += magnitude
            }
        }

        let explicitCashPct = max(0, snapshot.exposure.cashWeightPct)
        let explicitCashBase = snapshot.exposure.cashTotal
            ?? ((explicitCashPct / 100.0) * netEquity + cashEqBase)

        var buckets: [PortfolioAllocationBucket] = []
        func appendBucket(_ kind: PortfolioAllocationBucket.Kind, _ label: String, _ base: Double, pctOverride: Double? = nil) {
            let pct = pctOverride ?? ((base / netEquity) * 100.0)
            guard pct >= 0.15 || base >= 50 else { return }
            buckets.append(PortfolioAllocationBucket(kind: kind, label: label, weightPct: pct, baseAmount: base))
        }

        appendBucket(.stock, "个股", stockBase)
        appendBucket(.etf, "ETF", etfBase)
        appendBucket(.option, "期权", optionBase)
        appendBucket(.other, "其他", otherBase)
        appendBucket(
            .cash,
            "现金",
            explicitCashBase,
            pctOverride: snapshot.exposure.cashTotal == nil
                ? explicitCashPct + (cashEqBase / netEquity) * 100.0
                : nil
        )
        return buckets
    }

    @MainActor
    static func groupedByUnderlying(
        positions: [PortfolioPositionDTO],
        sort: PortfolioHoldingsSort,
        companiesByTicker: [String: HomeCompanyDTO] = [:],
        excludedStockTickers: Set<String> = [],
        marketDailyByTicker: [String: LiveMarketDailyDTO] = [:]
    ) -> [PortfolioUnderlyingGroup] {
        let grouped = Dictionary(grouping: positions) { pos in
            SpontraStore.resolvedPositionTicker(pos)
        }

        let groups: [PortfolioUnderlyingGroup] = grouped.compactMap { ticker, legs in
            guard !ticker.isEmpty else { return nil }
            let sortedLegs = legs.sorted { abs($0.estimatedBaseMarketValue) > abs($1.estimatedBaseMarketValue) }
            let isETF = sortedLegs.contains(where: SpontraStore.isETFPosition) || SpontraStore.isKnownETFTicker(ticker)
            let isStock = !isETF && sortedLegs.contains {
                SpontraStore.isIndividualStockPosition($0, excludedTickers: excludedStockTickers)
            }

            let companyName = companiesByTicker[ticker]?.displayName
                ?? sortedLegs.first(where: { !isOption($0) })?.description?.trimmedNonEmpty
                ?? sortedLegs.compactMap { $0.description?.trimmedNonEmpty }.first
                ?? HomeCompanyDTO.fallbackDisplayName(for: ticker)

            let researchLink = sortedLegs.compactMap(\.researchLink).first(where: \.covered)
                ?? sortedLegs.compactMap(\.researchLink).first

            var equityShares: Double = 0
            var optionLegsCount = 0
            var netOptionContracts: Double = 0
            var optionNotionalSum: Double = 0
            var hasOptionNotional = false
            var netBaseValue: Double = 0
            var netWeight: Double = 0
            var pnlSum: Double = 0
            var costSum: Double = 0
            var hasPnl = false
            var dayPnlSum: Double = 0
            var dayPriorValueSum: Double = 0
            var hasDay = false

            for leg in sortedLegs {
                if isOption(leg) {
                    optionLegsCount += 1
                    netOptionContracts += leg.quantity
                    if let notional = leg.optionDetails?.notionalValue, notional.isFinite {
                        optionNotionalSum += notional
                        hasOptionNotional = true
                    }
                } else {
                    equityShares += leg.quantity
                }
                netBaseValue += leg.estimatedBaseMarketValue
                netWeight += SpontraStore.signedWeightPct(for: leg)

                if let legPnl = baseUnrealizedPnl(for: leg) {
                    pnlSum += legPnl
                    hasPnl = true
                    if let legCost = baseCostBasisTotal(for: leg) {
                        costSum += legCost
                    }
                }

                let day = resolvedPositionDayChange(for: leg, marketDailyByTicker: marketDailyByTicker)
                if let baseDay = day.basePnl, baseDay.isFinite {
                    dayPnlSum += baseDay
                    dayPriorValueSum += max(0, abs(leg.estimatedBaseMarketValue) - baseDay)
                    hasDay = true
                }
            }

            let pnlPct = (hasPnl && costSum > 0.01) ? (pnlSum / costSum) * 100 : nil
            let dayPct = (hasDay && dayPriorValueSum > 0.01) ? (dayPnlSum / dayPriorValueSum) * 100 : nil

            return PortfolioUnderlyingGroup(
                ticker: ticker,
                displayName: companyName,
                isETF: isETF,
                isIndividualStock: isStock,
                researchLink: researchLink,
                legs: sortedLegs,
                equityShares: equityShares,
                optionLegsCount: optionLegsCount,
                netOptionContracts: netOptionContracts,
                totalOptionNotionalBase: hasOptionNotional ? optionNotionalSum : nil,
                netBaseMarketValue: netBaseValue,
                netWeightPct: netWeight,
                totalBaseUnrealizedPnl: hasPnl ? pnlSum : nil,
                totalBaseUnrealizedPnlPct: pnlPct,
                totalBaseDayPnl: hasDay ? dayPnlSum : nil,
                weightedDayChangePct: dayPct
            )
        }

        return groups.sorted { lhs, rhs in
            switch sort {
            case .weight:
                let lw = abs(lhs.netBaseMarketValue)
                let rw = abs(rhs.netBaseMarketValue)
                if abs(lw - rw) > 0.01 { return lw > rw }
                return lhs.ticker < rhs.ticker
            case .pnl:
                let lp = lhs.totalBaseUnrealizedPnl ?? -.infinity
                let rp = rhs.totalBaseUnrealizedPnl ?? -.infinity
                if abs(lp - rp) > 0.01 { return lp > rp }
                return abs(lhs.netBaseMarketValue) > abs(rhs.netBaseMarketValue)
            case .dayChange:
                let ld = lhs.totalBaseDayPnl ?? -.infinity
                let rd = rhs.totalBaseDayPnl ?? -.infinity
                if abs(ld - rd) > 0.01 { return ld > rd }
                return abs(lhs.netBaseMarketValue) > abs(rhs.netBaseMarketValue)
            case .symbol:
                return lhs.ticker < rhs.ticker
            }
        }
    }

    static func optionContractLabel(_ opt: PortfolioOptionDetailsDTO) -> String {
        let side = opt.optionType.lowercased() == "put" ? "Put" : "Call"
        guard let strike = opt.strikePrice, strike.isFinite else {
            return side
        }
        let strikeText = abs(strike.rounded() - strike) < 0.001
            ? String(format: "%.0f", strike)
            : String(format: "%.1f", strike)
        return "$\(strikeText) \(side)"
    }

    static func compactOptionContractCode(_ opt: PortfolioOptionDetailsDTO) -> String {
        let suffix = opt.optionType.lowercased() == "put" ? "P" : "C"
        guard let strike = opt.strikePrice, strike.isFinite else {
            return suffix
        }
        let strikeText = abs(strike.rounded() - strike) < 0.001
            ? String(format: "%.0f", strike)
            : String(format: "%.1f", strike)
        return "\(strikeText)\(suffix)"
    }

    static func resolvedOptionNotionalBase(for pos: PortfolioPositionDTO) -> Double {
        guard isOption(pos) else { return 0 }
        // Backend buildOptionDetails already converts notionalValue into baseCurrency
        if let notional = pos.optionDetails?.notionalValue, notional.isFinite, abs(notional) > 0.01 {
            return abs(notional)
        }
        let fx = fxRateToBase(for: pos)
        if let opt = pos.optionDetails, let strike = opt.strikePrice, strike.isFinite, strike > 0 {
            let mult = (opt.multiplier?.isFinite == true && (opt.multiplier ?? 0) > 0) ? (opt.multiplier ?? 100) : 100
            return abs(pos.quantity) * strike * mult * fx
        }
        return abs(pos.estimatedBaseMarketValue)
    }

    static func portfolioNotionalSummary(snapshot: PortfolioRiskSnapshotDTO) -> PortfolioNotionalSummary {
        let netEquity = max(snapshot.exposure.netEquity, 1)
        var grossNotional: Double = 0
        var directionalNet: Double = 0
        var optionNotionalAbs: Double = 0
        var shortOptionNotionalAbs: Double = 0

        for pos in snapshot.positions where !pos.cashEquivalent {
            if isOption(pos) {
                let notionalAbs = resolvedOptionNotionalBase(for: pos)
                guard notionalAbs > 0.01 else { continue }
                grossNotional += notionalAbs
                optionNotionalAbs += notionalAbs

                let shortLeg = isShort(pos)
                if shortLeg {
                    shortOptionNotionalAbs += notionalAbs
                }
                let isPut = pos.optionDetails?.optionType.lowercased() == "put"
                // Long Call / Short Put -> positive directional notional; Short Call / Long Put -> negative
                let directionalSign: Double = (isPut == shortLeg) ? 1.0 : -1.0
                directionalNet += directionalSign * notionalAbs
            } else {
                let baseAbs = abs(pos.estimatedBaseMarketValue)
                guard baseAbs > 0.01 else { continue }
                grossNotional += baseAbs
                directionalNet += isShort(pos) ? -baseAbs : baseAbs
            }
        }

        if grossNotional < 0.01 {
            grossNotional = max(0, snapshot.exposure.grossExposure)
            directionalNet = snapshot.exposure.netExposure ?? snapshot.exposure.grossExposure
        }

        return PortfolioNotionalSummary(
            grossNotionalBase: grossNotional,
            grossNotionalRatio: grossNotional / netEquity,
            directionalNetNotionalBase: directionalNet,
            directionalNetPct: (directionalNet / netEquity) * 100.0,
            optionNotionalBaseAbs: optionNotionalAbs,
            shortOptionNotionalBaseAbs: shortOptionNotionalAbs
        )
    }

    @MainActor
    static func riskLookthroughItems(
        accountPositions: [PortfolioPositionDTO],
        filter: PortfolioHoldingsFilter,
        netEquity: Double,
        companiesByTicker: [String: HomeCompanyDTO] = [:],
        excludedStockTickers: Set<String> = []
    ) -> [PortfolioRiskLookthroughItem] {
        let safeEquity = max(netEquity, 1)

        // Precompute full-account option notional per underlying so even filtered views preserve overlay context
        var accountOptionNotionalByTicker: [String: Double] = [:]
        for pos in accountPositions where !pos.cashEquivalent && isOption(pos) {
            let ticker = SpontraStore.resolvedPositionTicker(pos)
            accountOptionNotionalByTicker[ticker, default: 0] += resolvedOptionNotionalBase(for: pos)
        }

        let filtered = accountPositions.filter { pos in
            !pos.cashEquivalent && matchesFilter(pos, filter: filter, excludedStockTickers: excludedStockTickers)
        }

        let grouped = Dictionary(grouping: filtered) { pos in
            SpontraStore.resolvedPositionTicker(pos)
        }

        let items: [PortfolioRiskLookthroughItem] = grouped.compactMap { ticker, legs in
            guard !ticker.isEmpty else { return nil }
            let sortedLegs = legs.sorted { lhs, rhs in
                let lExp = isOption(lhs) ? resolvedOptionNotionalBase(for: lhs) : abs(lhs.estimatedBaseMarketValue)
                let rExp = isOption(rhs) ? resolvedOptionNotionalBase(for: rhs) : abs(rhs.estimatedBaseMarketValue)
                return lExp > rExp
            }

            let isETF = sortedLegs.contains(where: SpontraStore.isETFPosition) || SpontraStore.isKnownETFTicker(ticker)
            let isStock = !isETF && sortedLegs.contains {
                SpontraStore.isIndividualStockPosition($0, excludedTickers: excludedStockTickers)
            }
            let companyName = companiesByTicker[ticker]?.displayName
                ?? sortedLegs.first(where: { !isOption($0) })?.description?.trimmedNonEmpty
                ?? sortedLegs.compactMap { $0.description?.trimmedNonEmpty }.first
                ?? HomeCompanyDTO.fallbackDisplayName(for: ticker)

            let sector = sortedLegs.compactMap { $0.sector?.trimmedNonEmpty }.first
            let researchLink = sortedLegs.compactMap(\.researchLink).first(where: \.covered)
                ?? sortedLegs.compactMap(\.researchLink).first

            var equityShares: Double = 0
            var equityBaseAbs: Double = 0
            var optionPremiumAbs: Double = 0
            var optionNotionalAbs: Double = 0
            var shortOptionNotionalAbs: Double = 0
            var optionLegsCount = 0
            var netOptionContracts: Double = 0
            var hasShortOption = false
            var hasShortEquity = false
            var primaryContract: String? = nil
            var expirations: [String] = []

            for leg in sortedLegs {
                if isOption(leg) {
                    optionLegsCount += 1
                    netOptionContracts += leg.quantity
                    let prem = abs(leg.estimatedBaseMarketValue)
                    let notional = resolvedOptionNotionalBase(for: leg)
                    optionPremiumAbs += prem
                    optionNotionalAbs += notional
                    if isShort(leg) {
                        hasShortOption = true
                        shortOptionNotionalAbs += notional
                    }
                    if let opt = leg.optionDetails {
                        if primaryContract == nil {
                            primaryContract = compactOptionContractCode(opt)
                        }
                        if !opt.expirationDate.isEmpty {
                            expirations.append(opt.expirationDate)
                        }
                    }
                } else {
                    equityShares += leg.quantity
                    equityBaseAbs += abs(leg.estimatedBaseMarketValue)
                    if isShort(leg) {
                        hasShortEquity = true
                    }
                }
            }

            let bookExposure = equityBaseAbs + optionPremiumAbs
            let effectiveNotional = equityBaseAbs + optionNotionalAbs
            let leverage: Double? = (optionPremiumAbs > 1 && optionNotionalAbs > optionPremiumAbs * 1.1)
                ? (optionNotionalAbs / optionPremiumAbs)
                : nil

            let totalAcctOpt = accountOptionNotionalByTicker[ticker] ?? 0
            let hiddenOptNotional = max(0, totalAcctOpt - optionNotionalAbs)
            let crossOverlayPct = (hiddenOptNotional / safeEquity) * 100.0

            return PortfolioRiskLookthroughItem(
                ticker: ticker,
                displayName: companyName,
                isETF: isETF,
                isIndividualStock: isStock,
                sector: sector,
                researchLink: researchLink,
                legs: sortedLegs,
                equityShares: equityShares,
                equityBaseAbs: equityBaseAbs,
                optionPremiumBaseAbs: optionPremiumAbs,
                bookBaseExposure: bookExposure,
                bookWeightPct: (bookExposure / safeEquity) * 100.0,
                optionNotionalBaseAbs: optionNotionalAbs,
                shortOptionNotionalBaseAbs: shortOptionNotionalAbs,
                effectiveNotionalBase: effectiveNotional,
                effectiveWeightPct: (effectiveNotional / safeEquity) * 100.0,
                optionLegsCount: optionLegsCount,
                netOptionContracts: netOptionContracts,
                hasShortOption: hasShortOption,
                hasShortEquity: hasShortEquity,
                primaryOptionContract: primaryContract,
                nearestExpirationDate: expirations.sorted().first,
                optionLeverageMultiple: leverage,
                crossCategoryOptionOverlayPct: crossOverlayPct
            )
        }

        return items.sorted { lhs, rhs in
            if abs(lhs.effectiveNotionalBase - rhs.effectiveNotionalBase) > 0.01 {
                return lhs.effectiveNotionalBase > rhs.effectiveNotionalBase
            }
            if lhs.hasShortOption != rhs.hasShortOption {
                return lhs.hasShortOption
            }
            return lhs.ticker < rhs.ticker
        }
    }
}

#if DEBUG
enum PortfolioPreviewFixtures {
    static func dashboard(named name: String) -> PortfolioDashboardDTO? {
        switch name {
        case "syncing": syncing
        case "populated", "limits": populated
        case "disconnected": makePopulated(disabled: true)
        default: nil
        }
    }

    static let syncing = PortfolioDashboardDTO(
        configured: true,
        retrievedAt: "2026-12-08T16:20:00.000Z",
        baseCurrency: "USD",
        fxNote: "多币种已按预设参考汇率折算为 USD（仅作聚合估算参考）",
        partialFailures: [],
        connections: [
            PortfolioConnectionDTO(
                connectionId: "conn-ibkr-flex",
                brokerageSlug: "INTERACTIVE-BROKERS-FLEX",
                brokerageName: "Interactive Brokers",
                connectionType: "read",
                disabled: false,
                accountsCount: 0
            ),
        ],
        accounts: [],
        snapshot: nil,
        recentOrders: [],
        transactions: [],
        diagnosis: nil,
        diagnosisHistory: [],
        marketContext: PortfolioMarketContextDTO(
            macroRegime: "goldilocks",
            liquidityRegime: "neutral_mixed"
        ),
        cache: nil
    )

    static let populated = makePopulated(disabled: false)

    static let positionLimits = [
        UserRiskGuardrailDTO(
            ruleId: "preview-single", kind: "max_single_weight", ticker: nil, label: "单票仓位上限",
            threshold: 25, unit: "pct", enabled: true, lastState: "breached", lastObservedValue: 36.2
        ),
        UserRiskGuardrailDTO(
            ruleId: "preview-orcl", kind: "max_underlying_weight", ticker: "ORCL", label: "ORCL 含期权上限",
            threshold: 5, unit: "pct", enabled: true, lastState: "ok", lastObservedValue: 3.1
        )
    ]

    private static func makePopulated(disabled: Bool) -> PortfolioDashboardDTO {
        let diag = PortfolioAiDiagnosisDTO(
            createdAt: "2026-12-08T16:21:00.000Z",
            model: "deepseek-reasoner",
            riskRating: "moderate",
            headline: "半导体单一敞口偏高，整体杠杆与保证金安全边际充足",
            summary: "当前组合净资产约 20 万美元，NVDA 正股与看涨期权叠加后真实标的集中度偏高，但现金储备与维持保证金缓冲充裕。",
            topRisks: [
                PortfolioDiagnosisRiskDTO(
                    severity: "high",
                    title: "单一标的与期权 Delta 叠加集中",
                    detail: "NVDA 正股与 2027 年 Call 名义敞口合计占比超过 45%，若半导体板块波动加剧将放大组合回撤。"
                ),
                PortfolioDiagnosisRiskDTO(
                    severity: "medium",
                    title: "科技成长风格高 Beta 共振",
                    detail: "QQQ 与 NVDA 因子相关性较高，市场风险偏好回撤时缺乏非相关资产对冲。"
                ),
            ],
            optionAndMarginReview: "当前杠杆率约 0.90x，维持保证金缓冲充足，短中期无强平风险。",
            valuationAlignmentNotes: "",
            suggestedActions: [
                PortfolioDiagnosisActionDTO(
                    priority: "p1",
                    action: "控制 NVDA 看涨期权滚仓名义杠杆上限",
                    rationale: "避免单票事件波动突破净资产 50% 等效敞口阈值。"
                ),
                PortfolioDiagnosisActionDTO(
                    priority: "p2",
                    action: "保留当前高流动性美元/加元现金垫",
                    rationale: "在温和增长环境下兼顾波动缓冲与回调加仓弹性。"
                ),
            ]
        )

        return PortfolioDashboardDTO(
            configured: true,
            retrievedAt: "2026-12-08T16:20:00.000Z",
            baseCurrency: "USD",
            fxNote: "多币种已按预设参考汇率折算为 USD（仅作聚合估算参考）",
            partialFailures: [],
            connections: [
                PortfolioConnectionDTO(
                    connectionId: "conn-ibkr-1",
                    brokerageSlug: "INTERACTIVE-BROKERS-FLEX",
                    brokerageName: "Interactive Brokers",
                    connectionType: "read",
                    disabled: disabled,
                    accountsCount: 2
                ),
            ],
            accounts: [
                PortfolioAccountDTO(
                    accountId: "acct-margin-1",
                    brokerageName: "Interactive Brokers",
                    displayName: "IBKR Margin 主账户",
                    maskedNumber: "****8821",
                    cashOrMargin: "margin",
                    reportedNetValue: PortfolioCurrencyAmountDTO(currency: "USD", amount: 184500),
                    cashBalances: [PortfolioCurrencyAmountDTO(currency: "USD", amount: 28500)],
                    buyingPower: [PortfolioCurrencyAmountDTO(currency: "USD", amount: 92000)],
                    marginLoans: [PortfolioCurrencyAmountDTO(currency: "USD", amount: 12000)],
                    estimatedBaseNetValue: 184500,
                    allocationPct: 92.1,
                    positionsCount: 6,
                    balancesAsOf: "2026-12-08T16:10:00.000Z",
                    positionsAsOf: "2026-12-08T16:10:00.000Z",
                    isStale: false
                ),
                PortfolioAccountDTO(
                    accountId: "acct-cash-2",
                    brokerageName: "Interactive Brokers",
                    displayName: "IBKR 现金备用户",
                    maskedNumber: "****3309",
                    cashOrMargin: "cash",
                    reportedNetValue: PortfolioCurrencyAmountDTO(currency: "CAD", amount: 22000),
                    cashBalances: [PortfolioCurrencyAmountDTO(currency: "CAD", amount: 22000)],
                    buyingPower: [PortfolioCurrencyAmountDTO(currency: "CAD", amount: 22000)],
                    marginLoans: nil,
                    estimatedBaseNetValue: 15840,
                    allocationPct: 7.9,
                    positionsCount: 0,
                    balancesAsOf: "2026-12-08T16:10:00.000Z",
                    positionsAsOf: nil,
                    isStale: false
                ),
            ],
            snapshot: PortfolioRiskSnapshotDTO(
                positions: [
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:NVDA:0",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        ticker: "NVDA",
                        displaySymbol: "NVDA",
                        description: "NVIDIA Corporation",
                        assetType: "equity",
                        quantity: 420,
                        marketValue: 59850,
                        estimatedBaseMarketValue: 59850,
                        unrealizedPnl: 14406,
                        weightPct: 29.9,
                        currency: "USD",
                        sector: nil,
                        cashEquivalent: false,
                        optionDetails: nil,
                        researchLink: PortfolioResearchLinkDTO(
                            covered: true,
                            pricePosition: nil,
                            gapToBasePct: nil
                        ),
                        price: 142.50,
                        costBasis: 108.20,
                        unrealizedPnlPct: 31.7,
                        dayPnl: 1344,
                        dayChangePct: 2.30,
                        fxRateToBase: 1.0
                    ),
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:QQQ:1",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        ticker: "QQQ",
                        displaySymbol: "QQQ",
                        description: "Invesco QQQ Trust",
                        assetType: "etf",
                        quantity: 140,
                        marketValue: 72520,
                        estimatedBaseMarketValue: 72520,
                        unrealizedPnl: 7420,
                        weightPct: 36.2,
                        currency: "USD",
                        sector: "指数与 ETF",
                        cashEquivalent: false,
                        optionDetails: nil,
                        researchLink: nil,
                        price: 518.00,
                        costBasis: 465.00,
                        unrealizedPnlPct: 11.4,
                        dayPnl: 695,
                        dayChangePct: 0.97,
                        fxRateToBase: 1.0
                    ),
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:DRAM:1",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        ticker: "DRAM",
                        displaySymbol: "DRAM",
                        description: "Roundhill Memory ETF",
                        assetType: "etf",
                        quantity: 260,
                        marketValue: 12800,
                        estimatedBaseMarketValue: 12800,
                        unrealizedPnl: 1920,
                        weightPct: 6.4,
                        currency: "USD",
                        sector: "指数与 ETF",
                        cashEquivalent: false,
                        optionDetails: nil,
                        researchLink: nil,
                        price: 49.23,
                        costBasis: 41.85,
                        unrealizedPnlPct: 17.6,
                        dayPnl: 160,
                        dayChangePct: 1.27,
                        fxRateToBase: 1.0
                    ),
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:NVDA:2",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        ticker: "NVDA",
                        displaySymbol: "NVDA 270115C150",
                        description: nil,
                        assetType: "option",
                        quantity: 3,
                        marketValue: 4260,
                        estimatedBaseMarketValue: 4260,
                        unrealizedPnl: 810,
                        weightPct: 2.1,
                        currency: "USD",
                        sector: nil,
                        cashEquivalent: false,
                        optionDetails: PortfolioOptionDetailsDTO(
                            underlyingTicker: "NVDA",
                            optionType: "call",
                            strikePrice: 150,
                            expirationDate: "2027-01-15",
                            multiplier: 100,
                            notionalValue: 42750
                        ),
                        researchLink: nil,
                        price: 14.20,
                        costBasis: 11.50,
                        unrealizedPnlPct: 23.5,
                        fxRateToBase: 1.0
                    ),
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:ORCL:1",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        ticker: "ORCL",
                        displaySymbol: "ORCL 270115C180",
                        description: nil,
                        assetType: "option",
                        quantity: 5,
                        marketValue: 6200,
                        estimatedBaseMarketValue: 6200,
                        unrealizedPnl: 1250,
                        weightPct: 3.1,
                        currency: "USD",
                        sector: nil,
                        cashEquivalent: false,
                        optionDetails: PortfolioOptionDetailsDTO(
                            underlyingTicker: "ORCL",
                            optionType: "call",
                            strikePrice: 180,
                            expirationDate: "2027-01-15",
                            multiplier: 100,
                            notionalValue: 86500
                        ),
                        researchLink: nil,
                        price: 12.40,
                        costBasis: 9.90,
                        unrealizedPnlPct: 25.3,
                        fxRateToBase: 1.0
                    ),
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:MSFT:1",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        ticker: "MSFT",
                        displaySymbol: "MSFT 270115C460",
                        description: nil,
                        assetType: "option",
                        quantity: -2,
                        marketValue: -3200,
                        estimatedBaseMarketValue: -3200,
                        unrealizedPnl: 640,
                        weightPct: -1.6,
                        currency: "USD",
                        sector: nil,
                        cashEquivalent: false,
                        optionDetails: PortfolioOptionDetailsDTO(
                            underlyingTicker: "MSFT",
                            optionType: "call",
                            strikePrice: 460,
                            expirationDate: "2027-01-15",
                            multiplier: 100,
                            notionalValue: -88400
                        ),
                        researchLink: nil,
                        price: 16.00,
                        costBasis: 19.20,
                        unrealizedPnlPct: 16.7,
                        fxRateToBase: 1.0
                    ),
                ],
                exposure: PortfolioExposureDTO(
                    netEquity: 200340,
                    grossExposure: 179380,
                    cashWeightPct: 22.1,
                    dayPnl: 2199,
                    dayChangePct: 1.11,
                    top1WeightPct: 36.2,
                    top5WeightPct: 68.2,
                    factorExposures: ["portfolio_beta": 1.38],
                    netExposure: 152430,
                    cashTotal: 44340
                ),
                margin: PortfolioMarginDTO(
                    excessLiquidity: 155220,
                    leverageRatio: 0.90,
                    status: "healthy",
                    marginDebt: 12000
                ),
                stressTests: [
                    PortfolioStressTestDTO(
                        scenarioId: "market_pullback_15",
                        label: "大盘温和回调 −15%",
                        estimatedDrawdownPct: -14.7,
                        estimatedPnl: -29484
                    ),
                    PortfolioStressTestDTO(
                        scenarioId: "growth_tech_25",
                        label: "高弹性成长回撤 −25%",
                        estimatedDrawdownPct: -21.8,
                        estimatedPnl: -43660
                    ),
                    PortfolioStressTestDTO(
                        scenarioId: "systemic_crash_30",
                        label: "系统性流动性冲击 −30%",
                        estimatedDrawdownPct: -26.6,
                        estimatedPnl: -53240
                    ),
                    PortfolioStressTestDTO(
                        scenarioId: "rates_up_vol_spike",
                        label: "利率上行 +100bp 与波动率飙升",
                        estimatedDrawdownPct: -5.6,
                        estimatedPnl: -11280
                    ),
                ]
            ),
            recentOrders: [
                PortfolioRecentOrderDTO(
                    orderId: "ord-101",
                    accountName: "IBKR Margin 主账户",
                    status: "EXECUTED",
                    action: "BUY",
                    symbol: "NVDA",
                    orderType: "LIMIT",
                    totalQuantity: 50,
                    filledQuantity: 50,
                    timePlaced: "2026-12-08T15:10:00Z",
                    executionPrice: 141.80,
                    currency: "USD"
                ),
            ],
            transactions: [
                PortfolioTransactionDTO(
                    transactionId: "tx-501",
                    accountName: "IBKR Margin 主账户",
                    type: "BUY",
                    date: "2026-12-08T15:12:00Z",
                    description: "Bought 50 NVDA @ 141.80",
                    symbol: "NVDA",
                    amount: -7091,
                    currency: "USD",
                    units: 50,
                    price: 141.80
                ),
            ],
            diagnosis: diag,
            diagnosisHistory: [
                PortfolioDiagnosisSummaryDTO(
                    diagnosisId: "diag-20261208-1",
                    headline: diag.headline,
                    createdAt: diag.createdAt
                ),
                PortfolioDiagnosisSummaryDTO(
                    diagnosisId: "diag-20261201-0",
                    headline: "上期复盘：半导体权重略高，现金缓冲良好",
                    createdAt: "2026-12-01T16:01:00.000Z"
                ),
            ],
            marketContext: PortfolioMarketContextDTO(
                macroRegime: "goldilocks",
                liquidityRegime: "neutral_mixed"
            ),
            cache: nil
        )
    }
}
#endif
