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
                    AiConsentSettingsSection()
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

private struct AiConsentSettingsSection: View {
    @Environment(SpontraStore.self) private var store
    @State private var showsDisclosureSheet = false
    @State private var isUpdating = false

    var body: some View {
        Section {
            Toggle("允许与第三方 AI 共享数据", isOn: consentBinding)
                .disabled(isUpdating || store.account.profile == nil || store.account.isBusy)
                .accessibilityIdentifier("ai-consent-toggle")

            Button {
                showsDisclosureSheet = true
            } label: {
                HStack {
                    Text("查看第三方 AI 数据共享说明")
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Spacer()
                    Image(systemName: "chevron.right")
                        .font(.footnote.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                        .accessibilityHidden(true)
                }
            }
            .accessibilityIdentifier("ai-consent-disclosure-button")
        } header: {
            Text("AI 数据共享")
        } footer: {
            Text("开启后，Spontra 会在使用对话、组合 AI 诊断和后台宏观简报时，将相关个人与财务数据发送给 DeepSeek（含 DeepSeek Search API）、OpenRouter 或 OpenAI。关闭后立即停止交互式与后台 AI 分析，公开研报、自选股与只读持仓余额仍可正常使用。")
        }
        .sheet(isPresented: $showsDisclosureSheet) {
            AiDataConsentSheet(
                onAllow: {
                    showsDisclosureSheet = false
                    store.showToast("已开启第三方 AI 数据共享")
                },
                onDecline: {
                    showsDisclosureSheet = false
                }
            )
            .environment(store)
            .presentationDragIndicator(.visible)
        }
    }

    private var consentBinding: Binding<Bool> {
        Binding(
            get: { store.account.hasActiveAiConsent },
            set: { enabled in
                if enabled {
                    showsDisclosureSheet = true
                } else {
                    isUpdating = true
                    Task {
                        defer { isUpdating = false }
                        let ok = await store.account.setAiConsent(granted: false)
                        if ok {
                            DesignTokens.selectionTick()
                            store.showToast("已关闭第三方 AI 数据共享")
                        }
                    }
                }
            }
        )
    }
}

struct AiDataConsentSheet: View {
    @Environment(SpontraStore.self) private var store
    @State private var isSubmitting = false
    @State private var submitError: String?

    let onAllow: () -> Void
    let onDecline: () -> Void

    private static let providers: [(name: String, detail: String)] = [
        ("DeepSeek", "用于个人助手对话、组合风险诊断、宏观简报分析，以及通过 DeepSeek Search API 进行网页搜索。"),
        ("OpenRouter", "用于按模型配置路由对话、风险诊断与宏观简报分析请求。"),
        ("OpenAI", "用于个人助手对话、消息安全校验、组合风险诊断与宏观简报分析。"),
    ]

    private static let dataCategories: [String] = [
        "对话提问与上下文内容",
        "账号时区",
        "投资风格说明与个人投资逻辑",
        "个人风控红线设置",
        "自选股列表",
        "SnapTrade 只读券商持仓快照（净资产、现金、保证金、压力测试与持仓明细）",
    ]

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    VStack(alignment: .leading, spacing: 8) {
                        Label("需要你的明确同意", systemImage: "hand.raised.fill")
                            .font(DesignTokens.Typography.sectionTitle)
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                        Text("使用 Spontra 的 AI 对话、组合 AI 诊断、投资风格 AI 分析或后台宏观简报前，需要你同意向以下第三方 AI 服务共享必要的个人与财务数据。")
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }

                    VStack(alignment: .leading, spacing: 10) {
                        Text("第三方 AI 服务提供方")
                            .font(DesignTokens.Typography.sectionTitle)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        ForEach(Self.providers, id: \.name) { provider in
                            VStack(alignment: .leading, spacing: 3) {
                                Text(provider.name)
                                    .font(.subheadline.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Text(provider.detail)
                                    .font(DesignTokens.Typography.bodyCompact)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .padding(12)
                            .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 12))
                        }
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        Text("可能共享的数据类别")
                            .font(DesignTokens.Typography.sectionTitle)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        VStack(alignment: .leading, spacing: 8) {
                            ForEach(Self.dataCategories, id: \.self) { item in
                                HStack(alignment: .top, spacing: 8) {
                                    Text("•")
                                        .foregroundStyle(DesignTokens.Colors.techBlue)
                                    Text(item)
                                        .font(DesignTokens.Typography.bodyCompact)
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(12)
                        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 12))
                    }

                    VStack(alignment: .leading, spacing: 8) {
                        Text("你可以随时在「设置 → AI 数据共享」中关闭授权。选择「暂不」不会向任何第三方 AI 发送数据，公开研报、估值、自选股与只读持仓余额仍可正常使用。")
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)

                        Link(destination: AiConsentDisclosure.privacyPolicyURL) {
                            Label("阅读完整隐私政策", systemImage: "doc.text")
                                .font(.footnote.weight(.medium))
                        }
                        .accessibilityIdentifier("ai-consent-privacy-link")
                    }

                    if let submitError {
                        Text(submitError)
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(DesignTokens.Colors.financialDown)
                            .accessibilityIdentifier("ai-consent-error")
                    }
                }
                .padding(20)
            }
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .safeAreaInset(edge: .bottom) {
                HStack(spacing: 12) {
                    Button {
                        onDecline()
                    } label: {
                        Text("暂不")
                            .font(DesignTokens.Typography.ctaLabel)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .frame(maxWidth: .infinity, minHeight: 48)
                            .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 14))
                            .overlay(
                                RoundedRectangle(cornerRadius: 14)
                                    .stroke(DesignTokens.Colors.hairline, lineWidth: 1)
                            )
                    }
                    .disabled(isSubmitting)
                    .accessibilityIdentifier("ai-consent-decline")

                    Button {
                        grantConsent()
                    } label: {
                        Group {
                            if isSubmitting {
                                ProgressView()
                                    .tint(.white)
                            } else {
                                Text("允许")
                                    .font(DesignTokens.Typography.ctaLabel)
                            }
                        }
                        .foregroundStyle(.white)
                        .frame(maxWidth: .infinity, minHeight: 48)
                        .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 14))
                    }
                    .disabled(isSubmitting || store.account.isBusy)
                    .accessibilityIdentifier("ai-consent-allow")
                }
                .padding(.horizontal, 20)
                .padding(.vertical, 12)
                .background(DesignTokens.Colors.canvas)
            }
            .navigationTitle("AI 数据共享说明")
            .navigationBarTitleDisplayMode(.inline)
            .interactiveDismissDisabled(isSubmitting)
            .accessibilityIdentifier("ai-consent-sheet")
        }
    }

    private func grantConsent() {
        guard !isSubmitting else { return }
        if store.account.hasActiveAiConsent {
            onAllow()
            return
        }
        isSubmitting = true
        submitError = nil
        Task {
            defer { isSubmitting = false }
            if await store.account.setAiConsent(granted: true) {
                DesignTokens.notifySuccess()
                onAllow()
            } else {
                submitError = store.account.error ?? "暂时无法保存授权设置，请稍后重试。"
            }
        }
    }
}
