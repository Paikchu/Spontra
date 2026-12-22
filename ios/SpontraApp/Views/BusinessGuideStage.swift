import SwiftUI

struct GuideJump: Equatable {
    let id = UUID()
    let anchor: String
}

private enum SegmentMetricMode: String, CaseIterable, Identifiable {
    case revenue = "营收"
    case operatingIncome = "营业利润"
    var id: String { rawValue }
}

struct BusinessGuideStage: View {
    let directory: BusinessDirectory

    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var activeBusiness: BusinessDirectory.Business?
    @State private var isOutlookExpanded = false
    @State private var metricMode: SegmentMetricMode = .revenue

    private static let palette: [Color] = [
        DesignTokens.Colors.financialUp,
        DesignTokens.Colors.techBlue,
        DesignTokens.Colors.chart3,
        DesignTokens.Colors.chart1
    ]

    private var companyStudy: BusinessDirectory.Business? {
        guard directory.businesses.count == 1,
              let entry = directory.businesses.first,
              entry.businessId == "company" else { return nil }
        return entry
    }

    private var hasOperatingIncome: Bool {
        directory.totalOperatingIncome != nil && directory.businesses.filter { $0.operatingIncome != nil }.count >= 2
    }

    private var segmentShares: [Double] {
        switch metricMode {
        case .revenue:
            let revenues = directory.businesses.map { max(0, $0.revenue ?? 0) }
            let base = max(directory.totalRevenue ?? 0, revenues.reduce(0, +))
            guard base > 0 else { return [] }
            return revenues.map { $0 / base }
        case .operatingIncome:
            let positives = directory.businesses.map { max(0, $0.operatingIncome ?? 0) }
            let base = positives.reduce(0, +)
            guard base > 0 else { return [] }
            return positives.map { $0 / base }
        }
    }

    var body: some View {
        ScrollView(showsIndicators: false) {
            VStack(alignment: .leading, spacing: 20) {
                overviewSection
                Divider().overlay(DesignTokens.Colors.hairline)
                if let companyStudy {
                    studyLink(companyStudy)
                } else {
                    segmentsSection
                }
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
            .frame(maxWidth: .infinity)
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
        .sheet(item: $activeBusiness) { initial in
            BusinessGuideReaderSheet(directory: directory, initialBusiness: initial)
        }
        .onAppear {
            #if DEBUG
            let args = ProcessInfo.processInfo.arguments
            if args.contains("-expandOutlook"), directory.companyOutlook != nil {
                isOutlookExpanded = true
            }
            if args.contains("-profitMode"), hasOperatingIncome {
                metricMode = .operatingIncome
            }
            if activeBusiness == nil,
               let idx = args.firstIndex(of: "-openBusiness"),
               idx + 1 < args.count {
                let targetId = args[idx + 1]
                activeBusiness = directory.businesses.first { $0.id == targetId }
            }
            #endif
        }
    }

    // MARK: - L1 区块一：公司业务投资格局与综合前瞻

    private var overviewSection: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 8) {
                Text(companyStudy == nil ? "截至 \(directory.periodEnd)" : "财季截至 \(directory.periodEnd)")
                    .font(.caption.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)

                Spacer(minLength: 8)

                if let outlook = directory.companyOutlook {
                    outlookBadge(signal: outlook.signal, label: outlook.signalLabel)
                }
            }

            if let companyStudy {
                Text(companyStudy.summary)
                    .font(.title2.bold())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .accessibilityAddTraits(.isHeader)
                    .fixedSize(horizontal: false, vertical: true)
            }

            Text(directory.overview)
                .font(.body)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineSpacing(4)
                .fixedSize(horizontal: false, vertical: true)

            if let outlook = directory.companyOutlook {
                Text(outlook.verdict)
                    .font(.subheadline)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(3.5)
                    .fixedSize(horizontal: false, vertical: true)

                if let variant = outlook.variantPerception {
                    HStack(alignment: .top, spacing: 10) {
                        RoundedRectangle(cornerRadius: 1.5)
                            .fill(DesignTokens.Colors.techCyan)
                            .frame(width: 3)
                            .accessibilityHidden(true)

                        VStack(alignment: .leading, spacing: 3) {
                            Text(companyStudy == nil ? "核心预期差" : "发展前景")
                                .font(.caption.weight(.semibold))
                                .foregroundStyle(DesignTokens.Colors.techCyan)
                            Text(variant)
                                .font(.footnote)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .lineSpacing(3)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                    .padding(.vertical, 8)
                    .padding(.horizontal, 10)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(DesignTokens.Colors.elevated.opacity(0.65), in: RoundedRectangle(cornerRadius: 10))
                }

                DisclosureGroup(isExpanded: $isOutlookExpanded) {
                    VStack(alignment: .leading, spacing: 14) {
                        if let implied = outlook.marketImpliedView {
                            outlookBulletGroup(
                                title: "市场隐含预期",
                                systemImage: "chart.bar.doc.horizontal",
                                tint: DesignTokens.Colors.textSecondary,
                                items: [implied]
                            )
                        }
                        if let changed = outlook.whatChanged, !changed.isEmpty {
                            outlookBulletGroup(
                                title: "本季边际变化",
                                systemImage: "bolt.circle.fill",
                                tint: DesignTokens.Colors.financialShift,
                                items: changed
                            )
                        }
                        outlookBulletGroup(
                            title: "核心驱动",
                            systemImage: "arrow.up.right.circle.fill",
                            tint: DesignTokens.Colors.financialUp,
                            items: outlook.keyDrivers
                        )
                        outlookBulletGroup(
                            title: "主要风险",
                            systemImage: "exclamationmark.triangle.fill",
                            tint: DesignTokens.Colors.financialDown,
                            items: outlook.keyRisks
                        )
                        outlookBulletGroup(
                            title: "下阶段追踪",
                            systemImage: "scope",
                            tint: DesignTokens.Colors.techCyan,
                            items: outlook.watchItems
                        )
                    }
                    .padding(.top, 8)
                    .padding(.bottom, 4)
                } label: {
                    let hasBuySideDelta = outlook.marketImpliedView != nil || !(outlook.whatChanged ?? []).isEmpty
                    HStack(spacing: 6) {
                        Image(systemName: "sparkles.rectangle.stack")
                            .font(.footnote.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                        Text(hasBuySideDelta ? "预期差、边际变化与追踪" : "前瞻驱动、风险与追踪")
                            .font(.subheadline.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                    }
                    .frame(minHeight: 44, alignment: .leading)
                    .contentShape(Rectangle())
                }
                .tint(DesignTokens.Colors.textSecondary)
            }
        }
    }

    private func outlookBulletGroup(title: String, systemImage: String, tint: Color, items: [String]) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(title)
                .font(.caption.weight(.semibold))
                .foregroundStyle(DesignTokens.Colors.textSecondary)
            ForEach(Array(items.enumerated()), id: \.offset) { _, line in
                HStack(alignment: .top, spacing: 8) {
                    Image(systemName: systemImage)
                        .font(.caption)
                        .foregroundStyle(tint)
                        .padding(.top, 3)
                        .accessibilityHidden(true)
                    Text(line)
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineSpacing(3)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
    }

    private func studyLink(_ study: BusinessDirectory.Business) -> some View {
        Button {
            DesignTokens.selectionTick()
            activeBusiness = study
        } label: {
            HStack(alignment: .center, spacing: 12) {
                VStack(alignment: .leading, spacing: 6) {
                    Text("阅读完整研究")
                        .font(.headline)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                    Text("商业模式、护城河、定价权与投资条件")
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                Spacer(minLength: 0)
                Image(systemName: "chevron.right")
                    .font(.footnote.weight(.semibold))
                    .foregroundStyle(DesignTokens.Colors.techCyan)
                    .accessibilityHidden(true)
            }
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("guide.business.company")
        .accessibilityElement(children: .combine)
    }

    // MARK: - L1 区块二：分部收入/利润结构与业务研判列表

    private var segmentsSection: some View {
        let shares = segmentShares
        let headlineValue: Double? = metricMode == .operatingIncome ? directory.totalOperatingIncome : directory.totalRevenue
        let headlineTitle = metricMode == .operatingIncome ? "分部利润池与经营杠杆" : "分部收入与业务研判"

        return VStack(alignment: .leading, spacing: 12) {
            AdaptiveRow(spacing: 12, verticalSpacing: 6) {
                VStack(alignment: .leading, spacing: 3) {
                    Text(headlineTitle)
                        .font(.headline)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    Text("点击业务进入深度研报、预期差与同业对照")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if let headlineValue {
                    Text(FinanceFormat.compactMoney(headlineValue, currency: directory.currency))
                        .font(.title2.bold().monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .accessibilityLabel("\(metricMode.rawValue)总计 \(FinanceFormat.compactMoney(headlineValue, currency: directory.currency))")
                }
            }

            if hasOperatingIncome {
                Picker("展示口径", selection: $metricMode) {
                    ForEach(SegmentMetricMode.allCases) { mode in
                        Text(mode.rawValue).tag(mode)
                    }
                }
                .pickerStyle(.segmented)
                .accessibilityLabel("切换营收或营业利润池视角")
            }

            if shares.count > 1, shares.contains(where: { $0 > 0 }) {
                StackedProportionBar(
                    segments: shares.enumerated().map { index, share in
                        .init(id: index, share: share, color: Self.palette[index % Self.palette.count])
                    },
                    height: 7,
                    spacing: 1.5
                )
            }

            VStack(spacing: 0) {
                ForEach(Array(directory.businesses.enumerated()), id: \.element.id) { index, business in
                    if index > 0 {
                        Divider().overlay(DesignTokens.Colors.hairline)
                    }
                    segmentRow(business, index: index, fallbackShare: index < shares.count ? shares[index] * 100 : nil)
                }
            }

            if metricMode == .operatingIncome {
                let losingSegments = directory.businesses.filter { ($0.operatingIncome ?? 0) < 0 }
                if !losingSegments.isEmpty {
                    let note = losingSegments.compactMap { b -> String? in
                        guard let op = b.operatingIncome else { return nil }
                        return "\(b.title) \(FinanceFormat.compactMoney(op, currency: directory.currency))"
                    }.joined(separator: "、")
                    Text("比例条仅按盈利分部绘制；亏损拖累：\(note)")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            } else if let total = directory.totalRevenue, directory.businesses.allSatisfy({ $0.revenue != nil }) {
                let difference = total - directory.businesses.compactMap(\.revenue).reduce(0, +)
                if abs(difference) >= 1 {
                    Text("合并营收与分部合计相差 \(FinanceFormat.compactMoney(abs(difference), currency: directory.currency))")
                        .font(.caption)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
            }
        }
    }

    private func segmentRow(_ business: BusinessDirectory.Business, index: Int, fallbackShare: Double?) -> some View {
        let color = Self.palette[index % Self.palette.count]
        let sharePct = business.revenueSharePct ?? fallbackShare

        return Button {
            DesignTokens.selectionTick()
            activeBusiness = business
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                AdaptiveRow(spacing: 12, verticalSpacing: 6, horizontalAlignment: .top) {
                    HStack(alignment: .center, spacing: 8) {
                        Circle()
                            .fill(color)
                            .frame(width: 8, height: 8)
                            .accessibilityHidden(true)

                        Text(business.title)
                            .font(.body.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .multilineTextAlignment(.leading)

                        if let role = business.investmentRole {
                            Text(role)
                                .font(.caption2.weight(.medium))
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .padding(.horizontal, 7)
                                .padding(.vertical, 3)
                                .background(DesignTokens.Colors.elevated, in: Capsule())
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)

                    segmentMetricTrailing(business, sharePct: sharePct)
                }

                Text(business.outlookHeadline ?? business.summary)
                    .font(.footnote)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                    .lineSpacing(3)
                    .multilineTextAlignment(.leading)

                HStack(spacing: 6) {
                    if let momSignal = business.momentumSignal, let momLabel = business.momentumLabel {
                        momentumBadge(signal: momSignal, label: momLabel)
                    }
                    if let signal = business.outlookSignal, let label = business.outlookLabel {
                        outlookBadge(signal: signal, label: label)
                    }

                    Spacer(minLength: 6)

                    HStack(spacing: 3) {
                        Text(business.bookmarks.isEmpty ? "深入研读" : "深入研读 · \(business.bookmarks.count) 节")
                            .font(.caption.weight(.semibold))
                        Image(systemName: "chevron.right")
                            .font(.caption2.weight(.bold))
                    }
                    .foregroundStyle(DesignTokens.Colors.techCyan)
                }
            }
            .padding(.vertical, 14)
            .frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("guide.business.\(business.id)")
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder
    private func segmentMetricTrailing(_ business: BusinessDirectory.Business, sharePct: Double?) -> some View {
        let trailingAlignment: HorizontalAlignment = typeSize.isAccessibilitySize ? .leading : .trailing
        if metricMode == .operatingIncome, let opIncome = business.operatingIncome {
            VStack(alignment: trailingAlignment, spacing: 2) {
                Text(FinanceFormat.compactMoney(opIncome, currency: directory.currency))
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(opIncome >= 0 ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.financialDown)

                HStack(spacing: 6) {
                    if let opm = business.operatingMarginPct {
                        Text(String(format: "OPM %.1f%%", opm))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                    if let opShare = business.operatingIncomeSharePct {
                        Text(String(format: "占EBIT %.1f%%", opShare))
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.techCyan)
                    } else if let yoyPts = business.operatingMarginYoyPts {
                        Text("\(yoyPts > 0 ? "+" : "")\(String(format: "%.1fpp", yoyPts))")
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(yoyPts >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                    }
                }
            }
            .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: false)
        } else if let revenue = business.revenue {
            VStack(alignment: trailingAlignment, spacing: 2) {
                Text(FinanceFormat.compactMoney(revenue, currency: directory.currency))
                    .font(.subheadline.weight(.semibold).monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                HStack(spacing: 6) {
                    if let sharePct, sharePct > 0 {
                        Text(String(format: "%.1f%%", sharePct))
                            .font(.caption.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                    }
                    if let yoy = business.yoyGrowthPct {
                        Text("\(yoy > 0 ? "+" : "")\(String(format: "%.1f%%", yoy)) 同比")
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(yoy >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                    } else if let qoq = business.qoqGrowthPct {
                        Text("\(qoq > 0 ? "+" : "")\(String(format: "%.1f%%", qoq)) 环比")
                            .font(.caption.weight(.medium).monospacedDigit())
                            .foregroundStyle(qoq >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                    }
                }
            }
            .fixedSize(horizontal: !typeSize.isAccessibilitySize, vertical: false)
        }
    }

    private func momentumBadge(signal: MomentumSignal, label: String) -> some View {
        let color: Color = switch signal {
        case .accelerating: DesignTokens.Colors.financialUp
        case .steady: DesignTokens.Colors.techCyan
        case .decelerating: DesignTokens.Colors.financialDown
        case .investing: DesignTokens.Colors.financialShift
        }
        return Text(label)
            .font(.caption2.weight(.semibold))
            .foregroundStyle(color)
            .padding(.horizontal, 7)
            .padding(.vertical, 3)
            .background(color.opacity(0.14), in: Capsule())
    }

    private func outlookBadge(signal: OutlookSignal, label: String) -> some View {
        let (icon, color): (String, Color) = switch signal {
        case .positive: ("arrow.up.right.circle.fill", DesignTokens.Colors.financialUp)
        case .mixed: ("circle.lefthalf.filled", DesignTokens.Colors.financialShift)
        case .cautious: ("exclamationmark.triangle.fill", DesignTokens.Colors.financialDown)
        }
        return HStack(spacing: 4) {
            Image(systemName: icon)
                .font(.caption2.weight(.semibold))
            Text(label)
                .font(.caption2.weight(.semibold))
        }
        .foregroundStyle(color)
        .padding(.horizontal, 8)
        .padding(.vertical, 3)
        .background(color.opacity(0.14), in: Capsule())
    }
}

// MARK: - L2 单项业务深度研报 Sheet（原生导航栏 + 目录跳转 + 阅读进度恢复）

private struct BusinessGuideReaderSheet: View {
    let directory: BusinessDirectory

    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 22
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 17
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 16

    @State private var selection: BusinessDirectory.Business
    @State private var document: BusinessGuideDocument?
    @State private var loadFailed = false
    @State private var attempt = 0
    @State private var offset: CGFloat = 0
    @State private var activeAnchor: String?
    @State private var jump: GuideJump?
    @State private var pendingSave: Task<Void, Never>?

    init(directory: BusinessDirectory, initialBusiness: BusinessDirectory.Business) {
        self.directory = directory
        _selection = State(initialValue: initialBusiness)
    }

    private static let scrollPositionsKey = "spontra.guide.scrollPositions"
    private static let maxScrollEntries = 50

    private var positionKey: String {
        "guide.sheet.offset.\(directory.ticker).\(selection.id).\(selection.documentId)"
    }

    private static func readScrollOffset(for key: String) -> CGFloat {
        let defaults = UserDefaults.standard
        if let dict = defaults.dictionary(forKey: scrollPositionsKey) as? [String: [String: Double]],
           let entry = dict[key], let value = entry["offset"] {
            return CGFloat(value)
        }
        let legacy = defaults.double(forKey: key)
        if legacy != 0 {
            writeScrollOffset(CGFloat(legacy), for: key)
            defaults.removeObject(forKey: key)
        }
        return CGFloat(legacy)
    }

    private static func writeScrollOffset(_ value: CGFloat, for key: String) {
        let defaults = UserDefaults.standard
        var dict = (defaults.dictionary(forKey: scrollPositionsKey) as? [String: [String: Double]]) ?? [:]
        dict[key] = ["offset": Double(value), "at": Date().timeIntervalSince1970]
        if dict.count > maxScrollEntries {
            let overflow = dict.sorted { ($0.value["at"] ?? 0) < ($1.value["at"] ?? 0) }
                .prefix(dict.count - maxScrollEntries)
            for (oldKey, _) in overflow {
                dict.removeValue(forKey: oldKey)
            }
        }
        defaults.set(dict, forKey: scrollPositionsKey)
    }

    var body: some View {
        NavigationStack {
            GeometryReader { geometry in
                ZStack {
                    DesignTokens.Colors.canvas.ignoresSafeArea()

                    if let document {
                        GuideReader(
                            document: document,
                            dark: scheme == .dark,
                            titleSize: titleSize,
                            headingSize: headingSize,
                            captionSize: captionSize,
                            bodySize: bodySize,
                            bottomClearance: geometry.safeAreaInsets.bottom + DesignTokens.Layout.bottomSafeClearance,
                            initialOffset: offset,
                            bookmarks: selection.bookmarks.map(\.anchor),
                            jump: jump
                        ) { documentId, position, anchor in
                            guard documentId == selection.documentId else { return }
                            offset = position
                            activeAnchor = anchor
                            pendingSave?.cancel()
                            let key = positionKey
                            pendingSave = Task {
                                do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
                                Self.writeScrollOffset(position, for: key)
                            }
                        }
                        .id(document.documentId)
                    } else if loadFailed {
                        ContentUnavailableView {
                            Label("正文加载失败", systemImage: "wifi.exclamationmark")
                        } actions: {
                            Button("重试") {
                                loadFailed = false
                                attempt += 1
                            }
                        }
                    } else {
                        ProgressView("正在加载深度研报…")
                            .tint(DesignTokens.Colors.techCyan)
                    }
                }
            }
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }

                ToolbarItem(placement: .principal) {
                    if directory.businesses.count > 1 {
                        Menu {
                            ForEach(directory.businesses) { item in
                                Button {
                                    select(item)
                                } label: {
                                    if item.id == selection.id {
                                        Label(item.title, systemImage: "checkmark")
                                    } else {
                                        Text(item.title)
                                    }
                                }
                            }
                        } label: {
                            HStack(spacing: 4) {
                                Text(selection.title)
                                    .font(.headline)
                                    .lineLimit(1)
                                Image(systemName: "chevron.up.chevron.down")
                                    .font(.caption2.weight(.semibold))
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        }
                        .accessibilityLabel("切换业务：\(selection.title)")
                    } else {
                        Text(selection.title)
                            .font(.headline)
                    }
                }

                if document != nil {
                    ToolbarItem(placement: .primaryAction) {
                        Menu("目录", systemImage: "list.bullet") {
                            Button("回到顶部") {
                                jump = GuideJump(anchor: "__top__")
                            }
                            ForEach(selection.bookmarks) { bookmark in
                                Button {
                                    jump = GuideJump(anchor: bookmark.anchor)
                                } label: {
                                    if bookmark.anchor == activeAnchor {
                                        Label(bookmark.title, systemImage: "checkmark")
                                    } else {
                                        Text(bookmark.title)
                                    }
                                }
                            }
                            Button("参考来源") {
                                jump = GuideJump(anchor: "sources")
                            }
                        }
                    }
                }
            }
        }
        .presentationDragIndicator(.visible)
        .presentationBackground(DesignTokens.Colors.canvas)
        .onAppear {
            offset = Self.readScrollOffset(for: positionKey)
        }
        .onDisappear { savePosition() }
        .onChange(of: scenePhase) { _, phase in
            if phase != .active { savePosition() }
        }
        .task(id: "\(selection.documentId).\(attempt)") {
            let target = selection.documentId
            loadFailed = false
            do {
                let result = try await SpontraAPIClient.shared.businessDocument(
                    ticker: directory.ticker,
                    publication: directory.publicationVersion,
                    documentId: target
                )
                try Task.checkCancellation()
                guard selection.documentId == target else { return }
                document = result
            } catch {
                if !Task.isCancelled && selection.documentId == target {
                    loadFailed = true
                }
            }
        }
    }

    private func savePosition() {
        pendingSave?.cancel()
        if document?.documentId == selection.documentId {
            Self.writeScrollOffset(offset, for: positionKey)
        }
    }

    private func select(_ item: BusinessDirectory.Business) {
        guard item.id != selection.id else { return }
        savePosition()
        DesignTokens.selectionTick()
        selection = item
        document = nil
        loadFailed = false
        activeAnchor = nil
        jump = nil
        offset = Self.readScrollOffset(for: positionKey)
    }
}

