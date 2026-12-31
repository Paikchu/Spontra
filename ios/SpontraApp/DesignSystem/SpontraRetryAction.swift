import SwiftUI

enum SpontraRetryActionStyle {
    case inline(tint: Color = DesignTokens.Colors.techBlue, font: Font = DesignTokens.Typography.ctaLabel)
    case prominent
    case bordered
    case banner(material: Bool = true)
}

struct SpontraRetryAction: View {
    let title: String
    var systemImage: String? = nil
    var style: SpontraRetryActionStyle = .inline()
    let action: () -> Void

    init(
        _ title: String = "重试",
        systemImage: String? = nil,
        style: SpontraRetryActionStyle = .inline(),
        action: @escaping () -> Void
    ) {
        self.title = title
        self.systemImage = systemImage
        self.style = style
        self.action = action
    }

    @ViewBuilder
    var body: some View {
        switch style {
        case .inline(let tint, let font):
            Button {
                DesignTokens.selectionTick()
                action()
            } label: {
                buttonLabel
                    .font(font)
                    .foregroundStyle(tint)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

        case .prominent:
            Button {
                DesignTokens.selectionTick()
                action()
            } label: {
                buttonLabel
                    .frame(minHeight: 44)
            }
            .buttonStyle(.borderedProminent)

        case .bordered:
            Button {
                DesignTokens.selectionTick()
                action()
            } label: {
                buttonLabel
                    .frame(minHeight: 44)
            }
            .buttonStyle(.bordered)

        case .banner(let material):
            Button {
                DesignTokens.selectionTick()
                action()
            } label: {
                Group {
                    if let systemImage {
                        Label(title, systemImage: systemImage)
                    } else {
                        Label(title, systemImage: "arrow.clockwise")
                    }
                }
                .font(DesignTokens.Typography.bodyCompact)
                .padding(.horizontal, 12)
                .frame(minHeight: 44)
                .background {
                    if material {
                        Capsule().fill(.regularMaterial)
                    }
                }
                .contentShape(Capsule())
            }
            .buttonStyle(.plain)
        }
    }

    @ViewBuilder
    private var buttonLabel: some View {
        if let systemImage {
            Label(title, systemImage: systemImage)
        } else {
            Text(title)
        }
    }
}
