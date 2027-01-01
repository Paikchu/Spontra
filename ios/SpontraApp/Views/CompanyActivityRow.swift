import SwiftUI

private enum ActivityLayout {
    static let iconWidth: CGFloat = 18
    static let gap: CGFloat = 10
    static let contentInset = iconWidth + gap
    static let verticalPadding: CGFloat = 12
    static let chevronWidth: CGFloat = 10
}

private extension CompanyStreamItem.Kind {
    var symbol: String {
        switch self {
        case .earningsReport: "doc.text"
        case .insiderPurchase: "arrow.up.right.circle"
        case .insiderSale: "arrow.down.right.circle"
        case .executive: "person.badge.clock"
        case .other: "doc"
        }
    }

    var color: Color {
        switch self {
        case .earningsReport, .executive: DesignTokens.Colors.techBlue
        case .insiderPurchase: DesignTokens.Colors.financialUp
        case .insiderSale: DesignTokens.Colors.financialShift
        case .other: DesignTokens.Colors.textSecondary
        }
    }
}

struct ActivityDivider: View {
    var body: some View {
        Divider()
            .overlay(DesignTokens.Colors.hairline)
            .padding(.leading, ActivityLayout.contentInset)
    }
}

private struct ActivityHeader: View {
    let kind: CompanyStreamItem.Kind
    let title: String
    let metadata: ActivityMetadata
    var expanded: Bool?

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: ActivityLayout.gap) {
            Image(systemName: kind.symbol)
                .font(DesignTokens.Typography.rowTitle)
                .foregroundStyle(kind.color)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .frame(width: ActivityLayout.iconWidth)
                .accessibilityHidden(true)

            VStack(alignment: .leading, spacing: 4) {
                Text(title)
                    .font(DesignTokens.Typography.rowTitle)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .fixedSize(horizontal: false, vertical: true)

                metadata
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .multilineTextAlignment(.leading)

            Image(systemName: expanded == true ? "chevron.down" : "chevron.forward")
                .font(DesignTokens.Typography.badge)
                .foregroundStyle(DesignTokens.Colors.textTertiary)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .frame(width: ActivityLayout.chevronWidth)
                .accessibilityHidden(true)
        }
    }
}

private struct ActivityMetadata: View {
    let date: String
    let descriptor: String
    var details: [String] = []
    var signal: FilingOverallSignalDTO?

    var body: some View {
        let fields = [date, descriptor].filter { !$0.isEmpty }
        ViewThatFits(in: .horizontal) {
            line(fields + details).fixedSize()
            VStack(alignment: .leading, spacing: 2) {
                ViewThatFits(in: .horizontal) {
                    line(fields).fixedSize()
                    VStack(alignment: .leading, spacing: 2) {
                        if !date.isEmpty { line([date]) }
                        Text(descriptor)
                    }
                }
                if !details.isEmpty {
                    Text(details.joined(separator: " · "))
                }
            }
            .fixedSize(horizontal: false, vertical: true)
        }
        .font(DesignTokens.Typography.metaNumeric)
        .foregroundStyle(DesignTokens.Colors.textSecondary)
    }

    private func line(_ fields: [String]) -> some View {
        HStack(spacing: 6) {
            Text(fields.joined(separator: " · "))
            if let signal { ActivityRating(signal: signal) }
        }
    }
}

private struct ActivityRating: View {
    let signal: FilingOverallSignalDTO
    private var isUp: Bool { signal.direction == "up" }

    var body: some View {
        HStack(spacing: -1) {
            ForEach(0..<signal.strength, id: \.self) { _ in
                Image(systemName: isUp ? "arrow.up" : "arrow.down")
            }
        }
        .font(DesignTokens.Typography.micro.weight(.bold))
        .foregroundStyle(isUp ? DesignTokens.Colors.signalUpIcon : DesignTokens.Colors.signalDownIcon)
        .dynamicTypeSize(...DynamicTypeSize.xxLarge)
        .padding(.horizontal, 5)
        .padding(.vertical, 2)
        .background(isUp ? DesignTokens.Colors.signalUpFill : DesignTokens.Colors.signalDownFill, in: Capsule())
        .fixedSize()
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(isUp ? "基本面改善，强度 \(signal.strength)" : "基本面承压，强度 \(signal.strength)")
    }
}

private struct ActivityHighlight: View {
    let point: FilingHighlightDTO

    // Prefer a clause boundary over leaving a percentage or unit on a line by itself.
    private var twoLines: String? {
        let text = point.text
        let breaks = text.indices.filter { "，；。".contains(text[$0]) }
        let middle = text.count / 2
        func distance(_ i: String.Index) -> Int { abs(text.distance(from: text.startIndex, to: i) - middle) }
        guard let split = breaks.min(by: { distance($0) < distance($1) }),
              distance(split) <= text.count / 4 else { return nil }
        return String(text[...split]) + "\n" + text[text.index(after: split)...]
    }

    private var marker: (symbol: String, color: Color, label: String) {
        switch point.signal {
        case "positive": ("arrow.up.circle", DesignTokens.Colors.signalUpIcon, "改善")
        case "negative": ("arrow.down.circle", DesignTokens.Colors.signalDownIcon, "承压")
        case "risk": ("exclamationmark.circle", DesignTokens.Colors.financialShift, "风险")
        default: ("minus.circle", DesignTokens.Colors.textSecondary, "中性")
        }
    }

    var body: some View {
        HStack(alignment: .firstTextBaseline, spacing: ActivityLayout.gap) {
            Image(systemName: marker.symbol)
                .font(DesignTokens.Typography.metaEmphasis)
                .foregroundStyle(marker.color)
                .dynamicTypeSize(...DynamicTypeSize.xxLarge)
                .frame(width: ActivityLayout.iconWidth)
                .accessibilityLabel(marker.label)
            ViewThatFits(in: .horizontal) {
                if let twoLines {
                    Text(point.text).fixedSize()
                    Text(twoLines).fixedSize()
                }
                Text(point.text).fixedSize(horizontal: false, vertical: true)
            }
            .font(DesignTokens.Typography.bodyCompactNumeric)
            .foregroundStyle(DesignTokens.Colors.highlightText)
            .multilineTextAlignment(.leading)
            .accessibilityLabel(point.text)
        }
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

struct CompanyActivityRow: View {
    let item: CompanyStreamItem
    let open: (CompanyStreamItem) -> Void
    let ask: (CompanyStreamItem) -> Void

    private var metadata: ActivityMetadata {
        let info = item.disclosure
        let report = item.kind == .earningsReport
        return ActivityMetadata(
            date: info.dateLabel,
            descriptor: report ? ([info.descriptor] + info.details).joined(separator: " · ") : info.descriptor,
            details: report ? [] : info.details,
            signal: item.overallSignal
        )
    }

    var body: some View {
        Button { open(item) } label: {
            VStack(alignment: .leading, spacing: 9) {
                ActivityHeader(kind: item.kind, title: item.title, metadata: metadata)
                if !item.highlights.isEmpty {
                    VStack(alignment: .leading, spacing: 6) {
                        ForEach(Array(item.highlights.enumerated()), id: \.offset) { _, point in
                            ActivityHighlight(point: point)
                        }
                    }
                    .padding(.leading, ActivityLayout.contentInset)
                } else if let headline = item.fallbackHeadline, headline != item.title {
                    Text(headline)
                        .font(DesignTokens.Typography.bodyCompact)
                        .foregroundStyle(DesignTokens.Colors.highlightText)
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.leading, ActivityLayout.contentInset)
                        .padding(.trailing, ActivityLayout.chevronWidth + ActivityLayout.gap)
                }
            }
            .padding(.vertical, ActivityLayout.verticalPadding)
            .frame(maxWidth: .infinity, minHeight: 48, alignment: .leading)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .buttonStyle(.plain)
        .contextMenu {
            Button { open(item) } label: {
                Label(item.kind == .earningsReport ? "打开财报分析" : "查看公告详情", systemImage: "doc.text")
            }
            Button { ask(item) } label: {
                Label(item.kind == .earningsReport ? "让 Spontra 解读这份财报" : "让 Spontra 解读此动态", systemImage: "sparkles")
            }
        }
    }
}

struct StreamDisclosureGroup: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    let day: String
    let trades: [CompanyStreamItem]
    let open: (CompanyStreamItem) -> Void
    let ask: (CompanyStreamItem) -> Void
    @State private var expanded = false

    private var descriptor: String {
        guard let first = trades.first, trades.allSatisfy({ $0.disclosure.form == first.disclosure.form }) else {
            return "内部人交易"
        }
        return first.disclosure.descriptor + " · \(trades.count) 份申报"
    }

    var body: some View {
        Button {
            withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                expanded.toggle()
            }
        } label: {
            ActivityHeader(
                kind: trades.first?.kind ?? .other,
                title: StreamFilter.groupTitle(trades),
                metadata: ActivityMetadata(date: FinanceFormat.dotDate(day), descriptor: descriptor),
                expanded: expanded
            )
            .padding(.vertical, ActivityLayout.verticalPadding)
            .contentShape(Rectangle())
            .accessibilityElement(children: .combine)
        }
        .accessibilityValue(expanded ? "已展开" : "已折叠")
        .accessibilityHint(expanded ? "收起交易明细" : "展开交易明细")
        .buttonStyle(.plain)
        if expanded {
            ForEach(trades) { item in
                ActivityDivider()
                CompanyActivityRow(item: item, open: open, ask: ask)
            }
        }
    }
}

struct ActivityPlaceholder: View {
    var body: some View {
        VStack(spacing: 0) {
            ForEach(0..<5, id: \.self) { _ in
                ActivityHeader(kind: .other, title: "正在加载公司披露的内容", metadata: ActivityMetadata(date: "0000.00.00", descriptor: "披露类别"))
                    .padding(.vertical, ActivityLayout.verticalPadding)
                ActivityDivider()
            }
        }
        .redacted(reason: .placeholder)
        .accessibilityElement(children: .ignore)
        .accessibilityLabel("正在加载动态")
    }
}

struct ActivityFeedNotice: View {
    @Environment(SpontraStore.self) private var store
    let feed: CompanyFeed
    let failed: Bool

    private var message: String {
        if !failed { return "正在加载\(feed.rawValue)…" }
        return store.hasCachedData(feed) ? "\(feed.rawValue)更新失败，正在显示上次数据。" : "\(feed.rawValue)加载失败。"
    }

    var body: some View {
        HStack(spacing: ActivityLayout.gap) {
            Group {
                if failed {
                    Image(systemName: "exclamationmark.circle")
                        .foregroundStyle(DesignTokens.Colors.financialShift)
                } else {
                    ProgressView().controlSize(.small)
                }
            }
            .frame(width: ActivityLayout.iconWidth)
            .accessibilityHidden(true)
            Text(message)
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .fixedSize(horizontal: false, vertical: true)
                .frame(maxWidth: .infinity, alignment: .leading)
            if failed {
                Button {
                    DesignTokens.selectionTick()
                    let ticker = store.selectedTicker
                    Task { await store.loadFeed(feed, ticker: ticker) }
                } label: {
                    Text("重试")
                        .font(DesignTokens.Typography.metaEmphasis)
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                        .frame(minWidth: 44, minHeight: 44)
                        .contentShape(Rectangle())
                }
                .accessibilityLabel("重试加载\(feed.rawValue)")
            }
        }
        .frame(minHeight: 48)
        ActivityDivider()
    }
}
