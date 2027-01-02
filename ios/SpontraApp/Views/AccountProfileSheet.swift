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
    @State private var editingInvestmentStyle = false
    @State private var showsSignOutConfirm = false
    @State private var showsDeleteStep1 = false
    @State private var showsDeleteStep2 = false
    @State private var showsClearCacheConfirm = false
    @State private var isClearingCache = false
    @State private var editingName = false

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

                        Button("删除账号", role: .destructive) {
                            DesignTokens.notifyWarning()
                            showsDeleteStep1 = true
                        }
                        .disabled(store.account.isMutating)
                        .accessibilityIdentifier("account-delete-button")
                        .listRowBackground(DesignTokens.Colors.card)
                    }
                }
            }
            .scrollContentBackground(.hidden)
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle("设置")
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
                Text("退出后将清除本机缓存的个人对话和持仓快照，云端数据会保留。")
            }
            .confirmationDialog(
                "永久删除当前账号？",
                isPresented: $showsDeleteStep1,
                titleVisibility: .visible
            ) {
                Button("继续删除账号", role: .destructive) {
                    showsDeleteStep2 = true
                }
                Button("取消", role: .cancel) {}
            } message: {
                Text("删除后将立即永久清除云端账号资料、Google 登录绑定、自选股、投资偏好、推送设备、个人对话与简报，以及本机私有缓存，且无法恢复。")
            }
            .alert("最后确认：永久删除账号", isPresented: $showsDeleteStep2) {
                Button("取消", role: .cancel) {}
                Button("确认永久删除", role: .destructive) {
                    deleteAccount()
                }
                .disabled(store.account.isMutating)
            } message: {
                Text("此操作立即生效且无法撤销。所有云端数据与本机登录凭据、私有缓存将被永久删除。")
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
                Text("仅清理公开研报与行情缓存，不会影响登录状态或自选股。")
            }
            .task { await store.account.reload(userInitiated: store.account.profile == nil) }
            .refreshable { await store.account.reload(userInitiated: true) }
            .onChange(of: store.account.sessionGeneration) { _, _ in
                editingInvestmentStyle = false
                editingName = false
                showsDeleteStep1 = false
                showsDeleteStep2 = false
            }
            .alert("修改显示名称", isPresented: $editingName) {
                TextField("显示名称", text: $displayName)
                    .textContentType(.nickname)
                Button("取消", role: .cancel) {}
                Button("保存") { saveDisplayName() }
                    .disabled(displayName.trimmingCharacters(in: .whitespacesAndNewlines) == store.account.profile?.displayName
                              || displayName.count > 48 || store.account.isBusy)
            } message: {
                Text("最多 48 个字符。")
            }
            .sheet(isPresented: $editingInvestmentStyle) {
                InvestmentProfileEditorSheet(profile: store.account.profile)
                    .environment(store)
                    .presentationDragIndicator(.visible)
            }
        }
    }

    private var investmentProfileSection: some View {
        Section {
            Button {
                editingInvestmentStyle = true
            } label: {
                HStack(spacing: 12) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text("投资风格")
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        let style = store.account.profile?.investmentStyleText ?? ""
                        Text(style.isEmpty ? "写下你的投资偏好和风控红线" : style)
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .multilineTextAlignment(.leading)
                            .lineLimit(2)
                    }
                    Spacer(minLength: 0)
                    Image(systemName: "pencil")
                        .accessibilityHidden(true)
                }
                .contentShape(Rectangle())
            }
            .disabled(store.account.profile == nil || store.account.isBusy)
            .accessibilityHint("编辑提供给 Spontra 的投资风格说明")
            .accessibilityIdentifier("profile-edit-investment-profile")
        }
    }

    private var accountSection: some View {
        Section {
            if let profile = store.account.profile {
                Button {
                    displayName = profile.displayName
                    editingName = true
                } label: {
                    HStack(spacing: 12) {
                        ProfileAvatar(profile: profile, size: 46)
                        VStack(alignment: .leading, spacing: 3) {
                            Text(profile.name)
                                .font(DesignTokens.Typography.sectionTitle)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text(profile.email)
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .textSelection(.enabled)
                        }
                        Spacer()
                        Image(systemName: "pencil")
                            .accessibilityHidden(true)
                    }
                    .contentShape(Rectangle())
                }
                .disabled(store.account.isBusy)
                .accessibilityHint("修改显示名称")
                .accessibilityIdentifier("account-identity")
            } else if store.account.isSignedIn {
                Button("重新加载个人资料") {
                    Task { await store.account.reload(userInitiated: true) }
                }
                .disabled(store.account.isBusy)
            }
            if store.account.isBusy {
                ProgressView().accessibilityLabel("正在同步账号")
            } else if store.account.profile != nil && store.account.profileRefreshFailed {
                Text("刷新失败，当前显示上次资料。下拉可重试。")
                    .font(.footnote)
                    .foregroundStyle(.secondary)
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

    private func saveDisplayName() {
        let name = displayName.trimmingCharacters(in: .whitespacesAndNewlines)
        Task {
            await store.account.setName(name)
            if store.account.error == nil {
                DesignTokens.notifySuccess()
                store.showToast("已更新显示名称")
            }
        }
    }

    private func deleteAccount() {
        Task {
            let deleted = await store.account.deleteAccount()
            if deleted {
                DesignTokens.notifySuccess()
                store.showToast("账号已永久删除")
                dismiss()
            }
        }
    }
}

private struct PushSettingsSection: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.openURL) private var openURL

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
            Text("推送通知")
        } footer: {
            if let status = push.status {
                Text(status)
            }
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
