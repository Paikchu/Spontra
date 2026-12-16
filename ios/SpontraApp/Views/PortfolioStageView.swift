import SwiftUI

private enum PortfolioPositionFilter: String, CaseIterable, Identifiable {
    case all = "全部"
    case equity = "股票与 ETF"
    case option = "期权"
    var id: String { rawValue }
}

struct PortfolioStageView: View {
    @Environment(SpontraStore.self) private var store
    @State private var positionFilter: PortfolioPositionFilter = .all
    @State private var selectedAccountId: String = "all"
    @State private var isDiagnosisExpanded = false

    var body: some View {
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: DesignTokens.Layout.cardSpacing) {
                if let previewDashboard = store.displayPortfolioDashboard, store.isPortfolioPreviewActive {
                    dashboardContent(previewDashboard)
                } else if !store.account.isSignedIn {
                    signInPromptCard
                } else if store.isLoadingPortfolio && store.portfolioDashboard == nil {
                    loadingCard
                } else if let error = store.portfolioError, store.portfolioDashboard == nil {
                    errorCard(error)
                } else if let dashboard = store.portfolioDashboard {
                    dashboardContent(dashboard)
                } else {
                    idleEmptyCard
                }
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
        .refreshable {
            await store.loadPortfolio(force: true)
        }
        .task {
            if !store.isPortfolioPreviewActive, store.account.isSignedIn {
                await store.loadPortfolio(force: false)
            }
        }
    }

    // MARK: - 状态卡片

    private var signInPromptCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("需要登录受邀账号", systemImage: "lock.shield")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            Text("持仓与风控数据通过 Cloudflare Access 私有网关实时拉取，仅限已配置权限的受邀邮箱访问。")
                .font(.subheadline)
                .foregroundStyle(DesignTokens.Colors.textSecondary)

            Button {
                store.companyLookupSheet = .profile
            } label: {
                Text("前往个人资料登录")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 16)
                    .padding(.vertical, 10)
                    .background(DesignTokens.Colors.techBlue, in: Capsule())
            }
            .buttonStyle(.plain)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        }
    }

    private var loadingCard: some View {
        HStack(spacing: 12) {
            ProgressView().tint(DesignTokens.Colors.techCyan)
            Text("正在加载持仓与风控数据…")
                .font(.subheadline)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
    }

    private func errorCard(_ message: String) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("持仓数据加载失败", systemImage: "exclamationmark.triangle")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.financialDown)
            Text(message)
                .font(.subheadline)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
            Button("重试") {
                Task { await store.loadPortfolio(force: true) }
            }
            .buttonStyle(.borderedProminent)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
    }

    private var idleEmptyCard: some View {
        VStack(alignment: .leading, spacing: 12) {
            Label("尚未加载持仓数据", systemImage: "briefcase")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text("点击立即拉取 SnapTrade 账户余额、持仓头寸与风控诊断。")
                .font(.subheadline)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
            Button("立即加载") {
                Task { await store.loadPortfolio(force: true) }
            }
            .buttonStyle(.borderedProminent)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        }
    }

    // MARK: - 主内容

    @ViewBuilder
    private func dashboardContent(_ dashboard: PortfolioDashboardDTO) -> some View {
        if !dashboard.configured {
            unconfiguredCard
        } else {
            if let error = store.portfolioError {
                bannerCard(
                    icon: "exclamationmark.triangle.fill",
                    title: "最近一次操作提示",
                    detail: error,
                    tint: DesignTokens.Colors.financialDown
                )
            }

            let broken = dashboard.connections.filter(\.disabled)
            if !broken.isEmpty {
                bannerCard(
                    icon: "link.badge.plus",
                    title: "检测到失效券商连接",
                    detail: "\(broken.map(\.brokerageName).joined(separator: "、")) 当前已禁用，请前往 SnapTrade Dashboard 重新授权。",
                    tint: DesignTokens.Colors.financialShift
                )
            }

            if !dashboard.partialFailures.isEmpty {
                bannerCard(
                    icon: "exclamationmark.circle.fill",
                    title: "部分账户或接口拉取失败",
                    detail: dashboard.partialFailures.map { "[\($0.scope)] \($0.accountName ?? "全局"): \($0.message)" }.joined(separator: "\n"),
                    tint: DesignTokens.Colors.financialShift
                )
            }

            if dashboard.accounts.isEmpty {
                emptySyncHeroCard(dashboard)

                if !dashboard.connections.isEmpty {
                    connectionsStatusCard(dashboard.connections)
                }

                readyModulesPreviewCard(dashboard)

                if let diagnosis = dashboard.diagnosis {
                    diagnosisCard(diagnosis, history: dashboard.diagnosisHistory)
                }
            } else {
                let stale = dashboard.accounts.filter(\.isStale)
                if !stale.isEmpty {
                    bannerCard(
                        icon: "clock.badge.exclamationmark",
                        title: "券商数据非实时提示",
                        detail: "\(stale.map(\.displayName).joined(separator: "、")) 上游更新时间距今超过 24 小时。",
                        tint: DesignTokens.Colors.textSecondary
                    )
                }

                heroCard(dashboard)

                if let diagnosis = dashboard.diagnosis {
                    diagnosisCard(diagnosis, history: dashboard.diagnosisHistory)
                }

                accountsSection(dashboard)

                if let snapshot = dashboard.snapshot {
                    if !snapshot.stressTests.isEmpty {
                        stressTestCard(snapshot.stressTests, baseCurrency: dashboard.baseCurrency)
                    }
                    positionsSection(snapshot, dashboard: dashboard)
                }

                recentOrdersSection(dashboard)
                transactionsSection(dashboard)
            }
        }
    }

    private var unconfiguredCard: some View {
        VStack(alignment: .leading, spacing: 10) {
            Label("尚未配置 SnapTrade Personal 凭证", systemImage: "key.horizontal")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            Text("请在后端 Worker Secrets 中配置 SNAPTRADE_CLIENT_ID 与 SNAPTRADE_CONSUMER_KEY 后下拉刷新。")
                .font(.subheadline)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        }
    }

    private func emptySyncHeroCard(_ dashboard: PortfolioDashboardDTO) -> some View {
        let activeConnections = dashboard.connections.filter { !$0.disabled }
        let hasConnections = !dashboard.connections.isEmpty
        let hasActiveConnection = !activeConnections.isEmpty
        let brokerageNames = (hasActiveConnection ? activeConnections : dashboard.connections)
            .map(\.brokerageName)
            .joined(separator: "、")

        let badgeText: String
        let badgeColor: Color
        let symbolName: String
        let symbolColor: Color
        let headline: String
        let detail: String
        let buttonTitle: String

        if hasActiveConnection {
            badgeText = "只读通道已打通"
            badgeColor = DesignTokens.Colors.techCyan
            symbolName = "arrow.triangle.2.circlepath.circle.fill"
            symbolColor = DesignTokens.Colors.techCyan
            headline = "券商已连接，等待账户数据同步"
            detail = "已检测到 \(brokerageNames) 只读连接，SnapTrade 正在等待券商侧首次回传账户与持仓明细（如 IBKR Flex 首次同步通常需要等待券商报表生成）。数据到达后，本页将自动切换为完整投资组合视图。"
            buttonTitle = "立即检查同步"
        } else if hasConnections {
            badgeText = "连接需要重新授权"
            badgeColor = DesignTokens.Colors.financialShift
            symbolName = "exclamationmark.triangle.circle.fill"
            symbolColor = DesignTokens.Colors.financialShift
            headline = "券商连接已停用"
            detail = "\(brokerageNames) 当前处于停用状态，请前往 SnapTrade Dashboard 完成重新授权后再检查同步状态。"
            buttonTitle = "重新检查连接"
        } else {
            badgeText = "尚未关联券商"
            badgeColor = DesignTokens.Colors.textSecondary
            symbolName = "link.badge.plus"
            symbolColor = DesignTokens.Colors.techBlue
            headline = "尚未关联券商连接"
            detail = "后端 SnapTrade Personal 凭证已就绪，请先在 SnapTrade Dashboard 绑定至少一家只读券商账户，之后回来刷新即可同步持仓。"
            buttonTitle = "重新检查连接"
        }

        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .center, spacing: 10) {
                Image(systemName: symbolName)
                    .font(.title2)
                    .symbolRenderingMode(.hierarchical)
                    .foregroundStyle(symbolColor)
                    .accessibilityHidden(true)

                Text(badgeText)
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(badgeColor)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 5)
                    .background(badgeColor.opacity(0.14), in: Capsule())

                Spacer()
            }

            VStack(alignment: .leading, spacing: 6) {
                Text(headline)
                    .font(.title3.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Text(detail)
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Divider().overlay(DesignTokens.Colors.hairline)

            VStack(alignment: .leading, spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("最近检查：\(formatTimestamp(dashboard.retrievedAt))")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                    if let macro = dashboard.marketContext.macroRegime {
                        Text("宏观：\(macroLabel(macro)) · 流动性：\(liquidityLabel(dashboard.marketContext.liquidityRegime))")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                }

                Button {
                    DesignTokens.selectionTick()
                    Task { await store.loadPortfolio(force: true) }
                } label: {
                    HStack(spacing: 8) {
                        if store.isLoadingPortfolio {
                            ProgressView()
                                .controlSize(.small)
                                .tint(.white)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.subheadline.weight(.semibold))
                        }
                        Text(store.isLoadingPortfolio ? "正在检查…" : buttonTitle)
                            .font(.subheadline.weight(.semibold))
                    }
                    .foregroundStyle(.white)
                    .frame(maxWidth: .infinity)
                    .frame(minHeight: 44)
                    .background(
                        DesignTokens.Colors.techBlue.opacity(store.isLoadingPortfolio ? 0.72 : 1.0),
                        in: Capsule()
                    )
                }
                .buttonStyle(.plain)
                .disabled(store.isLoadingPortfolio)
                .accessibilityLabel(buttonTitle)
                .accessibilityHint("从后端重新向 SnapTrade 查询账户同步状态")
            }
        }
        .padding(18)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        }
    }

    private func connectionsStatusCard(_ connections: [PortfolioConnectionDTO]) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("已接入券商连接（\(connections.count)）")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            VStack(spacing: 8) {
                ForEach(connections) { conn in
                    let (statusText, statusColor): (String, Color) = if conn.disabled {
                        ("已停用", DesignTokens.Colors.financialShift)
                    } else if conn.accountsCount == 0 {
                        ("等待同步", DesignTokens.Colors.techCyan)
                    } else {
                        ("已同步 \(conn.accountsCount) 账户", DesignTokens.Colors.financialUp)
                    }
                    let permissionLabel = conn.connectionType == "read" ? "只读权限" : conn.connectionType

                    HStack(spacing: 12) {
                        Image(systemName: conn.disabled ? "exclamationmark.shield" : "checkmark.shield.fill")
                            .font(.title3)
                            .symbolRenderingMode(.hierarchical)
                            .foregroundStyle(statusColor)
                            .accessibilityHidden(true)

                        VStack(alignment: .leading, spacing: 2) {
                            Text(conn.brokerageName)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text("\(permissionLabel) · \(conn.brokerageSlug)")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                                .minimumScaleFactor(0.82)
                        }

                        Spacer()

                        Text(statusText)
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(statusColor)
                            .padding(.horizontal, 10)
                            .padding(.vertical, 5)
                            .background(statusColor.opacity(0.14), in: Capsule())
                    }
                    .padding(.vertical, 4)
                    .accessibilityElement(children: .combine)

                    if conn.id != connections.last?.id {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            }
            .padding(14)
            .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
            }
        }
    }

    private func readyModulesPreviewCard(_ dashboard: PortfolioDashboardDTO) -> some View {
        let modules: [(icon: String, title: String, subtitle: String)] = [
            ("chart.pie.fill", "净资产与多空敞口", "总净值、现金占比、Top1/Top5 集中度"),
            ("shield.lefthalf.filled", "保证金与压力测试", "安全边际、杠杆率、Beta 与情景回撤"),
            ("list.bullet.rectangle.portrait", "持仓与估值联动", "股票/ETF/期权明细，直达站内研报"),
            ("sparkles", "AI 组合风控诊断", "结合宏观与流动性一键生成风险建议"),
        ]
        let columns = [
            GridItem(.flexible(), spacing: 10),
            GridItem(.flexible(), spacing: 10),
        ]

        return VStack(alignment: .leading, spacing: 10) {
            HStack(spacing: 8) {
                Text("数据到达后将自动呈现")
                    .font(.headline)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                Text("云端缓存 · 本地加速")
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .padding(.horizontal, 8)
                    .padding(.vertical, 4)
                    .background(DesignTokens.Colors.elevated, in: Capsule())
            }

            LazyVGrid(columns: columns, spacing: 10) {
                ForEach(modules, id: \.title) { item in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack {
                            Image(systemName: item.icon)
                                .font(.subheadline.weight(.semibold))
                                .symbolRenderingMode(.hierarchical)
                                .foregroundStyle(DesignTokens.Colors.techBlue)
                                .accessibilityHidden(true)
                            Spacer()
                            Text("待同步")
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }

                        Text(item.title)
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)

                        Text(item.subtitle)
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(12)
                    .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
                    .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
                    .accessibilityElement(children: .combine)
                }
            }

            if !dashboard.fxNote.isEmpty {
                Text(dashboard.fxNote)
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
        }
        .padding(16)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        }
    }

    private func bannerCard(icon: String, title: String, detail: String, tint: Color) -> some View {
        HStack(alignment: .top, spacing: 10) {
            Image(systemName: icon)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(tint)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(tint)
                Text(detail)
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                .strokeBorder(tint.opacity(0.35), lineWidth: 1)
        }
    }

    private func heroCard(_ dashboard: PortfolioDashboardDTO) -> some View {
        let snapshot = dashboard.snapshot
        let exposure = snapshot?.exposure
        let margin = snapshot?.margin

        return VStack(alignment: .leading, spacing: 14) {
            HStack(alignment: .top) {
                VStack(alignment: .leading, spacing: 4) {
                    Text("估算总净资产（\(dashboard.baseCurrency)）")
                        .font(.caption.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.textSecondary)

                    Text(formatCurrency(exposure?.netEquity, currency: dashboard.baseCurrency))
                        .font(.system(size: 30, weight: .bold, design: .rounded).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                }

                Spacer()

                if let margin {
                    marginBadge(margin.status)
                }
            }

            if let exposure {
                HStack(spacing: 16) {
                    metricPill(title: "总敞口", value: formatCurrency(exposure.grossExposure, currency: dashboard.baseCurrency))
                    metricPill(title: "现金占比", value: String(format: "%.1f%%", exposure.cashWeightPct))
                    metricPill(title: "Top1 / Top5", value: String(format: "%.0f%% / %.0f%%", exposure.top1WeightPct, exposure.top5WeightPct))
                }
            }

            if let margin {
                HStack(spacing: 16) {
                    metricPill(title: "安全边际", value: formatCurrency(margin.excessLiquidity, currency: dashboard.baseCurrency))
                    metricPill(title: "杠杆率", value: String(format: "%.2fx", margin.leverageRatio))
                    metricPill(title: "Beta", value: snapshot?.exposure.factorExposures["portfolio_beta"].map { String(format: "%.2f", $0) } ?? "—")
                }
            }

            Divider().overlay(DesignTokens.Colors.hairline)

            HStack(spacing: 10) {
                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text("更新时间：\(formatTimestamp(dashboard.cache?.syncedAt ?? dashboard.retrievedAt))")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                        if store.isRefreshingPortfolioInBackground && !store.isLoadingPortfolio {
                            HStack(spacing: 4) {
                                ProgressView()
                                    .controlSize(.mini)
                                Text("同步中")
                                    .font(.caption2.weight(.medium))
                            }
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                            .padding(.horizontal, 6)
                            .padding(.vertical, 2)
                            .background(DesignTokens.Colors.techCyan.opacity(0.12), in: Capsule())
                        }
                    }
                    if let syncErr = dashboard.cache?.lastSyncError, !syncErr.isEmpty {
                        Text("后台同步暂不可用，当前展示最近缓存快照")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.financialShift)
                            .lineLimit(1)
                    }
                    if let macro = dashboard.marketContext.macroRegime {
                        Text("宏观：\(macroLabel(macro)) · 流动性：\(liquidityLabel(dashboard.marketContext.liquidityRegime))")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                }

                Spacer()

                Button {
                    DesignTokens.selectionTick()
                    Task { await store.loadPortfolio(force: true) }
                } label: {
                    Group {
                        if store.isLoadingPortfolio {
                            ProgressView()
                                .controlSize(.small)
                        } else {
                            Image(systemName: "arrow.clockwise")
                                .font(.subheadline.weight(.semibold))
                        }
                    }
                    .frame(width: 44, height: 44)
                    .liquidGlass(Circle())
                }
                .buttonStyle(.plain)
                .disabled(store.isLoadingPortfolio)
                .accessibilityLabel("刷新持仓")
                .accessibilityHint("从 SnapTrade 重新拉取最新持仓与账户余额")

                Button {
                    DesignTokens.selectionTick()
                    Task { await store.diagnosePortfolio() }
                } label: {
                    HStack(spacing: 6) {
                        if store.isDiagnosingPortfolio {
                            ProgressView().controlSize(.small)
                        } else {
                            Image(systemName: "sparkles")
                        }
                        Text(store.isDiagnosingPortfolio ? "诊断中" : "AI 诊断")
                    }
                    .font(.caption.weight(.semibold))
                    .foregroundStyle(.white)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 44)
                    .background(DesignTokens.Colors.techBlue, in: Capsule())
                }
                .buttonStyle(.plain)
                .disabled(store.isDiagnosingPortfolio || (snapshot?.positions.isEmpty ?? true))
                .accessibilityLabel("生成 AI 组合风控诊断")
                .accessibilityHint("结合当前持仓与宏观信号生成风控建议")
            }
        }
        .padding(18)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        }
    }

    private func metricPill(title: String, value: String) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(.subheadline.weight(.semibold).monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private func marginBadge(_ status: String) -> some View {
        let (text, color): (String, Color) = switch status {
        case "healthy": ("边际充足", DesignTokens.Colors.financialUp)
        case "watch": ("杠杆关注", DesignTokens.Colors.financialShift)
        default: ("保证金预警", DesignTokens.Colors.financialDown)
        }
        return Text(text)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 10)
            .padding(.vertical, 5)
            .background(color.opacity(0.14), in: Capsule())
    }

    // MARK: - AI 诊断卡片

    private func diagnosisCard(_ diagnosis: PortfolioAiDiagnosisDTO, history: [PortfolioDiagnosisSummaryDTO]) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Label("AI 仓位风控诊断", systemImage: "sparkles")
                    .font(.subheadline.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                riskRatingBadge(diagnosis.riskRating)
            }

            Text(diagnosis.headline)
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            Text(diagnosis.summary)
                .font(.subheadline)
                .foregroundStyle(DesignTokens.Colors.textSecondary)

            if !diagnosis.topRisks.isEmpty || !diagnosis.suggestedActions.isEmpty {
                DisclosureGroup(isExpanded: $isDiagnosisExpanded) {
                    VStack(alignment: .leading, spacing: 10) {
                        if !diagnosis.topRisks.isEmpty {
                            Text("核心风险项")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                            ForEach(diagnosis.topRisks) { risk in
                                VStack(alignment: .leading, spacing: 3) {
                                    Text("[\(risk.severity.uppercased())] \(risk.title)")
                                        .font(.caption.weight(.semibold))
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    Text(risk.detail)
                                        .font(.caption)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                }
                                .padding(10)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                            }
                        }

                        if !diagnosis.optionAndMarginReview.isEmpty {
                            Text("期权与保证金审查")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                            Text(diagnosis.optionAndMarginReview)
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }

                        if !diagnosis.valuationAlignmentNotes.isEmpty {
                            Text("站内估值对齐")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                            Text(diagnosis.valuationAlignmentNotes)
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }

                        if !diagnosis.suggestedActions.isEmpty {
                            Text("建议动作（仅研究参考）")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                            ForEach(diagnosis.suggestedActions) { act in
                                Text("[\(act.priority.uppercased())] \(act.action)：\(act.rationale)")
                                    .font(.caption)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                        }
                    }
                    .padding(.top, 8)
                } label: {
                    Text(isDiagnosisExpanded ? "收起完整风险与行动建议" : "展开风险清单、期权与估值评述")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                }
            }

            HStack {
                Text("\(diagnosis.model) · \(formatTimestamp(diagnosis.createdAt))")
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                Spacer()
                if history.count > 1 {
                    Menu("历史诊断 (\(history.count))") {
                        ForEach(history) { item in
                            Button("\(formatTimestamp(item.createdAt)) · \(item.headline)") {
                                Task { await store.loadPortfolio(force: false, diagnosisId: item.diagnosisId) }
                            }
                        }
                    }
                    .font(.caption2.weight(.semibold))
                }
            }
        }
        .padding(16)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        }
    }

    private func riskRatingBadge(_ rating: String) -> some View {
        let (label, color): (String, Color) = switch rating {
        case "low": ("低风险", DesignTokens.Colors.financialUp)
        case "moderate": ("中等风险", DesignTokens.Colors.techBlue)
        case "elevated": ("偏高风险", DesignTokens.Colors.financialShift)
        default: ("高风险", DesignTokens.Colors.financialDown)
        }
        return Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 9)
            .padding(.vertical, 4)
            .background(color.opacity(0.14), in: Capsule())
    }

    // MARK: - 券商账户

    private func accountsSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("券商账户（\(dashboard.accounts.count)）")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            ForEach(dashboard.accounts) { acct in
                VStack(alignment: .leading, spacing: 8) {
                    HStack {
                        VStack(alignment: .leading, spacing: 2) {
                            Text(acct.displayName)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text("\(acct.brokerageName) · \(acct.maskedNumber.isEmpty ? "无尾号" : acct.maskedNumber) · \(acct.cashOrMargin)")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        Spacer()
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(
                                acct.reportedNetValue.map { formatCurrency($0.amount, currency: $0.currency) }
                                ?? formatCurrency(acct.estimatedBaseNetValue, currency: dashboard.baseCurrency)
                            )
                            .font(.subheadline.weight(.bold).monospacedDigit())
                            if let pct = acct.allocationPct {
                                Text(String(format: "占比 %.1f%%", pct))
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                        }
                    }

                    HStack(spacing: 12) {
                        if !acct.cashBalances.isEmpty {
                            Text("现金：\(acct.cashBalances.map { formatCurrency($0.amount, currency: $0.currency) }.joined(separator: " / "))")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        if let bp = acct.buyingPower, !bp.isEmpty {
                            Text("买力：\(bp.map { formatCurrency($0.amount, currency: $0.currency) }.joined(separator: " / "))")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }

                    if let loans = acct.marginLoans, !loans.isEmpty {
                        Text("融资借款：\(loans.map { formatCurrency($0.amount, currency: $0.currency) }.joined(separator: " / "))")
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.financialShift)
                    }

                    HStack {
                        Text("\(acct.positionsCount) 笔持仓")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                        Spacer()
                        Text("券商时间：\(formatTimestamp(acct.balancesAsOf ?? acct.positionsAsOf))")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
                .padding(14)
                .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                        .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
                }
            }
        }
    }

    // MARK: - 压力测试

    private func stressTestCard(_ tests: [PortfolioStressTestDTO], baseCurrency: String) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("情景压力测试")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            VStack(spacing: 8) {
                ForEach(tests) { item in
                    HStack {
                        Text(item.label)
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        Spacer()
                        VStack(alignment: .trailing, spacing: 2) {
                            Text(String(format: "%.2f%%", item.estimatedDrawdownPct))
                                .font(.footnote.weight(.bold).monospacedDigit())
                                .foregroundStyle(item.estimatedDrawdownPct >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                            Text(formatSignedCurrency(item.estimatedPnl, currency: baseCurrency))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }
                    if item.id != tests.last?.id {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                }
            }
            .padding(14)
            .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
            .overlay {
                RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
            }
        }
    }

    // MARK: - 统一持仓

    private func positionsSection(_ snapshot: PortfolioRiskSnapshotDTO, dashboard: PortfolioDashboardDTO) -> some View {
        let filtered = snapshot.positions.filter { pos in
            if selectedAccountId != "all" && pos.accountId != selectedAccountId { return false }
            switch positionFilter {
            case .all: return true
            case .equity: return pos.assetType == "equity" || pos.assetType == "etf"
            case .option: return pos.assetType == "option"
            }
        }

        return VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("统一持仓（\(filtered.count)）")
                    .font(.headline)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                if dashboard.accounts.count > 1 {
                    Menu {
                        Button("全部账户") { selectedAccountId = "all" }
                        ForEach(dashboard.accounts) { acct in
                            Button(acct.displayName) { selectedAccountId = acct.accountId }
                        }
                    } label: {
                        Text(selectedAccountId == "all" ? "全部账户" : (dashboard.accounts.first(where: { $0.accountId == selectedAccountId })?.displayName ?? "筛选账户"))
                            .font(.caption.weight(.medium))
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                    }
                }
            }

            HStack(spacing: 8) {
                ForEach(PortfolioPositionFilter.allCases) { item in
                    let active = positionFilter == item
                    Button {
                        DesignTokens.selectionTick()
                        positionFilter = item
                    } label: {
                        Text(item.rawValue)
                            .font(.caption.weight(.medium))
                            .foregroundStyle(active ? DesignTokens.Colors.canvas : DesignTokens.Colors.textSecondary)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 6)
                            .background(active ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.elevated, in: Capsule())
                    }
                    .buttonStyle(.plain)
                }
            }

            if snapshot.positions.isEmpty {
                VStack(alignment: .leading, spacing: 6) {
                    Label("当前账户暂无持仓头寸", systemImage: "tray")
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text("账户现金余额已同步；建仓或下一次券商同步后，下拉刷新即可查看持仓与 AI 诊断。")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .padding(16)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                        .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
                }
            } else if filtered.isEmpty {
                Text("当前筛选条件下暂无持仓")
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .padding(16)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
            } else {
                ForEach(filtered) { pos in
                    positionRow(pos, baseCurrency: dashboard.baseCurrency)
                }
            }
        }
    }

    private func positionRow(_ pos: PortfolioPositionDTO, baseCurrency: String) -> some View {
        let covered = pos.researchLink?.covered == true
        let content = VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 10) {
                CompanyLogoView(ticker: pos.ticker, size: 32, cornerRadius: 8)

                VStack(alignment: .leading, spacing: 2) {
                    HStack(spacing: 6) {
                        Text(pos.displaySymbol)
                            .font(.subheadline.weight(.bold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        if pos.cashEquivalent {
                            Text("现金等价")
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .padding(.horizontal, 6)
                                .padding(.vertical, 2)
                                .background(DesignTokens.Colors.elevated, in: Capsule())
                        }
                    }

                    if let opt = pos.optionDetails {
                        Text("\(opt.underlyingTicker) · \(opt.optionType.uppercased()) \(opt.strikePrice.map { String(format: "%.1f", $0) } ?? "—") · \(opt.expirationDate)")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    } else {
                        Text("\(pos.accountName) · 数量 \(formatQty(pos.quantity))")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                }

                Spacer()

                VStack(alignment: .trailing, spacing: 2) {
                    Text(formatCurrency(pos.marketValue, currency: pos.currency))
                        .font(.subheadline.weight(.semibold).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)

                    HStack(spacing: 6) {
                        if let pnl = pos.unrealizedPnl {
                            Text(formatSignedCurrency(pnl, currency: pos.currency))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(pnl >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                        }
                        Text(String(format: "%.1f%%", pos.weightPct))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
            }

            if covered, let link = pos.researchLink {
                HStack(spacing: 6) {
                    Image(systemName: "doc.text.magnifyingglass")
                        .font(.caption2)
                    Text(valuationBadgeText(link))
                        .font(.caption2.weight(.medium))
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption2)
                }
                .foregroundStyle(DesignTokens.Colors.techBlue)
                .padding(.top, 2)
            }
        }
        .padding(14)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
        .overlay {
            RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        }

        return Group {
            if covered {
                Button {
                    DesignTokens.selectionTick()
                    store.selectCompany(pos.ticker)
                } label: {
                    content
                }
                .buttonStyle(.plain)
            } else {
                content
            }
        }
    }

    // MARK: - 近期订单与流水

    private func recentOrdersSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("近 24 小时订单（\(dashboard.recentOrders.count)）")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            if dashboard.recentOrders.isEmpty {
                Text("过去 24 小时内投资账户暂无订单记录")
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
            } else {
                VStack(spacing: 8) {
                    ForEach(dashboard.recentOrders.prefix(15)) { order in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(order.symbol) · \(order.action.uppercased())")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Text("\(order.accountName) · \(order.orderType.uppercased()) · \(order.status.uppercased())")
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                            Spacer()
                            VStack(alignment: .trailing, spacing: 2) {
                                Text("\(formatQty(order.filledQuantity ?? 0)) / \(order.totalQuantity.map(formatQty) ?? "—")")
                                    .font(.caption.monospacedDigit())
                                Text(formatTimestamp(order.timePlaced))
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                        if order.id != dashboard.recentOrders.prefix(15).last?.id {
                            Divider().overlay(DesignTokens.Colors.hairline)
                        }
                    }
                }
                .padding(14)
                .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
            }
        }
    }

    private func transactionsSection(_ dashboard: PortfolioDashboardDTO) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("近期交易流水（\(dashboard.transactions.count)）")
                .font(.headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            if dashboard.transactions.isEmpty {
                Text("近 30 天暂无交易与资金流水")
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .padding(14)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
            } else {
                VStack(spacing: 8) {
                    ForEach(dashboard.transactions.prefix(20)) { tx in
                        HStack {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(tx.symbol ?? tx.type.uppercased()) · \(tx.type.uppercased())")
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Text(tx.description.isEmpty ? tx.accountName : tx.description)
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            VStack(alignment: .trailing, spacing: 2) {
                                Text(formatSignedCurrency(tx.amount, currency: tx.currency ?? dashboard.baseCurrency))
                                    .font(.caption.weight(.semibold).monospacedDigit())
                                    .foregroundStyle((tx.amount ?? 0) >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.textPrimary)
                                Text(formatTimestamp(tx.date))
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                        if tx.id != dashboard.transactions.prefix(20).last?.id {
                            Divider().overlay(DesignTokens.Colors.hairline)
                        }
                    }
                }
                .padding(14)
                .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous))
            }
        }
    }

    // MARK: - 格式化辅助

    private func valuationBadgeText(_ link: PortfolioResearchLinkDTO) -> String {
        let pos: String = switch link.pricePosition {
        case "below": "低于站内估值区间"
        case "within": "位于站内估值区间内"
        case "above": "高于站内估值区间"
        default: "查看站内估值研报"
        }
        if let gap = link.gapToBasePct {
            return String(format: "%@ (%+.1f%%)", pos, gap)
        }
        return pos
    }

    private static var currencyFormatters: [String: NumberFormatter] = [:]

    private static let isoWithFractionalParser: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f
    }()

    private static let isoStandardParser = ISO8601DateFormatter()

    private static let shortTimestampFormatter: DateFormatter = {
        let f = DateFormatter()
        f.dateFormat = "MM-dd HH:mm"
        return f
    }()

    private func formatCurrency(_ value: Double?, currency: String) -> String {
        guard let value, value.isFinite else { return "—" }
        let key = "\(currency):\(abs(value) >= 1000 ? 0 : 2)"
        let formatter: NumberFormatter
        if let cached = Self.currencyFormatters[key] {
            formatter = cached
        } else {
            let f = NumberFormatter()
            f.numberStyle = .currency
            f.currencyCode = currency
            f.maximumFractionDigits = abs(value) >= 1000 ? 0 : 2
            Self.currencyFormatters[key] = f
            formatter = f
        }
        return formatter.string(from: NSNumber(value: value)) ?? "\(value) \(currency)"
    }

    private func formatSignedCurrency(_ value: Double?, currency: String) -> String {
        guard let value, value.isFinite else { return "—" }
        let prefix = value > 0 ? "+" : ""
        return prefix + formatCurrency(value, currency: currency)
    }

    private func formatQty(_ value: Double) -> String {
        if value.rounded() == value {
            return String(format: "%.0f", value)
        }
        return String(format: "%.2f", value)
    }

    private func formatTimestamp(_ raw: String?) -> String {
        guard let raw, !raw.isEmpty else { return "—" }
        let date = Self.isoWithFractionalParser.date(from: raw) ?? Self.isoStandardParser.date(from: raw)
        guard let date else { return String(raw.prefix(16)) }
        return Self.shortTimestampFormatter.string(from: date)
    }

    private func macroLabel(_ raw: String) -> String {
        switch raw {
        case "goldilocks": "温和增长"
        case "reflation": "再通胀"
        case "stagflation": "滞胀压力"
        case "recession_risk": "衰退防御"
        default: "中性换挡"
        }
    }

    private func liquidityLabel(_ raw: String?) -> String {
        switch raw {
        case "risk_on_easing": "宽松"
        case "neutral_mixed": "中性"
        case "tightening_fragile": "收紧"
        case "deleveraging_stress": "去杠杆"
        default: "—"
        }
    }
}

#if DEBUG
#Preview("等待同步 · 深色") {
    let store = SpontraStore()
    store.activeDestination = .portfolio
    store.debugPortfolioDashboard = PortfolioPreviewFixtures.syncing
    return PortfolioStageView()
        .environment(store)
        .preferredColorScheme(.dark)
}

#Preview("等待同步 · 浅色") {
    let store = SpontraStore()
    store.activeDestination = .portfolio
    store.debugPortfolioDashboard = PortfolioPreviewFixtures.syncing
    return PortfolioStageView()
        .environment(store)
        .preferredColorScheme(.light)
}

#Preview("完整持仓 · 深色") {
    let store = SpontraStore()
    store.activeDestination = .portfolio
    store.debugPortfolioDashboard = PortfolioPreviewFixtures.populated
    return PortfolioStageView()
        .environment(store)
        .preferredColorScheme(.dark)
}
#endif
