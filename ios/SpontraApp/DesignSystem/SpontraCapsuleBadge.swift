import SwiftUI

enum SpontraCapsuleBadgeStyle {
    case tinted(Color, opacity: Double = 0.14)
    case elevated(foreground: Color = DesignTokens.Colors.textSecondary)
    case solid(Color, foreground: Color = .white)
    case glass(tint: Color? = nil, foreground: Color = DesignTokens.Colors.textPrimary)
}

enum SpontraCapsuleBadgeSize {
    case compact
    case standard
    case prominent

    var horizontalPadding: CGFloat {
        switch self {
        case .compact: 6
        case .standard: 8
        case .prominent: 10
        }
    }

    var verticalPadding: CGFloat {
        switch self {
        case .compact: 2
        case .standard: 3
        case .prominent: 5
        }
    }
}

struct SpontraCapsuleBadge: View {
    let text: String
    var systemImage: String? = nil
    var style: SpontraCapsuleBadgeStyle = .elevated()
    var size: SpontraCapsuleBadgeSize = .standard
    var font: Font = DesignTokens.Typography.badge
    var minWidth: CGFloat? = nil
    var minHeight: CGFloat? = nil

    init(
        _ text: String,
        systemImage: String? = nil,
        style: SpontraCapsuleBadgeStyle = .elevated(),
        size: SpontraCapsuleBadgeSize = .standard,
        font: Font = DesignTokens.Typography.badge,
        minWidth: CGFloat? = nil,
        minHeight: CGFloat? = nil
    ) {
        self.text = text
        self.systemImage = systemImage
        self.style = style
        self.size = size
        self.font = font
        self.minWidth = minWidth
        self.minHeight = minHeight
    }

    var body: some View {
        labelContent
            .font(font)
            .foregroundStyle(foregroundColor)
            .padding(.horizontal, size.horizontalPadding)
            .padding(.vertical, size.verticalPadding)
            .frame(minWidth: minWidth, minHeight: minHeight)
            .modifier(SpontraCapsuleBadgeBackground(style: style))
            .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private var labelContent: some View {
        if let systemImage {
            HStack(spacing: 4) {
                Image(systemName: systemImage)
                Text(text)
            }
        } else {
            Text(text)
        }
    }

    private var foregroundColor: Color {
        switch style {
        case .tinted(let color, _):
            color
        case .elevated(let foreground):
            foreground
        case .solid(_, let foreground):
            foreground
        case .glass(_, let foreground):
            foreground
        }
    }
}

private struct SpontraCapsuleBadgeBackground: ViewModifier {
    let style: SpontraCapsuleBadgeStyle

    @ViewBuilder
    func body(content: Content) -> some View {
        switch style {
        case .tinted(let color, let opacity):
            content.background(color.opacity(opacity), in: Capsule())
        case .elevated:
            content.background(DesignTokens.Colors.elevated, in: Capsule())
        case .solid(let color, _):
            content.background(color, in: Capsule())
        case .glass(let tint, _):
            content.liquidGlass(Capsule(), tint: tint, interactive: false)
        }
    }
}
