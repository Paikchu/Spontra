import SwiftUI

/// 主页舞台：与侧边栏「宏观」「行业」同级，呈现持仓风控总览入口卡。
struct HomeStageView: View {
    @Environment(SpontraStore.self) private var store

    var body: some View {
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: DesignTokens.Layout.cardSpacing) {
                portfolioEntryCard
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .background(DesignTokens.Colors.canvas)
        .refreshable {
            await store.refreshAll()
            if store.account.isSignedIn {
                await store.loadPortfolio(force: true)
            }
        }
        .task {
            if !store.isPortfolioPreviewActive, store.account.isSignedIn, store.portfolioDashboard == nil {
                await store.loadPortfolio(force: false)
            }
        }
        .onChange(of: store.account.isSignedIn) { _, signedIn in
            Task { await store.loadPortfolio(force: signedIn) }
        }
    }

    private var portfolioEntryCard: some View {
        Button {
            DesignTokens.selectionTick()
            store.selectDestination(.portfolio)
        } label: {
            VStack(alignment: .leading, spacing: 10) {
                HStack {
                    Label("持仓与风控总览", systemImage: "briefcase.fill")
                        .font(.subheadline.weight(.bold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }

                if !store.isPortfolioPreviewActive && !store.account.isSignedIn {
                    Text("登录后可实时查看 SnapTrade 券商账户、多空敞口、保证金安全边际与 AI 风控诊断。")
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                } else if !store.isPortfolioPreviewActive && store.isLoadingPortfolio && store.portfolioDashboard == nil {
                    HStack(spacing: 8) {
                        ProgressView().controlSize(.small)
                        Text("正在拉取实时持仓…")
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                } else if !store.isPortfolioPreviewActive, let error = store.portfolioError, store.portfolioDashboard == nil {
                    HStack(spacing: 6) {
                        Image(systemName: "exclamationmark.triangle.fill")
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.financialDown)
                        Text("持仓服务暂未响应，点击进入页面重试（\(error)）")
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineLimit(2)
                    }
                } else if let dashboard = store.displayPortfolioDashboard {
                    if !dashboard.configured {
                        Text("后端尚未配置 SnapTrade 凭证，点击查看配置说明。")
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    } else if dashboard.accounts.isEmpty {
                        let active = dashboard.connections.filter { !$0.disabled }
                        let hasActive = !active.isEmpty
                        let badgeText = hasActive ? "只读已连通" : (!dashboard.connections.isEmpty ? "已停用" : "待关联券商")
                        let badgeColor = hasActive ? DesignTokens.Colors.techCyan : (!dashboard.connections.isEmpty ? DesignTokens.Colors.financialShift : DesignTokens.Colors.textSecondary)
                        let names = (hasActive ? active : dashboard.connections).map(\.brokerageName).joined(separator: "、")
                        let statusTitle = if hasActive {
                            "已连接 \(names) · 等待券商首次同步"
                        } else if !dashboard.connections.isEmpty {
                            "\(names) 连接已停用，请前往 SnapTrade 重新授权"
                        } else {
                            "尚未在 SnapTrade 关联只读券商账户"
                        }

                        HStack(alignment: .center, spacing: 8) {
                            Text(statusTitle)
                                .font(.footnote.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .lineLimit(2)
                            Spacer(minLength: 8)
                            Text(badgeText)
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(badgeColor)
                                .padding(.horizontal, 8)
                                .padding(.vertical, 4)
                                .background(badgeColor.opacity(0.14), in: Capsule())
                        }
                        Text("同步完成后将自动展示净资产、持仓与 AI 风控")
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    } else if let snapshot = dashboard.snapshot {
                        HStack(alignment: .firstTextBaseline) {
                            Text(formatCurrency(snapshot.exposure.netEquity, currency: dashboard.baseCurrency))
                                .font(.title2.weight(.bold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Spacer()
                            Text("\(dashboard.accounts.count) 账户 · \(snapshot.positions.count) 持仓")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        if let diag = dashboard.diagnosis {
                            Text(diag.headline)
                                .font(.footnote)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(2)
                        }
                    } else {
                        Text("点击查看券商持仓、敞口压力测试与 AI 组合风控。")
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                } else {
                    Text("点击查看券商持仓、敞口压力测试与 AI 组合风控。")
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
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
        .buttonStyle(.plain)
    }

    private func formatCurrency(_ value: Double, currency: String) -> String {
        let fmt = NumberFormatter()
        fmt.numberStyle = .currency
        fmt.currencyCode = currency
        fmt.maximumFractionDigits = abs(value) >= 1000 ? 0 : 2
        return fmt.string(from: NSNumber(value: value)) ?? "\(value) \(currency)"
    }
}
