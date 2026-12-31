import SwiftUI

struct TechnicalVolumeProfile: View {
    private typealias C = DesignTokens.Colors
    private typealias Band = TechnicalAnalysis.Band

    let analysis: TechnicalAnalysis
    let currency: String
    @State private var selectedID: Int?
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            AdaptiveRow(spacing: 6) {
                Text("成交密集区").font(DesignTokens.Typography.sectionTitle)
                Spacer()
                Text("\(analysis.windowLabel) · 按收盘价估算")
                    .font(DesignTokens.Typography.meta).foregroundStyle(C.textSecondary)
            }
            if let largest = analysis.rankedBands.first {
                let current = analysis.bands.first { $0.id == selectedID } ?? largest
                distribution(peak: largest, current: current)
                VStack(alignment: .leading, spacing: 5) {
                    Text("\(range(current))  ·  成交占比 \(percent(current))")
                        .font(DesignTokens.Typography.rowTitleStrong)
                    Text("中枢 \(price(current.midpoint))  ·  \(position(current))")
                        .font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
                }.accessibilityElement(children: .combine)
                if analysis.volumeDays < analysis.points.count {
                    Text("仅 \(analysis.volumeDays) 天有成交量，比例按有数据的交易日计算。")
                        .font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.financialShift)
                }
                Divider()
                Text("主要筹码峰")
                    .font(DesignTokens.Typography.sectionEyebrow)
                    .foregroundStyle(C.textSecondary)
                ForEach(Array(analysis.rankedBands.prefix(4).enumerated()), id: \.element.id) { index, band in
                    Button {
                        DesignTokens.selectionTick()
                        withAnimation(DesignTokens.Motion.resolved(.easeOut(duration: 0.16), reduceMotion: reduceMotion)) {
                            selectedID = band.id
                        }
                    } label: {
                        HStack(alignment: .top, spacing: 10) {
                            Text("\(index + 1)")
                                .font(DesignTokens.Typography.bodyCompactEmphasis)
                                .foregroundStyle(current.id == band.id ? C.card : C.textSecondary)
                                .frame(width: 22, height: 22)
                                .background(current.id == band.id ? C.textPrimary : C.elevated, in: Circle())
                            VStack(alignment: .leading, spacing: 4) {
                                AdaptiveRow(spacing: 6) {
                                    Text(range(band)).font(DesignTokens.Typography.rowTitle)
                                    Spacer()
                                    Text(percent(band)).font(DesignTokens.Typography.rowValue)
                                }
                                Text("中枢 \(price(band.midpoint))  ·  \(position(band))")
                                    .font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
                            }
                        }
                        .frame(minHeight: 44).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityAddTraits(current.id == band.id ? .isSelected : [])
                    .accessibilityIdentifier("technical.peak.\(index + 1)")
                }
            } else {
                Text(analysis.window.high == analysis.window.low
                     ? "样本价格没有波动，暂无法划分成交区间。"
                     : "缺少可用成交量，暂无法估算筹码峰。")
                    .font(DesignTokens.Typography.bodyCompact).foregroundStyle(C.textSecondary)
            }
        }
        .monospacedDigit()
        .padding(16)
        .cardSurface(lineWidth: 0.5)
        .onChange(of: analysis.latest.id) { _, _ in selectedID = nil }
    }

    private func distribution(peak: Band, current: Band) -> some View {
        let columns = analysis.bands
        return VStack(spacing: 8) {
            GeometryReader { geometry in
                let width = geometry.size.width / CGFloat(columns.count)
                let height = geometry.size.height - 17
                let bounds = analysis.window
                let fraction = (analysis.close - bounds.low) / (bounds.high - bounds.low)
                ZStack(alignment: .topLeading) {
                    HStack(alignment: .bottom, spacing: 0) {
                        ForEach(columns) { band in
                            let color = band.midpoint <= analysis.close ? C.financialUp : C.financialShift
                            let selected = band.id == current.id
                            Button {
                                DesignTokens.selectionTick()
                                withAnimation(DesignTokens.Motion.resolved(.easeOut(duration: 0.16), reduceMotion: reduceMotion)) {
                                    selectedID = band.id
                                }
                            } label: {
                                VStack(spacing: 0) {
                                    Spacer(minLength: 0)
                                    RoundedRectangle(cornerRadius: DesignTokens.Layout.microRadius)
                                        .fill(color.opacity(selected ? 1 : 0.38))
                                        .frame(height: max(1, height * band.share / peak.share))
                                        .padding(.horizontal, 2)
                                }
                                .frame(width: width).contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityLabel("\(range(band)) 成交占比 \(percent(band))")
                            .accessibilityAddTraits(selected ? .isSelected : [])
                            .accessibilityIdentifier("technical.bin.\(band.id)")
                        }
                    }
                    Rectangle()
                        .fill(C.textPrimary).frame(width: 1, height: height)
                        .offset(x: geometry.size.width * fraction, y: 17)
                        .allowsHitTesting(false)
                    Text("收盘").font(DesignTokens.Typography.badge)
                        .frame(width: 46)
                        .position(x: min(max(23, geometry.size.width * fraction), geometry.size.width - 23), y: 7)
                        .allowsHitTesting(false)
                }
            }.frame(height: 116)
            HStack {
                Text(price(analysis.window.low))
                Spacer()
                Text(price(analysis.window.high))
            }.font(DesignTokens.Typography.metaNumeric).foregroundStyle(C.textSecondary)
        }
    }

    private func price(_ value: Double) -> String { TechnicalFormat.price(value, currency: currency) }
    private func range(_ band: Band) -> String { "\(price(band.low)) – \(price(band.high))" }
    private func percent(_ band: Band) -> String { FinanceFormat.pct(band.share * 100, digits: 2) }
    private func position(_ band: Band) -> String {
        let description = band.midpoint < analysis.close ? "支撑区" : band.midpoint > analysis.close ? "阻力区" : "收盘附近"
        return "\(description) \(TechnicalFormat.difference(band.midpoint, from: analysis.close))"
    }
}
