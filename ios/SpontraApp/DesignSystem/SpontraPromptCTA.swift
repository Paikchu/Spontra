import SwiftUI

enum SpontraPromptCTAVariant {
    case fullWidth(tint: Color = DesignTokens.Colors.techBlue, bordered: Bool = false)
    case compact(prominent: Bool = false, tint: Color = DesignTokens.Colors.techBlue)
}

struct SpontraPromptCTA: View {
    let title: String
    var systemImage: String = "sparkles"
    var variant: SpontraPromptCTAVariant = .fullWidth()
    let action: () -> Void

    init(
        _ title: String,
        systemImage: String = "sparkles",
        variant: SpontraPromptCTAVariant = .fullWidth(),
        action: @escaping () -> Void
    ) {
        self.title = title
        self.systemImage = systemImage
        self.variant = variant
        self.action = action
    }

    @ViewBuilder
    var body: some View {
        switch variant {
        case .fullWidth(let tint, let bordered):
            Button {
                DesignTokens.selectionTick()
                action()
            } label: {
                HStack(spacing: 8) {
                    Image(systemName: systemImage)
                        .font(DesignTokens.Typography.ctaLabel)
                    Text(title)
                        .font(DesignTokens.Typography.ctaLabel)
                }
                .foregroundStyle(bordered ? DesignTokens.Colors.textPrimary : tint)
                .frame(maxWidth: .infinity, minHeight: 48)
                .padding(.horizontal, 16)
                .background {
                    if bordered {
                        RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                            .fill(DesignTokens.Colors.card)
                            .overlay {
                                RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                                    .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
                            }
                    } else {
                        RoundedRectangle(cornerRadius: DesignTokens.Layout.controlRadius, style: .continuous)
                            .fill(tint.opacity(0.14))
                    }
                }
                .contentShape(
                    RoundedRectangle(
                        cornerRadius: bordered ? DesignTokens.Layout.subCardRadius : DesignTokens.Layout.controlRadius,
                        style: .continuous
                    )
                )
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel(title)

        case .compact(let prominent, let tint):
            if prominent {
                Button {
                    DesignTokens.selectionTick()
                    action()
                } label: {
                    Label(title, systemImage: systemImage)
                        .font(DesignTokens.Typography.ctaLabel)
                        .frame(minHeight: 44)
                }
                .buttonStyle(.borderedProminent)
                .tint(tint)
            } else {
                Button {
                    DesignTokens.selectionTick()
                    action()
                } label: {
                    Label(title, systemImage: systemImage)
                        .font(DesignTokens.Typography.ctaLabel)
                        .frame(minHeight: 44)
                }
                .tint(tint)
            }
        }
    }
}
