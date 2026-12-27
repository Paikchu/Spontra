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
        #expect(urls.contains("https://images.financialmodelingprep.com/symbol/CWEN.A.png"))
        #expect(urls.contains("https://images.financialmodelingprep.com/symbol/CWEN-A.png"))
        #expect(urls.contains("https://assets.parqet.com/logos/symbol/CWEN-A?format=png&size=256"))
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
}
