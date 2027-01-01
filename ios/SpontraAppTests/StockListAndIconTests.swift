import Foundation
import Testing
import UIKit
@testable import Spontra

@MainActor
struct StockListAndIconTests {
    private func position(
        id: String,
        ticker: String,
        displaySymbol: String? = nil,
        description: String? = nil,
        assetType: String = "equity",
        quantity: Double = 10,
        value: Double = 1000,
        weight: Double = 5,
        sector: String? = nil,
        cashEquivalent: Bool = false,
        optionUnderlying: String? = nil
    ) -> PortfolioPositionDTO {
        PortfolioPositionDTO(
            positionId: id,
            accountId: "acct-1",
            accountName: "IBKR",
            ticker: ticker,
            displaySymbol: displaySymbol ?? ticker,
            description: description,
            assetType: assetType,
            quantity: quantity,
            marketValue: value,
            estimatedBaseMarketValue: value,
            unrealizedPnl: 100,
            weightPct: weight,
            currency: "USD",
            sector: sector,
            cashEquivalent: cashEquivalent,
            optionDetails: optionUnderlying.map {
                PortfolioOptionDetailsDTO(
                    underlyingTicker: $0,
                    optionType: "call",
                    strikePrice: 100,
                    expirationDate: "2027-01-15"
                )
            },
            researchLink: nil
        )
    }

    @Test func accountTotalsUseTheSameBaseCurrencyAndDistinguishMissingDebt() throws {
        let sample = #"{"accountId":"a","brokerageName":"demo","displayName":"test","maskedNumber":"", "cashOrMargin":"margin","reportedNetValue":{"currency":"CAD","amount":50000},"estimatedBaseNetValue":35000,"cashBalances":[{"currency":"USD","amount":2000},{"currency":"CAD","amount":10000}],"marginLoans":[{"currency":"USD","amount":1500},{"currency":"USD","amount":3500}],"positionsCount":1,"isStale":false}"#
        func amounts(_ s: String) throws -> PortfolioAccountDTO.Liquidity {
            try JSONDecoder().decode(PortfolioAccountDTO.self, from: Data(s.utf8)).liquidity(base: "USD")
        }
        let values = try amounts(sample)
        #expect(values.cash == 9000 && values.debt == 5000)
        #expect(values.cashRatio == 9000.0 / 35000 && values.debtRatio == 5000.0 / 35000)
        #expect(try amounts(sample.replacingOccurrences(of: "marginLoans", with: "missing")).debt == nil)
        #expect(try amounts(sample.replacingOccurrences(of: "35000", with: "0")).debtRatio == nil)
    }

    @Test func overviewConvertsEachLegOrHidesIncompleteTotals() throws {
        let native = position(id: "usd", ticker: "X")
        let raw = String(decoding: try JSONEncoder().encode(native), as: UTF8.self)
            .replacingOccurrences(of: "USD", with: "CAD")
        var foreign = try JSONDecoder().decode(PortfolioPositionDTO.self, from: Data(raw.utf8))
        #expect(PortfolioHoldingsMetrics.totalUnrealizedPnl([foreign], base: "USD") == nil)
        foreign.fxRateToBase = 0.7
        #expect(PortfolioHoldingsMetrics.totalUnrealizedPnl([foreign], base: "USD") == 70)
        let loss = try JSONDecoder().decode(PortfolioPositionDTO.self, from: Data(raw
            .replacingOccurrences(of: "CAD", with: "USD")
            .replacingOccurrences(of: "\"unrealizedPnl\":100", with: "\"unrealizedPnl\":-20").utf8))
        #expect(PortfolioHoldingsMetrics.totalUnrealizedPnl([foreign, loss], base: "USD") == 50)
    }

    @Test func excludesETFsAndNonStockAssetsFromHeldStockListsWhileKeepingIndividualStocks() {
        let positions: [PortfolioPositionDTO] = [
            position(id: "1", ticker: "NVDA", description: "NVIDIA Corporation", assetType: "equity", value: 30_000, weight: 30),
            position(id: "2", ticker: "AAPL", description: "Apple Inc.", assetType: "equity", value: 18_000, weight: 18),
            position(id: "3", ticker: "QQQ", description: "Invesco QQQ Trust", assetType: "etf", value: 25_000, weight: 25, sector: "指数与 ETF"),
            position(id: "4", ticker: "DRAM", description: "Roundhill Memory ETF", assetType: "other", value: 12_000, weight: 12),
            position(id: "5", ticker: "SLV", description: "iShares Silver Trust", assetType: "equity", value: 9_000, weight: 9),
            position(id: "6", ticker: "SGOV", description: "iShares 0-3 Month Treasury Bond ETF", assetType: "equity", value: 8_000, weight: 8),
            position(id: "7", ticker: "QQQ", displaySymbol: "QQQ 270115C500", assetType: "option", value: 3_000, weight: 3, optionUnderlying: "QQQ"),
            position(id: "8", ticker: "CUSTOMETF", description: "Custom Commodity Basket", assetType: "etf", value: 5_000, weight: 5),
            position(id: "9", ticker: "CUSTOMETF", displaySymbol: "CUSTOMETF 270115C50", assetType: "option", value: 1_000, weight: 1, optionUnderlying: "CUSTOMETF"),
            position(id: "10", ticker: "ORCL", displaySymbol: "ORCL 270115C180", assetType: "option", value: 6_000, weight: 6, optionUnderlying: "ORCL"),
            position(id: "11", ticker: "DLR", description: "Digital Realty Trust, Inc.", assetType: "equity", value: 4_000, weight: 4),
            position(id: "12", ticker: "SPAXX", description: "Fidelity Government Money Market", assetType: "equity", value: 5_000, weight: 5, cashEquivalent: true),
            position(id: "13", ticker: "BTC", description: "Bitcoin", assetType: "crypto", value: 2_000, weight: 2)
        ]

        let excluded = SpontraStore.nonIndividualStockTickers(in: positions)
        #expect(excluded.contains("QQQ"))
        #expect(excluded.contains("DRAM"))
        #expect(excluded.contains("SLV"))
        #expect(excluded.contains("SGOV"))
        #expect(excluded.contains("CUSTOMETF"))
        #expect(excluded.contains("SPAXX"))
        #expect(excluded.contains("BTC"))
        #expect(!excluded.contains("NVDA"))
        #expect(!excluded.contains("AAPL"))
        #expect(!excluded.contains("ORCL"))
        #expect(!excluded.contains("DLR"))

        let keptTickers = positions
            .filter { SpontraStore.isIndividualStockPosition($0, excludedTickers: excluded) }
            .map(SpontraStore.resolvedPositionTicker)
        #expect(keptTickers == ["NVDA", "AAPL", "ORCL", "DLR"])
    }

    @Test func sidebarAndWatchlistOnlyRetainIndividualStocks() {
        let store = SpontraStore()
        store.companies = [
            HomeCompanyDTO(ticker: "NVDA", name: "NVIDIA Corporation", nameZh: nil, aliases: nil, latestPeriod: nil, revenue: nil),
            HomeCompanyDTO(ticker: "ORCL", name: "Oracle Corporation", nameZh: nil, aliases: nil, latestPeriod: nil, revenue: nil),
            HomeCompanyDTO(ticker: "MSFT", name: "Microsoft Corporation", nameZh: nil, aliases: nil, latestPeriod: nil, revenue: nil)
        ]
        #if DEBUG
        store.debugPortfolioDashboard = PortfolioPreviewFixtures.populated
        #endif

        let equityTickers = store.portfolioEquityTickers
        #expect(equityTickers.contains("NVDA"))
        #expect(equityTickers.contains("ORCL"))
        #expect(equityTickers.contains("MSFT"))
        #expect(!equityTickers.contains("QQQ"))
        #expect(!equityTickers.contains("DRAM"))

        let sidebarTickers = store.sidebarCompanies.map(\.company.ticker)
        #expect(!sidebarTickers.contains("QQQ"))
        #expect(!sidebarTickers.contains("DRAM"))

        let filteredWatchlist = SpontraStore.filterIndividualStockWatchlist(
            ["nvda", "QQQ", "DRAM", "SLV", "SGOV", "AAPL", "CUSTOMETF", "NVDA"],
            coveredTickers: ["NVDA"],
            excludedPortfolioTickers: ["CUSTOMETF"]
        )
        #expect(filteredWatchlist == ["NVDA", "AAPL"])
    }

    private func weightRule(
        _ limit: Double, ticker: String? = nil, kind: String = "max_single_weight", enabled: Bool = true
    ) -> UserRiskGuardrailDTO {
        UserRiskGuardrailDTO(
            ruleId: "\(kind)-\(ticker ?? "all")-\(limit)", kind: kind, ticker: ticker,
            label: "", threshold: limit, unit: "pct", enabled: enabled, lastState: "ok", lastObservedValue: nil
        )
    }

    #if DEBUG
    @Test func sidebarUsesCombinedHoldingsWithoutInventingLimitsOrWatchlistPositions() throws {
        let store = SpontraStore()
        store.debugPortfolioDashboard = PortfolioPreviewFixtures.populated
        let positions = SidebarPositions(weights: store.portfolioWeightByTicker, guardrails: [
            weightRule(10, ticker: "AAPL"), weightRule(5, enabled: false), weightRule(15, kind: "min_cash_pct")
        ]).byTicker

        let nvda = try #require(positions["NVDA"])
        #expect(nvda.weightPct == 32) // 29.9% 正股 + 2.1% 期权
        #expect(nvda.limitPct == nil)
        #expect(!nvda.isOverLimit)
        #expect(positions["MSFT"]?.weightPct == -1.6)
        #expect(positions["AAPL"] == nil)
        #expect(positions["QQQ"] == nil)
    }
    #endif

    @Test func sidebarAppliesTheStrictestEnabledLimitAndOnlyMarksExcess() throws {
        let positions = SidebarPositions(
            weights: ["NVDA": 8.01, "ORCL": 10, "MSFT": 0.01, "AMD": 0],
            guardrails: [
                weightRule(10), weightRule(8, ticker: "NVDA"), weightRule(12, ticker: "ORCL"),
                weightRule(0, ticker: "MSFT"), weightRule(0, ticker: "AMD")
            ]
        ).byTicker
        let nvda = try #require(positions["NVDA"])
        #expect(nvda.limitPct == 8)
        #expect(nvda.isOverLimit)
        #expect(nvda.accessibilityDescription.contains("超"))
        #expect(positions["ORCL"]?.limitPct == 10)
        #expect(positions["ORCL"]?.isOverLimit == false)
        #expect(positions["MSFT"]?.isOverLimit == true)
        #expect(positions["AMD"]?.isOverLimit == false)
    }

    @Test func sidebarComparesShortMagnitudeOnlyAgainstAbsoluteExposureLimits() throws {
        let weights = ["MSFT": -4.0]
        let single = weightRule(1, ticker: "MSFT")
        let short = try #require(SidebarPositions(weights: weights, guardrails: [single]).byTicker["MSFT"])
        #expect(short.limitPct == nil)
        #expect(short.accessibilityDescription.contains("空头"))
        let underlying = weightRule(3, ticker: "MSFT", kind: "max_underlying_weight")
        for rule in [weightRule(3), underlying] {
            let row = try #require(SidebarPositions(weights: weights, guardrails: [single, rule]).byTicker["MSFT"])
            #expect(row.weightPct == -4)
            #expect(row.limitPct == 3)
            #expect(row.isOverLimit)
        }
    }

    @Test func sidebarUsesTheSameRoundingBasisAsEachGuardrail() {
        // 逐笔取整后相加与合并市值后再取整可能相差 0.01 个百分点。
        func breached(_ rule: UserRiskGuardrailDTO) -> Bool? {
            SidebarPositions(
                weights: ["NVDA": 0.1 + 0.2],
                underlyingExposures: [PortfolioUnderlyingExposureDTO(ticker: "NVDA", weightPct: 0.31)],
                guardrails: [rule]
            ).byTicker["NVDA"]?.isOverLimit
        }
        #expect(breached(weightRule(0.3, ticker: "NVDA")) == false)
        #expect(breached(weightRule(0.3)) == true)
        #expect(breached(weightRule(0.3, ticker: "NVDA", kind: "max_underlying_weight")) == true)
    }

    @Test func sidebarPreservesNetDirectionWhenRoundedLegsCancel() throws {
        let positions = SidebarPositions(
            weights: ["NVDA": 0, "MSFT": 0.3 - 0.2 - 0.1],
            underlyingExposures: [.init(ticker: "NVDA", weightPct: 0.01, combinedValue: -3)],
            guardrails: [weightRule(8, ticker: "MSFT")]
        )
        let short = try #require(positions.byTicker["NVDA"])
        #expect(short.weightPct == -0.01)
        #expect(short.limitPct == nil)
        #expect(positions.byTicker["MSFT"]?.limitPct == 8)
    }

    @Test func sidebarScaleIncludesLimitsAndLeveragedPositions() {
        let empty = SidebarPositions(weights: [:], guardrails: [])
        #expect(empty.byTicker.isEmpty)
        #expect(empty.scaleMax == 1)
        #expect(SidebarPositions(weights: ["A": 3], guardrails: [weightRule(35)]).scaleMax == 35)
        let sample = SidebarPositions(weights: ["NVDA": 32, "AAPL": 12], guardrails: [weightRule(25)])
        #expect(sample.scaleMax == 35)
        #expect(sample.byTicker["AAPL"]?.weightPct == 12)
        let leveraged = SidebarPositions(weights: ["A": 120, "B": -135], guardrails: [weightRule(25)])
        #expect(leveraged.scaleMax >= 135)
    }

    @Test func iconNormalizationVariantsAndFallbackURLsCoverEdgeCases() {
        #expect(TickerIconCache.normalizedKey(" nvda ") == "NVDA")
        #expect(TickerIconCache.normalizedKey("aapl:us") == "AAPL")
        #expect(TickerIconCache.normalizedKey("msft.us") == "MSFT")
        #expect(TickerIconCache.normalizedKey("brk/b") == "BRK.B")
        #expect(TickerIconCache.normalizedKey("brk b") == "BRK.B")

        #expect(TickerIconCache.symbolVariants(for: "CWEN.A") == ["CWEN.A", "CWEN-A"])
        #expect(TickerIconCache.symbolVariants(for: "BRK-B") == ["BRK-B", "BRK.B"])
        #expect(TickerIconCache.symbolVariants(for: "SHOP.TO") == ["SHOP.TO"])

        let urls = TickerIconCache.candidateURLs(for: "CWEN.A").map(\.absoluteString)
        #expect(urls.first == "\(TickerIconCache.apiOrigin)/api/business/v1/companies/CWEN.A/logo")
        #expect(urls.count == 1)
        #expect(TickerIconCache.candidateURLs(for: "CWEN-A").map(\.absoluteString) == ["\(TickerIconCache.apiOrigin)/api/business/v1/companies/CWEN-A/logo"])
        #expect(TickerIconCache.candidateURLs(for: "invalid/ticker").isEmpty)
    }

    @Test func iconPresentationClassifierDistinguishesOpaqueDarkAndWhiteLogos() throws {
        func renderPNG(size: CGSize = CGSize(width: 64, height: 64), draw: (CGContext) -> Void) throws -> Data {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            format.opaque = false
            let renderer = UIGraphicsImageRenderer(size: size, format: format)
            let img = renderer.image { ctx in
                draw(ctx.cgContext)
            }
            return try #require(img.pngData())
        }

        // 1. Opaque full-bleed square icon (e.g. BRK.B / CRWV / bundled logos)
        let opaqueData = try renderPNG { ctx in
            ctx.setFillColor(UIColor.systemBlue.cgColor)
            ctx.fill(CGRect(x: 0, y: 0, width: 64, height: 64))
        }
        #expect(TickerIconCache.validatedAsset(from: opaqueData)?.presentation == .fullBleed)

        // 2. Pure white logo on transparent background (e.g. UBER / V / MRVL / ANET) -> must use dark surface
        let whiteTransparentData = try renderPNG { ctx in
            ctx.setFillColor(UIColor.white.cgColor)
            ctx.fill(CGRect(x: 16, y: 16, width: 32, height: 32))
        }
        #expect(TickerIconCache.validatedAsset(from: whiteTransparentData)?.presentation == .darkSurface)

        // 3. Dark/colored logo on transparent background (e.g. TSLA / AVGO / PLTR) -> must use light surface
        let coloredTransparentData = try renderPNG { ctx in
            ctx.setFillColor(UIColor.systemRed.cgColor)
            ctx.fill(CGRect(x: 16, y: 16, width: 32, height: 32))
        }
        #expect(TickerIconCache.validatedAsset(from: coloredTransparentData)?.presentation == .lightSurface)

        // 4. Completely transparent PNG -> rejected
        let emptyTransparentData = try renderPNG { _ in }
        #expect(TickerIconCache.validatedAsset(from: emptyTransparentData) == nil)

        // 5. Tiny 8x8 PNG -> rejected
        let tinyData = try renderPNG(size: CGSize(width: 8, height: 8)) { ctx in
            ctx.setFillColor(UIColor.black.cgColor)
            ctx.fill(CGRect(x: 0, y: 0, width: 8, height: 8))
        }
        #expect(TickerIconCache.validatedAsset(from: tinyData) == nil)
    }

    @Test func bundledLogosExistForAllCoreCoveredCompanies() {
        let bundled = ["AMZN", "AVGO", "CRWV", "GOOGL", "INTC", "IREN", "META", "MSFT", "NBIS", "NET", "NVDA", "ORCL", "SPCX", "TSLA"]
        for ticker in bundled {
            let asset = TickerIconCache.shared.cachedAsset(for: ticker)
            #expect(asset != nil, "Missing bundled logo for \(ticker)")
            #expect(asset?.isBundled == true, "Expected bundled logo for \(ticker)")
        }
    }

    @Test func portfolioHoldingsMetricsComputesFallbackPricesPnlAndUnderlyingGroups() {
        let dashboard = PortfolioPreviewFixtures.populated
        guard let snapshot = dashboard.snapshot else {
            Issue.record("Expected populated preview snapshot")
            return
        }

        // Legacy position without explicit price/costBasis/unrealizedPnlPct falls back cleanly for both long and short legs
        let legacyLong = position(id: "leg-long", ticker: "AAPL", quantity: 20, value: 4_400, weight: 10)
        #expect(PortfolioHoldingsMetrics.resolvedUnitPrice(for: legacyLong) == 220)
        #expect(PortfolioHoldingsMetrics.resolvedCostBasisUnit(for: legacyLong) == 215)
        let longPct = PortfolioHoldingsMetrics.resolvedUnrealizedPnlPct(for: legacyLong) ?? 0
        #expect(abs(longPct - (100.0 / 4_300.0 * 100.0)) < 0.01)

        let legacyShortOpt = PortfolioPositionDTO(
            positionId: "leg-short-opt",
            accountId: "acct-1",
            accountName: "IBKR",
            ticker: "MSFT",
            displaySymbol: "MSFT 270115C460",
            description: nil,
            assetType: "option",
            quantity: -2,
            marketValue: -3_200,
            estimatedBaseMarketValue: -3_200,
            unrealizedPnl: 640,
            weightPct: -1.6,
            currency: "USD",
            sector: nil,
            cashEquivalent: false,
            optionDetails: PortfolioOptionDetailsDTO(
                underlyingTicker: "MSFT",
                optionType: "call",
                strikePrice: 460,
                expirationDate: "2027-01-15"
            ),
            researchLink: nil
        )
        #expect(PortfolioHoldingsMetrics.resolvedUnitPrice(for: legacyShortOpt) == 16)
        #expect(PortfolioHoldingsMetrics.resolvedCostBasisUnit(for: legacyShortOpt) == 19.2)
        let shortPct = PortfolioHoldingsMetrics.resolvedUnrealizedPnlPct(for: legacyShortOpt) ?? 0
        #expect(abs(shortPct - (640.0 / 3_840.0 * 100.0)) < 0.01)

        // Underlying aggregation merges NVDA equity + call option into a single combined group
        let excluded = SpontraStore.nonIndividualStockTickers(in: snapshot.positions)
        let groups = PortfolioHoldingsMetrics.groupedByUnderlying(
            positions: snapshot.positions,
            sort: .weight,
            excludedStockTickers: excluded
        )
        #expect(groups.count == 5)
        let nvdaGroup = groups.first { $0.ticker == "NVDA" }
        #expect(nvdaGroup != nil)
        #expect(nvdaGroup?.legs.count == 2)
        #expect(nvdaGroup?.equityShares == 420)
        #expect(nvdaGroup?.optionLegsCount == 1)
        #expect(nvdaGroup?.netBaseMarketValue == 64_110)
        #expect(abs((nvdaGroup?.netWeightPct ?? 0) - 32.0) < 0.01)
        #expect(nvdaGroup?.totalBaseUnrealizedPnl == 15_216)
        #expect(nvdaGroup?.totalOptionNotionalBase == 42_750)

        // Asset allocation buckets split stock, ETF, option, and cash cleanly
        let buckets = PortfolioHoldingsMetrics.allocationBuckets(
            snapshot: snapshot,
            excludedStockTickers: excluded
        )
        #expect(buckets.map(\.kind) == [.stock, .etf, .option, .cash])

        // Total unrealized P&L summary sums across positions accurately
        let unrealized = PortfolioHoldingsMetrics.portfolioUnrealizedSummary(positions: snapshot.positions)
        #expect(unrealized?.basePnl == 26_446)
        #expect((unrealized?.pnlPct ?? 0) > 15)
    }

    @Test func portfolioPositionDecodesExtendedBackendFieldsAndLegacyPayloads() throws {
        let legacyJSON = """
        {
          "positionId": "p1",
          "accountId": "a1",
          "accountName": "Main",
          "ticker": "NVDA",
          "displaySymbol": "NVDA",
          "description": "NVIDIA Corp",
          "assetType": "equity",
          "quantity": 10,
          "marketValue": 1400,
          "estimatedBaseMarketValue": 1400,
          "unrealizedPnl": 400,
          "weightPct": 25.0,
          "currency": "USD",
          "sector": "Semiconductors",
          "cashEquivalent": false,
          "optionDetails": null,
          "researchLink": null
        }
        """
        let legacyPos = try JSONDecoder().decode(PortfolioPositionDTO.self, from: Data(legacyJSON.utf8))
        #expect(legacyPos.price == nil)
        #expect(PortfolioHoldingsMetrics.resolvedUnitPrice(for: legacyPos) == 140)

        let extendedJSON = """
        {
          "positionId": "p2",
          "accountId": "a1",
          "accountName": "Main",
          "ticker": "NVDA",
          "displaySymbol": "NVDA 270115C150",
          "description": null,
          "assetType": "option",
          "quantity": 3,
          "price": 14.2,
          "costBasis": 11.5,
          "marketValue": 4260,
          "estimatedBaseMarketValue": 4260,
          "unrealizedPnl": 810,
          "unrealizedPnlPct": 23.48,
          "dayPnl": 120,
          "dayChangePct": 2.9,
          "weightPct": 2.1,
          "currency": "USD",
          "fxRateToBase": 1.0,
          "sector": "Semiconductors",
          "cashEquivalent": false,
          "optionDetails": {
            "underlyingTicker": "NVDA",
            "optionType": "call",
            "strikePrice": 150,
            "expirationDate": "2027-01-15",
            "multiplier": 100,
            "notionalValue": 42750
          },
          "researchLink": {
            "covered": true,
            "pricePosition": "within",
            "gapToBasePct": 8.4,
            "fairValueBase": 154.5
          }
        }
        """
        let extPos = try JSONDecoder().decode(PortfolioPositionDTO.self, from: Data(extendedJSON.utf8))
        #expect(extPos.price == 14.2)
        #expect(extPos.costBasis == 11.5)
        #expect(extPos.unrealizedPnlPct == 23.48)
        #expect(extPos.dayPnl == 120)
        #expect(extPos.optionDetails?.notionalValue == 42_750)
        #expect(extPos.researchLink?.fairValueBase == 154.5)
    }

    private func sidebarItem(_ ticker: String, held: Bool = true, watched: Bool = false) -> SidebarCompanyItem {
        SidebarCompanyItem(
            company: .init(ticker: ticker, name: ticker, nameZh: nil, aliases: nil, latestPeriod: nil, revenue: nil),
            isWatched: watched, isHeld: held
        )
    }

    @Test func sidebarPrefersHoldingsAndFallsBackToWatchlistWhenEmpty() {
        let empty = SidebarPositions(weights: [:], guardrails: [])
        let watched = sidebarItem("AAPL", held: false, watched: true)
        #expect(SidebarCompanyList.preferred(for: []) == .watchlist)
        #expect(SidebarCompanyList.preferred(for: [watched]) == .watchlist)
        #expect(SidebarCompanyList.preferred(for: [watched, sidebarItem("NVDA")]) == .holdings)
        #expect(SidebarCompanyList.holdings.rows(from: [watched], positions: empty).isEmpty)
        #expect(SidebarCompanyList.watchlist.rows(from: [], positions: empty).isEmpty)
    }

    @Test func sidebarSortsByDisplayedMagnitudeWithTickerTiesAndMissingWeightsLast() {
        let items = ["AAPL", "ORCL", "NVDA", "AMD", "MSFT"].map { sidebarItem($0) }
        let positions = SidebarPositions(
            weights: ["ORCL": 0, "NVDA": -6, "AMD": 6, "MSFT": -6],
            underlyingExposures: [.init(ticker: "MSFT", weightPct: 6.01)],
            guardrails: []
        )
        let rows = SidebarCompanyList.holdings.rows(from: items, positions: positions)
        #expect(rows.map(\.id) == ["MSFT", "AMD", "NVDA", "ORCL", "AAPL"])
    }

    @Test func sidebarReordersSharedHoldingsOnRefreshWithoutChangingWatchlistOrder() {
        let nvda = sidebarItem("NVDA", watched: true)
        let aapl = sidebarItem("AAPL", held: false, watched: true)
        let orcl = sidebarItem("ORCL")
        let msft = sidebarItem("MSFT", watched: true)
        let items = [nvda, aapl, orcl, msft]
        let before = SidebarPositions(weights: ["NVDA": 2, "ORCL": 4, "MSFT": 7], guardrails: [])
        let after = SidebarPositions(weights: ["NVDA": 9, "ORCL": 4, "MSFT": 7], guardrails: [])
        #expect(SidebarCompanyList.holdings.rows(from: items, positions: before) == [msft, orcl, nvda])
        #expect(SidebarCompanyList.holdings.rows(from: items, positions: after) == [nvda, msft, orcl])
        for snapshot in [before, after] {
            #expect(SidebarCompanyList.watchlist.rows(from: items, positions: snapshot) == [nvda, aapl, msft])
        }
    }

    @Test @MainActor func portfolioRiskLookthroughRevealsStackedNotionalAndShortOptionObligations() throws {
        let dashboard = PortfolioPreviewFixtures.populated
        let snapshot = try #require(dashboard.snapshot)
        let excluded = SpontraStore.nonIndividualStockTickers(in: snapshot.positions)

        let summary = PortfolioHoldingsMetrics.portfolioNotionalSummary(snapshot: snapshot)
        #expect(summary.hasOptionOverlay)
        #expect(abs(summary.grossNotionalBase - 362_820) < 0.5)
        #expect(abs(summary.grossNotionalRatio - (362_820.0 / 200_340.0)) < 0.005)
        #expect(abs(summary.shortOptionNotionalBaseAbs - 88_400) < 0.5)
        #expect(abs(summary.directionalNetNotionalBase - 186_020) < 0.5)

        let items = PortfolioHoldingsMetrics.riskLookthroughItems(
            accountPositions: snapshot.positions,
            filter: .all,
            netEquity: snapshot.exposure.netEquity,
            excludedStockTickers: excluded
        )
        #expect(items.map(\.ticker) == ["NVDA", "MSFT", "ORCL", "QQQ", "DRAM"])

        let nvda = try #require(items.first { $0.ticker == "NVDA" })
        #expect(nvda.hasEquityAndOptionStack)
        #expect(abs(nvda.effectiveNotionalBase - 102_600) < 0.5)
        #expect(abs(nvda.effectiveWeightPct - 51.21) < 0.1)
        #expect(abs(nvda.bookWeightPct - 32.0) < 0.1)

        let msft = try #require(items.first { $0.ticker == "MSFT" })
        #expect(msft.hasShortOption)
        #expect(abs(msft.effectiveNotionalBase - 88_400) < 0.5)
        #expect(abs(msft.effectiveWeightPct - 44.12) < 0.1)

        // When filtering individual stocks only, NVDA still reports its hidden 21.3% option overlay
        let stockOnly = PortfolioHoldingsMetrics.riskLookthroughItems(
            accountPositions: snapshot.positions,
            filter: .stock,
            netEquity: snapshot.exposure.netEquity,
            excludedStockTickers: excluded
        )
        #expect(stockOnly.count == 1)
        #expect(abs(stockOnly[0].crossCategoryOptionOverlayPct - 21.34) < 0.1)

        // Backend optionDetails.notionalValue is already in baseCurrency; do not double-apply fxRateToBase
        let cadOpt = PortfolioPositionDTO(
            positionId: "cad-opt",
            accountId: "a2",
            accountName: "CAD",
            ticker: "SHOP",
            displaySymbol: "SHOP 270115C120",
            description: nil,
            assetType: "option",
            quantity: 2,
            marketValue: 1800,
            estimatedBaseMarketValue: 1296,
            unrealizedPnl: nil,
            weightPct: 0.65,
            currency: "CAD",
            sector: nil,
            cashEquivalent: false,
            optionDetails: PortfolioOptionDetailsDTO(
                underlyingTicker: "SHOP",
                optionType: "call",
                strikePrice: 120,
                expirationDate: "2027-01-15",
                multiplier: 100,
                notionalValue: 17280
            ),
            researchLink: nil,
            fxRateToBase: 0.72
        )
        #expect(PortfolioHoldingsMetrics.resolvedOptionNotionalBase(for: cadOpt) == 17_280)
    }
}
