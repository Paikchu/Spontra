import SwiftUI
import UIKit

enum DesignTokens {
    enum Colors {
        static func adaptive(
            light: UInt,
            dark: UInt,
            lightAlpha: CGFloat = 1,
            darkAlpha: CGFloat = 1,
            highContrastLight: UInt? = nil,
            highContrastDark: UInt? = nil,
            highContrastLightAlpha: CGFloat? = nil,
            highContrastDarkAlpha: CGFloat? = nil
        ) -> Color {
            Color(UIColor { traits in
                let isDark = traits.userInterfaceStyle == .dark
                let isHighContrast = traits.accessibilityContrast == .high
                let hex: UInt = if isDark {
                    (isHighContrast ? highContrastDark : nil) ?? dark
                } else {
                    (isHighContrast ? highContrastLight : nil) ?? light
                }
                let alpha: CGFloat = if isDark {
                    (isHighContrast ? highContrastDarkAlpha : nil) ?? darkAlpha
                } else {
                    (isHighContrast ? highContrastLightAlpha : nil) ?? lightAlpha
                }
                return UIColor(
                    red: CGFloat((hex >> 16) & 0xFF) / 255,
                    green: CGFloat((hex >> 8) & 0xFF) / 255,
                    blue: CGFloat(hex & 0xFF) / 255,
                    alpha: alpha
                )
            })
        }

        static let canvas = adaptive(light: 0xF3F5F2, dark: 0x000000)

        static let card = adaptive(light: 0xFFFFFF, dark: 0x1C1C1E)

        static let elevated = adaptive(light: 0xE9EFEA, dark: 0x262629)

        static let textPrimary = adaptive(light: 0x13231F, dark: 0xFFFFFF)

        static let textSecondary = adaptive(
            light: 0x455850,
            dark: 0xB4B4BA,
            highContrastLight: 0x1D332D,
            highContrastDark: 0xD8D8DE
        )

        static let textTertiary = adaptive(
            light: 0x6A7A73,
            dark: 0x84848B,
            highContrastLight: 0x364E46,
            highContrastDark: 0xB4B4BC
        )

        static let techBlue = adaptive(light: 0x0071E3, dark: 0x0A84FF)
        static let techCyan = adaptive(light: 0x006F91, dark: 0x29C7FF)
        static let sidebarTabIndicator = adaptive(
            light: 0x455850,
            dark: 0x98989F,
            lightAlpha: 0.72,
            darkAlpha: 0.78,
            highContrastLight: 0x1D332D,
            highContrastDark: 0xD8D8DE,
            highContrastLightAlpha: 1,
            highContrastDarkAlpha: 1
        )
        static let sidebarMeterFill = adaptive(
            light: 0x5B6E66,
            dark: 0x848991,
            highContrastLight: 0x2B4039,
            highContrastDark: 0xB8BDC6
        )

        static let financialUp = adaptive(light: 0x096B5F, dark: 0x79D9CD)
        static let financialDown = adaptive(light: 0xA33D34, dark: 0xF08E83)
        static let financialShift = adaptive(light: 0x91501B, dark: 0xE8B777)

        static let signalUpIcon = adaptive(light: 0x096B5F, dark: 0x22C55E)
        static let signalUpFill = adaptive(light: 0x096B5F, dark: 0x22C55E, lightAlpha: 0.14, darkAlpha: 0.18)
        static let signalDownIcon = adaptive(light: 0xB91C1C, dark: 0xF87171)
        static let signalDownFill = adaptive(light: 0xC9342C, dark: 0xEF4444, lightAlpha: 0.14, darkAlpha: 0.20)

        static let highlightText = adaptive(
            light: 0x3A4C44,
            dark: 0xEAEAEF,
            highContrastLight: 0x13231F,
            highContrastDark: 0xFFFFFF
        )
        static let highlightRailLine = adaptive(
            light: 0x0B1F1A,
            dark: 0xFFFFFF,
            lightAlpha: 0.12,
            darkAlpha: 0.16
        )

        static let brand = adaptive(light: 0x5E6510, dark: 0xEFF457)
        static let surface = adaptive(light: 0xFFFFFF, dark: 0x0D0D0D)
        static let glassTint = adaptive(light: 0xFFFFFF, dark: 0x141416, lightAlpha: 0.45, darkAlpha: 0.36)
        static let glassBorder = adaptive(light: 0x0B1F1A, dark: 0xFFFFFF, lightAlpha: 0.10, darkAlpha: 0.12)
        static let hairline = adaptive(
            light: 0x0B1F1A,
            dark: 0xFFFFFF,
            lightAlpha: 0.08,
            darkAlpha: 0.09,
            highContrastLightAlpha: 0.24,
            highContrastDarkAlpha: 0.26
        )
        static let ambientShadow = adaptive(light: 0x0B1F1A, dark: 0x000000, lightAlpha: 0.10, darkAlpha: 0.45)

        static let menuBackdropMask = adaptive(
            light: 0xF3F5F2,
            dark: 0x000000,
            lightAlpha: 0.72,
            darkAlpha: 0.78,
            highContrastLightAlpha: 0.92,
            highContrastDarkAlpha: 0.94
        )
        static let sidebarReadingTint = adaptive(
            light: 0xF3F5F2,
            dark: 0x050507,
            lightAlpha: 0.86,
            darkAlpha: 0.84,
            highContrastLightAlpha: 0.96,
            highContrastDarkAlpha: 0.96
        )

        static let chartMaShort = adaptive(light: 0x0071E3, dark: 0x0A84FF)
        static let chartMaMid = adaptive(light: 0x91501B, dark: 0xE8B777)
        static let chartMaLong = adaptive(light: 0x5856D6, dark: 0x8E8CFF)
        static let weightRingTrack = adaptive(
            light: 0x0B1F1A,
            dark: 0xFFFFFF,
            lightAlpha: 0.12,
            darkAlpha: 0.16,
            highContrastLightAlpha: 0.24,
            highContrastDarkAlpha: 0.28
        )

        static let agentBubbleFill = adaptive(
            light: 0xE7EDE8,
            dark: 0x1D1E22,
            highContrastLight: 0xDCE5DE,
            highContrastDark: 0x26282E
        )

        static let warningFill = adaptive(
            light: 0x91501B,
            dark: 0xE8B777,
            lightAlpha: 0.10,
            darkAlpha: 0.14
        )
        static let warningBorder = adaptive(
            light: 0x91501B,
            dark: 0xE8B777,
            lightAlpha: 0.28,
            darkAlpha: 0.34
        )

        static let logoDarkPlate = Color(red: 0.10, green: 0.13, blue: 0.15)
        static let cardLightShadow = adaptive(light: 0x0B1F1A, dark: 0x000000, lightAlpha: 0.04, darkAlpha: 0.0)
    }

    enum Typography {
        // MARK: - Report & Long-Form Reading Hierarchy
        static let reportTitle: Font = .title2.weight(.bold)
        static let reportHeading1: Font = .title3.weight(.bold)
        static let reportHeading2: Font = .headline.weight(.semibold)
        static let reportBody: Font = .body
        static let reportQuote: Font = .subheadline
        static let reportSummary: Font = .callout.weight(.medium)
        static let codeBlock: Font = .caption.monospaced()

        // MARK: - Stage, Card & Section Hierarchy
        static let sectionTitle: Font = .headline
        static let cardTitle: Font = .callout.weight(.semibold)
        static let subSectionTitle: Font = .subheadline.weight(.semibold)
        static let sectionEyebrow: Font = .footnote.weight(.semibold)

        // MARK: - Metric & Numeric Hierarchy (Unified SF Pro + Tabular Figures)
        static let metricValueLarge: Font = .title2.weight(.semibold).monospacedDigit()
        static let metricValue: Font = .title3.weight(.semibold).monospacedDigit()
        static let heroDelta: Font = .headline.monospacedDigit()
        static let rowValue: Font = .subheadline.weight(.semibold).monospacedDigit()
        static let compactValue: Font = .footnote.weight(.semibold).monospacedDigit()

        // MARK: - List Rows, Body & Actions
        static let rowTitle: Font = .subheadline.weight(.medium)
        static let rowTitleStrong: Font = .subheadline.weight(.semibold)
        static let ticker: Font = .subheadline.weight(.semibold).monospacedDigit()
        static let tickerCompact: Font = .caption.weight(.semibold).monospacedDigit()
        static let ctaLabel: Font = .subheadline.weight(.semibold)
        static let bodyCompact: Font = .footnote
        static let bodyCompactEmphasis: Font = .footnote.weight(.semibold)
        static let bodyCompactNumeric: Font = .footnote.monospacedDigit()

        // MARK: - Metadata, Pills & Badges
        static let meta: Font = .caption
        static let metaEmphasis: Font = .caption.weight(.semibold)
        static let metaNumeric: Font = .caption.monospacedDigit()
        static let pillLabel: Font = .caption.weight(.medium)
        static let pillLabelSelected: Font = .caption.weight(.semibold)
        static let badge: Font = .caption2.weight(.semibold)
        static let badgeNumeric: Font = .caption2.weight(.semibold).monospacedDigit()
        static let micro: Font = .caption2
        static let microNumeric: Font = .caption2.monospacedDigit()
    }

    enum Layout {
        static let horizontalPadding: CGFloat = 18
        static let cardRadius: CGFloat = 20
        static let subCardRadius: CGFloat = 14
        static let floatingButtonSize: CGFloat = 46
        static let sidebarWidthRatio: CGFloat = 1.0
        static let topProgressiveBlurHeight: CGFloat = 104
        static let glassBorderWidth: CGFloat = 0.5
        static let cardSpacing: CGFloat = 14
        static let bottomSafeClearance: CGFloat = 24
        static let readingWidth: CGFloat = 680
        static let minimumStageWidth: CGFloat = 430
        static let menuBottomClearance: CGFloat = 88
        static let topSafeClearance: CGFloat = 64
        static let drawerSidebarTopOffset: CGFloat = 12
        static let dockedSidebarTopOffset: CGFloat = 24
    }

    enum Motion {
        static let buttonPressScale: CGFloat = 0.92

        static let transitionSpring: Animation = .spring(
            response: 0.38,
            dampingFraction: 0.86,
            blendDuration: 0
        )

        static let pressSpring: Animation = .spring(
            response: 0.24,
            dampingFraction: 0.72,
            blendDuration: 0
        )

        static let snappySpring: Animation = .spring(
            response: 0.30,
            dampingFraction: 0.84,
            blendDuration: 0
        )

        static let chatInsert: Animation = .smooth(duration: 0.32)

        static func resolved(_ animation: Animation, reduceMotion: Bool) -> Animation {
            reduceMotion ? .easeOut(duration: 0.14) : animation
        }

        @discardableResult
        static func withResolvedAnimation<Result>(
            _ animation: Animation? = .default,
            reduceMotion: Bool,
            _ body: () throws -> Result
        ) rethrows -> Result {
            try withAnimation(animation.map { resolved($0, reduceMotion: reduceMotion) }, body)
        }

        static func resolvedTransition(_ transition: AnyTransition, reduceMotion: Bool) -> AnyTransition {
            reduceMotion ? .opacity : transition
        }

        static func resolvedSymbolBounce<V: Equatable>(
            value: V,
            reduceMotion: Bool
        ) -> ResolvedSymbolBounceModifier<V> {
            ResolvedSymbolBounceModifier(value: value, reduceMotion: reduceMotion)
        }
    }

    @MainActor private static let lightImpactGenerator: UIImpactFeedbackGenerator = {
        let generator = UIImpactFeedbackGenerator(style: .light)
        generator.prepare()
        return generator
    }()

    @MainActor private static let selectionGenerator: UISelectionFeedbackGenerator = {
        let generator = UISelectionFeedbackGenerator()
        generator.prepare()
        return generator
    }()

    @MainActor private static let notificationGenerator: UINotificationFeedbackGenerator = {
        let generator = UINotificationFeedbackGenerator()
        generator.prepare()
        return generator
    }()

    @MainActor
    static func lightImpact() {
        lightImpactGenerator.impactOccurred()
        lightImpactGenerator.prepare()
    }

    @MainActor
    static func selectionTick() {
        selectionGenerator.selectionChanged()
        selectionGenerator.prepare()
    }

    @MainActor
    static func notifySuccess() {
        notificationGenerator.notificationOccurred(.success)
        notificationGenerator.prepare()
    }

    @MainActor
    static func notifyWarning() {
        notificationGenerator.notificationOccurred(.warning)
        notificationGenerator.prepare()
    }

    @MainActor
    static func notifyError() {
        notificationGenerator.notificationOccurred(.error)
        notificationGenerator.prepare()
    }
}

struct LiquidGlassModifier<S: InsettableShape>: ViewModifier {
    let shape: S
    var highlightTint: Color? = nil
    var interactive: Bool = true

    @ViewBuilder
    func body(content: Content) -> some View {
        if #available(iOS 26.0, *) {
            content
                .glassEffect(resolvedGlass, in: shape)
        } else {
            content
                .background {
                    shape
                        .fill(.ultraThinMaterial)
                        .overlay(shape.fill(highlightTint ?? DesignTokens.Colors.glassTint))
                }
                .overlay {
                    shape
                        .strokeBorder(
                            DesignTokens.Colors.glassBorder,
                            lineWidth: DesignTokens.Layout.glassBorderWidth
                        )
                }
                .shadow(color: DesignTokens.Colors.ambientShadow, radius: 14, x: 0, y: 6)
        }
    }

    @available(iOS 26.0, *)
    private var resolvedGlass: Glass {
        var glass: Glass = .regular
        if let highlightTint {
            glass = glass.tint(highlightTint)
        }
        if interactive {
            glass = glass.interactive()
        }
        return glass
    }
}

struct CardSurfaceModifier: ViewModifier {
    let fill: Color
    let stroke: Color
    let radius: CGFloat
    let lineWidth: CGFloat

    func body(content: Content) -> some View {
        let shape = RoundedRectangle(cornerRadius: radius, style: .continuous)
        content
            .background(fill, in: shape)
            .overlay {
                shape.strokeBorder(stroke, lineWidth: lineWidth)
            }
            .shadow(color: DesignTokens.Colors.cardLightShadow, radius: 6, x: 0, y: 2)
    }
}

struct ResolvedSymbolBounceModifier<V: Equatable>: ViewModifier {
    let value: V
    let reduceMotion: Bool

    nonisolated init(value: V, reduceMotion: Bool) {
        self.value = value
        self.reduceMotion = reduceMotion
    }

    @ViewBuilder
    func body(content: Content) -> some View {
        if reduceMotion {
            content
        } else {
            content.symbolEffect(.bounce.up, value: value)
        }
    }
}

struct ScaledSystemFontModifier: ViewModifier {
    @ScaledMetric private var size: CGFloat
    let weight: Font.Weight
    let monospacedDigit: Bool
    let tracking: CGFloat

    init(
        size: CGFloat,
        relativeTo textStyle: Font.TextStyle,
        weight: Font.Weight,
        monospacedDigit: Bool = false,
        tracking: CGFloat = 0
    ) {
        _size = ScaledMetric(wrappedValue: size, relativeTo: textStyle)
        self.weight = weight
        self.monospacedDigit = monospacedDigit
        self.tracking = tracking
    }

    func body(content: Content) -> some View {
        let base = Font.system(size: size, weight: weight)
        content
            .font(monospacedDigit ? base.monospacedDigit() : base)
            .tracking(tracking)
    }
}

extension View {
    func heroMetricStyle(size: CGFloat = 36, tracking: CGFloat = -0.8) -> some View {
        modifier(ScaledSystemFontModifier(
            size: size,
            relativeTo: .largeTitle,
            weight: .bold,
            monospacedDigit: true,
            tracking: tracking
        ))
    }

    func pageHeaderTitleStyle() -> some View {
        modifier(ScaledSystemFontModifier(
            size: 18,
            relativeTo: .headline,
            weight: .bold,
            monospacedDigit: true
        ))
    }

    func scaledFont(
        size: CGFloat,
        relativeTo textStyle: Font.TextStyle,
        weight: Font.Weight = .regular,
        monospacedDigit: Bool = false,
        tracking: CGFloat = 0
    ) -> some View {
        modifier(ScaledSystemFontModifier(
            size: size,
            relativeTo: textStyle,
            weight: weight,
            monospacedDigit: monospacedDigit,
            tracking: tracking
        ))
    }

    func liquidGlass<S: InsettableShape>(_ shape: S, tint: Color? = nil, interactive: Bool = true) -> some View {
        modifier(LiquidGlassModifier(shape: shape, highlightTint: tint, interactive: interactive))
    }

    func cardSurface(
        fill: Color = DesignTokens.Colors.card,
        stroke: Color = DesignTokens.Colors.hairline,
        radius: CGFloat = DesignTokens.Layout.cardRadius,
        lineWidth: CGFloat = 1
    ) -> some View {
        modifier(CardSurfaceModifier(fill: fill, stroke: stroke, radius: radius, lineWidth: lineWidth))
    }

    func resolvedSymbolBounce<V: Equatable>(value: V, reduceMotion: Bool) -> some View {
        modifier(DesignTokens.Motion.resolvedSymbolBounce(value: value, reduceMotion: reduceMotion))
    }
}

struct ProgressiveEdgeBlurView: View {
    let height: CGFloat

    var body: some View {
        ZStack {
            Rectangle()
                .fill(.ultraThinMaterial)
                .mask(
                    LinearGradient(
                        stops: [
                            .init(color: .clear, location: 0.0),
                            .init(color: .black.opacity(0.45), location: 0.35),
                            .init(color: .black.opacity(0.92), location: 0.72),
                            .init(color: .black, location: 1.0)
                        ],
                        startPoint: .bottom,
                        endPoint: .top
                    )
                )

            Rectangle()
                .fill(.regularMaterial)
                .mask(
                    LinearGradient(
                        stops: [
                            .init(color: .clear, location: 0.0),
                            .init(color: .clear, location: 0.28),
                            .init(color: .black.opacity(0.65), location: 0.65),
                            .init(color: .black, location: 1.0)
                        ],
                        startPoint: .bottom,
                        endPoint: .top
                    )
                )

            LinearGradient(
                stops: [
                    .init(color: DesignTokens.Colors.canvas.opacity(0.0), location: 0.0),
                    .init(color: DesignTokens.Colors.canvas.opacity(0.28), location: 0.36),
                    .init(color: DesignTokens.Colors.canvas.opacity(0.84), location: 0.70),
                    .init(color: DesignTokens.Colors.canvas, location: 0.94),
                    .init(color: DesignTokens.Colors.canvas, location: 1.0)
                ],
                startPoint: .bottom,
                endPoint: .top
            )
        }
        .frame(height: height)
        .allowsHitTesting(false)
    }
}

struct LiquidGlassPressStyle: ButtonStyle {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .scaleEffect(!reduceMotion && configuration.isPressed ? DesignTokens.Motion.buttonPressScale : 1.0)
            .opacity(reduceMotion && configuration.isPressed ? 0.78 : 1.0)
            .animation(reduceMotion ? .easeOut(duration: 0.12) : DesignTokens.Motion.pressSpring, value: configuration.isPressed)
            .onChange(of: configuration.isPressed) { _, pressed in
                if pressed {
                    DesignTokens.lightImpact()
                }
            }
    }
}

struct AdaptiveRow<Content: View>: View {
    @Environment(\.dynamicTypeSize) private var typeSize
    let spacing: CGFloat
    var verticalSpacing: CGFloat? = nil
    var horizontalAlignment: VerticalAlignment = .firstTextBaseline
    var forceVertical: Bool = false
    @ViewBuilder let content: () -> Content

    var body: some View {
        let layout = (forceVertical || typeSize.isAccessibilitySize)
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: verticalSpacing ?? spacing))
            : AnyLayout(HStackLayout(alignment: horizontalAlignment, spacing: spacing))
        layout { content() }
    }
}

struct StageLoadingRow: View {
    let text: String
    var tint: Color = DesignTokens.Colors.techCyan
    var axis: Axis = .horizontal
    var verticalPadding: CGFloat = 16

    init(
        _ text: String,
        tint: Color = DesignTokens.Colors.techCyan,
        axis: Axis = .horizontal,
        verticalPadding: CGFloat = 16
    ) {
        self.text = text
        self.tint = tint
        self.axis = axis
        self.verticalPadding = verticalPadding
    }

    var body: some View {
        Group {
            if axis == .vertical {
                VStack(spacing: 10) {
                    ProgressView().tint(tint)
                    Text(text).font(DesignTokens.Typography.bodyCompact).foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            } else {
                HStack(spacing: 10) {
                    ProgressView().tint(tint)
                    Text(text).font(DesignTokens.Typography.bodyCompact).foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
        }
        .padding(.vertical, verticalPadding)
    }
}

struct StageEmptyRow: View {
    let text: String

    init(_ text: String) {
        self.text = text
    }

    var body: some View {
        Text(text)
            .font(DesignTokens.Typography.bodyCompact)
            .foregroundStyle(DesignTokens.Colors.textSecondary)
            .padding(.vertical, 16)
    }
}

struct StageSkeletonList: View {
    var rowCount: Int = 5
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulsing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(0..<rowCount, id: \.self) { index in
                VStack(alignment: .leading, spacing: 8) {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(DesignTokens.Colors.elevated)
                        .frame(width: index.isMultiple(of: 2) ? 210 : 168, height: 15)

                    RoundedRectangle(cornerRadius: 5, style: .continuous)
                        .fill(DesignTokens.Colors.elevated.opacity(0.75))
                        .frame(maxWidth: index.isMultiple(of: 2) ? .infinity : 260, minHeight: 11, maxHeight: 11)

                    RoundedRectangle(cornerRadius: 5, style: .continuous)
                        .fill(DesignTokens.Colors.elevated.opacity(0.55))
                        .frame(width: 120, height: 10)
                }
                .padding(.vertical, 10)
                .opacity(reduceMotion ? 0.72 : (pulsing ? 0.45 : 0.92))

                if index < rowCount - 1 {
                    Divider().overlay(DesignTokens.Colors.hairline)
                }
            }
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("正在加载内容")
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1.05).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        }
    }
}

struct SheetCloseButton: View {
    var fallbackTitle: String? = nil
    var fallbackColor: Color = DesignTokens.Colors.textPrimary
    let action: () -> Void

    @ViewBuilder
    var body: some View {
        if #available(iOS 26.0, *) {
            Button(role: .close, action: action)
                .accessibilityLabel("关闭")
        } else if let fallbackTitle {
            Button(fallbackTitle, action: action)
        } else {
            Button(action: action) {
                Image(systemName: "xmark")
                    .font(.system(size: 14, weight: .semibold))
                    .foregroundStyle(fallbackColor)
                    .frame(minWidth: 44, minHeight: 44)
                    .contentShape(Rectangle())
            }
            .accessibilityLabel("关闭")
        }
    }
}

struct FeedbackToast: Equatable, Identifiable {
    let id = UUID()
    let message: String
    let icon: String
}

struct FeedbackToastBanner: View {
    let toast: FeedbackToast

    var body: some View {
        HStack(spacing: 8) {
            Image(systemName: toast.icon)
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.financialUp)
            Text(toast.message)
                .font(DesignTokens.Typography.bodyCompactEmphasis)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineLimit(2)
        }
        .padding(.horizontal, 14)
        .padding(.vertical, 10)
        .liquidGlass(Capsule(), interactive: false)
        .shadow(color: DesignTokens.Colors.ambientShadow, radius: 12, x: 0, y: 6)
        .accessibilityElement(children: .combine)
        .accessibilityAddTraits(.isStaticText)
    }
}

struct OfflineStatusBanner: View {
    var body: some View {
        HStack(spacing: 7) {
            Image(systemName: "wifi.slash")
                .font(DesignTokens.Typography.badge)
                .foregroundStyle(DesignTokens.Colors.financialShift)
            Text("当前处于离线状态 · 展示本地缓存")
                .font(DesignTokens.Typography.metaEmphasis)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
        .padding(.horizontal, 13)
        .padding(.vertical, 7)
        .liquidGlass(Capsule(), tint: DesignTokens.Colors.financialShift.opacity(0.14), interactive: false)
        .accessibilityElement(children: .combine)
        .accessibilityLabel("当前处于离线状态，展示本地缓存")
    }
}

struct AttachmentBadgeIcon: View {
    let attachment: UserChatAttachmentDTO
    var size: CGFloat = 14

    var body: some View {
        if attachment.kind == "ticker", let ticker = attachment.ticker, !ticker.isEmpty {
            CompanyLogoView(ticker: ticker, size: size + 2, cornerRadius: 4)
        } else {
            Image(systemName: symbolName)
                .font(.system(size: max(10, size - 2), weight: .semibold))
                .foregroundStyle(DesignTokens.Colors.techCyan)
        }
    }

    private var symbolName: String {
        switch attachment.kind {
        case "macro_monitor": "waveform.path.ecg"
        case "portfolio_snapshot": "briefcase.fill"
        case "rebalance_request": "slider.horizontal.3"
        case "guardrail_review": "shield.lefthalf.filled"
        default: "paperclip"
        }
    }
}

extension String {
    var trimmedNonEmpty: String? {
        let trimmed = trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }
}

extension Optional where Wrapped == String {
    var trimmedNonEmpty: String? {
        self?.trimmedNonEmpty
    }
}
