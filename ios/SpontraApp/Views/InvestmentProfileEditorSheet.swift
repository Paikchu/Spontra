import SwiftUI

struct InvestmentProfileEditorSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State private var text: String
    @State private var isSaving = false
    @State private var saveError: String?
    @State private var showsAiConsentSheet = false
    @FocusState private var focused: Bool

    private let original: String
    private let profileID: String?

    init(profile: SpontraProfile?) {
        original = profile?.investmentStyleText ?? ""
        profileID = profile?.investmentProfile?.profileId
        _text = State(initialValue: original)
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }
    private var tooLong: Bool { trimmed.utf16.count > InvestmentProfilePatchDTO.maximumLength }

    var body: some View {
        NavigationStack {
            VStack(alignment: .leading, spacing: 12) {
                TextEditor(text: $text)
                    .focused($focused)
                    .font(.body)
                    .lineSpacing(5)
                    .scrollContentBackground(.hidden)
                    .overlay(alignment: .topLeading) {
                        if text.isEmpty {
                            Text("例如，我看重公司的现金流，通常持有三年以上。单只股票仓位不超过 20%，分析时请先讲下行风险。")
                                .font(.body)
                                .lineSpacing(5)
                                .foregroundStyle(.tertiary)
                                .padding(.horizontal, 5)
                                .padding(.vertical, 8)
                                .allowsHitTesting(false)
                                .accessibilityHidden(true)
                        }
                    }
                    .padding(12)
                    .frame(minHeight: 120, maxHeight: 280)
                    .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 16))
                    .disabled(isSaving)
                    .accessibilityLabel("投资风格和风控红线")
                    .accessibilityIdentifier("investment-style-text")

                if tooLong {
                    Text("请将内容缩短到 2,000 个字符以内。")
                        .foregroundStyle(DesignTokens.Colors.financialDown)
                } else {
                    Text("仅当你开启「设置 → AI 数据共享」后，保存的投资风格说明才会在分析时共享给 DeepSeek、OpenRouter 和 OpenAI 等第三方 AI 服务。如需自动预警，请在对话里告诉 Spontra。")
                        .foregroundStyle(.secondary)
                }
                Spacer(minLength: 0)
            }
            .font(.footnote)
            .padding(20)
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle("投资风格")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("取消") { dismiss() }.disabled(isSaving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    if isSaving {
                        ProgressView().accessibilityLabel("正在保存")
                    } else {
                        Button("保存", action: save)
                            .disabled(store.account.isBusy || tooLong || trimmed == original)
                            .accessibilityIdentifier("investment-profile-save")
                    }
                }
            }
            .onAppear { focused = true }
            .interactiveDismissDisabled(isSaving)
            .alert("未能保存投资风格", isPresented: Binding(
                get: { saveError != nil },
                set: { if !$0 { saveError = nil } }
            )) {
                Button("好", role: .cancel) {}
            } message: {
                Text(saveError ?? "")
            }
            .sheet(isPresented: $showsAiConsentSheet) {
                AiDataConsentSheet(
                    onAllow: {
                        showsAiConsentSheet = false
                        performSave()
                    },
                    onDecline: {
                        showsAiConsentSheet = false
                    }
                )
                .environment(store)
                .presentationDragIndicator(.visible)
            }
        }
    }

    private func save() {
        guard !isSaving, !tooLong, trimmed != original else { return }
        if !trimmed.isEmpty, !store.account.hasActiveAiConsent {
            focused = false
            showsAiConsentSheet = true
            return
        }
        performSave()
    }

    private func performSave() {
        guard !isSaving, !tooLong, trimmed != original else { return }
        let patch = InvestmentProfilePatchDTO(styleText: trimmed)
        isSaving = true
        Task {
            defer { isSaving = false }
            if await store.account.updateInvestmentProfile(patch, for: profileID) {
                DesignTokens.notifySuccess()
                dismiss()
            } else {
                saveError = store.account.error ?? "请稍后重试。"
            }
        }
    }
}

#if DEBUG
#Preview("投资风格") {
    InvestmentProfileEditorSheet(profile: nil).environment(SpontraStore())
}
#endif
