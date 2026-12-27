import SwiftUI

struct ProfileAvatar: View {
    var profile: SpontraProfile?
    var size: CGFloat

    var body: some View {
        Circle()
            .fill(DesignTokens.Colors.techBlue.opacity(0.14))
            .overlay {
                if let initial = profile?.name.first {
                    Text(String(initial).uppercased())
                        .font(.system(size: size * 0.42, weight: .semibold))
                } else {
                    Image(systemName: "person.crop.circle")
                        .font(.system(size: size * 0.6, weight: .medium))
                }
            }
            .foregroundStyle(DesignTokens.Colors.textPrimary)
            .frame(width: size, height: size)
            .accessibilityHidden(true)
    }
}

struct AccountProfileSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var displayName = ""
    @State private var showsWatchlistEditor = false

    var body: some View {
        NavigationStack {
            Form {
                accountSection
                    .listRowBackground(DesignTokens.Colors.card)
                if store.account.isSignedIn {
                    PushSettingsSection()
                        .listRowBackground(DesignTokens.Colors.card)
                    watchlistSection
                        .listRowBackground(DesignTokens.Colors.card)
                }
                appearanceSection
                    .listRowBackground(DesignTokens.Colors.card)
                supportSection
                    .listRowBackground(DesignTokens.Colors.card)
                if let error = store.account.error {
                    Text(error)
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.financialDown)
                        .listRowBackground(DesignTokens.Colors.card)
                        .accessibilityIdentifier("account-error")
                }
                if store.account.isSignedIn {
                    Button("退出登录", role: .destructive) { store.account.signOut() }
                        .disabled(store.account.isMutating)
                        .listRowBackground(DesignTokens.Colors.card)
                }
            }
            .scrollContentBackground(.hidden)
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle("个人资料")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackTitle: "关闭") { dismiss() }
                }
            }
            .task { await store.account.reload(userInitiated: store.account.profile == nil) }
            .refreshable { await store.account.reload(userInitiated: true) }
            .onChange(of: store.account.profile?.displayName, initial: true) { _, name in
                displayName = name ?? ""
            }
            .sheet(isPresented: $showsWatchlistEditor) {
                TickerWatchlistManagerSheet(mode: .manage)
                    .environment(store)
                    .presentationDragIndicator(.visible)
            }
        }
    }

    private var accountSection: some View {
        Section {
            if let profile = store.account.profile {
                HStack(spacing: 12) {
                    ProfileAvatar(profile: profile, size: 46)
                    VStack(alignment: .leading, spacing: 3) {
                        Text(profile.name).font(DesignTokens.Typography.sectionTitle)
                        Text(profile.email)
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(.secondary)
                            .textSelection(.enabled)
                    }
                }
                .accessibilityIdentifier("account-identity")

                TextField("显示名称", text: $displayName)
                    .textContentType(.nickname)
                Button("保存显示名称") {
                    Task { await store.account.setName(displayName) }
                }
                .disabled(displayName.trimmingCharacters(in: .whitespacesAndNewlines) == profile.displayName
                          || displayName.count > 48 || store.account.isBusy)
            } else if store.account.isSignedIn {
                Button("重新加载个人资料") {
                    Task { await store.account.reload(userInitiated: true) }
                }
                .disabled(store.account.isBusy)
            } else {
                Button {
                    Task { await store.account.signIn() }
                } label: {
                    Label("使用邮箱验证码登录", systemImage: "envelope")
                }
                .disabled(store.account.isBusy)
                .accessibilityIdentifier("account-email-sign-in")
                Text("仅限受邀邮箱。登录后即可在不同设备上查看自选股。")
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(.secondary)
            }
            if store.account.isBusy {
                ProgressView().accessibilityLabel("正在同步账号")
            }
        }
    }

    private var watchlistSection: some View {
        Section("自选股") {
            if store.account.profile != nil {
                let tickers = store.watchlistTickers
                if tickers.isEmpty {
                    Text("还没有自选股")
                        .foregroundStyle(.secondary)
                }
                ForEach(tickers, id: \.self) { ticker in
                    HStack(spacing: 10) {
                        CompanyLogoView(ticker: ticker, size: 25)
                        Text(ticker).font(DesignTokens.Typography.ticker)
                    }
                    .accessibilityIdentifier("profile-watchlist-\(ticker)")
                }
                Button {
                    showsWatchlistEditor = true
                } label: {
                    Label("管理自选股", systemImage: "star")
                }
                .accessibilityIdentifier("profile-manage-watchlist")
            }
        }
    }

    private var appearanceSection: some View {
        Section("设备设置") {
            Picker("外观模式", selection: Binding(
                get: { store.colorSchemePreference },
                set: { store.setColorSchemePreference($0) }
            )) {
                ForEach(ColorSchemePreference.allCases) { preference in
                    Label(preference.label, systemImage: preference.icon)
                        .tag(preference)
                }
            }
        }
    }

    private var supportSection: some View {
        Section("关于与支持") {
            Link(destination: URL(string: "https://businessview.info/spontra-ios/")!) {
                Label("隐私政策与支持", systemImage: "info.circle")
            }
        }
    }
}

struct PushSettingsSection: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.openURL) private var openURL
    var showsHeader = true

    var body: some View {
        let push = store.account.macroPush
        Section {
            Toggle("宏观预警推送", isOn: selection(.macroSignal))
                .disabled(push.isRequesting || store.account.profile == nil)
                .accessibilityIdentifier("macro-push-toggle")
                .task { await push.refresh(account: store.account) }
            if store.agentHasPortfolioAccess {
                Toggle("持仓新闻推送", isOn: selection(.portfolioNews))
                    .disabled(push.isRequesting || store.account.profile == nil)
                    .accessibilityIdentifier("portfolio-news-push-toggle")
            }
            if push.denied, let url = URL(string: UIApplication.openNotificationSettingsURLString) {
                Button("打开系统通知设置") { openURL(url) }
                    .buttonStyle(.borderless)
            } else if push.error != nil {
                Button("重试") { Task { await push.retry(account: store.account) } }
                    .buttonStyle(.borderless)
            }
        } header: {
            if showsHeader { Text("提醒") }
        } footer: {
            VStack(alignment: .leading, spacing: 4) {
                if store.agentHasPortfolioAccess {
                    Text("持仓新闻有重要进展时提醒，待官方确认的报道会单独标明。开关只控制本机通知。")
                }
                Text(push.status)
            }
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func selection(_ topic: PushTopic) -> Binding<Bool> {
        let account = store.account
        return Binding(
            get: { account.macroPush.isEnabled(topic) },
            set: { value in
                Task { await account.macroPush.set(topic, enabled: value, account: account) }
            }
        )
    }
}
