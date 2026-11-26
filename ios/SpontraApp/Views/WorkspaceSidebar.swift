import SwiftUI

struct WorkspaceSidebar: View {
    @Environment(SpontraStore.self) private var store
    @ScaledMetric(relativeTo: .headline) private var primaryTitleSize: CGFloat = 19
    @ScaledMetric(relativeTo: .subheadline) private var companyTitleSize: CGFloat = 16
    let sidebarWidth: CGFloat
    var isDocked = false
    let onClose: () -> Void

    private var rowInset: CGFloat { isDocked ? 10 : 12 }

    var body: some View {
        if isDocked {
            VStack(spacing: 0) {
                sidebarList

                Divider().overlay(DesignTokens.Colors.hairline)

                bottomBar
                    .padding(.horizontal, 14)
                    .padding(.vertical, 8)
            }
            .frame(width: sidebarWidth)
            .background(DesignTokens.Colors.canvas)
        } else {
            ZStack(alignment: .bottom) {
                HStack(spacing: 0) {
                    sidebarList
                        .frame(width: sidebarWidth)
                        .mask(
                            VStack(spacing: 0) {
                                Color.black
                                LinearGradient(
                                    colors: [Color.black, Color.clear],
                                    startPoint: .top,
                                    endPoint: .bottom
                                )
                                .frame(height: 96)
                            }
                            .ignoresSafeArea(edges: .bottom)
                        )

                    Color.clear
                        .contentShape(Rectangle())
                        .onTapGesture(perform: onClose)
                }

                bottomBar
                    .padding(.horizontal, 26)
                    .padding(.bottom, 16)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
    }

    private var bottomBar: some View {
        MenuBottomFloatingBar(
            onAddWatchlist: { store.isSearchSheetPresented = true }
        )
    }

    private var sidebarList: some View {
        let companyLabelLayout = isDocked
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: 2))
            : AnyLayout(HStackLayout(spacing: 10))

        return ScrollView(showsIndicators: isDocked) {
            VStack(alignment: .leading, spacing: isDocked ? 12 : 28) {
                // 顶部固定一级入口：宏观 / 行业（线性图标 + 粗体文字，垂直左对齐）
                VStack(alignment: .leading, spacing: isDocked ? 0 : 6) {
                    primaryEntryRow(
                        icon: "globe.asia.australia",
                        title: "宏观",
                        isSelected: store.activeDestination == .macro
                    ) {
                        store.selectDestination(.macro)
                    }

                    primaryEntryRow(
                        icon: "square.grid.2x2",
                        title: "行业",
                        isSelected: store.activeDestination == .industry
                    ) {
                        store.selectDestination(.industry)
                    }
                }

                VStack(alignment: .leading, spacing: isDocked ? 4 : 10) {
                    Text("自选公司")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .padding(.leading, rowInset)

                    if store.watchlistCompanies.isEmpty {
                        if store.isBootstrapping {
                            HStack(spacing: 8) {
                                ProgressView()
                                    .scaleEffect(0.85)
                                    .tint(DesignTokens.Colors.techCyan)
                                Text("加载自选...")
                                    .font(.subheadline)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                            .padding(.leading, rowInset)
                        } else {
                            Button {
                                store.isSearchSheetPresented = true
                            } label: {
                                Text("点击下方添加自选公司")
                                    .font(.subheadline)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                            .buttonStyle(.plain)
                            .padding(.leading, rowInset)
                        }
                    } else {
                        VStack(alignment: .leading, spacing: isDocked ? 0 : 4) {
                            ForEach(store.watchlistCompanies) { company in
                                let isSelected = store.activeDestination == .company
                                    && company.ticker == store.selectedTicker

                                sidebarRow(isSelected: isSelected) {
                                    store.selectCompany(company.ticker)
                                } label: {
                                    HStack(spacing: 10) {
                                        CompanyLogoView(ticker: company.ticker, size: 22, cornerRadius: 6)

                                        companyLabelLayout {
                                            Text(company.ticker)
                                                .font(.system(size: companyTitleSize, weight: .semibold).monospacedDigit())
                                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                                .fixedSize(horizontal: true, vertical: false)

                                            Text(company.displayName)
                                                .font(isDocked ? .caption : .system(size: companyTitleSize))
                                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                                .lineLimit(isDocked ? 2 : 1)
                                        }
                                        .layoutPriority(1)
                                    }
                                }
                                .contextMenu {
                                    Button(role: .destructive) {
                                        store.toggleWatchlist(company.ticker)
                                    } label: {
                                        Label("移出自选", systemImage: "star.slash")
                                    }
                                }
                            }
                        }
                    }
                }
            }
            .padding(.leading, isDocked ? 4 : 14)
            .padding(.trailing, 14)
            .padding(.top, isDocked ? 8 : 19)
            .padding(.bottom, isDocked ? 8 : DesignTokens.Layout.menuBottomClearance + 20)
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
                .frame(maxWidth: .infinity, minHeight: isDocked ? 44 : 36, alignment: .leading)
                .contentShape(Rectangle())
        }
        .buttonStyle(SidebarRowPressStyle())
        .accessibilityAddTraits(isSelected ? .isSelected : [])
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
    let onAddWatchlist: () -> Void

    var body: some View {
        HStack(spacing: 10) {
            // 左下角：原生液态玻璃科技蓝主按钮
            Button(action: onAddWatchlist) {
                HStack(spacing: 6) {
                    Image(systemName: "plus")
                        .font(.system(size: 13, weight: .bold))
                    Text("自选")
                        .font(.subheadline.weight(.semibold))
                }
                .foregroundStyle(.white)
                .padding(.horizontal, 18)
                .frame(height: DesignTokens.Layout.bottomPillHeight)
                .liquidGlass(Capsule(), tint: DesignTokens.Colors.techBlue.opacity(0.85))
            }
            .buttonStyle(LiquidGlassPressStyle())

            Spacer(minLength: 4)

            // 右下角：独立圆形毛玻璃外观模式菜单（跟随系统 / 浅色 / 深色）
            Menu {
                Picker("外观模式", selection: Binding(
                    get: { store.colorSchemePreference },
                    set: { store.setColorSchemePreference($0) }
                )) {
                    ForEach(ColorSchemePreference.allCases) { option in
                        Label(option.label, systemImage: option.icon)
                            .tag(option)
                    }
                }
            } label: {
                Image(systemName: store.colorSchemePreference.icon)
                    .font(.system(size: 16, weight: .medium))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(
                        width: DesignTokens.Layout.bottomPillHeight,
                        height: DesignTokens.Layout.bottomPillHeight
                    )
                    .liquidGlass(Circle())
            }
            .accessibilityLabel("外观模式：\(store.colorSchemePreference.label)")
        }
    }
}

// MARK: - 搜索 & 管理本地自选公司 Sheet

struct TickerWatchlistManagerSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var query = ""

    private var filteredCompanies: [HomeCompanyDTO] {
        store.companies.filter { $0.matches(query) }
    }

    var body: some View {
        NavigationStack {
            List {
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
                                    .frame(width: 34, height: 34)
                            }
                            .buttonStyle(.plain)
                        }
                        .listRowBackground(DesignTokens.Colors.card)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle("搜索与管理自选")
            .navigationBarTitleDisplayMode(.inline)
            .searchable(text: $query, prompt: "输入 Ticker 或公司名（如 CRWV / NVDA）")
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    Button("关闭") { dismiss() }
                        .foregroundStyle(DesignTokens.Colors.techCyan)
                        .fontWeight(.semibold)
                }
            }
        }
    }
}
