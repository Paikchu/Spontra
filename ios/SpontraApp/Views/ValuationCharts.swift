import SwiftUI
import Charts

private typealias Palette = DesignTokens.Colors

enum ValuationDisplay {
    static func number(_ n: Double) -> String {
        if n != 0 && abs(n) < 0.01 { return n.formatted(.number.precision(.significantDigits(3))) }
        if abs(n) >= 1_000_000 { return amount(n) }
        return n.formatted(.number.precision(.fractionLength(2)))
    }

    static func amount(_ n: Double) -> String {
        let factor = abs(n) >= 1e8 ? 1e8 : abs(n) >= 1e4 ? 1e4 : 1
        let unit = factor == 1e8 ? "亿" : factor == 1e4 ? "万" : ""
        return (n / factor).formatted(.number.precision(.fractionLength(0...2))) + unit
    }

    static func signed(_ n: Double) -> String { (n > 0 ? "+" : "") + number(n) }
    static func percent(_ n: Double, signed: Bool = false) -> String {
        let value = n.formatted(.percent.precision(.fractionLength(1)))
        return (signed && n > 0 ? "+" : "") + value
    }

    static func quoteLabel(_ day: String) -> String {
        let parts = day.split(separator: "-")
        guard parts.count == 3, let month = Int(parts[1]), let date = Int(parts[2]) else { return "股价" }
        return "\(month)月\(date)日股价"
    }

    static func tint(_ n: Double) -> Color { n < 0 ? Palette.financialDown : n > 0 ? Palette.financialUp : Palette.textSecondary }
}

struct ValuationSpectrum: View {
    let model: ValuationViewDTO
    @Binding var selected: Int
    @Environment(\.dynamicTypeSize) private var type

    private var quote: ValuationViewDTO.Quote? { model.comparable != nil ? model.quote : nil }
    private var choice: ValuationViewDTO.Scenario { model.ranges[selected] }

    var body: some View {
        VStack(alignment: .leading, spacing: 14) {
            let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) :
                AnyLayout(HStackLayout(alignment: .firstTextBaseline))
            layout {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(ValuationDisplay.number(quote?.price ?? model.prices.base))
                        .heroMetricStyle()
                        .minimumScaleFactor(0.65).lineLimit(1)
                        .accessibilityLabel((quote == nil ? "基准估值 " : "股价 ") + ValuationDisplay.number(quote?.price ?? model.prices.base))
                    Text(model.currency).font(DesignTokens.Typography.bodyCompactEmphasis).foregroundStyle(Palette.textSecondary)
                }
                if !type.isAccessibilitySize { Spacer(minLength: 6) }
                if let quote, choice.relative != nil {
                    let move = choice.price - quote.price
                    VStack(alignment: type.isAccessibilitySize ? .leading : .trailing, spacing: 3) {
                        Text(ValuationDisplay.signed(move))
                            .foregroundStyle(ValuationDisplay.tint(move))
                            .font(DesignTokens.Typography.metricValueLarge)
                            .contentTransition(.numericText(value: move))
                        Text("\(choice.label)估值与股价之差")
                            .font(DesignTokens.Typography.meta).foregroundStyle(Palette.textSecondary)
                    }
                    .accessibilityElement(children: .combine)
                    .accessibilityHint(quote.day + " 的股价")
                } else {
                    Text("基准估值").font(DesignTokens.Typography.bodyCompact).foregroundStyle(Palette.textSecondary)
                }
            }
            if !type.isAccessibilitySize {
                range
            } else if let quote {
                Text(ValuationDisplay.quoteLabel(quote.day)).font(DesignTokens.Typography.bodyCompact).foregroundStyle(Palette.textSecondary)
            }
            let options = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading, spacing: 10)) :
                AnyLayout(HStackLayout(spacing: 0))
            options {
                ForEach(model.ranges.indices, id: \.self) { index in
                    option(index)
                }
            }
            if !choice.assumption.isEmpty {
                Text(choice.assumption)
                    .font(DesignTokens.Typography.bodyCompactNumeric)
                    .foregroundStyle(Palette.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    private func option(_ index: Int) -> some View {
        let item = model.ranges[index]
        let active = selected == index
        let accent = item.relative.map(ValuationDisplay.tint) ?? Palette.textPrimary
        return Button {
            selected = index
            DesignTokens.selectionTick()
        } label: {
            VStack(spacing: 5) {
                Text(item.label)
                    .font(active ? DesignTokens.Typography.metaEmphasis : DesignTokens.Typography.meta)
                    .foregroundStyle(active ? accent : Palette.textSecondary)
                Text(ValuationDisplay.number(item.price))
                    .font(active ? DesignTokens.Typography.metricValue.weight(.bold) : DesignTokens.Typography.metricValue)
                    .lineLimit(1).minimumScaleFactor(0.65)
                    .foregroundStyle(active ? accent : Palette.textPrimary)
                if quote != nil, let move = item.relative {
                    Text(ValuationDisplay.percent(move, signed: true)).font(DesignTokens.Typography.metaNumeric).foregroundStyle(ValuationDisplay.tint(move))
                }
            }
            .frame(maxWidth: .infinity, minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(active ? .isSelected : [])
        .accessibilityHint(item.assumption)
    }

    private var range: some View {
        GeometryReader { proxy in
            let amounts = model.ranges.map(\.price)
            let low = min(amounts[0], quote?.price ?? amounts[0])
            let high = max(amounts[2], quote?.price ?? amounts[2])
            let inset = min(22, proxy.size.width / 10)
            let position: (Double) -> CGFloat = { n in
                inset + (proxy.size.width - inset * 2) * CGFloat((n - low) / (high - low))
            }
            let start = position(amounts[0])
            let end = position(amounts[2])
            let middle = position(quote?.price ?? amounts[0])
            ZStack(alignment: .topLeading) {
                Rectangle().fill(Palette.hairline).frame(height: 2).offset(y: 31)
                Path { path in
                    for (i, amount) in amounts.enumerated() {
                        path.move(to: CGPoint(x: position(amount), y: 38))
                        path.addLine(to: CGPoint(x: proxy.size.width * (CGFloat(i) + 0.5) / 3, y: 55))
                    }
                }.stroke(Palette.textSecondary.opacity(0.28), lineWidth: 1)
                Rectangle().fill((quote == nil ? Palette.textSecondary : Palette.financialUp).opacity(0.64))
                    .frame(width: end - start, height: 6).offset(x: start, y: 29)
                if middle > start {
                    Rectangle().fill(Palette.financialDown.opacity(0.78))
                        .frame(width: min(middle, end) - start, height: 6).offset(x: start, y: 29)
                }
                ForEach(amounts.indices, id: \.self) { index in
                    let tone = model.ranges[index].relative.map(ValuationDisplay.tint) ?? Palette.textSecondary
                    Circle().fill(tone)
                        .frame(width: 10, height: 10)
                        .overlay(Circle().stroke(Palette.canvas, lineWidth: 2))
                        .background(Circle().fill(tone.opacity(selected == index ? 0.17 : 0)).padding(-6))
                        .position(x: position(amounts[index]), y: 32)
                }
                if let quote {
                    Rectangle().fill(Palette.textPrimary).frame(width: 2, height: 22).position(x: middle, y: 29)
                    Text(ValuationDisplay.quoteLabel(quote.day))
                        .font(DesignTokens.Typography.badgeNumeric)
                        .position(x: max(50, min(middle, proxy.size.width - 50)), y: 7)
                }
            }
        }
        .frame(height: 53)
        .accessibilityHidden(true)
    }
}

struct PriceHurdle: View {
    let comparison: ValuationViewDTO.Comparison
    let currency: String

    private func format(_ n: Double) -> String {
        switch comparison.unit {
        case "percent": ValuationDisplay.percent(n)
        case "amount": ValuationDisplay.amount(n) + " " + currency
        default: ValuationDisplay.number(n) + " " + currency
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 13) {
            Text(comparison.metric ?? "支撑股价的经营条件").font(DesignTokens.Typography.sectionTitle)
            if let required = comparison.required, let reference = comparison.reference {
                let domain = min(required, reference, 0)...max(required, reference, 0)
                ValuationBar(title: comparison.unit == "percent" ? "股价隐含（每年相同）" : "股价隐含",
                             value: required, formatted: format(required),
                             domain: domain, color: Palette.textSecondary)
                ValuationBar(title: comparison.referenceLabel ?? "基准模型", value: reference, formatted: format(reference),
                             domain: domain, color: ValuationDisplay.tint(reference))
            } else if let required = comparison.required {
                Text(format(required)).font(DesignTokens.Typography.metricValue)
            } else {
                Text("现有假设无法反推出唯一门槛。").font(DesignTokens.Typography.bodyCompact).foregroundStyle(Palette.textSecondary)
            }
            if !comparison.sensitivity.isEmpty {
                DisclosureGroup("其他假设下的门槛") {
                    ForEach(comparison.sensitivity, id: \.condition) { row in
                        LabeledContent(row.condition, value: format(row.required)).padding(.vertical, 5)
                    }
                }
                .font(DesignTokens.Typography.bodyCompactNumeric)
            }
        }
    }
}

private struct ValuationBar: View {
    let title: String
    let value: Double
    let formatted: String
    let domain: ClosedRange<Double>
    let color: Color

    var body: some View {
        VStack(alignment: .leading, spacing: 5) {
            HStack {
                Text(title).font(DesignTokens.Typography.bodyCompact).foregroundStyle(Palette.textSecondary)
                Spacer(minLength: 4)
                Text(formatted).font(DesignTokens.Typography.rowValue)
            }
            GeometryReader { geo in
                let length = domain.upperBound - domain.lowerBound
                let unit = length > 0 ? geo.size.width / CGFloat(length) : 0
                let zero = CGFloat(-domain.lowerBound) * unit
                ZStack(alignment: .leading) {
                    Rectangle().fill(Palette.hairline)
                    Rectangle().fill(color)
                        .frame(width: abs(CGFloat(value)) * unit)
                        .offset(x: zero + min(0, CGFloat(value) * unit))
                    if domain.lowerBound < 0 {
                        Rectangle().fill(Palette.textSecondary).frame(width: 1, height: 9).offset(x: zero)
                    }
                }
            }.frame(height: 5).accessibilityHidden(true)
        }.accessibilityElement(children: .combine)
    }
}

struct ValuationRevision: View {
    let delta: ValuationViewDTO.Attribution
    let updated: String?
    let onHistory: () -> Void
    @State private var expanded = false

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            if let change = delta.change {
                HStack(alignment: .firstTextBaseline) {
                    Text(change < 0 ? "基准估值下调" : "基准估值上调").font(DesignTokens.Typography.sectionTitle)
                    Text(ValuationDisplay.percent(change / delta.previousPrice, signed: true))
                        .font(DesignTokens.Typography.heroDelta).foregroundStyle(ValuationDisplay.tint(change))
                    Spacer()
                    if let updated {
                        Button { onHistory() } label: {
                            Text("较 \(updated)")
                                .font(DesignTokens.Typography.meta)
                                .foregroundStyle(Palette.textSecondary)
                                .frame(minHeight: 44, alignment: .trailing)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("上次更新 \(updated)，查看记录")
                    }
                }
                let ranked = delta.steps.sorted { abs($0.impact) > abs($1.impact) }
                ForEach(Array((expanded ? ranked : Array(ranked.prefix(1))).enumerated()), id: \.offset) { _, step in
                    HStack {
                        Text(step.parameter ?? step.label)
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(Palette.textSecondary)
                        Spacer()
                        Text(ValuationDisplay.signed(step.impact))
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(ValuationDisplay.tint(step.impact))
                    }
                }
                if ranked.count > 1 {
                    Button {
                        DesignTokens.selectionTick()
                        expanded.toggle()
                    } label: {
                        Text(expanded ? "收起" : "其他 \(ranked.count - 1) 项变化")
                            .font(DesignTokens.Typography.bodyCompactEmphasis)
                            .frame(minHeight: 44, alignment: .leading)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .foregroundStyle(Palette.techBlue)
                }
            }
        }
    }
}


struct ValuationChart: View {
    let module: ValuationAnalysisDTO
    let currency: String
    let showScope: Bool
    let quote: Double?

    @State private var picked: Int?
    @State private var expanded = false
    @Environment(\.dynamicTypeSize) private var type

    private var index: Int {
        if let picked, module.points.indices.contains(picked) { return picked }
        return module.focus
    }
    private var point: ValuationAnalysisDTO.Point { module.points[index] }
    private var barPlot: Bool { module.plot == .comparison || module.plot == .breakdown }
    private var reference: ValuationAnalysisDTO.Point? {
        if module.plot == .shock, let quote,
           module.points.contains(where: { $0.value <= quote }), module.points.contains(where: { $0.value >= quote }) {
            return .init(label: "股价", value: quote, source: nil)
        }
        return module.reference
    }
    private var bounds: ClosedRange<Double> {
        let values = module.points.map(\.value) + (reference.map { [$0.value] } ?? [])
        let minValue = values.min() ?? 0
        let maxValue = values.max() ?? 1
        let pad = max((maxValue - minValue) * 0.17, abs(maxValue) * 0.025, 0.000_001)
        if module.id == "funding" || module.id == "cashFlow" || barPlot {
            return min(minValue - pad, 0)...max(maxValue + pad, 0)
        }
        return (minValue - pad)...(maxValue + pad)
    }

    private func format(_ value: Double) -> String {
        switch module.unit {
        case .percent: ValuationDisplay.percent(value)
        case .currency: ValuationDisplay.amount(value)
        case .price: ValuationDisplay.number(value)
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack {
                Text((showScope && module.points.first?.source == nil ? "基准 · " : "") + module.title)
                    .font(DesignTokens.Typography.sectionTitle)
                Spacer()
                Button { expanded.toggle() } label: {
                    Image(systemName: expanded ? "info.circle.fill" : "info.circle")
                        .frame(width: 44, height: 44, alignment: .trailing)
                        .contentShape(Rectangle())
                        .foregroundStyle(Palette.textSecondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(expanded ? "收起计算依据" : "查看计算依据")
            }
            if expanded {
                VStack(alignment: .leading, spacing: 4) {
                    Text(module.reason)
                    Text(module.detail)
                }
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(Palette.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
            }

            if barPlot {
                ForEach(Array(module.points.enumerated()), id: \.offset) { _, item in
                    ValuationBar(title: item.label, value: item.value,
                                 formatted: format(item.value) + (module.unit == .price ? " " + currency : ""),
                                 domain: module.plot == .breakdown ? 0...1 : 0...(module.points.map(\.value).max() ?? 1),
                                 color: Palette.financialUp)
                }
            } else {
                reading
                if module.id == "funding" {
                    Text("负值为资金缺口，未计还本付息与新增融资")
                        .font(DesignTokens.Typography.meta).foregroundStyle(Palette.textSecondary)
                }
                if !type.isAccessibilitySize {
                    trend
                }
                if let parity = module.parity, quote != nil {
                    HStack {
                        Text(parity.label)
                            .font(DesignTokens.Typography.bodyCompact)
                            .foregroundStyle(Palette.textSecondary)
                        Spacer()
                        Text(ValuationDisplay.percent(parity.value))
                            .font(DesignTokens.Typography.rowValue)
                    }
                }
                if expanded || type.isAccessibilitySize {
                    ForEach(Array(module.points.enumerated()), id: \.offset) { i, item in
                        HStack {
                            Button {
                                picked = i
                                DesignTokens.selectionTick()
                            } label: {
                                LabeledContent(item.label, value: format(item.value))
                                    .frame(minHeight: 44)
                                    .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                            .accessibilityAddTraits(i == index ? .isSelected : [])
                            if let source = item.source, let url = URL(string: source), url.scheme == "https" {
                                Link("原文", destination: url)
                            }
                        }
                        .font(DesignTokens.Typography.bodyCompactNumeric)
                    }
                }
            }
        }
    }

    private var lineColor: Color {
        module.points.allSatisfy { $0.value <= 0 } ? Palette.financialDown : Palette.financialUp
    }

    private var readoutColor: Color {
        if module.plot == .shock, let reference { return ValuationDisplay.tint(point.value - reference.value) }
        if module.id == "returns", let reference { return ValuationDisplay.tint(point.value - reference.value) }
        return ValuationDisplay.tint(point.value)
    }

    private var reading: some View {
        let suffix = module.unit == .percent ? "" : " " + currency
        let layout = type.isAccessibilitySize ? AnyLayout(VStackLayout(alignment: .leading)) :
            AnyLayout(HStackLayout(alignment: .firstTextBaseline))
        return layout {
            Text(point.label).foregroundStyle(Palette.textSecondary)
            Text(format(point.value) + suffix)
                .font(DesignTokens.Typography.metricValue)
                .foregroundStyle(readoutColor)
            if !type.isAccessibilitySize { Spacer(minLength: 4) }
            if let reference {
                Text("\(reference.label) \(format(reference.value))").foregroundStyle(Palette.textSecondary)
            }
        }
        .font(DesignTokens.Typography.bodyCompactNumeric)
        .monospacedDigit()
        .accessibilityElement(children: .combine)
        .accessibilityAdjustableAction { action in
            switch action {
            case .increment: picked = min(index + 1, module.points.count - 1)
            case .decrement: picked = max(0, index - 1)
            default: break
            }
        }
    }

    private var trend: some View {
        Chart {
            if let reference {
                RuleMark(y: .value(reference.label, reference.value))
                    .foregroundStyle(Palette.textSecondary.opacity(0.7))
                    .lineStyle(StrokeStyle(lineWidth: 1, dash: [4, 4]))
            }
            if bounds.lowerBound < 0 && bounds.upperBound > 0 {
                RuleMark(y: .value("零", 0)).foregroundStyle(Palette.textSecondary.opacity(0.6))
            }
            ForEach(Array(module.points.enumerated()), id: \.offset) { i, item in
                if module.id == "funding" || module.id == "cashFlow" {
                    BarMark(x: .value("期间", i), y: .value("金额", item.value), width: .fixed(23))
                        .foregroundStyle(ValuationDisplay.tint(item.value).opacity(index == i ? 1 : 0.48))
                } else {
                    AreaMark(x: .value("条件", i), yStart: .value("下界", bounds.lowerBound), yEnd: .value("结果", item.value))
                        .foregroundStyle(LinearGradient(colors: [lineColor.opacity(0.17), .clear],
                                                        startPoint: .top, endPoint: .bottom))
                    LineMark(x: .value("条件", i), y: .value("结果", item.value))
                        .lineStyle(StrokeStyle(lineWidth: 2.1, lineCap: .round, lineJoin: .round))
                        .foregroundStyle(lineColor)
                    PointMark(x: .value("条件", i), y: .value("结果", item.value))
                        .symbolSize(index == i ? 78 : 24)
                        .foregroundStyle(lineColor)
                }
            }
            RuleMark(x: .value("所选条件", index))
                .lineStyle(StrokeStyle(lineWidth: 1, dash: [2, 3]))
                .foregroundStyle(readoutColor.opacity(0.6))
        }
        .chartXScale(domain: -0.42...(Double(module.points.count) - 0.58))
        .chartYScale(domain: bounds)
        .chartXAxis {
            AxisMarks(values: Array(module.points.indices)) { tick in
                if let i = tick.as(Int.self), module.points.indices.contains(i) {
                    let raw = module.points[i].label
                    let title = module.points[i].source == nil ? raw : String(FinanceFormat.dotDate(raw).dropFirst(2).prefix(5))
                    AxisValueLabel(centered: false) {
                        Text(title)
                            .font(DesignTokens.Typography.microNumeric)
                            .foregroundStyle(i == index ? readoutColor : Palette.textSecondary)
                    }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .trailing, values: .automatic(desiredCount: 3)) { tick in
                AxisGridLine().foregroundStyle(Palette.hairline)
                if let n = tick.as(Double.self) {
                    AxisValueLabel { Text(format(n)).font(DesignTokens.Typography.microNumeric) }
                }
            }
        }
        .chartXSelection(value: Binding(get: { picked }, set: { next in
            if let next, module.points.indices.contains(next) {
                if picked != next {
                    DesignTokens.selectionTick()
                }
                picked = next
            }
        }))
        .frame(height: 142)
    }
}
