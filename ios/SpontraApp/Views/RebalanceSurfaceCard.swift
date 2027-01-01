import SwiftUI

struct RebalanceSurfaceCard: View {
    let card: RebalanceSimCardDTO
    let scenario: RebalanceStressComparisonDTO?
    @Environment(\.dynamicTypeSize) private var typeSize
    private typealias Style = DesignTokens.Typography
    private typealias ColorToken = DesignTokens.Colors

    private var heading: String {
        let actions = card.simulation.actions
        guard actions.count == 1, let action = actions.first,
              action.action == "trim_pct" || action.action == "add_pct" else { return card.title }
        let amount = FinanceFormat.quantity(action.value)
        return action.action == "trim_pct" ? "减持 \(action.ticker) 原仓位的 \(amount)%" : "\(action.ticker) 在原仓位上加仓 \(amount)%"
    }

    var body: some View {
        let sim = card.simulation
        let before = sim.before
        let after = sim.after
        let scale = ComparisonScale([before.top1WeightPct, after.top1WeightPct, before.cashWeightPct, after.cashWeightPct])
        VStack(alignment: .leading, spacing: 14) {
            AdaptiveRow(spacing: 8, verticalSpacing: 6, horizontalAlignment: .center) {
                Text(heading)
                    .font(Style.sectionTitle.monospacedDigit())
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .accessibilityAddTraits(.isHeader)
                Label("调仓推演", systemImage: "chart.bar.xaxis")
                    .font(Style.sectionEyebrow)
                    .foregroundStyle(ColorToken.techCyan)
            }
            VStack(alignment: .leading, spacing: 10) {
                HStack(spacing: 16) {
                    key("试算前", ColorToken.textSecondary.opacity(0.48))
                    key("试算后", ColorToken.techCyan)
                }
                Grid(horizontalSpacing: 11, verticalSpacing: 4) {
                    pair("最大单票权重", before.top1WeightPct, after.top1WeightPct, scale: scale)
                    Color.clear.frame(height: 1).gridCellUnsizedAxes(.horizontal)
                    pair("现金占比", before.cashWeightPct, after.cashWeightPct, scale: scale)
                }
            }
            Divider().overlay(ColorToken.hairline)
            let layout = typeSize >= .xxLarge ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10))
                                             : AnyLayout(HStackLayout(spacing: 12))
            layout {
                metric("净敞口", money(before.netExposure), money(after.netExposure))
                metric("杠杆倍数", String(format: "%.2f×", before.leverageRatio),
                       String(format: "%.2f×", after.leverageRatio))
            }
            if let scenario {
                stress(scenario)
            }
        }
        .foregroundStyle(ColorToken.textPrimary)
        .fixedSize(horizontal: false, vertical: true)
        .padding(DesignTokens.Layout.cardSpacing)
        .cardSurface(lineWidth: 0.75)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("a2ui.rebalance")
    }

    private func money(_ value: Double) -> String {
        let currency = card.simulation.baseCurrency
        if abs(value) >= 1_000_000 { return FinanceFormat.compactMoney(value, currency: currency) }
        let number = abs(value).formatted(.number.locale(Locale(identifier: "en_US")).precision(.fractionLength(0...2)))
        return (value < 0 ? "−" : "") + (currency == "USD" ? "$" : currency + " ") + number
    }

    private func key(_ title: String, _ color: Color) -> some View {
        HStack(spacing: 5) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(title).font(Style.meta).foregroundStyle(ColorToken.textSecondary)
        }.accessibilityHidden(true)
    }

    private func pair(_ label: String, _ before: Double, _ after: Double, scale: ComparisonScale) -> some View {
        GridRow {
            Text(label).font(Style.rowTitle).gridColumnAlignment(.leading)
            VStack(spacing: 0) {
                ComparisonBar(scale: scale, value: before, baseline: true).frame(height: 9)
                    .frame(maxHeight: .infinity)
                ComparisonBar(scale: scale, value: after, baseline: false).frame(height: 9)
                    .frame(maxHeight: .infinity)
            }
            .gridCellUnsizedAxes(.vertical)
            VStack(alignment: .trailing, spacing: 0) {
                Text(FinanceFormat.pct(before)).foregroundStyle(ColorToken.textSecondary)
                Text(FinanceFormat.pct(after)).foregroundStyle(ColorToken.techCyan)
            }
            .font(Style.compactValue)
            .gridColumnAlignment(.trailing)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label)，试算前 \(FinanceFormat.pct(before))，试算后 \(FinanceFormat.pct(after))")
    }

    private func metric(_ label: String, _ before: String, _ after: String) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(label).font(Style.meta).foregroundStyle(ColorToken.textSecondary)
            HStack(spacing: 5) {
                Text(before).foregroundStyle(ColorToken.textSecondary)
                Image(systemName: "arrow.right").font(Style.badge).foregroundStyle(ColorToken.textTertiary)
                Text(after)
            }
            .font(Style.rowValue)
            .minimumScaleFactor(0.75)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("\(label)，试算前 \(before)，试算后 \(after)")
    }

    private func stress(_ row: RebalanceStressComparisonDTO) -> some View {
        let before = row.beforeDrawdownPct
        let after = row.afterDrawdownPct
        let delta = after - before
        let change = FinanceFormat.quantity(abs(delta))
        return VStack(alignment: .leading, spacing: 5) {
            AdaptiveRow(spacing: 6, verticalSpacing: 3, horizontalAlignment: .center) {
                Text("大盘 −15% 情景")
                    .font(Style.bodyCompactEmphasis)
                    .frame(maxWidth: .infinity, alignment: .leading)
                if before <= 0 && after <= 0 && delta != 0 {
                    Text("回撤\(delta > 0 ? "减少" : "增加") \(change) 个百分点")
                        .font(Style.compactValue)
                        .foregroundStyle(ColorToken.textPrimary)
                }
            }
            if before <= 0, after <= 0 {
                Text("组合回撤　\(FinanceFormat.pct(abs(before), digits: 2)) → \(FinanceFormat.pct(abs(after), digits: 2))")
            } else {
                Text("组合收益率　\(FinanceFormat.signedPct(before, digits: 2)) → \(FinanceFormat.signedPct(after, digits: 2))")
            }
        }
        .font(Style.bodyCompactNumeric)
        .foregroundStyle(ColorToken.textSecondary)
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(11)
        .background(ColorToken.elevated.opacity(0.7), in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius))
    }
}
