import SwiftUI

/// Include zero in every domain. Both sides of a comparison use the same scale,
/// including losses, net cash deficits and changes of sign.
struct ComparisonScale {
    let lower: Double
    let upper: Double

    init(_ values: [Double]) {
        lower = min(0, values.min() ?? 0)
        upper = max(0, values.max() ?? 0)
    }

    func position(_ value: Double) -> CGFloat {
        let span = upper - lower
        guard span.isFinite, span > 0, value.isFinite else { return 0 }
        return CGFloat(min(1, max(0, (value - lower) / span)))
    }
}

struct ComparisonBar: View {
    let scale: ComparisonScale
    let value: Double
    let baseline: Bool
    var tint: Color? = nil

    var body: some View {
        GeometryReader { proxy in
            let origin = scale.position(0) * proxy.size.width
            let end = scale.position(value) * proxy.size.width
            ZStack(alignment: .leading) {
                Capsule().fill(DesignTokens.Colors.textSecondary.opacity(0.08))
                Capsule()
                    .fill(tint ?? (baseline ? DesignTokens.Colors.textSecondary.opacity(0.48) : DesignTokens.Colors.techCyan))
                    .frame(width: abs(end - origin))
                    .offset(x: min(origin, end))
                if scale.lower < 0 && scale.upper > 0 {
                    RoundedRectangle(cornerRadius: DesignTokens.Layout.hairlineRadius).fill(DesignTokens.Colors.textPrimary.opacity(0.7))
                        .frame(width: 1.5, height: proxy.size.height + 5).offset(x: origin - 0.75)
                }
            }
        }
        .accessibilityHidden(true)
    }
}

struct ResearchSurfaceCard: View {
    @Environment(SpontraStore.self) private var store
    let card: ReportLinkCardDTO
    let impact: ImpactPreview
    private typealias Style = DesignTokens.Typography
    private typealias ColorToken = DesignTokens.Colors

    private func number(_ value: Double) -> String {
        value.formatted(.number.precision(.significantDigits(1...6)))
    }

    private var change: String {
        let delta = impact.stress - impact.base
        let sign = delta > 0 ? "+" : "−"
        if impact.unit == "%" { return "\(sign)\(number(abs(delta))) 个百分点" }
        let relative = abs(delta / impact.base * 100)
        if impact.base > 0, relative.isFinite, relative >= 0.1,
           !impact.unit.contains("百分点"), !impact.unit.contains("百分比") {
            return sign + FinanceFormat.pct(relative)
        }
        return "\(sign)\(number(abs(delta))) \(impact.unit)"
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            AdaptiveRow(spacing: 12, verticalSpacing: 4, horizontalAlignment: .center) {
                Text(card.title)
                    .font(Style.sectionTitle)
                    .accessibilityAddTraits(.isHeader)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button { store.openBriefingTarget(card.target) } label: {
                    HStack(spacing: 3) {
                        Text("完整报告").font(Style.ctaLabel)
                        Image(systemName: "chevron.right").font(Style.badge)
                    }
                    .foregroundStyle(ColorToken.techBlue)
                    .frame(minHeight: 44)
                    .contentShape(Rectangle())
                }
                .fixedSize(horizontal: true, vertical: false)
                .buttonStyle(LiquidGlassPressStyle())
                .accessibilityIdentifier("research.overview")
            }
            Text("\(impact.target) · \(impact.horizon)")
                .font(Style.bodyCompactEmphasis)
                .foregroundStyle(ColorToken.textSecondary)
            if let driver = impact.driver {
                AdaptiveRow(spacing: 14, verticalSpacing: 6) {
                    input(driver.label, "\(number(driver.base)) → \(number(driver.stress)) \(driver.unit)")
                    if let fixed = impact.fixed {
                        input(fixed.label, "\(number(fixed.value)) \(fixed.unit)")
                    }
                }
            }
            Divider().overlay(ColorToken.hairline)
            AdaptiveRow(spacing: 8, horizontalAlignment: .center) {
                Text("\(impact.metric)（\(impact.unit)）").font(Style.rowTitleStrong)
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text(change).font(Style.metricValue).foregroundStyle(ColorToken.techCyan)
            }
            let scale = ComparisonScale([impact.base, impact.stress])
            Grid(horizontalSpacing: 12, verticalSpacing: 8) {
                bar("基准", value: impact.base, baseline: true, scale: scale)
                bar("情景", value: impact.stress, baseline: false, scale: scale)
            }
        }
        .foregroundStyle(ColorToken.textPrimary)
        .fixedSize(horizontal: false, vertical: true)
        .padding(.horizontal, DesignTokens.Layout.cardSpacing)
        .padding(.top, 4)
        .padding(.bottom, DesignTokens.Layout.cardSpacing)
        .cardSurface(lineWidth: 0.75)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("a2ui.research")
    }

    private func input(_ label: String, _ value: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(Style.meta).foregroundStyle(ColorToken.textSecondary)
            Text(value).font(Style.rowValue)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .combine)
    }

    private func bar(_ label: String, value: Double, baseline: Bool, scale: ComparisonScale) -> some View {
        GridRow {
            Text(label).font(Style.meta).foregroundStyle(ColorToken.textSecondary)
            ComparisonBar(scale: scale, value: value, baseline: baseline).frame(height: 11).gridCellUnsizedAxes(.vertical)
            Text(number(value)).font(Style.rowValue).gridColumnAlignment(.trailing).minimumScaleFactor(0.75)
        }
        .accessibilityElement(children: .combine)
        .accessibilityLabel("\(label) \(number(value)) \(impact.unit)")
    }
}
