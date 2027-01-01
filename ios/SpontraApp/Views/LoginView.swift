import SwiftUI

struct LoginView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    @Environment(\.accessibilityReduceTransparency) private var reduceTransparency

    private static let privacyURL = URL(string: "https://businessview.info/spontra-ios/")!

    var body: some View {
        NavigationStack {
            ZStack {
                backgroundLayer

                GeometryReader { proxy in
                    ScrollView(.vertical, showsIndicators: false) {
                        VStack(spacing: 0) {
                            Spacer(minLength: 24)

                            VStack(spacing: 28) {
                                heroSection
                                if let error = store.account.error {
                                    errorBanner(error)
                                }
                                providerSection
                            }
                            .frame(maxWidth: 420)
                            .frame(maxWidth: .infinity)

                            Spacer(minLength: 24)

                            footerSection
                        }
                        .padding(.horizontal, 24)
                        .padding(.bottom, 16)
                        .frame(maxWidth: .infinity, minHeight: proxy.size.height)
                    }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    SheetCloseButton(fallbackTitle: "关闭") {
                        dismiss()
                    }
                    .accessibilityIdentifier("login-close")
                }
            }
            .onChange(of: store.account.isSignedIn) { oldValue, newValue in
                if !oldValue && newValue {
                    DesignTokens.notifySuccess()
                    dismiss()
                }
            }
            .onChange(of: store.account.error) { _, newValue in
                if newValue != nil {
                    DesignTokens.notifyError()
                }
            }
            .onDisappear {
                if !store.account.isSignedIn && !store.account.isMutating {
                    store.account.error = nil
                }
            }
        }
    }

    private var backgroundLayer: some View {
        ZStack {
            DesignTokens.Colors.canvas
            if !reduceTransparency {
                RadialGradient(
                    colors: [
                        DesignTokens.Colors.techBlue.opacity(colorScheme == .dark ? 0.14 : 0.08),
                        .clear,
                    ],
                    center: .top,
                    startRadius: 20,
                    endRadius: 360
                )
            }
        }
        .ignoresSafeArea()
    }

    private var heroSection: some View {
        VStack(spacing: 16) {
            Image("SpontraAvatar")
                .resizable()
                .scaledToFit()
                .frame(width: 80, height: 80)
                .clipShape(RoundedRectangle(cornerRadius: 20, style: .continuous))
                .overlay {
                    RoundedRectangle(cornerRadius: 20, style: .continuous)
                        .strokeBorder(DesignTokens.Colors.glassBorder, lineWidth: 0.75)
                }
                .shadow(color: DesignTokens.Colors.ambientShadow, radius: 14, x: 0, y: 8)
                .accessibilityHidden(true)

            Text("登录 Spontra")
                .font(.title.weight(.bold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .multilineTextAlignment(.center)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func errorBanner(_ message: String) -> some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        return HStack(alignment: .top, spacing: 10) {
            Image(systemName: "exclamationmark.triangle.fill")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.signalDownIcon)
                .accessibilityHidden(true)
            Text(message)
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 12)
        .background(DesignTokens.Colors.signalDownFill, in: shape)
        .overlay {
            shape.strokeBorder(DesignTokens.Colors.signalDownIcon.opacity(0.28), lineWidth: 0.75)
        }
        .accessibilityElement(children: .combine)
        .accessibilityIdentifier("login-error")
    }

    private var providerSection: some View {
        VStack(spacing: 12) {
            ForEach(SpontraAccount.availableAuthProviders) { provider in
                AuthProviderButton(
                    provider: provider,
                    isLoading: store.account.activeSignInProvider == provider && store.account.isMutating,
                    isDisabled: store.account.isMutating,
                    isDimmed: store.account.isMutating && store.account.activeSignInProvider != provider
                ) {
                    DesignTokens.lightImpact()
                    Task { await store.account.signIn(with: provider) }
                }
            }
        }
    }

    private var footerSection: some View {
        Link("隐私政策与支持", destination: Self.privacyURL)
            .font(DesignTokens.Typography.metaEmphasis)
            .foregroundStyle(DesignTokens.Colors.techBlue)
            .frame(minHeight: 44)
            .accessibilityIdentifier("login-privacy-link")
    }
}

private struct AuthProviderButton: View {
    @Environment(\.colorScheme) private var colorScheme

    let provider: SpontraAuthProvider
    let isLoading: Bool
    let isDisabled: Bool
    let isDimmed: Bool
    let action: () -> Void

    private var backgroundColor: Color {
        if provider.isPrimaryAction {
            return colorScheme == .dark
                ? Color.white
                : Color(red: 0x13 / 255, green: 0x13 / 255, blue: 0x14 / 255)
        }
        return DesignTokens.Colors.card
    }

    private var foregroundColor: Color {
        if provider.isPrimaryAction {
            return colorScheme == .dark
                ? Color(red: 0x13 / 255, green: 0x13 / 255, blue: 0x14 / 255)
                : Color.white
        }
        return DesignTokens.Colors.textPrimary
    }

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 14, style: .continuous)
        Button(action: action) {
            HStack(spacing: 10) {
                if isLoading {
                    ProgressView()
                        .tint(foregroundColor)
                } else if let assetName = provider.iconAssetName {
                    Image(assetName)
                        .resizable()
                        .scaledToFit()
                        .frame(width: 20, height: 20)
                        .accessibilityHidden(true)
                } else if let symbolName = provider.systemSymbolName {
                    Image(systemName: symbolName)
                        .font(.system(size: 18, weight: .semibold))
                        .foregroundStyle(foregroundColor)
                        .accessibilityHidden(true)
                }

                Text(isLoading ? provider.loadingTitle : provider.buttonTitle)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(foregroundColor)
                    .multilineTextAlignment(.center)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(.horizontal, 16)
            .padding(.vertical, 12)
            .frame(maxWidth: .infinity, minHeight: 52)
            .background(backgroundColor, in: shape)
            .overlay {
                if !provider.isPrimaryAction {
                    shape.strokeBorder(DesignTokens.Colors.glassBorder, lineWidth: 0.75)
                }
            }
        }
        .buttonStyle(LiquidGlassPressStyle())
        .disabled(isDisabled)
        .opacity(isDimmed ? 0.55 : 1.0)
        .accessibilityLabel(isLoading ? provider.loadingTitle : provider.accessibilityLabel)
        .accessibilityHint(provider.accessibilityHint)
        .accessibilityIdentifier(provider.accessibilityIdentifier)
    }
}

#Preview("Light") {
    LoginView()
        .environment(SpontraStore())
        .preferredColorScheme(.light)
}

#Preview("Dark") {
    LoginView()
        .environment(SpontraStore())
        .preferredColorScheme(.dark)
}
