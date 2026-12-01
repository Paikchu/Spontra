import Charts
import SwiftUI

struct FlowSeriesDetailSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss

    let seriesId: String
    @State private var selectedRange: CapitalFlowSeriesRange
    @State private var hoveredDate: String?
    @State private var showComponents = true

    init(seriesId: String, initialRange: CapitalFlowSeriesRange = .m3) {
        self.seriesId = seriesId
        _selectedRange = State(initialValue: initialRange)
    }

    private var cacheKey: String {
        store.flowSeriesKey(seriesId: seriesId, range: selectedRange)
    }

    private var detail: CapitalFlowSeriesDetailResponse? {
        store.flowSeriesByKey[cacheKey]
    }

    private var isLoading: Bool {
        store.loadingFlowSeriesKeys.contains(cacheKey)
    }

    private var errorMessage: String? {
        store.flowSeriesErrors[cacheKey]
    }

    private var observedPoints: [CapitalFlowSeriesPointDTO] {
        (detail?.points ?? []).filter { $0.value != nil && $0.status == "observed" }
    }

    private var activePoint: CapitalFlowSeriesPointDTO? {
        if let hoveredDate, let match = observedPoints.first(where: { $0.obsDate == hoveredDate }) {
            return match
        }
        return observedPoints.last
    }

    private static let componentPalette: [Color] = [
        DesignTokens.Colors.chart2,
        DesignTokens.Colors.techBlue,
        DesignTokens.Colors.chart3,
        StatementChartColors.biz3,
        DesignTokens.Colors.financialUp
    ]

    var body: some View {
        NavigationStack {
            ScrollView(showsIndicators: false) {
                VStack(alignment: .leading, spacing: 18) {
                    rangePicker

                    if isLoading && detail == nil {
                        HStack(spacing: 10) {
                            ProgressView().tint(DesignTokens.Colors.techCyan)
                            Text("正在加载序列数据...")
                                .font(.footnote)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                        .frame(maxWidth: .infinity, minHeight: 180)
                    } else if let errorMessage, detail == nil {
                        ContentUnavailableView {
                            Label("序列加载失败", systemImage: "wifi.exclamationmark")
                        } description: {
                            Text(errorMessage)
                        } actions: {
                            Button("重试") {
                                Task {
                                    await store.loadCapitalFlowSeries(seriesId: seriesId, range: selectedRange, force: true)
                                }
                            }
                        }
                    } else if let detail {
                        headerSummary(detail)
                        mainSeriesChart(detail)

                        if !detail.components.isEmpty {
                            componentsSection(detail)
                        }

                        definitionSection(detail)
                    } else {
                        ContentUnavailableView("暂无序列数据", systemImage: "chart.xyaxis.line")
                    }
                }
                .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
            }
            .background(DesignTokens.Colors.canvas.ignoresSafeArea())
            .navigationTitle(detail?.series.labelZh ?? seriesId)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
            }
        }
        .task(id: cacheKey) {
            hoveredDate = nil
            await store.loadCapitalFlowSeries(seriesId: seriesId, range: selectedRange)
        }
    }

    private var rangePicker: some View {
        Picker("时间窗口", selection: $selectedRange) {
            ForEach(CapitalFlowSeriesRange.allCases) { range in
                Text(range.label).tag(range)
            }
        }
        .pickerStyle(.segmented)
        .onChange(of: selectedRange) { _, _ in
            DesignTokens.selectionTick()
            hoveredDate = nil
        }
    }

    private func headerSummary(_ detail: CapitalFlowSeriesDetailResponse) -> some View {
        let point = activePoint
        let displayVal: String = {
            if let v = point?.value {
                return formatSeriesValue(v, unit: detail.series.unit)
            }
            return detail.latest.formattedValue ?? "—"
        }()

        return VStack(alignment: .leading, spacing: 10) {
            HStack(alignment: .firstTextBaseline) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(detail.series.labelZh)
                        .font(.headline)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text(detail.series.labelEn)
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                Spacer()
                FlowBasisBadge(basis: detail.series.basis)
            }

            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Text(displayVal)
                    .font(.title2.bold().monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                if let date = point?.obsDate ?? detail.latest.obsDate {
                    Text(hoveredDate == nil ? "最新 \(FinanceFormat.dotDate(date))" : FinanceFormat.dotDate(date))
                        .font(.caption.monospacedDigit())
                        .foregroundStyle(hoveredDate == nil ? DesignTokens.Colors.textTertiary : DesignTokens.Colors.techCyan)
                }

                Spacer()

                if isLoading {
                    ProgressView().controlSize(.mini)
                }
            }

            HStack(spacing: 12) {
                metricChip(title: "1W", value: CapitalFlowPalette.signedNumber(point?.delta1w ?? detail.latest.delta1w), color: CapitalFlowPalette.deltaColor(point?.delta1w ?? detail.latest.delta1w))
                metricChip(title: "4W", value: CapitalFlowPalette.signedNumber(point?.delta4w ?? detail.latest.delta4w), color: CapitalFlowPalette.deltaColor(point?.delta4w ?? detail.latest.delta4w))
                metricChip(title: "13W", value: CapitalFlowPalette.signedNumber(point?.delta13w ?? detail.latest.delta13w), color: CapitalFlowPalette.deltaColor(point?.delta13w ?? detail.latest.delta13w))
                metricChip(
                    title: "3Y 分位",
                    value: (point?.pctRank3y ?? detail.latest.pctRank3y).map { String(format: "%.0f%%", $0) } ?? "—",
                    color: DesignTokens.Colors.textPrimary
                )
                metricChip(
                    title: "1Y Z",
                    value: (point?.zscore1y ?? detail.latest.zscore1y).map { String(format: "%+.2f", $0) } ?? "—",
                    color: DesignTokens.Colors.textPrimary
                )
            }
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
            )
        }
    }

    private func metricChip(title: String, value: String, color: Color) -> some View {
        VStack(alignment: .leading, spacing: 2) {
            Text(title)
                .font(.caption2)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Text(value)
                .font(.caption.weight(.semibold).monospacedDigit())
                .foregroundStyle(color)
                .lineLimit(1)
                .minimumScaleFactor(0.8)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }

    private struct PlottedPoint: Identifiable {
        let id: String
        let obsDate: String
        let date: Date
        let value: Double
    }

    private func mainSeriesChart(_ detail: CapitalFlowSeriesDetailResponse) -> some View {
        let plotted: [PlottedPoint] = observedPoints.enumerated().compactMap { idx, pt in
            guard let val = pt.value, val.isFinite else { return nil }
            let dt = CapitalFlowPalette.parseDate(pt.obsDate) ?? Date(timeIntervalSince1970: Double(idx) * 86_400)
            return PlottedPoint(id: pt.id, obsDate: pt.obsDate, date: dt, value: val)
        }
        let spanDays = max(1, ((plotted.last?.date.timeIntervalSince1970 ?? 0) - (plotted.first?.date.timeIntervalSince1970 ?? 0)) / 86_400)

        return VStack(alignment: .leading, spacing: 8) {
            if plotted.isEmpty {
                Text("当前时间窗口内暂无观测点")
                    .font(.caption)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .frame(maxWidth: .infinity, minHeight: 160)
            } else {
                Chart {
                    ForEach(plotted) { pt in
                        AreaMark(
                            x: .value("日期", pt.date),
                            y: .value("数值", pt.value)
                        )
                        .foregroundStyle(DesignTokens.Colors.techBlue.opacity(0.14))
                        .interpolationMethod(.monotone)

                        LineMark(
                            x: .value("日期", pt.date),
                            y: .value("数值", pt.value)
                        )
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                        .interpolationMethod(.monotone)
                        .lineStyle(StrokeStyle(lineWidth: 2))
                    }

                    if let hovered = activePoint, hoveredDate != nil,
                       let hoveredPlotted = plotted.first(where: { $0.obsDate == hovered.obsDate }) {
                        RuleMark(x: .value("日期", hoveredPlotted.date))
                            .foregroundStyle(DesignTokens.Colors.border)
                            .lineStyle(StrokeStyle(lineWidth: 1, dash: [3, 3]))

                        PointMark(
                            x: .value("日期", hoveredPlotted.date),
                            y: .value("数值", hoveredPlotted.value)
                        )
                        .symbolSize(52)
                        .foregroundStyle(DesignTokens.Colors.techCyan)
                    }
                }
                .chartYScale(domain: .automatic(includesZero: false))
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
                                Text(CapitalFlowPalette.signedNumber(num).replacingOccurrences(of: "+", with: ""))
                                    .font(.caption2.monospacedDigit())
                                    .foregroundStyle(DesignTokens.Colors.textTertiary)
                            }
                        }
                    }
                }
                .chartOverlay { proxy in
                    GeometryReader { geo in
                        Rectangle()
                            .fill(.clear)
                            .contentShape(Rectangle())
                            .gesture(
                                DragGesture(minimumDistance: 0)
                                    .onChanged { value in
                                        guard let plotFrame = proxy.plotFrame else { return }
                                        let frame = geo[plotFrame]
                                        let xPos = value.location.x - frame.origin.x
                                        if let targetDate: Date = proxy.value(atX: xPos),
                                           let nearest = plotted.min(by: {
                                               abs($0.date.timeIntervalSince(targetDate)) < abs($1.date.timeIntervalSince(targetDate))
                                           }) {
                                            hoveredDate = nearest.obsDate
                                        } else if !plotted.isEmpty {
                                            let ratio = min(max(xPos / max(1, frame.width), 0), 1)
                                            let idx = Int((ratio * CGFloat(plotted.count - 1)).rounded())
                                            hoveredDate = plotted[min(max(idx, 0), plotted.count - 1)].obsDate
                                        }
                                    }
                                    .onEnded { _ in
                                        hoveredDate = nil
                                    }
                            )
                    }
                }
                .frame(height: 220)
                .accessibilityLabel("\(detail.series.labelZh) 历史走势图，按住拖动可查看各日期读数")
            }
        }
        .padding(14)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    private func componentsSection(_ detail: CapitalFlowSeriesDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Text("组成拆解")
                    .font(.subheadline.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Spacer()
                Button(showComponents ? "收起走势" : "展开走势") {
                    withAnimation(DesignTokens.Motion.transitionSpring) {
                        showComponents.toggle()
                    }
                }
                .font(.caption.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.techCyan)
            }

            if showComponents {
                let compData = detail.components.enumerated().flatMap { idx, comp in
                    let color = Self.componentPalette[idx % Self.componentPalette.count]
                    return comp.points.enumerated().compactMap { ptIdx, pt -> (id: String, label: String, date: Date, value: Double, color: Color)? in
                        guard let val = pt.value, val.isFinite else { return nil }
                        let dt = CapitalFlowPalette.parseDate(pt.obsDate) ?? Date(timeIntervalSince1970: Double(ptIdx) * 86_400)
                        return ("\(comp.seriesId)-\(pt.obsDate)", comp.labelZh, dt, val, color)
                    }
                }

                if !compData.isEmpty {
                    Chart {
                        ForEach(compData, id: \.id) { item in
                            LineMark(
                                x: .value("日期", item.date),
                                y: .value("数值", item.value)
                            )
                            .foregroundStyle(by: .value("分量", item.label))
                            .interpolationMethod(.monotone)
                            .lineStyle(StrokeStyle(lineWidth: 1.75))
                        }
                    }
                    .chartForegroundStyleScale(
                        domain: detail.components.map(\.labelZh),
                        range: detail.components.indices.map { Self.componentPalette[$0 % Self.componentPalette.count] }
                    )
                    .chartXAxis(.hidden)
                    .chartYAxis {
                        AxisMarks(position: .leading, values: .automatic(desiredCount: 3)) { value in
                            AxisGridLine(stroke: StrokeStyle(lineWidth: 0.5, dash: [3, 3]))
                                .foregroundStyle(DesignTokens.Colors.chartGrid)
                            AxisValueLabel {
                                if let num = value.as(Double.self) {
                                    Text(String(format: "%.0f", num))
                                        .font(.caption2.monospacedDigit())
                                        .foregroundStyle(DesignTokens.Colors.textTertiary)
                                }
                            }
                        }
                    }
                    .frame(height: 150)
                }
            }

            VStack(spacing: 0) {
                ForEach(Array(detail.components.enumerated()), id: \.element.id) { idx, comp in
                    if idx > 0 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                    HStack(spacing: 8) {
                        Circle()
                            .fill(Self.componentPalette[idx % Self.componentPalette.count])
                            .frame(width: 7, height: 7)
                        VStack(alignment: .leading, spacing: 2) {
                            Text(comp.labelZh)
                                .font(.footnote.weight(.medium))
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text("\(comp.basis.labelZh) · \(comp.seriesId)")
                                .font(.caption2)
                                .foregroundStyle(DesignTokens.Colors.textTertiary)
                        }
                        Spacer()
                        Text(comp.latestValue.map { formatSeriesValue($0, unit: comp.unit) } ?? "—")
                            .font(.footnote.weight(.semibold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                    .padding(.vertical, 8)
                }
            }
        }
        .padding(14)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    private func definitionSection(_ detail: CapitalFlowSeriesDetailResponse) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            Text("统计定义与来源口径")
                .font(.subheadline.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textPrimary)

            Text(detail.series.definition)
                .font(.footnote)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .lineSpacing(3)
                .fixedSize(horizontal: false, vertical: true)

            Divider().overlay(DesignTokens.Colors.hairline)

            VStack(alignment: .leading, spacing: 6) {
                metadataRow("数据提供方", detail.series.provider.uppercased())
                metadataRow("统计口径", detail.series.basis.labelZh)
                metadataRow("更新频率与滞后", "\(detail.series.frequency) · \(CapitalFlowPalette.lagLabel(detail.series.lagDays))")
                if let obs = detail.series.lastObservationDate {
                    metadataRow("最新观测日", FinanceFormat.dotDate(obs))
                }
            }

            if let url = URL(string: detail.series.sourceUrl) {
                Link(destination: url) {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.up.right.square")
                        Text("查看官方数据源")
                            .font(.footnote.weight(.semibold))
                    }
                    .foregroundStyle(DesignTokens.Colors.techCyan)
                    .padding(.top, 4)
                }
            }
        }
        .padding(14)
        .background(DesignTokens.Colors.card, in: RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous)
                .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 1)
        )
    }

    private func metadataRow(_ key: String, _ value: String) -> some View {
        HStack {
            Text(key)
                .font(.caption)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
            Spacer()
            Text(value)
                .font(.caption.weight(.medium).monospacedDigit())
                .foregroundStyle(DesignTokens.Colors.textPrimary)
        }
    }

    private func formatSeriesValue(_ value: Double, unit: String) -> String {
        let formatted = CapitalFlowPalette.signedNumber(value).replacingOccurrences(of: "+", with: "")
        if unit.isEmpty { return formatted }
        if unit == "%" || unit == "bps" { return "\(formatted)\(unit)" }
        return "\(formatted) \(unit)"
    }
}
