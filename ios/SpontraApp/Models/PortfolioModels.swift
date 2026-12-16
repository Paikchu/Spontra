import Foundation

struct PortfolioCurrencyAmountDTO: Codable, Equatable, Sendable, Identifiable {
    let currency: String
    let amount: Double
    var id: String { currency }
}

struct PortfolioBuyingPowerDTO: Codable, Equatable, Sendable, Identifiable {
    let currency: String
    let amount: Double
    let basis: String?
    var id: String { "\(currency):\(basis ?? "")" }
}

struct PortfolioPartialFailureDTO: Codable, Equatable, Sendable, Identifiable {
    let scope: String
    let accountId: String?
    let accountName: String?
    let message: String
    var id: String { "\(scope):\(accountId ?? "global"):\(message)" }
}

struct PortfolioConnectionDTO: Codable, Equatable, Sendable, Identifiable {
    let connectionId: String
    let brokerageSlug: String
    let brokerageName: String
    let logoUrl: String?
    let connectionType: String
    let disabled: Bool
    let disabledDate: String?
    let accountsCount: Int
    var id: String { connectionId }
}

struct PortfolioAccountDTO: Codable, Equatable, Sendable, Identifiable {
    let accountId: String
    let connectionId: String
    let brokerageName: String
    let kind: String
    let displayName: String
    let maskedNumber: String
    let status: String?
    let isPaper: Bool
    let cashOrMargin: String
    let primaryCurrency: String
    let reportedNetValue: PortfolioCurrencyAmountDTO?
    let cashBalances: [PortfolioCurrencyAmountDTO]
    let buyingPower: [PortfolioBuyingPowerDTO]?
    let marginLoans: [PortfolioCurrencyAmountDTO]?
    let estimatedBaseNetValue: Double?
    let allocationPct: Double?
    let positionsCount: Int
    let balancesAsOf: String?
    let positionsAsOf: String?
    let recentOrdersAsOf: String?
    let isStale: Bool
    let partialErrors: [String]
    var id: String { accountId }
}

struct PortfolioOptionDetailsDTO: Codable, Equatable, Sendable {
    let underlyingTicker: String
    let optionType: String
    let strikePrice: Double?
    let expirationDate: String
    let multiplier: Double
    let notionalValue: Double
}

struct PortfolioResearchLinkDTO: Codable, Equatable, Sendable {
    let covered: Bool
    let valuationVerdict: String?
    let valuationStatus: String?
    let pricePosition: String?
    let gapToBasePct: Double?
    let fairValueLow: Double?
    let fairValueBase: Double?
    let fairValueHigh: Double?
    let latestFilingForm: String?
    let latestFilingDate: String?
    let recentEventTitle: String?
}

struct PortfolioPositionDTO: Codable, Equatable, Sendable, Identifiable {
    let positionId: String
    let accountId: String
    let accountName: String
    let brokerageName: String
    let ticker: String
    let displaySymbol: String
    let description: String?
    let assetType: String
    let quantity: Double
    let price: Double?
    let costBasis: Double?
    let marketValue: Double
    let estimatedBaseMarketValue: Double
    let unrealizedPnl: Double?
    let unrealizedPnlPct: Double?
    let dayPnl: Double?
    let dayChangePct: Double?
    let weightPct: Double
    let currency: String
    let fxRateToBase: Double
    let sector: String?
    let beta: Double?
    let cashEquivalent: Bool
    let optionDetails: PortfolioOptionDetailsDTO?
    let researchLink: PortfolioResearchLinkDTO?
    var id: String { positionId }
}

struct PortfolioUnderlyingExposureDTO: Codable, Equatable, Sendable, Identifiable {
    let ticker: String
    let equityValue: Double
    let optionMarketValue: Double
    let optionNotionalExposure: Double
    let combinedValue: Double
    let weightPct: Double
    let covered: Bool
    var id: String { ticker }
}

struct PortfolioExposureDTO: Codable, Equatable, Sendable {
    let netEquity: Double
    let grossExposure: Double
    let netExposure: Double
    let longExposure: Double
    let shortExposure: Double
    let cashTotal: Double
    let cashWeightPct: Double
    let optionPremiumValue: Double
    let optionNotional: Double
    let top1WeightPct: Double
    let top5WeightPct: Double
    let hhi: Double
    let dayPnl: Double?
    let dayChangePct: Double?
    let sectorWeights: [String: Double]
    let assetClassWeights: [String: Double]
    let currencyWeights: [String: Double]
    let factorExposures: [String: Double]
    let underlyingExposures: [PortfolioUnderlyingExposureDTO]
}

struct PortfolioStressTestDTO: Codable, Equatable, Sendable, Identifiable {
    let scenarioId: String
    let label: String
    let estimatedDrawdownPct: Double
    let estimatedPnl: Double
    let marginUtilizationAfterShock: Double?
    var id: String { scenarioId }
}

struct PortfolioMarginDTO: Codable, Equatable, Sendable {
    let equity: Double
    let marginDebt: Double
    let buyingPower: Double?
    let maintenanceRequirement: Double
    let excessLiquidity: Double
    let leverageRatio: Double
    let basis: String
    let status: String
}

struct PortfolioRiskSnapshotDTO: Codable, Equatable, Sendable {
    let schemaVersion: String
    let snapshotId: String
    let userId: String
    let baseCurrency: String
    let asOf: String
    let status: String
    let positions: [PortfolioPositionDTO]
    let exposure: PortfolioExposureDTO
    let margin: PortfolioMarginDTO?
    let stressTests: [PortfolioStressTestDTO]
}

struct PortfolioRecentOrderDTO: Codable, Equatable, Sendable, Identifiable {
    let orderId: String
    let accountId: String
    let accountName: String
    let brokerageName: String
    let status: String
    let action: String
    let symbol: String
    let orderType: String
    let timeInForce: String
    let totalQuantity: Double?
    let filledQuantity: Double?
    let openQuantity: Double?
    let canceledQuantity: Double?
    let executionPrice: Double?
    let limitPrice: Double?
    let stopPrice: Double?
    let currency: String?
    let timePlaced: String?
    let timeExecuted: String?
    let legsCount: Int
    var id: String { orderId }
}

struct PortfolioTransactionDTO: Codable, Equatable, Sendable, Identifiable {
    let transactionId: String
    let accountId: String
    let accountName: String
    let brokerageName: String
    let type: String
    let date: String
    let description: String
    let symbol: String?
    let units: Double?
    let price: Double?
    let amount: Double?
    let fee: Double?
    let currency: String?
    let fxRate: Double?
    var id: String { transactionId }
}

struct PortfolioMarketContextDTO: Codable, Equatable, Sendable {
    let macroRegime: String?
    let macroAsOf: String?
    let liquidityRegime: String?
}

struct PortfolioDiagnosisRiskDTO: Codable, Equatable, Sendable, Identifiable {
    let severity: String
    let title: String
    let detail: String
    let relatedTickers: [String]
    var id: String { "\(severity):\(title)" }
}

struct PortfolioDiagnosisActionDTO: Codable, Equatable, Sendable, Identifiable {
    let priority: String
    let action: String
    let rationale: String
    var id: String { "\(priority):\(action)" }
}

struct PortfolioAiDiagnosisDTO: Codable, Equatable, Sendable, Identifiable {
    let diagnosisId: String
    let asOf: String
    let createdAt: String
    let model: String
    let provider: String
    let riskRating: String
    let headline: String
    let summary: String
    let topRisks: [PortfolioDiagnosisRiskDTO]
    let concentrationFindings: [String]
    let optionAndMarginReview: String
    let valuationAlignmentNotes: String
    let suggestedActions: [PortfolioDiagnosisActionDTO]
    var id: String { diagnosisId }
}

struct PortfolioDiagnosisSummaryDTO: Codable, Equatable, Sendable, Identifiable {
    let diagnosisId: String
    let asOf: String
    let riskRating: String
    let headline: String
    let model: String
    let createdAt: String
    var id: String { diagnosisId }
}

struct PortfolioCacheMetaDTO: Codable, Equatable, Sendable {
    let source: String
    let syncedAt: String?
    let expiresAt: String?
    let stale: Bool
    let refreshing: Bool
    let ageSeconds: Int?
    let lastSyncError: String?
}

struct PortfolioDashboardDTO: Codable, Equatable, Sendable {
    let schemaVersion: String
    let configured: Bool
    let retrievedAt: String
    let baseCurrency: String
    let fxNote: String
    let partialFailures: [PortfolioPartialFailureDTO]
    let connections: [PortfolioConnectionDTO]
    let accounts: [PortfolioAccountDTO]
    let snapshot: PortfolioRiskSnapshotDTO?
    let recentOrders: [PortfolioRecentOrderDTO]
    let transactions: [PortfolioTransactionDTO]
    let transactionsTotalCount: Int?
    let diagnosis: PortfolioAiDiagnosisDTO?
    let diagnosisHistory: [PortfolioDiagnosisSummaryDTO]
    let marketContext: PortfolioMarketContextDTO
    let cache: PortfolioCacheMetaDTO?
}

struct PortfolioDiagnoseResponseDTO: Codable, Equatable, Sendable {
    let diagnosis: PortfolioAiDiagnosisDTO
    let diagnosisHistory: [PortfolioDiagnosisSummaryDTO]
    let retrievedAt: String
    let partialFailures: [PortfolioPartialFailureDTO]
}

#if DEBUG
enum PortfolioPreviewFixtures {
    static func dashboard(named name: String) -> PortfolioDashboardDTO? {
        switch name {
        case "syncing": syncing
        case "cashOnly": cashOnly
        case "populated": populated
        default: nil
        }
    }

    static let syncing = PortfolioDashboardDTO(
        schemaVersion: "user-portfolio-dashboard.v1",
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
                logoUrl: nil,
                connectionType: "read",
                disabled: false,
                disabledDate: nil,
                accountsCount: 0
            ),
        ],
        accounts: [],
        snapshot: nil,
        recentOrders: [],
        transactions: [],
        transactionsTotalCount: 0,
        diagnosis: nil,
        diagnosisHistory: [],
        marketContext: PortfolioMarketContextDTO(
            macroRegime: "goldilocks",
            macroAsOf: "2026-12-08",
            liquidityRegime: "neutral_mixed"
        ),
        cache: nil
    )

    static let cashOnly = PortfolioDashboardDTO(
        schemaVersion: "user-portfolio-dashboard.v1",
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
                logoUrl: nil,
                connectionType: "read",
                disabled: false,
                disabledDate: nil,
                accountsCount: 1
            ),
        ],
        accounts: [
            PortfolioAccountDTO(
                accountId: "acct-ibkr-cash",
                connectionId: "conn-ibkr-flex",
                brokerageName: "Interactive Brokers",
                kind: "investment",
                displayName: "IBKR 投资账户",
                maskedNumber: "****8821",
                status: "open",
                isPaper: false,
                cashOrMargin: "cash",
                primaryCurrency: "USD",
                reportedNetValue: PortfolioCurrencyAmountDTO(currency: "USD", amount: 50000),
                cashBalances: [PortfolioCurrencyAmountDTO(currency: "USD", amount: 50000)],
                buyingPower: [PortfolioBuyingPowerDTO(currency: "USD", amount: 50000, basis: "cash")],
                marginLoans: nil,
                estimatedBaseNetValue: 50000,
                allocationPct: 100,
                positionsCount: 0,
                balancesAsOf: "2026-12-08T16:15:00.000Z",
                positionsAsOf: "2026-12-08T16:15:00.000Z",
                recentOrdersAsOf: "2026-12-08T16:15:00.000Z",
                isStale: false,
                partialErrors: []
            ),
        ],
        snapshot: PortfolioRiskSnapshotDTO(
            schemaVersion: "user-portfolio-risk.v1",
            snapshotId: "snap-cash-only",
            userId: "owner",
            baseCurrency: "USD",
            asOf: "2026-12-08T16:20:00.000Z",
            status: "ready",
            positions: [],
            exposure: PortfolioExposureDTO(
                netEquity: 50000,
                grossExposure: 0,
                netExposure: 0,
                longExposure: 0,
                shortExposure: 0,
                cashTotal: 50000,
                cashWeightPct: 100,
                optionPremiumValue: 0,
                optionNotional: 0,
                top1WeightPct: 0,
                top5WeightPct: 0,
                hhi: 0,
                dayPnl: 0,
                dayChangePct: 0,
                sectorWeights: [:],
                assetClassWeights: ["cash": 100],
                currencyWeights: ["USD": 100],
                factorExposures: ["portfolio_beta": 0],
                underlyingExposures: []
            ),
            margin: PortfolioMarginDTO(
                equity: 50000,
                marginDebt: 0,
                buyingPower: 50000,
                maintenanceRequirement: 0,
                excessLiquidity: 50000,
                leverageRatio: 0,
                basis: "cash_only",
                status: "healthy"
            ),
            stressTests: []
        ),
        recentOrders: [],
        transactions: [],
        transactionsTotalCount: 0,
        diagnosis: nil,
        diagnosisHistory: [],
        marketContext: PortfolioMarketContextDTO(
            macroRegime: "goldilocks",
            macroAsOf: "2026-12-08",
            liquidityRegime: "neutral_mixed"
        ),
        cache: nil
    )

    static let populated: PortfolioDashboardDTO = {
        let diag = PortfolioAiDiagnosisDTO(
            diagnosisId: "diag-20261208-1",
            asOf: "2026-12-08T16:20:00.000Z",
            createdAt: "2026-12-08T16:21:00.000Z",
            model: "deepseek-reasoner",
            provider: "deepseek",
            riskRating: "moderate",
            headline: "半导体单一敞口偏高，整体杠杆与保证金安全边际充足",
            summary: "当前组合净资产约 20 万美元，NVDA 正股与看涨期权叠加后真实标的集中度偏高，但现金储备与维持保证金缓冲充裕。",
            topRisks: [
                PortfolioDiagnosisRiskDTO(
                    severity: "high",
                    title: "单一标的与期权 Delta 叠加集中",
                    detail: "NVDA 正股与 2027 年 Call 名义敞口合计占比超过 45%，若半导体板块波动加剧将放大组合回撤。",
                    relatedTickers: ["NVDA"]
                ),
                PortfolioDiagnosisRiskDTO(
                    severity: "medium",
                    title: "科技成长风格高 Beta 共振",
                    detail: "QQQ 与 NVDA 因子相关性较高，市场风险偏好回撤时缺乏非相关资产对冲。",
                    relatedTickers: ["NVDA", "QQQ"]
                ),
            ],
            concentrationFindings: [
                "Top1 持仓市值集中度约 36%，合并期权名义敞口后更高。",
                "货币分布以 USD 为主，辅以少量 CAD 现金储备。",
            ],
            optionAndMarginReview: "当前杠杆率约 0.90x，维持保证金缓冲充足，短中期无强平风险。",
            valuationAlignmentNotes: "NVDA 现价处于 Spontra 站内估值区间内，距中性估值仍有空间。",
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
            schemaVersion: "user-portfolio-dashboard.v1",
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
                    logoUrl: nil,
                    connectionType: "read",
                    disabled: false,
                    disabledDate: nil,
                    accountsCount: 2
                ),
            ],
            accounts: [
                PortfolioAccountDTO(
                    accountId: "acct-margin-1",
                    connectionId: "conn-ibkr-1",
                    brokerageName: "Interactive Brokers",
                    kind: "investment",
                    displayName: "IBKR Margin 主账户",
                    maskedNumber: "****8821",
                    status: "open",
                    isPaper: false,
                    cashOrMargin: "margin",
                    primaryCurrency: "USD",
                    reportedNetValue: PortfolioCurrencyAmountDTO(currency: "USD", amount: 184500),
                    cashBalances: [PortfolioCurrencyAmountDTO(currency: "USD", amount: 28500)],
                    buyingPower: [PortfolioBuyingPowerDTO(currency: "USD", amount: 92000, basis: "reg_t")],
                    marginLoans: [PortfolioCurrencyAmountDTO(currency: "USD", amount: 12000)],
                    estimatedBaseNetValue: 184500,
                    allocationPct: 92.1,
                    positionsCount: 3,
                    balancesAsOf: "2026-12-08T16:10:00.000Z",
                    positionsAsOf: "2026-12-08T16:10:00.000Z",
                    recentOrdersAsOf: "2026-12-08T16:05:00.000Z",
                    isStale: false,
                    partialErrors: []
                ),
                PortfolioAccountDTO(
                    accountId: "acct-cash-2",
                    connectionId: "conn-ibkr-1",
                    brokerageName: "Interactive Brokers",
                    kind: "deposit",
                    displayName: "IBKR 现金备用户",
                    maskedNumber: "****3309",
                    status: "open",
                    isPaper: false,
                    cashOrMargin: "cash",
                    primaryCurrency: "CAD",
                    reportedNetValue: PortfolioCurrencyAmountDTO(currency: "CAD", amount: 22000),
                    cashBalances: [PortfolioCurrencyAmountDTO(currency: "CAD", amount: 22000)],
                    buyingPower: [PortfolioBuyingPowerDTO(currency: "CAD", amount: 22000, basis: "cash")],
                    marginLoans: nil,
                    estimatedBaseNetValue: 15840,
                    allocationPct: 7.9,
                    positionsCount: 0,
                    balancesAsOf: "2026-12-08T16:10:00.000Z",
                    positionsAsOf: nil,
                    recentOrdersAsOf: nil,
                    isStale: false,
                    partialErrors: []
                ),
            ],
            snapshot: PortfolioRiskSnapshotDTO(
                schemaVersion: "user-portfolio-risk.v1",
                snapshotId: "snap-populated-1",
                userId: "owner",
                baseCurrency: "USD",
                asOf: "2026-12-08T16:20:00.000Z",
                status: "ready",
                positions: [
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:NVDA:0",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        brokerageName: "Interactive Brokers",
                        ticker: "NVDA",
                        displaySymbol: "NVDA",
                        description: "NVIDIA Corporation",
                        assetType: "equity",
                        quantity: 420,
                        price: 142.5,
                        costBasis: 108.2,
                        marketValue: 59850,
                        estimatedBaseMarketValue: 59850,
                        unrealizedPnl: 14406,
                        unrealizedPnlPct: 31.7,
                        dayPnl: 680,
                        dayChangePct: 1.15,
                        weightPct: 29.9,
                        currency: "USD",
                        fxRateToBase: 1,
                        sector: "Semiconductors",
                        beta: 1.75,
                        cashEquivalent: false,
                        optionDetails: nil,
                        researchLink: PortfolioResearchLinkDTO(
                            covered: true,
                            valuationVerdict: "Core compounder",
                            valuationStatus: "ready",
                            pricePosition: "within",
                            gapToBasePct: 8.4,
                            fairValueLow: 125,
                            fairValueBase: 154,
                            fairValueHigh: 178,
                            latestFilingForm: "10-Q",
                            latestFilingDate: "2026-11-20",
                            recentEventTitle: "Blackwell rack shipment ramp"
                        )
                    ),
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:QQQ:1",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        brokerageName: "Interactive Brokers",
                        ticker: "QQQ",
                        displaySymbol: "QQQ",
                        description: "Invesco QQQ Trust",
                        assetType: "etf",
                        quantity: 140,
                        price: 518,
                        costBasis: 465,
                        marketValue: 72520,
                        estimatedBaseMarketValue: 72520,
                        unrealizedPnl: 7420,
                        unrealizedPnlPct: 11.4,
                        dayPnl: 410,
                        dayChangePct: 0.57,
                        weightPct: 36.2,
                        currency: "USD",
                        fxRateToBase: 1,
                        sector: "Broad Tech ETF",
                        beta: 1.18,
                        cashEquivalent: false,
                        optionDetails: nil,
                        researchLink: nil
                    ),
                    PortfolioPositionDTO(
                        positionId: "acct-margin-1:NVDA:2",
                        accountId: "acct-margin-1",
                        accountName: "IBKR Margin 主账户",
                        brokerageName: "Interactive Brokers",
                        ticker: "NVDA",
                        displaySymbol: "NVDA 270115C150",
                        description: nil,
                        assetType: "option",
                        quantity: 3,
                        price: 14.2,
                        costBasis: 11.5,
                        marketValue: 4260,
                        estimatedBaseMarketValue: 4260,
                        unrealizedPnl: 810,
                        unrealizedPnlPct: 23.5,
                        dayPnl: 185,
                        dayChangePct: 4.54,
                        weightPct: 2.1,
                        currency: "USD",
                        fxRateToBase: 1,
                        sector: "Semiconductors",
                        beta: 1.75,
                        cashEquivalent: false,
                        optionDetails: PortfolioOptionDetailsDTO(
                            underlyingTicker: "NVDA",
                            optionType: "call",
                            strikePrice: 150,
                            expirationDate: "2027-01-15",
                            multiplier: 100,
                            notionalValue: 42750
                        ),
                        researchLink: nil
                    ),
                ],
                exposure: PortfolioExposureDTO(
                    netEquity: 200340,
                    grossExposure: 179380,
                    netExposure: 179380,
                    longExposure: 179380,
                    shortExposure: 0,
                    cashTotal: 44340,
                    cashWeightPct: 22.1,
                    optionPremiumValue: 4260,
                    optionNotional: 42750,
                    top1WeightPct: 36.2,
                    top5WeightPct: 68.2,
                    hhi: 2200,
                    dayPnl: 1275,
                    dayChangePct: 0.64,
                    sectorWeights: ["Broad Tech ETF": 36.2, "Semiconductors": 32.0],
                    assetClassWeights: ["etf": 36.2, "equity": 29.9, "option": 2.1, "cash": 22.1],
                    currencyWeights: ["USD": 92.1, "CAD": 7.9],
                    factorExposures: ["portfolio_beta": 1.38],
                    underlyingExposures: [
                        PortfolioUnderlyingExposureDTO(
                            ticker: "QQQ",
                            equityValue: 72520,
                            optionMarketValue: 0,
                            optionNotionalExposure: 0,
                            combinedValue: 72520,
                            weightPct: 36.2,
                            covered: false
                        ),
                        PortfolioUnderlyingExposureDTO(
                            ticker: "NVDA",
                            equityValue: 59850,
                            optionMarketValue: 4260,
                            optionNotionalExposure: 42750,
                            combinedValue: 102600,
                            weightPct: 51.2,
                            covered: true
                        ),
                    ]
                ),
                margin: PortfolioMarginDTO(
                    equity: 200340,
                    marginDebt: 12000,
                    buyingPower: 92000,
                    maintenanceRequirement: 45120,
                    excessLiquidity: 155220,
                    leverageRatio: 0.90,
                    basis: "estimated_reg_t",
                    status: "healthy"
                ),
                stressTests: [
                    PortfolioStressTestDTO(
                        scenarioId: "spy_down_10",
                        label: "标普急跌 -10%",
                        estimatedDrawdownPct: -12.4,
                        estimatedPnl: -24840,
                        marginUtilizationAfterShock: 0.26
                    ),
                    PortfolioStressTestDTO(
                        scenarioId: "spy_down_20",
                        label: "深度回撤 -20%",
                        estimatedDrawdownPct: -24.8,
                        estimatedPnl: -49680,
                        marginUtilizationAfterShock: 0.30
                    ),
                    PortfolioStressTestDTO(
                        scenarioId: "spy_up_10",
                        label: "风险偏好回升 +10%",
                        estimatedDrawdownPct: 12.4,
                        estimatedPnl: 24840,
                        marginUtilizationAfterShock: 0.20
                    ),
                ]
            ),
            recentOrders: [
                PortfolioRecentOrderDTO(
                    orderId: "ord-101",
                    accountId: "acct-margin-1",
                    accountName: "IBKR Margin 主账户",
                    brokerageName: "Interactive Brokers",
                    status: "EXECUTED",
                    action: "BUY",
                    symbol: "NVDA",
                    orderType: "LIMIT",
                    timeInForce: "DAY",
                    totalQuantity: 50,
                    filledQuantity: 50,
                    openQuantity: 0,
                    canceledQuantity: 0,
                    executionPrice: 141.8,
                    limitPrice: 141.8,
                    stopPrice: nil,
                    currency: "USD",
                    timePlaced: "2026-12-08T15:10:00Z",
                    timeExecuted: "2026-12-08T15:12:00Z",
                    legsCount: 1
                ),
            ],
            transactions: [
                PortfolioTransactionDTO(
                    transactionId: "tx-501",
                    accountId: "acct-margin-1",
                    accountName: "IBKR Margin 主账户",
                    brokerageName: "Interactive Brokers",
                    type: "BUY",
                    date: "2026-12-08T15:12:00Z",
                    description: "Bought 50 NVDA @ 141.80",
                    symbol: "NVDA",
                    units: 50,
                    price: 141.8,
                    amount: -7091,
                    fee: 1,
                    currency: "USD",
                    fxRate: 1
                ),
            ],
            transactionsTotalCount: 1,
            diagnosis: diag,
            diagnosisHistory: [
                PortfolioDiagnosisSummaryDTO(
                    diagnosisId: diag.diagnosisId,
                    asOf: diag.asOf,
                    riskRating: diag.riskRating,
                    headline: diag.headline,
                    model: diag.model,
                    createdAt: diag.createdAt
                ),
                PortfolioDiagnosisSummaryDTO(
                    diagnosisId: "diag-20261201-0",
                    asOf: "2026-12-01T16:00:00.000Z",
                    riskRating: "moderate",
                    headline: "上期复盘：半导体权重略高，现金缓冲良好",
                    model: "deepseek-reasoner",
                    createdAt: "2026-12-01T16:01:00.000Z"
                ),
            ],
            marketContext: PortfolioMarketContextDTO(
                macroRegime: "goldilocks",
                macroAsOf: "2026-12-08",
                liquidityRegime: "neutral_mixed"
            ),
            cache: nil
        )
    }()
}
#endif
