import SwiftUI
import UIKit

// MARK: - DesignTokens（集中管理视觉、材质、模糊、缩放与弹簧物理参数）

enum DesignTokens {
    // MARK: 色彩系统（Dark Liquid Glass + Light Paper 双模式，自动响应 Increase Contrast）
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

        /// 画布底色：深色纯黑 #000000 / 浅色原网页温润纸白 #F3F5F2
        static let canvas = adaptive(light: 0xF3F5F2, dark: 0x000000)

        /// 内容卡片底色：深色深炭灰 #1C1C1E / 浅色纯白 #FFFFFF
        static let card = adaptive(light: 0xFFFFFF, dark: 0x1C1C1E)

        /// 次级抬升面（用于内部块、胶囊底色）
        static let elevated = adaptive(light: 0xE9EFEA, dark: 0x262629)

        /// 主文字：深色纯白 #FFFFFF / 浅色深墨绿灰 #13231F
        static let textPrimary = adaptive(light: 0x13231F, dark: 0xFFFFFF)

        /// 次级文字与分类标题：深色中性灰 #A1A1A6 / 浅色 #55685F（增强对比度模式下自动加深/提亮）
        static let textSecondary = adaptive(
            light: 0x55685F,
            dark: 0xA1A1A6,
            highContrastLight: 0x1D332D,
            highContrastDark: 0xD1D1D6
        )

        /// 弱化辅助文字
        static let textTertiary = adaptive(
            light: 0x596D63,
            dark: 0x959599,
            highContrastLight: 0x2D473F,
            highContrastDark: 0xBEBEC4
        )

        /// 核心高亮色：高饱和度科技蓝 / 青蓝色
        static let techBlue = adaptive(light: 0x0071E3, dark: 0x0A84FF)
        static let techCyan = adaptive(light: 0x006F91, dark: 0x29C7FF)

        /// 财务涨跌语义色（克制、高对比度）
        static let financialUp = adaptive(light: 0x096B5F, dark: 0x79D9CD)
        static let financialDown = adaptive(light: 0xA33D34, dark: 0xF08E83)
        static let financialShift = adaptive(light: 0x91501B, dark: 0xE8B777)

        /// 财报研读卡片方向徽标（仅绿/红两色）与要点语义色
        static let signalUpIcon = adaptive(light: 0x096B5F, dark: 0x22C55E)
        static let signalUpFill = adaptive(light: 0x096B5F, dark: 0x22C55E, lightAlpha: 0.14, darkAlpha: 0.18)
        static let signalUpRing = adaptive(light: 0x096B5F, dark: 0x22C55E, lightAlpha: 0.24, darkAlpha: 0.28)
        static let signalDownIcon = adaptive(light: 0xB91C1C, dark: 0xF87171)
        static let signalDownFill = adaptive(light: 0xC9342C, dark: 0xEF4444, lightAlpha: 0.14, darkAlpha: 0.20)
        static let signalDownRing = adaptive(light: 0xC9342C, dark: 0xEF4444, lightAlpha: 0.24, darkAlpha: 0.28)

        static let highlightBadgeRing = adaptive(light: 0x0B1F1A, dark: 0xFFFFFF, lightAlpha: 0.14, darkAlpha: 0.14)
        static let highlightRiskIcon = adaptive(light: 0xFFFFFF, dark: 0x111111)
        static let highlightRiskFill = adaptive(light: 0xD9822B, dark: 0xE5A952)
        static let highlightPositiveIcon = adaptive(light: 0x0284C7, dark: 0x38BDF8)
        static let highlightNeutralIcon = adaptive(light: 0x55685F, dark: 0xA1A1A6)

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

        /// 对齐网页 tokens.css 的估值与图表语义色
        static let brand = adaptive(light: 0x5E6510, dark: 0xEFF457)
        static let surface = adaptive(light: 0xFFFFFF, dark: 0x0D0D0D)
        static let surfaceRaised = adaptive(light: 0xFFFFFF, dark: 0x161616)
        static let border = adaptive(
            light: 0xDBE3DD,
            dark: 0x2A2A2A,
            highContrastLight: 0x8CA197,
            highContrastDark: 0x5A5A5E
        )
        static let fill = adaptive(light: 0xE9EFEA, dark: 0x141414)
        static let grid = adaptive(light: 0x74827C, dark: 0x666666)
        static let chart1 = adaptive(light: 0x637F9E, dark: 0x93B799)
        static let chart3 = adaptive(light: 0xB96A26, dark: 0xE8B777)
        static let bandFill = adaptive(light: 0x22C55E, dark: 0x4ADE80, lightAlpha: 0.13, darkAlpha: 0.12)
        static let chartGrid = adaptive(light: 0x0B1F1A, dark: 0xFFFFFF, lightAlpha: 0.06, darkAlpha: 0.06)

        /// 毛玻璃叠加遮罩与 0.5pt 内描边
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

        static let menuBackdropMask = adaptive(light: 0xF3F5F2, dark: 0x000000, lightAlpha: 0.18, darkAlpha: 0.20)
        static let sidebarReadingTint = adaptive(light: 0xF3F5F2, dark: 0x000000, lightAlpha: 0.42, darkAlpha: 0.42)
    }

    // MARK: 几何与圆角
    enum Layout {
        static let horizontalPadding: CGFloat = 18
        static let cardRadius: CGFloat = 20
        static let subCardRadius: CGFloat = 14
        static let floatingButtonSize: CGFloat = 46
        static let sidebarWidthRatio: CGFloat = 1.0
        /// 顶部渐进模糊消失区高度
        static let topProgressiveBlurHeight: CGFloat = 104
        static let glassBorderWidth: CGFloat = 0.5
        static let cardSpacing: CGFloat = 14
        static let bottomSafeClearance: CGFloat = 24
        static let readingWidth: CGFloat = 680
        static let minimumStageWidth: CGFloat = 430
        static let menuBottomClearance: CGFloat = 88
        static let topSafeClearance: CGFloat = 64
        /// 抽屉侧边栏静止态顶部留白（位于安全区下方，上滑时内容可顺滑滚入状态栏渐隐区）
        static let drawerSidebarTopOffset: CGFloat = 44
        /// 常驻分栏侧边栏顶部下移量
        static let dockedSidebarTopOffset: CGFloat = 24
    }

    // MARK: 景深模糊与缩放动效常量
    enum Motion {
        /// 前景菜单浮层入场初始模糊半径（16 → 0）
        static let menuEntryBlurRadius: CGFloat = 16

        /// 所有悬浮毛玻璃按钮按压缩放（0.92）
        static let buttonPressScale: CGFloat = 0.92

        /// 全局统一原生阻尼弹簧曲线（完全可逆）
        static let transitionSpring: Animation = .spring(
            response: 0.38,
            dampingFraction: 0.86,
            blendDuration: 0
        )

        /// 按钮按压微回弹
        static let pressSpring: Animation = .spring(
            response: 0.24,
            dampingFraction: 0.72,
            blendDuration: 0
        )

        /// 对话流新消息 / 新气泡入场（无回弹，可被后续更新无缝接管）
        static let chatInsert: Animation = .smooth(duration: 0.32)
    }

    // MARK: 触觉反馈（复用已预热生成器以降低延迟）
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
}

// MARK: - 液态玻璃材质修饰器（iOS 26+ 原生 Liquid Glass .glassEffect，低版本平滑回退至 ultraThinMaterial）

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
    }
}

extension View {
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
}

// MARK: - 渐进高斯模糊边缘消失层（顶部渐进模糊淡出效果）

struct ProgressiveEdgeBlurView: View {
    let height: CGFloat

    var body: some View {
        ZStack {
            // 第一层：宽范围轻柔模糊（内容刚开始进入边缘即轻微虚化）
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

            // 第二层：中重度光学模糊（越靠近屏幕边缘与顶栏越朦胧）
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

            // 第三层：画布底色平滑融出（在按钮区域彻底消融，保证图标绝对清晰）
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

// MARK: - 悬浮按钮按压缩放回弹 + 轻触觉反馈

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

// MARK: - 通用布局与状态占位组件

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
                    Text(text).font(.footnote).foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            } else {
                HStack(spacing: 10) {
                    ProgressView().tint(tint)
                    Text(text).font(.footnote).foregroundStyle(DesignTokens.Colors.textSecondary)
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
            .font(.footnote)
            .foregroundStyle(DesignTokens.Colors.textSecondary)
            .padding(.vertical, 16)
    }
}

struct StackedProportionBar: View {
    struct Segment: Identifiable {
        let id: Int
        let share: Double
        let color: Color
        let accessibilityLabel: String?

        init(id: Int, share: Double, color: Color, accessibilityLabel: String? = nil) {
            self.id = id
            self.share = share
            self.color = color
            self.accessibilityLabel = accessibilityLabel
        }
    }

    let segments: [Segment]
    var height: CGFloat = 7
    var spacing: CGFloat = 1.5
    var segmentCornerRadius: CGFloat? = nil

    var body: some View {
        let visible = segments.filter { $0.share > 0 }
        let total = visible.reduce(0) { $0 + $1.share }
        if !visible.isEmpty, total > 0 {
            let hasAccessibility = visible.contains { $0.accessibilityLabel != nil }
            GeometryReader { geo in
                let totalGap = CGFloat(max(0, visible.count - 1)) * spacing
                let available = max(1, geo.size.width - totalGap)
                HStack(spacing: spacing) {
                    ForEach(visible) { seg in
                        let width = max(segmentCornerRadius != nil ? 4 : 3, available * CGFloat(seg.share / total))
                        Group {
                            if let corner = segmentCornerRadius {
                                RoundedRectangle(cornerRadius: corner, style: .continuous)
                                    .fill(seg.color)
                            } else {
                                seg.color
                            }
                        }
                        .frame(width: width)
                        .accessibilityLabel(seg.accessibilityLabel ?? "")
                    }
                }
                .clipShape(segmentCornerRadius == nil ? AnyShape(Capsule()) : AnyShape(Rectangle()))
            }
            .frame(height: height)
            .accessibilityHidden(!hasAccessibility)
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
