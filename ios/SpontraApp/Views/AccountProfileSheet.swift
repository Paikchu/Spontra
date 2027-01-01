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
    @State private var showsProfileEditor = false
    @State private var showsLoginSheet = false
    @State private var showsSignOutConfirm = false
    @State private var showsClearCacheConfirm = false
    @State private var isClearingCache = false
    @FocusState private var isNameFocused: Bool

    private var appVersionLabel: String {
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "1.0"
        let build = Bundle.main.object(forInfoDictionaryKey: "CFBundleVersion") as? String ?? "1"
        return "v\(version) (\(build))"
    }

    var body: some View {
        NavigationStack {
            Form {
                accountSection
                    .listRowBackground(DesignTokens.Colors.card)
                if store.account.isSignedIn {
                    investmentProfileSection
                        .listRowBackground(DesignTokens.Colors.card)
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
                    Section {
                        Button("退出登录", role: .destructive) {
                            DesignTokens.notifyWarning()
                            showsSignOutConfirm = true
                        }
                        .disabled(store.account.isMutating)
                        .listRowBackground(DesignTokens.Colors.card)
                    }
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
            .confirmationDialog(
                "确定退出当前账号？",
                isPresented: $showsSignOutConfirm,
                titleVisibility: .visible
            ) {
                Button("退出登录", role: .destructive) {
                    store.account.signOut()
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text("退出后将清除本机缓存的个人对话、离线简报与持仓快照，云端数据会保留。")
            }
            .confirmationDialog(
                "清理本地研究与行情缓存？",
                isPresented: $showsClearCacheConfirm,
                titleVisibility: .visible
            ) {
                Button("确认清理", role: .destructive) {
                    isClearingCache = true
                    Task {
                        defer { isClearingCache = false }
                        await store.clearPublicDiskCache()
                    }
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text("仅清理公开研报、宏观序列与行情缓存，不会影响登录状态或自选股。")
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
            .sheet(isPresented: $showsProfileEditor) {
                InvestmentProfileEditorSheet()
                    .environment(store)
                    .presentationDragIndicator(.visible)
            }
            .sheet(isPresented: $showsLoginSheet) {
                LoginView()
                    .environment(store)
                    .presentationDragIndicator(.hidden)
            }
        }
    }

    private var investmentProfileSection: some View {
        Section("投资体系与汇报偏好") {
            let policy = store.account.profile?.reportingPolicy
            let profile = store.account.profile?.investmentProfile
            if let policy, let profile {
                LabeledContent("投资风格", value: policy.styleLabelZh)
                LabeledContent("汇报节律", value: policy.cadenceLabelZh)
                LabeledContent("时区", value: profile.timezone)
            } else {
                Text("设置你的投资方式后，伴投助手会自动调整主动提醒与复盘节奏。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
            }
            Button {
                showsProfileEditor = true
            } label: {
                Label(
                    profile?.onboardingStatus == "completed" ? "调整投资偏好" : "配置投资体系",
                    systemImage: "slider.horizontal.3"
                )
            }
            .accessibilityIdentifier("profile-edit-investment-profile")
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
                    .submitLabel(.done)
                    .focused($isNameFocused)
                    .onSubmit {
                        saveDisplayNameIfValid(profile: profile)
                    }
                Button("保存显示名称") {
                    saveDisplayNameIfValid(profile: profile)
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
                    DesignTokens.lightImpact()
                    showsLoginSheet = true
                } label: {
                    Label("登录", systemImage: "person.badge.key")
                }
                .accessibilityIdentifier("account-open-login")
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
        Section {
            Button {
                DesignTokens.selectionTick()
                showsClearCacheConfirm = true
            } label: {
                HStack {
                    Label("清理本地研究缓存", systemImage: "arrow.trianglehead.2.counterclockwise")
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Spacer()
                    if isClearingCache {
                        ProgressView().controlSize(.small)
                    }
                }
            }
            .disabled(isClearingCache)

            Link(destination: URL(string: "https://businessview.info/spontra-ios/")!) {
                Label("隐私政策与支持", systemImage: "info.circle")
            }

            LabeledContent {
                Text(appVersionLabel)
                    .font(DesignTokens.Typography.metaNumeric)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            } label: {
                Label("版本", systemImage: "app.badge.checkmark")
            }
        } header: {
            Text("关于与支持")
        } footer: {
            Text("Spontra 仅使用只读券商权限进行仓位分析与模拟推演，不支持向任何券商发起真实下单。")
        }
    }

    private func saveDisplayNameIfValid(profile: SpontraProfile) {
        let trimmed = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        guard trimmed != profile.displayName, displayName.count <= 48, !store.account.isBusy else { return }
        isNameFocused = false
        Task {
            await store.account.setName(displayName)
            if store.account.error == nil {
                DesignTokens.notifySuccess()
                store.showToast("已更新显示名称")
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
            Toggle("伴投主动提醒", isOn: selection(.companionAlerts))
                .disabled(push.isRequesting || store.account.profile == nil)
                .accessibilityIdentifier("companion-push-toggle")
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
                    Text("新闻通知会显示股票代码、标题和简介。点按可在对话中查看原文和核查结果。")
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

private struct InvestmentProfileEditorSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    @State private var primaryStyle = "hybrid"
    @State private var holdingHorizon = "medium_1_3y"
    @State private var riskTolerance = "moderate"
    @State private var cadence = "realtime_plus_weekly"
    @State private var timezone = TimeZone.current.identifier
    @State private var isSaving = false

    private static let styles: [(String, String)] = [
        ("fundamental_long_term", "基本面长期投资"),
        ("value_contrarian", "价值逆向投资"),
        ("growth_momentum", "成长动量投资"),
        ("technical_swing", "技术面波段交易"),
        ("hybrid", "基本面 + 技术面混合"),
        ("income_dividend", "红利现金流投资"),
        ("options_overlay", "期权增强策略"),
    ]
    private static let horizons: [(String, String)] = [
        ("short_days_weeks", "数天至数周"),
        ("swing_weeks_months", "数周至数月"),
        ("medium_1_3y", "1–3 年"),
        ("long_3y_plus", "3 年以上"),
    ]
    private static let risks: [(String, String)] = [
        ("conservative", "保守型"),
        ("moderate", "均衡型"),
        ("aggressive", "进取型"),
    ]
    private static let cadences: [(String, String)] = [
        ("realtime_plus_daily", "关键预警即时 + 盘前快报"),
        ("realtime_plus_weekly", "关键预警即时 + 周度复盘"),
        ("weekly_only", "仅每周汇总简报"),
    ]

    var body: some View {
        NavigationStack {
            Form {
                Section("投资体系") {
                    Picker("常用方式", selection: $primaryStyle) {
                        ForEach(Self.styles, id: \.0) { value, label in
                            Text(label).tag(value)
                        }
                    }
                    Picker("持股周期", selection: $holdingHorizon) {
                        ForEach(Self.horizons, id: \.0) { value, label in
                            Text(label).tag(value)
                        }
                    }
                    Picker("风险偏好", selection: $riskTolerance) {
                        ForEach(Self.risks, id: \.0) { value, label in
                            Text(label).tag(value)
                        }
                    }
                }
                .listRowBackground(DesignTokens.Colors.card)

                Section("主动汇报节律") {
                    Picker("汇报频率", selection: $cadence) {
                        ForEach(Self.cadences, id: \.0) { value, label in
                            Text(label).tag(value)
                        }
                    }
                    TextField("时区（IANA）", text: $timezone)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                }
                .listRowBackground(DesignTokens.Colors.card)
            }
            .scrollContentBackground(.hidden)
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle("投资体系设置")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("取消") { dismiss() }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    Button("保存") {
                        isSaving = true
                        Task {
                            let patch = InvestmentProfilePatchDTO(
                                onboardingStatus: "completed",
                                onboardingStep: "done",
                                primaryStyle: primaryStyle,
                                holdingHorizon: holdingHorizon,
                                riskTolerance: riskTolerance,
                                maxDrawdownPct: nil,
                                reportingPrefs: ReportingPreferencesDTO(cadence: cadence),
                                timezone: timezone.trimmingCharacters(in: .whitespacesAndNewlines)
                            )
                            let ok = await store.account.updateInvestmentProfile(patch)
                            isSaving = false
                            if ok {
                                DesignTokens.notifySuccess()
                                dismiss()
                            }
                        }
                    }
                    .disabled(isSaving)
                }
            }
            .onAppear {
                if let p = store.account.profile?.investmentProfile {
                    primaryStyle = p.primaryStyle
                    holdingHorizon = p.holdingHorizon
                    riskTolerance = p.riskTolerance
                    cadence = p.reportingPrefs.cadence ?? store.account.profile?.reportingPolicy?.defaultCadence ?? "realtime_plus_weekly"
                    timezone = p.timezone
                }
            }
        }
    }
}
