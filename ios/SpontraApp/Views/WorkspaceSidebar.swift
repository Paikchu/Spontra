import SwiftUI

struct WorkspaceSidebar: View {
    @Environment(SpontraStore.self) private var store
    @ScaledMetric(relativeTo: .headline) private var primaryTitleSize: CGFloat = 19
    @ScaledMetric(relativeTo: .subheadline) private var companyTitleSize: CGFloat = 16
    var isDocked = false

    private var rowInset: CGFloat { isDocked ? 10 : 12 }

    var body: some View {
        if isDocked {
            VStack(spacing: 0) {
                sidebarList
                    .padding(.top, DesignTokens.Layout.dockedSidebarTopOffset)

                Divider().overlay(DesignTokens.Colors.hairline)

                MenuBottomFloatingBar(isCompact: true)
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
            }
            .background(DesignTokens.Colors.canvas)
        } else {
            sidebarList
                .contentMargins(.bottom, DesignTokens.Layout.menuBottomClearance, for: .scrollContent)
                .mask {
                    VStack(spacing: 0) {
                        LinearGradient(
                            colors: [.clear, .black],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                        .frame(height: 8)

                        Color.black
                        LinearGradient(
                            colors: [.black, .clear],
                            startPoint: .top,
                            endPoint: .bottom
                        )
                        .frame(height: 72)
                    }
                }
                // 整体下移，让主要入口更靠近拇指热区
                .padding(.top, DesignTokens.Layout.drawerSidebarTopOffset)
        }
    }

    private var sidebarList: some View {
        List {
            Section {
                primaryEntryRow(
                    icon: "house",
                    title: "主页",
                    isSelected: store.activeDestination == .home
                ) {
                    DesignTokens.selectionTick()
                    store.selectDestination(.home)
                }

                primaryEntryRow(
                    icon: "briefcase",
                    title: "持仓",
                    isSelected: store.activeDestination == .portfolio
                ) {
                    DesignTokens.selectionTick()
                    store.selectDestination(.portfolio)
                }

                // 宏观 / 行业已下沉为底层研报板块，以报告形式推送到主页 UserAgent 对话流
            }

            Section {
                watchlistRows
            } header: {
                watchlistTitle
            }
        }
        .listStyle(.plain)
        .scrollContentBackground(.hidden)
        .scrollIndicators(.hidden)
    }

    private var watchlistTitle: some View {
        let items = store.sidebarCompanies
        let hasWatched = items.contains(where: \.isWatched)
        let hasHeldOnly = items.contains(where: { $0.isHeld && !$0.isWatched })
        let title = if hasWatched && hasHeldOnly {
            "自选与持仓"
        } else if !hasWatched && hasHeldOnly {
            "持仓公司"
        } else {
            "自选公司"
        }

        return Text(title)
            .font(.footnote.weight(.semibold))
            .foregroundStyle(DesignTokens.Colors.textSecondary)
            .textCase(nil)
            .padding(.leading, rowInset)
            .accessibilityAddTraits(.isHeader)
    }

    @ViewBuilder
    private var watchlistRows: some View {
        let items = store.sidebarCompanies
        if !items.isEmpty {
            ForEach(items) { item in
                companyRow(item)
            }
            .onMove { source, destination in
                store.moveSidebarCompanies(from: source, to: destination)
            }
        } else if store.isBootstrapping || (store.account.isSignedIn && ((store.account.profile == nil && store.account.isBusy) || (store.isLoadingPortfolio && store.displayPortfolioDashboard == nil))) {
            StageLoadingRow("加载公司...", verticalPadding: 4)
                .padding(.leading, rowInset)
                .listRowBackground(Color.clear)
                .listRowSeparator(.hidden)
        } else {
            sidebarRow(isSelected: false) {
                store.companyLookupSheet = .profile
            } label: {
                Text(store.account.isSignedIn ? "在个人资料中添加自选" : "登录后查看自选")
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
        }
    }

    private func companyRow(_ item: SidebarCompanyItem) -> some View {
        let company = item.company
        let isSelected = store.activeDestination == .company && company.ticker == store.selectedTicker
        let weight = item.isHeld ? store.portfolioWeightByTicker[company.ticker.uppercased()] : nil

        return sidebarRow(isSelected: isSelected) {
            DesignTokens.selectionTick()
            store.selectCompany(company.ticker)
        } label: {
            HStack(spacing: 10) {
                CompanyLogoView(ticker: company.ticker, size: 22, cornerRadius: 6)

                AdaptiveRow(spacing: 10, verticalSpacing: 2, horizontalAlignment: .center, forceVertical: isDocked) {
                    Text(company.ticker)
                        .font(.system(size: companyTitleSize, weight: .semibold).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .fixedSize(horizontal: true, vertical: false)

                    Text(company.displayName)
                        .font(isDocked ? .caption : .subheadline)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(2)
                }

                if item.isHeld, let weight {
                    Spacer(minLength: 4)
                    PositionWeightIndicator(weightPct: weight, isCompact: isDocked)
                }
            }
        }
        .accessibilityLabel(
            weight.map { "\(company.ticker) \(company.displayName)，仓位占比 \(PositionWeightIndicator.format($0))" }
                ?? "\(company.ticker) \(company.displayName)"
        )
        .swipeActions(edge: .trailing, allowsFullSwipe: true) {
            if item.isWatched {
                Button(role: .destructive) {
                    store.toggleWatchlist(company.ticker)
                } label: {
                    Label("移出自选", systemImage: "star.slash")
                }
            } else {
                Button {
                    store.toggleWatchlist(company.ticker)
                } label: {
                    Label("加入自选", systemImage: "star")
                }
                .tint(DesignTokens.Colors.techCyan)
            }
        }
        .onDrag {
            DesignTokens.lightImpact()
            return NSItemProvider(object: company.ticker as NSString)
        } preview: {
            HStack(spacing: 10) {
                CompanyLogoView(ticker: company.ticker, size: 22, cornerRadius: 6)
                Text(company.ticker)
                    .font(.system(size: companyTitleSize, weight: .semibold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Text(company.displayName)
                    .font(isDocked ? .caption : .subheadline)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(1)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .background(
                DesignTokens.Colors.elevated,
                in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
            )
        }
    }

    private func primaryEntryRow(
        icon: String,
        title: String,
        isSelected: Bool,
        action: @escaping () -> Void
    ) -> some View {
        sidebarRow(isSelected: isSelected, action: action) {
            HStack(spacing: 14) {
                Image(systemName: icon)
                    .font(.system(size: 19, weight: .regular))
                    .frame(width: 24, alignment: .center)

                Text(title)
                    .font(.system(size: primaryTitleSize, weight: .bold))
            }
            .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
    }

    private func sidebarRow<Label: View>(
        isSelected: Bool,
        action: @escaping () -> Void,
        @ViewBuilder label: () -> Label
    ) -> some View {
        Button(action: action) {
            label()
                .padding(.horizontal, rowInset)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                .background {
                    if isSelected {
                        RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                            .fill(DesignTokens.Colors.elevated)
                    }
                }
                .contentShape(Rectangle())
        }
        .buttonStyle(SidebarRowPressStyle())
        .accessibilityAddTraits(isSelected ? .isSelected : [])
        .listRowInsets(EdgeInsets(top: 1, leading: isDocked ? 6 : 14, bottom: 1, trailing: 14))
        .listRowBackground(Color.clear)
        .listRowSeparator(.hidden)
    }
}

// MARK: - 持仓个股仓位占比提示控件（环形进度 + 百分比，集中度偏高时变为提醒色）

struct PositionWeightIndicator: View {
    let weightPct: Double
    var isCompact = false

    /// 单票仓位超过该阈值视为集中度偏高
    static let concentrationThreshold: Double = 20

    static func format(_ value: Double) -> String {
        value >= 10 || value == 0 ? String(format: "%.0f%%", value) : String(format: "%.1f%%", value)
    }

    private var tint: Color {
        weightPct >= Self.concentrationThreshold
            ? DesignTokens.Colors.financialShift
            : DesignTokens.Colors.techCyan
    }

    var body: some View {
        let ringSize: CGFloat = isCompact ? 14 : 18
        let fraction = min(max(weightPct / 100, 0), 1)

        HStack(spacing: 5) {
            Text(Self.format(weightPct))
                .font(.caption2.weight(.semibold).monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .contentTransition(.numericText(value: weightPct))
                .fixedSize()

            ZStack {
                Circle()
                    .stroke(DesignTokens.Colors.hairline, lineWidth: 3)
                Circle()
                    .trim(from: 0, to: max(fraction, 0.02))
                    .stroke(tint, style: StrokeStyle(lineWidth: 3, lineCap: .round))
                    .rotationEffect(.degrees(-90))
            }
            .frame(width: ringSize, height: ringSize)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 4)
        .background(tint.opacity(0.10), in: Capsule())
        .animation(.smooth(duration: 0.35), value: weightPct)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("仓位占比 \(Self.format(weightPct))")
    }
}

private struct SidebarRowPressStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .background {
                if configuration.isPressed {
                    RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius)
                        .fill(Color(uiColor: .quaternarySystemFill))
                }
            }
    }
}

// MARK: - 侧边栏底部悬浮操作栏

struct MenuBottomFloatingBar: View {
    @Environment(SpontraStore.self) private var store
    var isCompact = false

    var body: some View {
        HStack(spacing: isCompact ? 6 : 10) {
            Button {
                store.companyLookupSheet = .profile
            } label: {
                HStack(spacing: 8) {
                    ProfileAvatar(profile: store.account.profile, size: 28)
                    if !isCompact {
                        Text(store.account.profile?.name ?? (store.account.isSignedIn ? "已登录" : "个人资料"))
                            .font(.subheadline.weight(.semibold))
                            .lineLimit(1)
                    }
                }
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .padding(.horizontal, isCompact ? 8 : 12)
                .frame(height: DesignTokens.Layout.floatingButtonSize)
                .liquidGlass(Capsule())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("个人资料")
            .accessibilityIdentifier("account-profile")

            Spacer(minLength: 0)

            Button {
                store.companyLookupSheet = .manage
            } label: {
                Image(systemName: "plus")
                    .font(.system(size: 18, weight: .semibold))
                    .foregroundStyle(.white)
                    .frame(
                        width: DesignTokens.Layout.floatingButtonSize,
                        height: DesignTokens.Layout.floatingButtonSize
                    )
                    .liquidGlass(Circle(), tint: DesignTokens.Colors.techBlue)
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("添加个股")
            .accessibilityIdentifier("sidebar-add-stock")
        }
    }
}

// MARK: - 搜索与管理账号自选公司

struct TickerWatchlistManagerSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""
    @FocusState private var isSearchFieldFocused: Bool
    let mode: CompanyLookupSheet

    init(mode: CompanyLookupSheet) {
        self.mode = mode
    }

    private var filteredCompanies: [HomeCompanyDTO] {
        store.companies.filter { $0.matches(query) }
    }

    var body: some View {
        NavigationStack {
            List {
                if let error = store.account.error {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
                if filteredCompanies.isEmpty {
                    ContentUnavailableView.search(text: query)
                        .listRowBackground(Color.clear)
                } else {
                    ForEach(filteredCompanies) { company in
                        HStack(spacing: 12) {
                            Button {
                                store.selectCompany(company.ticker)
                                dismiss()
                            } label: {
                                HStack(spacing: 10) {
                                    CompanyLogoView(ticker: company.ticker, size: 30)
                                    VStack(alignment: .leading, spacing: 2) {
                                        HStack(spacing: 6) {
                                            Text(company.ticker)
                                                .font(.subheadline.weight(.bold).monospacedDigit())
                                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                            Text(company.displayName)
                                                .font(.footnote)
                                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                        }
                                        Text("\(company.formattedFiscalLabel) · 营收 \(FinanceFormat.compactMoney(company.revenue?.value, currency: company.revenue?.currency ?? "USD"))")
                                            .font(.caption2.monospacedDigit())
                                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    }
                                }
                            }
                            .buttonStyle(.plain)

                            Spacer()

                            Button {
                                store.toggleWatchlist(company.ticker)
                            } label: {
                                Image(systemName: store.isWatched(company.ticker) ? "star.fill" : "star")
                                    .font(.system(size: 16))
                                    .foregroundStyle(
                                        store.isWatched(company.ticker)
                                            ? DesignTokens.Colors.techCyan
                                            : DesignTokens.Colors.textSecondary
                                    )
                                    .frame(width: 44, height: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .disabled(store.account.isBusy)
                            .accessibilityLabel(store.watchlistActionLabel(ticker: company.ticker, name: company.displayName))
                            .accessibilityIdentifier("watchlist-toggle-\(company.ticker)")
                        }
                        .listRowBackground(DesignTokens.Colors.card)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .scrollDismissesKeyboard(.interactively)
            .contentMargins(.top, 4, for: .scrollContent)
            .safeAreaInset(edge: .top, spacing: 0) {
                searchBar
            }
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle(mode == .search ? "搜索公司" : "添加个股")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackColor: DesignTokens.Colors.textSecondary) {
                        dismiss()
                    }
                    .accessibilityIdentifier("company-search-close")
                }
            }
        }
    }

    private var searchBar: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .font(.callout.weight(.medium))
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .accessibilityHidden(true)
                .onTapGesture {
                    isSearchFieldFocused = true
                }

            TextField("输入 Ticker 或公司名", text: $query)
                .font(.body)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .textInputAutocapitalization(.never)
                .autocorrectionDisabled(true)
                .submitLabel(.search)
                .focused($isSearchFieldFocused)
                .accessibilityIdentifier("company-search-field")

            if !query.isEmpty {
                Button {
                    query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill")
                        .font(.callout)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .padding(.trailing, -10)
                .accessibilityLabel("清空搜索")
                .accessibilityIdentifier("company-search-clear")
            }
        }
        .padding(.horizontal, 14)
        .frame(minHeight: 44)
        .liquidGlass(Capsule(), interactive: false)
        .padding(.horizontal, 16)
        .padding(.top, 4)
        .padding(.bottom, 10)
    }
}
