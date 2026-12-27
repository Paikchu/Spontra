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
    var id: String { accountId }
}

struct PortfolioOptionDetailsDTO: Codable, Equatable, Sendable {
    let underlyingTicker: String
    let optionType: String
    let strikePrice: Double?
    let expirationDate: String
}

struct PortfolioResearchLinkDTO: Codable, Equatable, Sendable {
    let covered: Bool
    let pricePosition: String?
    let gapToBasePct: Double?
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
    var id: String { positionId }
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

#if DEBUG
enum PortfolioPreviewFixtures {
    static func dashboard(named name: String) -> PortfolioDashboardDTO? {
        switch name {
        case "syncing": syncing
        case "populated": populated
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
                    positionsCount: 3,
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
                        sector: "Semiconductors",
                        cashEquivalent: false,
                        optionDetails: nil,
                        researchLink: PortfolioResearchLinkDTO(
                            covered: true,
                            pricePosition: "within",
                            gapToBasePct: 8.4
                        )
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
                        sector: "Broad Tech ETF",
                        cashEquivalent: false,
                        optionDetails: nil,
                        researchLink: nil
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
                        researchLink: nil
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
                        sector: "Semiconductors",
                        cashEquivalent: false,
                        optionDetails: PortfolioOptionDetailsDTO(
                            underlyingTicker: "NVDA",
                            optionType: "call",
                            strikePrice: 150,
                            expirationDate: "2027-01-15"
                        ),
                        researchLink: nil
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
                        sector: "Enterprise Software",
                        cashEquivalent: false,
                        optionDetails: PortfolioOptionDetailsDTO(
                            underlyingTicker: "ORCL",
                            optionType: "call",
                            strikePrice: 180,
                            expirationDate: "2027-01-15"
                        ),
                        researchLink: nil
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
                        sector: "Cloud & Productivity",
                        cashEquivalent: false,
                        optionDetails: PortfolioOptionDetailsDTO(
                            underlyingTicker: "MSFT",
                            optionType: "call",
                            strikePrice: 460,
                            expirationDate: "2027-01-15"
                        ),
                        researchLink: nil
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
                    factorExposures: ["portfolio_beta": 1.38]
                ),
                margin: PortfolioMarginDTO(
                    excessLiquidity: 155220,
                    leverageRatio: 0.90,
                    status: "healthy"
                ),
                stressTests: [
                    PortfolioStressTestDTO(
                        scenarioId: "spy_down_10",
                        label: "标普急跌 -10%",
                        estimatedDrawdownPct: -12.4,
                        estimatedPnl: -24840
                    ),
                    PortfolioStressTestDTO(
                        scenarioId: "spy_down_20",
                        label: "深度回撤 -20%",
                        estimatedDrawdownPct: -24.8,
                        estimatedPnl: -49680
                    ),
                    PortfolioStressTestDTO(
                        scenarioId: "spy_up_10",
                        label: "风险偏好回升 +10%",
                        estimatedDrawdownPct: 12.4,
                        estimatedPnl: 24840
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
                    timePlaced: "2026-12-08T15:10:00Z"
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
                    currency: "USD"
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
