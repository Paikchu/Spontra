import SwiftUI

struct WorkspaceSidebar: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dynamicTypeSize) private var dynamicTypeSize
    @ScaledMetric(relativeTo: .headline) private var primaryTitleSize: CGFloat = 19
    @ScaledMetric(relativeTo: .subheadline) private var companyTitleSize: CGFloat = 16
    var isDocked = false

    private var rowInset: CGFloat { isDocked ? 10 : 12 }

    var body: some View {
        if isDocked {
            VStack(spacing: 0) {
                sidebarList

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
                .padding(.top, 12)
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

                primaryEntryRow(
                    icon: "globe.asia.australia",
                    title: "宏观",
                    isSelected: store.activeDestination == .macro
                ) {
                    DesignTokens.selectionTick()
                    store.selectDestination(.macro)
                }

                primaryEntryRow(
                    icon: "square.grid.2x2",
                    title: "行业",
                    isSelected: store.activeDestination == .industry
                ) {
                    DesignTokens.selectionTick()
                    store.selectDestination(.industry)
                }

                primaryEntryRow(
                    icon: "arrow.left.arrow.right.circle",
                    title: "资金面",
                    isSelected: store.activeDestination == .capitalFlow
                ) {
                    DesignTokens.selectionTick()
                    store.selectDestination(.capitalFlow)
                }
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
            HStack(spacing: 8) {
                ProgressView()
                    .tint(DesignTokens.Colors.techCyan)
                Text("加载公司...")
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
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
        let labelLayout = isDocked || dynamicTypeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(spacing: 10))

        return sidebarRow(isSelected: isSelected) {
            DesignTokens.selectionTick()
            store.selectCompany(company.ticker)
        } label: {
            HStack(spacing: 10) {
                CompanyLogoView(ticker: company.ticker, size: 22, cornerRadius: 6)

                labelLayout {
                    Text(company.ticker)
                        .font(.system(size: companyTitleSize, weight: .semibold).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .fixedSize(horizontal: true, vertical: false)

                    Text(company.displayName)
                        .font(isDocked ? .caption : .subheadline)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(2)
                }
            }
        }
        .accessibilityLabel("\(company.ticker) \(company.displayName)")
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
                .frame(height: DesignTokens.Layout.bottomPillHeight)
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
                        width: DesignTokens.Layout.bottomPillHeight,
                        height: DesignTokens.Layout.bottomPillHeight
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
                    if #available(iOS 26.0, *) {
                        Button(role: .close) {
                            dismiss()
                        }
                        .accessibilityLabel("关闭")
                        .accessibilityIdentifier("company-search-close")
                    } else {
                        Button {
                            dismiss()
                        } label: {
                            Image(systemName: "xmark")
                                .font(.system(size: 14, weight: .semibold))
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        .accessibilityLabel("关闭")
                        .accessibilityIdentifier("company-search-close")
                    }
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
