import Charts
import SwiftUI

// MARK: - 密度预设与通用样式工具

struct CapitalFlowDensity {
    let blockSpacing: CGFloat
    let cardPadding: CGFloat
    let innerSpacing: CGFloat
    let chartHeight: CGFloat
    let isCompact: Bool

    init(preset: CapitalFlowStylePreset) {
        switch preset {
        case .institutionalMinimal:
            self.blockSpacing = 20
            self.cardPadding = 16
            self.innerSpacing = 12
            self.chartHeight = 196
            self.isCompact = false
        case .macroDeskDense:
            self.blockSpacing = 12
            self.cardPadding = 12
            self.innerSpacing = 8
            self.chartHeight = 164
            self.isCompact = true
        case .executiveBrief:
            self.blockSpacing = 18
            self.cardPadding = 16
            self.innerSpacing = 12
            self.chartHeight = 184
            self.isCompact = false
        }
    }
}

enum CapitalFlowPalette {
    static func color(for token: String) -> Color {
        switch token {
        case "primary": DesignTokens.Colors.techBlue
        case "secondary": DesignTokens.Colors.chart2
        case "up": DesignTokens.Colors.financialUp
        case "loss": DesignTokens.Colors.financialDown
        case "muted": StatementChartColors.biz0
        case "amber": DesignTokens.Colors.financialShift
        case "violet": StatementChartColors.biz3
        default: DesignTokens.Colors.chart1
        }
    }

    static func regimeColor(_ status: CapitalFlowRegimeStatus) -> Color {
        switch status {
        case .riskOnEasing: DesignTokens.Colors.financialUp
        case .neutralMixed: DesignTokens.Colors.techCyan
        case .tighteningFragile: DesignTokens.Colors.financialShift
        case .deleveragingStress: DesignTokens.Colors.financialDown
        case .unavailable: DesignTokens.Colors.textSecondary
        }
    }

    static func regimeIcon(_ status: CapitalFlowRegimeStatus) -> String {
        switch status {
        case .riskOnEasing: "arrow.up.right.circle.fill"
        case .neutralMixed: "circle.lefthalf.filled"
        case .tighteningFragile: "exclamationmark.triangle.fill"
        case .deleveragingStress: "arrow.down.right.circle.fill"
        case .unavailable: "waveform.path.ecg"
        }
    }

    static func deltaColor(_ value: Double?) -> Color {
        guard let value else { return DesignTokens.Colors.textTertiary }
        if value > 0 { return DesignTokens.Colors.financialUp }
        if value < 0 { return DesignTokens.Colors.financialDown }
        return DesignTokens.Colors.textSecondary
    }

    static func signedNumber(_ value: Double?, unit: String = "") -> String {
        guard let value, value.isFinite else { return "—" }
        let sign = value > 0 ? "+" : (value < 0 ? "−" : "")
        let absVal = abs(value)
        let formatted: String
        if absVal >= 1000 {
            formatted = String(format: "%.0f", absVal)
        } else if absVal >= 100 {
            formatted = String(format: "%.1f", absVal)
        } else {
            formatted = String(format: "%.2f", absVal)
        }
        let suffix = unit.isEmpty ? "" : (unit == "%" || unit == "bps" ? unit : " \(unit)")
        return "\(sign)\(formatted)\(suffix)"
    }

    static func lagLabel(_ lagDays: Int) -> String {
        lagDays <= 0 ? "实时/日频" : "滞后 \(lagDays) 天"
    }

    private static let isoDayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yyyy-MM-dd"
        return f
    }()

    private static let shortMonthDayFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "MM.dd"
        return f
    }()

    private static let yearMonthFormatter: DateFormatter = {
        let f = DateFormatter()
        f.calendar = Calendar(identifier: .gregorian)
        f.locale = Locale(identifier: "en_US_POSIX")
        f.timeZone = TimeZone(secondsFromGMT: 0)
        f.dateFormat = "yy.MM"
        return f
    }()

    static func parseDate(_ raw: String) -> Date? {
        let prefix10 = String(raw.prefix(10))
        if let d = isoDayFormatter.date(from: prefix10) {
            return d
        }
        let iso = ISO8601DateFormatter()
        return iso.date(from: raw)
    }

    static func formatAxisDate(_ date: Date, spanDays: Double) -> String {
        if spanDays > 365 {
            return yearMonthFormatter.string(from: date)
        }
        return shortMonthDayFormatter.string(from: date)
    }
}

struct FlowSeriesDrilldownRequest: Identifiable, Hashable {
    let seriesId: String
    let range: CapitalFlowSeriesRange
    var id: String { "\(seriesId):\(range.rawValue)" }
}

// MARK: - 卡片外框与口径脚注

private struct FlowCardContainer<Content: View>: View {
    let density: CapitalFlowDensity
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: density.innerSpacing) {
            content
        }
        .padding(density.cardPadding)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .fill(DesignTokens.Colors.card)
        )
        .overlay(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }
}

struct FlowBasisBadge: View {
    let basis: FlowBasis

    var body: some View {
        Text(basis.labelZh)
            .font(.caption2.weight(.medium))
            .foregroundStyle(DesignTokens.Colors.textSecondary)
            .padding(.horizontal, 7)
            .padding(.vertical, 2.5)
            .background(DesignTokens.Colors.elevated, in: Capsule())
    }
}

struct FlowMetadataFooter: View {
    let basis: FlowBasis
    let obsDate: String?
    let lagDays: Int
    let sourceUrl: String?
    var drilldownHint: String? = nil

    var body: some View {
        HStack(spacing: 6) {
            FlowBasisBadge(basis: basis)

            if let obsDate, !obsDate.isEmpty {
                Text("截至 \(FinanceFormat.dotDate(obsDate))")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }

            Text("· \(CapitalFlowPalette.lagLabel(lagDays))")
                .font(.caption2.monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textTertiary)

            Spacer(minLength: 4)

            if let drilldownHint {
                HStack(spacing: 2) {
                    Text(drilldownHint)
                    Image(systemName: "chevron.right")
                }
                .font(.caption2.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.techCyan)
            } else if let sourceUrl, let url = URL(string: sourceUrl) {
                Link(destination: url) {
                    HStack(spacing: 2) {
                        Text("源数据")
                        Image(systemName: "arrow.up.right")
                    }
                    .font(.caption2.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.techCyan)
                }
            }
        }
    }
}

// MARK: - 1. 标准化图表卡片 (FlowStandardChartCard)

struct FlowStandardChartCard: View {
    let block: CapitalFlowChartBlockDTO
    let density: CapitalFlowDensity
    let onSelectSeries: (String, CapitalFlowSeriesRange) -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    private var primarySeriesId: String? {
        block.series.first?.seriesId
    }

    var body: some View {
        FlowCardContainer(density: density) {
            headerSection

            if block.chartType == .percentileGauge {
                percentileGaugeBody
            } else if block.dates.isEmpty || block.series.isEmpty {
                emptyChartPlaceholder
            } else {
                chartBody
                    .frame(height: density.chartHeight)
                    .contentShape(Rectangle())
                    .onTapGesture {
                        if let sid = primarySeriesId {
                            DesignTokens.selectionTick()
                            onSelectSeries(sid, block.range)
                        }
                    }
            }

            if !block.annotations.isEmpty {
                annotationsStrip
            }

            if let footerNote = block.footerNote, !footerNote.isEmpty {
                Text(footerNote)
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Divider().overlay(DesignTokens.Colors.hairline)

            FlowMetadataFooter(
                basis: block.basis,
                obsDate: block.obsDate,
                lagDays: block.lagDays,
                sourceUrl: block.sourceUrl,
                drilldownHint: primarySeriesId != nil ? "序列下钻" : nil
            )
            .contentShape(Rectangle())
            .onTapGesture {
                if let sid = primarySeriesId {
                    DesignTokens.selectionTick()
                    onSelectSeries(sid, block.range)
                }
            }
        }
    }

    private var headerSection: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .top, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(block.title)
                        .font(density.isCompact ? .subheadline.weight(.semibold) : .headline)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .fixedSize(horizontal: false, vertical: true)

                    if let subtitle = block.subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }

                Spacer(minLength: 8)

                Text(block.range.label)
                    .font(.caption2.weight(.semibold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .padding(.horizontal, 7)
                    .padding(.vertical, 3)
                    .background(DesignTokens.Colors.elevated, in: Capsule())
            }

            if !block.series.isEmpty {
                legendStrip
            }
        }
    }

    private var legendStrip: some View {
        ScrollView(.horizontal, showsIndicators: false) {
            HStack(spacing: 8) {
                ForEach(block.series) { s in
                    Button {
                        DesignTokens.selectionTick()
                        onSelectSeries(s.seriesId, block.range)
                    } label: {
                        HStack(spacing: 5) {
                            Circle()
                                .fill(CapitalFlowPalette.color(for: s.colorToken))
                                .frame(width: 7, height: 7)

                            Text(s.label)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(DesignTokens.Colors.textSecondary)

                            if block.chartType == .dualAxis {
                                Text(s.axis == "right" ? "(右)" : "(左)")
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }

                            if let latest = s.formattedLatest, !latest.isEmpty {
                                Text(latest)
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                            }
                        }
                        .padding(.horizontal, 8)
                        .padding(.vertical, 4)
                        .background(DesignTokens.Colors.elevated.opacity(0.75), in: Capsule())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("轻点查看 \(s.label) 完整序列下钻")
                }
            }
        }
    }

    // MARK: - Chart Rendering

    private struct ChartDatum: Identifiable {
        let id: String
        let index: Int
        let date: Date
        let seriesLabel: String
        let color: Color
        let value: Double
    }

    private struct WaterfallDatum: Identifiable {
        let id: Int
        let date: Date
        let start: Double
        let end: Double
        let delta: Double
    }

    private struct SpreadBandDatum: Identifiable {
        let id: Int
        let date: Date
        let minVal: Double
        let maxVal: Double
    }

    @ViewBuilder
    private var chartBody: some View {
        let parsedDates: [Date] = block.dates.enumerated().map { idx, raw in
            CapitalFlowPalette.parseDate(raw) ?? Date(timeIntervalSince1970: Double(idx) * 86_400)
        }
        let spanDays = max(1, ((parsedDates.last?.timeIntervalSince1970 ?? 0) - (parsedDates.first?.timeIntervalSince1970 ?? 0)) / 86_400)
        let isDual = block.chartType == .dualAxis
        let seriesData: [ChartDatum] = block.series.flatMap { s -> [ChartDatum] in
            let color = CapitalFlowPalette.color(for: s.colorToken)
            let sourceValues = isDual ? s.normalizedValues : s.values
            return parsedDates.enumerated().compactMap { idx, date in
                guard idx < sourceValues.count, let val = sourceValues[idx], val.isFinite else { return nil }
                return ChartDatum(
                    id: "\(s.id)-\(idx)",
                    index: idx,
                    date: date,
                    seriesLabel: s.label,
                    color: color,
                    value: val
                )
            }
        }

        if block.chartType == .dualAxis {
            dualAxisChart(dates: parsedDates, spanDays: spanDays, data: seriesData)
        } else {
            standardChart(dates: parsedDates, spanDays: spanDays, data: seriesData)
        }
    }

    private func standardChart(dates: [Date], spanDays: Double, data: [ChartDatum]) -> some View {
        let waterfallRows = buildWaterfallRows(dates: dates)
        let spreadBands = buildSpreadBandRows(dates: dates)
        let seriesDomain = block.series.map(\.label)
        let seriesRange = block.series.map { CapitalFlowPalette.color(for: $0.colorToken) }
        let includesZero = block.chartType == .bar || block.chartType == .stackedArea

        return Chart {
            chartBandsContent(dates: dates)
            chartMarksContent(data: data, waterfallRows: waterfallRows, spreadBands: spreadBands)
            chartAnnotationsContent(data: data)
        }
        .chartForegroundStyleScale(domain: seriesDomain, range: seriesRange)
        .chartLegend(.hidden)
        .chartYScale(domain: .automatic(includesZero: includesZero))
        .chartXAxis {
            AxisMarks(values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                    .foregroundStyle(DesignTokens.Colors.chartGrid)
                AxisValueLabel {
                    if let dt = value.as(Date.self) {
                        Text(CapitalFlowPalette.formatAxisDate(dt, spanDays: spanDays))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
            }
        }
        .chartYAxis {
            AxisMarks(position: .leading, values: .automatic(desiredCount: 4)) { value in
                AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 3]))
                    .foregroundStyle(DesignTokens.Colors.chartGrid)
                AxisValueLabel {
                    if let num = value.as(Double.self) {
                        Text(formatAxisTick(num, unit: block.axes.left?.unit))
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }
            }
        }
    }

    @ChartContentBuilder
    private func chartBandsContent(dates: [Date]) -> some ChartContent {
        ForEach(block.bands) { band in
            if let startDate = safeDate(at: band.fromIndex, in: dates),
               let endDate = safeDate(at: band.toIndex, in: dates) {
                RectangleMark(
                    xStart: .value("区间起", startDate),
                    xEnd: .value("区间止", endDate)
                )
                .foregroundStyle(DesignTokens.Colors.bandFill)
                .annotation(position: .topLeading) {
                    Text(band.label)
                        .font(.system(size: 9, weight: .medium))
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .padding(.horizontal, 4)
                }
            }
        }
    }

    @ChartContentBuilder
    private func chartMarksContent(
        data: [ChartDatum],
        waterfallRows: [WaterfallDatum],
        spreadBands: [SpreadBandDatum]
    ) -> some ChartContent {
        if block.chartType == .line {
            lineMarks(data: data, width: 2)
        } else if block.chartType == .area {
            areaMarks(data: data, opacity: 0.16, stacked: false, lineWidth: 2)
        } else if block.chartType == .stackedArea {
            areaMarks(data: data, opacity: 0.32, stacked: true, lineWidth: 1.5)
        } else if block.chartType == .bar {
            barMarks(data: data)
        } else if block.chartType == .waterfall {
            waterfallMarks(rows: waterfallRows)
        } else if block.chartType == .spreadBand {
            spreadBandMarks(bands: spreadBands, data: data)
        }
    }

    @ChartContentBuilder
    private func lineMarks(data: [ChartDatum], width: CGFloat) -> some ChartContent {
        ForEach(data) { pt in
            LineMark(
                x: .value("日期", pt.date),
                y: .value("数值", pt.value)
            )
            .foregroundStyle(by: .value("序列", pt.seriesLabel))
            .interpolationMethod(.monotone)
            .lineStyle(StrokeStyle(lineWidth: width))
        }
    }

    @ChartContentBuilder
    private func areaMarks(data: [ChartDatum], opacity: Double, stacked: Bool, lineWidth: CGFloat) -> some ChartContent {
        ForEach(data) { pt in
            AreaMark(
                x: .value("日期", pt.date),
                y: .value("数值", pt.value),
                stacking: stacked ? .standard : .unstacked
            )
            .foregroundStyle(by: .value("序列", pt.seriesLabel))
            .opacity(opacity)
            .interpolationMethod(.monotone)

            LineMark(
                x: .value("日期", pt.date),
                y: .value("数值", pt.value)
            )
            .foregroundStyle(by: .value("序列", pt.seriesLabel))
            .interpolationMethod(.monotone)
            .lineStyle(StrokeStyle(lineWidth: lineWidth))
        }
    }

    @ChartContentBuilder
    private func barMarks(data: [ChartDatum]) -> some ChartContent {
        if block.series.count <= 1 {
            ForEach(data) { pt in
                BarMark(
                    x: .value("日期", pt.date),
                    y: .value("数值", pt.value)
                )
                .foregroundStyle(pt.value >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                .cornerRadius(2)
            }
        } else {
            ForEach(data) { pt in
                BarMark(
                    x: .value("日期", pt.date),
                    y: .value("数值", pt.value)
                )
                .position(by: .value("序列", pt.seriesLabel))
                .foregroundStyle(by: .value("序列", pt.seriesLabel))
                .cornerRadius(2)
            }
        }
    }

    @ChartContentBuilder
    private func waterfallMarks(rows: [WaterfallDatum]) -> some ChartContent {
        ForEach(rows) { row in
            BarMark(
                x: .value("日期", row.date),
                yStart: .value("起点", row.start),
                yEnd: .value("终点", row.end)
            )
            .foregroundStyle(row.delta >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
            .cornerRadius(2)
        }
    }

    @ChartContentBuilder
    private func spreadBandMarks(bands: [SpreadBandDatum], data: [ChartDatum]) -> some ChartContent {
        ForEach(bands) { band in
            AreaMark(
                x: .value("日期", band.date),
                yStart: .value("下界", band.minVal),
                yEnd: .value("上界", band.maxVal)
            )
            .foregroundStyle(DesignTokens.Colors.bandFill)
            .interpolationMethod(.monotone)
        }
        lineMarks(data: data, width: 2)
    }

    @ChartContentBuilder
    private func chartAnnotationsContent(data: [ChartDatum]) -> some ChartContent {
        ForEach(block.annotations) { ann in
            if let pt = data.first(where: { $0.index == ann.pointIndex }) {
                PointMark(
                    x: .value("日期", pt.date),
                    y: .value("数值", pt.value)
                )
                .symbolSize(36)
                .foregroundStyle(pt.color)
                .annotation(position: .top, alignment: .center) {
                    Text(ann.text)
                        .font(.system(size: 10, weight: .semibold).monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .padding(.horizontal, 5)
                        .padding(.vertical, 2)
                        .background(DesignTokens.Colors.surfaceRaised, in: RoundedRectangle(cornerRadius: 4))
                        .overlay(
                            RoundedRectangle(cornerRadius: 4)
                                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.5)
                        )
                }
            }
        }
    }

    private func dualAxisChart(dates: [Date], spanDays: Double, data: [ChartDatum]) -> some View {
        let leftAxis = block.axes.left
        let rightAxis = block.axes.right

        return HStack(spacing: 6) {
            if let leftAxis {
                axisLabelsColumn(axis: leftAxis, alignment: .trailing)
            }

            Chart {
                ForEach(block.bands) { band in
                    if let startDate = safeDate(at: band.fromIndex, in: dates),
                       let endDate = safeDate(at: band.toIndex, in: dates) {
                        RectangleMark(
                            xStart: .value("区间起", startDate),
                            xEnd: .value("区间止", endDate)
                        )
                        .foregroundStyle(DesignTokens.Colors.bandFill)
                    }
                }

                ForEach(data) { pt in
                    LineMark(
                        x: .value("日期", pt.date),
                        y: .value("归一化", pt.value)
                    )
                    .foregroundStyle(by: .value("序列", pt.seriesLabel))
                    .interpolationMethod(.monotone)
                    .lineStyle(StrokeStyle(lineWidth: 2))
                }
            }
            .chartForegroundStyleScale(
                domain: block.series.map(\.label),
                range: block.series.map { CapitalFlowPalette.color(for: $0.colorToken) }
            )
            .chartLegend(.hidden)
            .chartYScale(domain: 0...1)
            .chartYAxis {
                AxisMarks(values: [0.0, 0.33, 0.66, 1.0]) { _ in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 3]))
                        .foregroundStyle(DesignTokens.Colors.chartGrid)
                }
            }
            .chartXAxis {
                AxisMarks(values: .automatic(desiredCount: 4)) { value in
                    AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5))
                        .foregroundStyle(DesignTokens.Colors.chartGrid)
                    AxisValueLabel {
                        if let dt = value.as(Date.self) {
                            Text(CapitalFlowPalette.formatAxisDate(dt, spanDays: spanDays))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                    }
                }
            }

            if let rightAxis {
                axisLabelsColumn(axis: rightAxis, alignment: .leading)
            }
        }
    }

    private func axisLabelsColumn(axis: CapitalFlowAxisDTO, alignment: HorizontalAlignment) -> some View {
        let ticks = axis.ticks.reversed()
        return VStack(alignment: alignment, spacing: 0) {
            if !axis.unit.isEmpty {
                Text(axis.unit)
                    .font(.system(size: 9, weight: .medium))
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .padding(.bottom, 2)
            }
            ForEach(Array(ticks.enumerated()), id: \.offset) { idx, tick in
                Text(tick.label)
                    .font(.system(size: 10).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                    .lineLimit(1)
                if idx < ticks.count - 1 {
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.bottom, 20)
        .frame(minWidth: 34)
    }

    private var percentileGaugeBody: some View {
        VStack(alignment: .leading, spacing: 10) {
            ForEach(block.series) { s in
                let rawPct = s.latestValue ?? s.normalizedValues.compactMap { $0 }.last
                let pct = rawPct.map { $0 <= 1.0 ? $0 * 100.0 : $0 } ?? 50.0
                let clamped = min(max(pct, 0), 100)
                let color = CapitalFlowPalette.color(for: s.colorToken)

                Button {
                    DesignTokens.selectionTick()
                    onSelectSeries(s.seriesId, block.range)
                } label: {
                    VStack(alignment: .leading, spacing: 5) {
                        HStack {
                            Text(s.label)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Spacer()
                            Text(s.formattedLatest ?? String(format: "%.0f%%", clamped))
                                .font(.footnote.weight(.semibold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                        }
                        GeometryReader { geo in
                            ZStack(alignment: .leading) {
                                Capsule()
                                    .fill(DesignTokens.Colors.fill)
                                    .frame(height: 6)
                                Capsule()
                                    .fill(color)
                                    .frame(width: max(6, geo.size.width * CGFloat(clamped / 100.0)), height: 6)
                            }
                        }
                        .frame(height: 6)
                    }
                    .padding(.vertical, 2)
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    private var emptyChartPlaceholder: some View {
        HStack(spacing: 8) {
            Image(systemName: "chart.xyaxis.line")
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text("暂无可绘制的观测序列")
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .frame(maxWidth: .infinity, minHeight: 84)
        .background(DesignTokens.Colors.elevated.opacity(0.45), in: RoundedRectangle(cornerRadius: 10))
    }

    private var annotationsStrip: some View {
        VStack(alignment: .leading, spacing: 4) {
            ForEach(block.annotations) { ann in
                HStack(spacing: 6) {
                    Circle()
                        .fill(DesignTokens.Colors.techCyan)
                        .frame(width: 5, height: 5)
                    Text("\(FinanceFormat.dotDate(ann.obsDate)) · \(ann.text)")
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
        }
    }

    private func buildWaterfallRows(dates: [Date]) -> [WaterfallDatum] {
        guard block.chartType == .waterfall, let first = block.series.first else { return [] }
        var running = 0.0
        var rows: [WaterfallDatum] = []
        for (idx, date) in dates.enumerated() {
            guard idx < first.values.count, let delta = first.values[idx], delta.isFinite else { continue }
            let start = running
            let end = running + delta
            running = end
            rows.append(WaterfallDatum(id: idx, date: date, start: start, end: end, delta: delta))
        }
        return rows
    }

    private func buildSpreadBandRows(dates: [Date]) -> [SpreadBandDatum] {
        guard block.chartType == .spreadBand, block.series.count >= 2 else { return [] }
        return dates.enumerated().compactMap { idx, date in
            let vals = block.series.compactMap { s -> Double? in
                guard idx < s.values.count, let v = s.values[idx], v.isFinite else { return nil }
                return v
            }
            guard let minV = vals.min(), let maxV = vals.max() else { return nil }
            return SpreadBandDatum(id: idx, date: date, minVal: minV, maxVal: maxV)
        }
    }

    private func safeDate(at index: Int, in dates: [Date]) -> Date? {
        guard !dates.isEmpty else { return nil }
        let clamped = min(max(index, 0), dates.count - 1)
        return dates[clamped]
    }

    private func formatAxisTick(_ num: Double, unit: String?) -> String {
        let absNum = abs(num)
        let prefix = num < 0 ? "−" : ""
        if absNum >= 1_000_000 {
            return String(format: "%@%.1fM", prefix, absNum / 1_000_000)
        } else if absNum >= 10_000 {
            return String(format: "%@%.0fK", prefix, absNum / 1_000)
        } else if absNum >= 100 {
            return String(format: "%@%.0f", prefix, absNum)
        } else if absNum >= 10 {
            return String(format: "%@%.1f", prefix, absNum)
        }
        let s = String(format: "%@%.2f", prefix, absNum)
        if unit == "%" { return "\(s)%" }
        return s
    }
}

// MARK: - 2. 对冲基金与系统性杠杆计分卡 (LeverageScorecardCard)

struct LeverageScorecardCard: View {
    let block: CapitalFlowLeverageScorecardBlockDTO
    let density: CapitalFlowDensity
    let onSelectSeries: (String, CapitalFlowSeriesRange) -> Void

    @Environment(\.dynamicTypeSize) private var typeSize

    var body: some View {
        FlowCardContainer(density: density) {
            VStack(alignment: .leading, spacing: 2) {
                Text(block.title)
                    .font(density.isCompact ? .subheadline.weight(.semibold) : .headline)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                if let subtitle = block.subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }

            VStack(spacing: 0) {
                ForEach(Array(block.items.enumerated()), id: \.element.id) { index, item in
                    if index > 0 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                    rowView(item)
                }
            }
        }
    }

    @ViewBuilder
    private func rowView(_ item: CapitalFlowLeverageScorecardBlockDTO.Item) -> some View {
        let content = VStack(alignment: .leading, spacing: 6) {
            let headerLayout = typeSize.isAccessibilitySize
                ? AnyLayout(VStackLayout(alignment: .leading, spacing: 4))
                : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: 8))

            headerLayout {
                HStack(spacing: 6) {
                    Text(item.label)
                        .font(.subheadline.weight(.semibold))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .multilineTextAlignment(.leading)

                    statusBadge(item.status)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                VStack(alignment: typeSize.isAccessibilitySize ? .leading : .trailing, spacing: 2) {
                    Text(item.formattedValue)
                        .font(.subheadline.weight(.bold).monospacedDigit())
                        .foregroundStyle(item.status == "missing" ? DesignTokens.Colors.textTertiary : DesignTokens.Colors.textPrimary)

                    if let deltaText = item.deltaText, !deltaText.isEmpty {
                        Text(deltaText)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                }
            }

            if !item.note.isEmpty {
                Text(item.note)
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(2.5)
                    .fixedSize(horizontal: false, vertical: true)
                    .multilineTextAlignment(.leading)
            }

            HStack(spacing: 6) {
                FlowBasisBadge(basis: item.basis)
                if let obsDate = item.obsDate, !obsDate.isEmpty {
                    Text(FinanceFormat.dotDate(obsDate))
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
                if let pct = item.pctRank3y {
                    Text(String(format: "· 3Y %.0f%% 分位", pct))
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                }
                Spacer()
                if item.seriesId != nil {
                    Image(systemName: "chevron.right")
                        .font(.caption2.weight(.bold))
                        .foregroundStyle(DesignTokens.Colors.techCyan)
                } else if let rawUrl = item.sourceUrl, let url = URL(string: rawUrl) {
                    Link(destination: url) {
                        Image(systemName: "arrow.up.right")
                            .font(.caption2.weight(.bold))
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                    }
                }
            }
        }
        .padding(.vertical, density.isCompact ? 9 : 11)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())

        if let seriesId = item.seriesId {
            Button {
                DesignTokens.selectionTick()
                onSelectSeries(seriesId, .y1)
            } label: {
                content
            }
            .buttonStyle(.plain)
        } else {
            content
        }
    }

    private func statusBadge(_ status: String) -> some View {
        let (label, color): (String, Color) = switch status {
        case "elevated": ("偏高", DesignTokens.Colors.financialShift)
        case "normal": ("中性", DesignTokens.Colors.financialUp)
        case "compressed": ("压缩", DesignTokens.Colors.techCyan)
        default: ("缺失", DesignTokens.Colors.textTertiary)
        }
        return Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.14), in: Capsule())
    }
}

// MARK: - 3. 机构与卖方流向情报简报卡片 (WebIntelBriefCard)

struct WebIntelBriefCard: View {
    let block: CapitalFlowWebIntelBriefBlockDTO
    let density: CapitalFlowDensity

    var body: some View {
        FlowCardContainer(density: density) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(block.title)
                        .font(density.isCompact ? .subheadline.weight(.semibold) : .headline)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    if let subtitle = block.subtitle, !subtitle.isEmpty {
                        Text(subtitle)
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                }
                Spacer()
                FlowBasisBadge(basis: .webIntel)
            }

            VStack(spacing: 10) {
                ForEach(block.cards) { card in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Text(card.institution)
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.techCyan)
                            Text("· \(card.topic)")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineLimit(1)
                            Spacer()
                            Text(FinanceFormat.dotDate(card.publishedAt))
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }

                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(card.metricLabel)
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                            Spacer(minLength: 4)
                            Text(card.metricValueText)
                                .font(.subheadline.weight(.bold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                        }

                        Text(card.takeaway)
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)

                        if let url = URL(string: card.sourceUrl) {
                            Link(destination: url) {
                                HStack(spacing: 4) {
                                    Text(card.sourceTitle.isEmpty ? "查看原文出处" : card.sourceTitle)
                                        .lineLimit(1)
                                    Image(systemName: "arrow.up.right")
                                }
                                .font(.caption2.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.techCyan)
                            }
                        }
                    }
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.elevated.opacity(0.55), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
        }
    }
}

// MARK: - 4. 板块与资产资金轮动矩阵 (FlowRotationMatrixCard)

struct FlowRotationMatrixCard: View {
    let block: CapitalFlowMatrixBlockDTO
    let density: CapitalFlowDensity
    let onSelectSeries: (String, CapitalFlowSeriesRange) -> Void

    var body: some View {
        FlowCardContainer(density: density) {
            VStack(alignment: .leading, spacing: 2) {
                Text(block.title)
                    .font(density.isCompact ? .subheadline.weight(.semibold) : .headline)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                if let subtitle = block.subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }

            // Column headers
            HStack(spacing: 6) {
                Text("标的 / 序列")
                    .frame(maxWidth: .infinity, alignment: .leading)
                Text("最新")
                    .frame(width: 68, alignment: .trailing)
                Text("1W")
                    .frame(width: 56, alignment: .trailing)
                Text("4W")
                    .frame(width: 56, alignment: .trailing)
                Text("3Y%")
                    .frame(width: 40, alignment: .trailing)
            }
            .font(.caption2.weight(.medium))
            .foregroundStyle(DesignTokens.Colors.textTertiary)
            .padding(.top, 2)

            VStack(spacing: 0) {
                ForEach(Array(block.rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                    Button {
                        DesignTokens.selectionTick()
                        onSelectSeries(row.seriesId, .m3)
                    } label: {
                        HStack(spacing: 6) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text(row.label)
                                    .font(.footnote.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .lineLimit(1)
                                HStack(spacing: 4) {
                                    if let group = row.group, !group.isEmpty {
                                        Text(group)
                                            .font(.caption2)
                                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    }
                                    Text(row.basis.labelZh)
                                        .font(.caption2)
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                }
                            }
                            .frame(maxWidth: .infinity, alignment: .leading)

                            Text(row.formattedValue)
                                .font(.caption.weight(.semibold).monospacedDigit())
                                .foregroundStyle(row.status == "missing" ? DesignTokens.Colors.textTertiary : DesignTokens.Colors.textPrimary)
                                .frame(width: 68, alignment: .trailing)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)

                            Text(CapitalFlowPalette.signedNumber(row.delta1w))
                                .font(.caption2.weight(.medium).monospacedDigit())
                                .foregroundStyle(CapitalFlowPalette.deltaColor(row.delta1w))
                                .frame(width: 56, alignment: .trailing)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)

                            Text(CapitalFlowPalette.signedNumber(row.delta4w))
                                .font(.caption2.weight(.medium).monospacedDigit())
                                .foregroundStyle(CapitalFlowPalette.deltaColor(row.delta4w))
                                .frame(width: 56, alignment: .trailing)
                                .lineLimit(1)
                                .minimumScaleFactor(0.8)

                            Text(row.pctRank3y.map { String(format: "%.0f%%", $0) } ?? "—")
                                .font(.caption2.monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .frame(width: 40, alignment: .trailing)
                        }
                        .padding(.vertical, density.isCompact ? 8 : 10)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityHint("轻点查看 \(row.label) 序列明细")
                }
            }
        }
    }
}

// MARK: - 5. 仓位拥挤度分位仪表 (FlowPositioningGaugeCard)

struct FlowPositioningGaugeCard: View {
    let block: CapitalFlowPositioningGaugeBlockDTO
    let density: CapitalFlowDensity
    let onSelectSeries: (String, CapitalFlowSeriesRange) -> Void

    var body: some View {
        FlowCardContainer(density: density) {
            VStack(alignment: .leading, spacing: 2) {
                Text(block.title)
                    .font(density.isCompact ? .subheadline.weight(.semibold) : .headline)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                if let subtitle = block.subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }

            VStack(spacing: 12) {
                ForEach(block.items) { item in
                    let pct = min(max(item.pctRank3y ?? 50, 0), 100)
                    let gaugeColor: Color = if pct >= 80 {
                        DesignTokens.Colors.financialShift
                    } else if pct <= 20 {
                        DesignTokens.Colors.financialDown
                    } else {
                        DesignTokens.Colors.chart2
                    }

                    Button {
                        DesignTokens.selectionTick()
                        onSelectSeries(item.seriesId, .y3)
                    } label: {
                        VStack(alignment: .leading, spacing: 5) {
                            HStack(alignment: .firstTextBaseline) {
                                Text(item.label)
                                    .font(.subheadline.weight(.medium))
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                Spacer()
                                Text(item.formattedValue)
                                    .font(.subheadline.weight(.bold).monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                            }

                            GeometryReader { geo in
                                let width = geo.size.width
                                ZStack(alignment: .leading) {
                                    Capsule()
                                        .fill(DesignTokens.Colors.fill)
                                        .frame(height: 7)
                                    Capsule()
                                        .fill(gaugeColor)
                                        .frame(width: max(6, width * CGFloat(pct / 100.0)), height: 7)
                                }
                            }
                            .frame(height: 7)

                            HStack {
                                Text(item.extremeLowLabel ?? "低分位")
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                Spacer()
                                Text(item.pctRank3y.map { String(format: "3Y 分位 %.0f%%", $0) } ?? "分位待观测")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(gaugeColor)
                                if let z = item.zscore1y {
                                    Text(String(format: "· Z %+.2f", z))
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                }
                                Spacer()
                                Text(item.extremeHighLabel ?? "拥挤")
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                        .padding(.vertical, 3)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }
}

// MARK: - 6. 企业资本流与内部人脉搏 (FlowCorporateTapeCard)

struct FlowCorporateTapeCard: View {
    let block: CapitalFlowCorporateTapeBlockDTO
    let density: CapitalFlowDensity
    let onSelectTicker: (String) -> Void

    var body: some View {
        FlowCardContainer(density: density) {
            VStack(alignment: .leading, spacing: 2) {
                Text(block.title)
                    .font(density.isCompact ? .subheadline.weight(.semibold) : .headline)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                if let subtitle = block.subtitle, !subtitle.isEmpty {
                    Text(subtitle)
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }

            VStack(spacing: 0) {
                ForEach(Array(block.items.enumerated()), id: \.element.id) { index, item in
                    if index > 0 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                    Button {
                        DesignTokens.selectionTick()
                        onSelectTicker(item.ticker)
                    } label: {
                        HStack(alignment: .top, spacing: 10) {
                            CompanyLogoView(ticker: item.ticker, size: 28, cornerRadius: 7)

                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(item.ticker)
                                        .font(.subheadline.weight(.bold).monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    if let name = item.companyName, !name.isEmpty {
                                        Text(name)
                                            .font(.caption)
                                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                                            .lineLimit(1)
                                    }
                                    eventKindBadge(item.eventKind)
                                    Spacer()
                                    Text(FinanceFormat.dotDate(item.eventDate))
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                }

                                Text(item.headline)
                                    .font(.footnote)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .multilineTextAlignment(.leading)
                                    .fixedSize(horizontal: false, vertical: true)

                                HStack(spacing: 6) {
                                    Text(item.metricText)
                                        .font(.caption.weight(.semibold).monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.techCyan)
                                    Spacer()
                                    Text("进入公司研究")
                                        .font(.caption2.weight(.semibold))
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                    Image(systemName: "chevron.right")
                                        .font(.caption2.weight(.bold))
                                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                                }
                            }
                        }
                        .padding(.vertical, density.isCompact ? 9 : 11)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
        }
    }

    private func eventKindBadge(_ kind: String) -> some View {
        let (label, color): (String, Color) = switch kind {
        case "insider_buy": ("内部买入", DesignTokens.Colors.financialUp)
        case "insider_sell": ("内部减持", DesignTokens.Colors.financialDown)
        case "buyback": ("回购", DesignTokens.Colors.techCyan)
        case "offering": ("增发/融资", DesignTokens.Colors.financialShift)
        case "cross_border": ("跨境资本", DesignTokens.Colors.techBlue)
        default: (kind, DesignTokens.Colors.textSecondary)
        }
        return Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.14), in: Capsule())
    }
}

// MARK: - 7. 结构化论据简报卡 (FlowClaimBriefCard)

struct FlowClaimBriefCard: View {
    let block: CapitalFlowClaimBriefBlockDTO
    let density: CapitalFlowDensity

    var body: some View {
        FlowCardContainer(density: density) {
            Text(block.title)
                .font(density.isCompact ? .subheadline.weight(.semibold) : .headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            VStack(spacing: 12) {
                ForEach(block.claims) { claim in
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            claimKindBadge(claim.kind)
                            Text(claim.title)
                                .font(.subheadline.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .fixedSize(horizontal: false, vertical: true)
                        }

                        Text(claim.statement)
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(3)
                            .fixedSize(horizontal: false, vertical: true)

                        if !claim.impactChannels.isEmpty {
                            Text("传导路径：\(claim.impactChannels.joined(separator: " → "))")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }

                        if !claim.counterEvidence.isEmpty {
                            Text("反证条件：\(claim.counterEvidence.joined(separator: "；"))")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.financialShift)
                        }

                        if !claim.verification.isEmpty {
                            Text("验证指标：\(claim.verification)")
                                .font(.caption)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }

                        if !claim.sources.isEmpty {
                            ScrollView(.horizontal, showsIndicators: false) {
                                HStack(spacing: 8) {
                                    ForEach(claim.sources) { src in
                                        if let url = URL(string: src.uri) {
                                            Link(destination: url) {
                                                HStack(spacing: 3) {
                                                    Text(src.title.isEmpty ? src.locator : src.title)
                                                        .lineLimit(1)
                                                    Image(systemName: "arrow.up.right")
                                                }
                                                .font(.caption2.weight(.medium))
                                                .foregroundStyle(DesignTokens.Colors.techCyan)
                                                .padding(.horizontal, 7)
                                                .padding(.vertical, 3)
                                                .background(DesignTokens.Colors.elevated, in: Capsule())
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.elevated.opacity(0.5), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
        }
    }

    private func claimKindBadge(_ kind: String) -> some View {
        let (label, color): (String, Color) = switch kind {
        case "fact": ("事实", DesignTokens.Colors.financialUp)
        case "inference": ("推演", DesignTokens.Colors.techCyan)
        case "scenario": ("情景", DesignTokens.Colors.financialShift)
        default: (kind, DesignTokens.Colors.textSecondary)
        }
        return Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 6)
            .padding(.vertical, 2)
            .background(color.opacity(0.14), in: Capsule())
    }
}

// MARK: - 8. 情景触发监控卡片 (FlowScenarioWatchCard)

struct FlowScenarioWatchCard: View {
    let block: CapitalFlowScenarioWatchBlockDTO
    let density: CapitalFlowDensity
    let onSelectSeries: (String, CapitalFlowSeriesRange) -> Void

    var body: some View {
        FlowCardContainer(density: density) {
            Text(block.title)
                .font(density.isCompact ? .subheadline.weight(.semibold) : .headline)
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            VStack(spacing: 10) {
                ForEach(block.scenarios) { scenario in
                    let (label, color): (String, Color) = switch scenario.name {
                    case "upside": ("宽松上行", DesignTokens.Colors.financialUp)
                    case "downside": ("收缩风险", DesignTokens.Colors.financialDown)
                    default: ("基准路径", DesignTokens.Colors.techCyan)
                    }

                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 6) {
                            Text(label)
                                .font(.caption2.weight(.bold))
                                .foregroundStyle(color)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(color.opacity(0.14), in: Capsule())

                            if let prob = scenario.probabilityText, !prob.isEmpty {
                                Text(prob)
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }

                            Spacer()

                            if let current = scenario.currentReading, !current.isEmpty {
                                Text("当前 \(current)")
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }

                        Text("触发条件：\(scenario.triggerCondition)")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .fixedSize(horizontal: false, vertical: true)

                        Text(scenario.transmission)
                            .font(.caption)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineSpacing(2.5)
                            .fixedSize(horizontal: false, vertical: true)

                        HStack(spacing: 6) {
                            if !scenario.assetsAffected.isEmpty {
                                Text("映射：\(scenario.assetsAffected.joined(separator: " · "))")
                                    .font(.caption2)
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                                    .lineLimit(1)
                            }
                            Spacer()
                            if let triggerId = scenario.triggerSeriesId, !triggerId.isEmpty {
                                Button {
                                    DesignTokens.selectionTick()
                                    onSelectSeries(triggerId, .m3)
                                } label: {
                                    HStack(spacing: 3) {
                                        Text("监测序列")
                                        Image(systemName: "chevron.right")
                                    }
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.techCyan)
                                }
                                .buttonStyle(.plain)
                            }
                        }
                    }
                    .padding(11)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.elevated.opacity(0.5), in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                }
            }
        }
    }
}
