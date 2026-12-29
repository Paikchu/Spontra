import SwiftUI
import UIKit

struct ResearchTocEntryDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { anchor }
    let index: Int
    let level: Int
    let title: String
    let anchor: String
}

struct ResearchVersionInfoDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { publicationId }
    let publicationId: String
    let versionNumber: Int
    let title: String
    let publishedAt: String
    let dataAsOf: String
    let runId: String
    let isCurrent: Bool
}

struct ResearchPublicationSummaryDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { publicationId }
    let publicationId: String
    let subjectKey: String
    let skillId: String
    let ticker: String
    let accessionNumber: String?
    let versionNumber: Int
    let runId: String
    let title: String
    let summary: String
    let toc: [ResearchTocEntryDTO]
    let dataAsOf: String
    let publishedAt: String
    let isCurrent: Bool
}

struct ResearchPublicationDetailDTO: Codable, Identifiable, Hashable, Sendable {
    var id: String { publicationId }
    let publicationId: String
    let subjectKey: String
    let skillId: String
    let ticker: String
    let accessionNumber: String?
    let versionNumber: Int
    let runId: String
    let title: String
    let summary: String
    let toc: [ResearchTocEntryDTO]
    let dataAsOf: String
    let publishedAt: String
    let isCurrent: Bool
    let bodyMarkdown: String
    let contentSha256: String
    let availableVersions: [ResearchVersionInfoDTO]
    let aiDisclaimer: String
    let valuationView: ValuationViewDTO?

    var researchLabel: String {
        switch skillId {
        case "earnings": "财报分析"
        case "business": "公司业务分析"
        case "expectations": "市场预期"
        case "valuation": "公司估值"
        default: "公司研究"
        }
    }
}

struct ResearchPublicationsListResponseDTO: Decodable, Sendable {
    let publications: [ResearchPublicationSummaryDTO]
}

enum MarkdownBlock: Identifiable, Sendable {
    case heading(id: String, level: Int, text: String)
    case paragraph(id: String, text: String)
    case blockquote(id: String, lines: [String])
    case unorderedList(id: String, items: [String])
    case orderedList(id: String, items: [String])
    case codeBlock(id: String, language: String?, code: String)
    case table(id: String, headers: [String], alignments: [HorizontalAlignment], rows: [[String]])
    case divider(id: String)

    var id: String {
        switch self {
        case .heading(let id, _, _),
             .paragraph(let id, _),
             .blockquote(let id, _),
             .unorderedList(let id, _),
             .orderedList(let id, _),
             .codeBlock(let id, _, _),
             .table(let id, _, _, _),
             .divider(let id):
            id
        }
    }
}

enum MarkdownBlockParser {
    static func parse(_ markdown: String, tocAnchors: [String: String] = [:]) -> [MarkdownBlock] {
        let normalized = markdown.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let lines = normalized.components(separatedBy: "\n")
        var blocks: [MarkdownBlock] = []
        var i = 0
        var counter = 0

        func nextId(_ prefix: String) -> String {
            counter += 1
            return "\(prefix)-\(counter)"
        }

        while i < lines.count {
            let line = lines[i]
            let trimmed = line.trimmingCharacters(in: .whitespaces)

            if trimmed.isEmpty {
                i += 1
                continue
            }

            if trimmed.hasPrefix("```") {
                let lang = String(trimmed.dropFirst(3)).trimmingCharacters(in: .whitespaces)
                var codeLines: [String] = []
                i += 1
                while i < lines.count && !lines[i].trimmingCharacters(in: .whitespaces).hasPrefix("```") {
                    codeLines.append(lines[i])
                    i += 1
                }
                if i < lines.count { i += 1 }
                blocks.append(.codeBlock(
                    id: nextId("code"),
                    language: lang.isEmpty ? nil : lang,
                    code: codeLines.joined(separator: "\n")
                ))
                continue
            }

            if trimmed.count >= 3 && (trimmed.allSatisfy { $0 == "-" || $0 == " " } || trimmed.allSatisfy { $0 == "*" || $0 == " " }) {
                let nonSpace = trimmed.filter { $0 != " " }
                if nonSpace.count >= 3 {
                    blocks.append(.divider(id: nextId("hr")))
                    i += 1
                    continue
                }
            }

            if let heading = parseHeading(trimmed) {
                let anchor = tocAnchors[heading.text] ?? nextId("h\(heading.level)")
                blocks.append(.heading(id: anchor, level: heading.level, text: heading.text))
                i += 1
                continue
            }

            if trimmed.contains("|") && i + 1 < lines.count && isTableSeparator(lines[i + 1]) {
                let headers = splitTableRow(line)
                let alignments = parseAlignments(lines[i + 1], count: headers.count)
                var rows: [[String]] = []
                i += 2
                while i < lines.count {
                    let rowLine = lines[i]
                    if rowLine.trimmingCharacters(in: .whitespaces).isEmpty || !rowLine.contains("|") { break }
                    var cells = splitTableRow(rowLine)
                    while cells.count < headers.count { cells.append("") }
                    rows.append(Array(cells.prefix(headers.count)))
                    i += 1
                }
                blocks.append(.table(id: nextId("tbl"), headers: headers, alignments: alignments, rows: rows))
                continue
            }

            if trimmed.hasPrefix(">") {
                var quoteLines: [String] = []
                while i < lines.count {
                    let qt = lines[i].trimmingCharacters(in: .whitespaces)
                    if !qt.hasPrefix(">") { break }
                    var content = String(qt.dropFirst())
                    if content.hasPrefix(" ") { content.removeFirst() }
                    quoteLines.append(content)
                    i += 1
                }
                blocks.append(.blockquote(id: nextId("bq"), lines: quoteLines))
                continue
            }

            if isUnorderedListLine(trimmed) {
                var items: [String] = []
                while i < lines.count {
                    let lt = lines[i].trimmingCharacters(in: .whitespaces)
                    guard isUnorderedListLine(lt) else { break }
                    items.append(String(lt.dropFirst(2)).trimmingCharacters(in: .whitespaces))
                    i += 1
                }
                blocks.append(.unorderedList(id: nextId("ul"), items: items))
                continue
            }

            if let firstItem = stripOrderedPrefix(trimmed) {
                var items: [String] = [firstItem]
                i += 1
                while i < lines.count {
                    let lt = lines[i].trimmingCharacters(in: .whitespaces)
                    guard let nextItem = stripOrderedPrefix(lt) else { break }
                    items.append(nextItem)
                    i += 1
                }
                blocks.append(.orderedList(id: nextId("ol"), items: items))
                continue
            }

            var paraLines: [String] = []
            while i < lines.count {
                let pt = lines[i].trimmingCharacters(in: .whitespaces)
                if pt.isEmpty
                    || pt.hasPrefix("```")
                    || pt.hasPrefix(">")
                    || parseHeading(pt) != nil
                    || isUnorderedListLine(pt)
                    || stripOrderedPrefix(pt) != nil
                    || (pt.contains("|") && i + 1 < lines.count && isTableSeparator(lines[i + 1]))
                {
                    break
                }
                paraLines.append(pt)
                i += 1
            }
            blocks.append(.paragraph(id: nextId("p"), text: paraLines.joined(separator: " ")))
        }

        return blocks
    }

    private static func parseHeading(_ line: String) -> (level: Int, text: String)? {
        var hashes = 0
        for ch in line {
            if ch == "#" { hashes += 1 } else { break }
        }
        guard (1...6).contains(hashes) else { return nil }
        let idx = line.index(line.startIndex, offsetBy: hashes)
        guard idx < line.endIndex && line[idx] == " " else { return nil }
        let text = String(line[idx...]).trimmingCharacters(in: .whitespaces)
        return text.isEmpty ? nil : (hashes, text)
    }

    private static func isUnorderedListLine(_ trimmed: String) -> Bool {
        trimmed.hasPrefix("- ") || trimmed.hasPrefix("* ") || trimmed.hasPrefix("+ ")
    }

    private static func stripOrderedPrefix(_ trimmed: String) -> String? {
        guard let dotIdx = trimmed.firstIndex(of: ".") else { return nil }
        let numPart = trimmed[..<dotIdx]
        guard !numPart.isEmpty, numPart.allSatisfy(\.isNumber) else { return nil }
        let afterDot = trimmed.index(after: dotIdx)
        guard afterDot < trimmed.endIndex, trimmed[afterDot] == " " else { return nil }
        return String(trimmed[trimmed.index(after: afterDot)...]).trimmingCharacters(in: .whitespaces)
    }

    private static func isTableSeparator(_ line: String) -> Bool {
        let trimmed = line.trimmingCharacters(in: .whitespaces)
        guard trimmed.contains("-") && trimmed.contains("|") else { return false }
        let parts = splitTableRow(trimmed)
        return !parts.isEmpty && parts.allSatisfy { part in
            let p = part.trimmingCharacters(in: .whitespaces)
            guard !p.isEmpty else { return false }
            return p.allSatisfy { $0 == "-" || $0 == ":" }
        }
    }

    private static func splitTableRow(_ line: String) -> [String] {
        var s = line.trimmingCharacters(in: .whitespaces)
        if s.hasPrefix("|") { s.removeFirst() }
        if s.hasSuffix("|") { s.removeLast() }
        return s.components(separatedBy: "|").map { $0.trimmingCharacters(in: .whitespaces) }
    }

    private static func parseAlignments(_ sepLine: String, count: Int) -> [HorizontalAlignment] {
        let parts = splitTableRow(sepLine)
        return (0..<count).map { idx in
            let p = idx < parts.count ? parts[idx] : ""
            if p.hasPrefix(":") && p.hasSuffix(":") { return .center }
            if p.hasSuffix(":") { return .trailing }
            return .leading
        }
    }

    static func safeInlineAttributed(_ text: String) -> AttributedString {
        guard let parsed = try? AttributedString(
            markdown: text,
            options: AttributedString.MarkdownParsingOptions(
                interpretedSyntax: .inlineOnlyPreservingWhitespace,
                failurePolicy: .returnPartiallyParsedIfPossible
            )
        ) else {
            return AttributedString(text)
        }
        var sanitized = parsed
        for run in sanitized.runs {
            if let url = run.link, url.scheme?.lowercased() != "https" {
                sanitized[run.range].link = nil
            }
        }
        return sanitized
    }
}

@MainActor
final class MarkdownBlockCache {
    static let shared = MarkdownBlockCache()
    private var entries: [String: [MarkdownBlock]] = [:]
    private var order: [String] = []
    private let maxEntries = 24

    func blocks(for publication: ResearchPublicationDetailDTO) -> [MarkdownBlock] {
        let key = "\(publication.publicationId):\(publication.contentSha256)"
        if let hit = entries[key] {
            return hit
        }
        let anchors = Dictionary(
            publication.toc.map { ($0.title.trimmingCharacters(in: .whitespaces), $0.anchor) },
            uniquingKeysWith: { first, _ in first }
        )
        let parsed = MarkdownBlockParser.parse(publication.bodyMarkdown, tocAnchors: anchors)
        entries[key] = parsed
        order.append(key)
        if order.count > maxEntries {
            let evicted = order.removeFirst()
            entries.removeValue(forKey: evicted)
        }
        return parsed
    }
}

struct ResearchMarkdownView: View {
    @Environment(SpontraStore.self) private var store
    let publication: ResearchPublicationDetailDTO
    var onSelectVersion: ((Int) -> Void)? = nil
    var topPadding: CGFloat = 16

    @State private var copied = false

    private var blocks: [MarkdownBlock] {
        MarkdownBlockCache.shared.blocks(for: publication)
    }

    var body: some View {
        ScrollViewReader { proxy in
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    headerSection(proxy: proxy)

                    ForEach(blocks) { block in
                        blockView(block)
                            .id(block.id)
                    }
                }
                .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
                .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                .padding(.top, topPadding)
                .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
                .frame(maxWidth: .infinity)
            }
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
    }

    private func readerDay(_ value: String) -> String {
        publication.skillId == "earnings" ? FinanceFormat.dotDate(value) : FinanceFormat.isoDay(value)
    }

    private func headerSection(proxy: ScrollViewProxy) -> some View {
        VStack(alignment: .leading, spacing: 12) {
            if publication.skillId != "valuation" {
                HStack(spacing: 8) {
                    Text(publication.researchLabel)
                        .font(DesignTokens.Typography.badge)
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                        .padding(.horizontal, 8)
                        .padding(.vertical, 3)
                        .background(DesignTokens.Colors.techBlue.opacity(0.12), in: Capsule())

                    Text(publication.ticker)
                        .font(DesignTokens.Typography.tickerCompact)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)

                    Text("v\(publication.versionNumber) · 数据截至 \(readerDay(publication.dataAsOf))")
                        .font(DesignTokens.Typography.metaNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)

                    Spacer(minLength: 0)
                }
            }

            Text(publication.title)
                .font(DesignTokens.Typography.reportTitle)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .fixedSize(horizontal: false, vertical: true)

            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 8) {
                    if !publication.toc.isEmpty {
                        Menu {
                            ForEach(publication.toc) { entry in
                                Button {
                                    DesignTokens.selectionTick()
                                    withAnimation(.easeInOut(duration: 0.25)) {
                                        proxy.scrollTo(entry.anchor, anchor: .top)
                                    }
                                } label: {
                                    Text(entry.level == 3 ? "  · \(entry.title)" : entry.title)
                                }
                            }
                        } label: {
                            Label("目录", systemImage: "list.bullet")
                                .font(DesignTokens.Typography.pillLabel)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(DesignTokens.Colors.elevated, in: Capsule())
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                        }
                    }

                    if let onSelectVersion, publication.availableVersions.count > 1 {
                        Menu {
                            ForEach(publication.availableVersions) { ver in
                                Button {
                                    DesignTokens.selectionTick()
                                    onSelectVersion(ver.versionNumber)
                                } label: {
                                    if publication.skillId == "valuation" {
                                        Text(ValuationHistory.timestamp(ver.publishedAt, precise: true))
                                    } else {
                                        Text("v\(ver.versionNumber)\(ver.isCurrent ? "（当前）" : "") · \(readerDay(ver.publishedAt))")
                                    }
                                }
                            }
                        } label: {
                            Label(publication.skillId == "valuation" ? "历史" : "v\(publication.versionNumber)", systemImage: "clock.arrow.circlepath")
                                .font(DesignTokens.Typography.pillLabel)
                                .padding(.horizontal, 12)
                                .padding(.vertical, 7)
                                .background(DesignTokens.Colors.elevated, in: Capsule())
                                .frame(minHeight: 44)
                                .contentShape(Rectangle())
                        }
                    }

                    Button {
                        let attachments: [UserChatAttachmentDTO] = publication.ticker.isEmpty
                            ? []
                            : [.init(kind: "ticker", ticker: publication.ticker, label: publication.ticker)]
                        store.askAgent(
                            prompt: "请结合《\(publication.title)》帮我提炼最重要的 3 个判断与核心风险点。",
                            attachments: attachments
                        )
                    } label: {
                        Label("问 Spontra", systemImage: "sparkles")
                            .font(DesignTokens.Typography.pillLabelSelected)
                            .foregroundStyle(DesignTokens.Colors.techBlue)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(DesignTokens.Colors.techBlue.opacity(0.12), in: Capsule())
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)

                    Button {
                        UIPasteboard.general.string = publication.bodyMarkdown
                        copied = true
                        DesignTokens.notifySuccess()
                        store.showToast("已复制研报全文")
                        Task {
                            try? await Task.sleep(for: .seconds(1.6))
                            copied = false
                        }
                    } label: {
                        Label(copied ? "已复制" : "复制", systemImage: copied ? "checkmark" : "doc.on.doc")
                            .font(DesignTokens.Typography.pillLabel)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(DesignTokens.Colors.elevated, in: Capsule())
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }

                    ShareLink(item: publication.bodyMarkdown, subject: Text(publication.title)) {
                        Label("分享", systemImage: "square.and.arrow.up")
                            .font(DesignTokens.Typography.pillLabel)
                            .padding(.horizontal, 12)
                            .padding(.vertical, 7)
                            .background(DesignTokens.Colors.elevated, in: Capsule())
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                }
                .foregroundStyle(DesignTokens.Colors.textPrimary)
            }

            HStack(alignment: .top, spacing: 8) {
                Image(systemName: "info.circle")
                    .font(DesignTokens.Typography.meta)
                    .foregroundStyle(DesignTokens.Colors.financialShift)
                    .padding(.top, 2)
                Text(publication.aiDisclaimer)
                    .font(DesignTokens.Typography.meta)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineSpacing(2.5)
            }
            .padding(11)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DesignTokens.Colors.warningFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.warningBorder, lineWidth: 0.75)
            )

            Divider().overlay(DesignTokens.Colors.hairline)
        }
    }

    @ViewBuilder
    private func blockView(_ block: MarkdownBlock) -> some View {
        switch block {
        case .heading(_, let level, let text):
            if level == 1 {
                EmptyView()
            } else {
                Text(MarkdownBlockParser.safeInlineAttributed(text))
                    .font(level == 2 ? DesignTokens.Typography.reportHeading1 : DesignTokens.Typography.reportHeading2)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .padding(.top, level == 2 ? 12 : 6)
                    .accessibilityAddTraits(.isHeader)
            }

        case .paragraph(_, let text):
            Text(MarkdownBlockParser.safeInlineAttributed(text))
                .font(DesignTokens.Typography.reportBody)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineSpacing(5)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)

        case .blockquote(_, let lines):
            HStack(spacing: 10) {
                RoundedRectangle(cornerRadius: 2)
                    .fill(DesignTokens.Colors.techBlue.opacity(0.7))
                    .frame(width: 3)
                VStack(alignment: .leading, spacing: 6) {
                    ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                        Text(MarkdownBlockParser.safeInlineAttributed(line))
                            .font(DesignTokens.Typography.reportQuote)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .lineSpacing(4)
                    }
                }
            }
            .padding(.vertical, 6)
            .padding(.horizontal, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 8, style: .continuous))

        case .unorderedList(_, let items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { _, item in
                    HStack(alignment: .top, spacing: 8) {
                        Text("•")
                            .font(DesignTokens.Typography.reportBody.weight(.bold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Text(MarkdownBlockParser.safeInlineAttributed(item))
                            .font(DesignTokens.Typography.reportBody)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(4)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

        case .orderedList(_, let items):
            VStack(alignment: .leading, spacing: 8) {
                ForEach(Array(items.enumerated()), id: \.offset) { idx, item in
                    HStack(alignment: .top, spacing: 8) {
                        Text("\(idx + 1).")
                            .font(DesignTokens.Typography.rowValue)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                            .frame(minWidth: 20, alignment: .trailing)
                        Text(MarkdownBlockParser.safeInlineAttributed(item))
                            .font(DesignTokens.Typography.reportBody)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(4)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
            }

        case .codeBlock(_, _, let code):
            ScrollView(.horizontal, showsIndicators: false) {
                Text(code)
                    .font(DesignTokens.Typography.codeBlock)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .padding(12)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

        case .table(_, let headers, let alignments, let rows):
            ScrollView(.horizontal, showsIndicators: true) {
                Grid(alignment: .leading, horizontalSpacing: 0, verticalSpacing: 0) {
                    GridRow {
                        ForEach(Array(headers.enumerated()), id: \.offset) { idx, header in
                            Text(MarkdownBlockParser.safeInlineAttributed(header))
                                .font(DesignTokens.Typography.metaEmphasis)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .multilineTextAlignment(textAlignment(alignments[idx]))
                                .padding(.horizontal, 12)
                                .padding(.vertical, 8)
                                .frame(minWidth: 88, maxWidth: .infinity, alignment: frameAlignment(alignments[idx]))
                        }
                    }
                    .background(DesignTokens.Colors.elevated)

                    ForEach(Array(rows.enumerated()), id: \.offset) { rowIdx, row in
                        Divider().overlay(DesignTokens.Colors.hairline)
                        GridRow {
                            ForEach(Array(row.enumerated()), id: \.offset) { colIdx, cell in
                                Text(MarkdownBlockParser.safeInlineAttributed(cell))
                                    .font(DesignTokens.Typography.metaNumeric)
                                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                                    .multilineTextAlignment(textAlignment(alignments[colIdx]))
                                    .padding(.horizontal, 12)
                                    .padding(.vertical, 8)
                                    .frame(minWidth: 88, maxWidth: .infinity, alignment: frameAlignment(alignments[colIdx]))
                            }
                        }
                        .background(rowIdx.isMultiple(of: 2) ? Color.clear : DesignTokens.Colors.elevated.opacity(0.35))
                    }
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 10, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 10, style: .continuous)
                    .strokeBorder(DesignTokens.Colors.hairline, lineWidth: 0.75)
            )

        case .divider:
            Divider()
                .overlay(DesignTokens.Colors.hairline)
                .padding(.vertical, 6)
        }
    }

    private func textAlignment(_ alignment: HorizontalAlignment) -> TextAlignment {
        switch alignment {
        case .center: .center
        case .trailing: .trailing
        default: .leading
        }
    }

    private func frameAlignment(_ alignment: HorizontalAlignment) -> Alignment {
        switch alignment {
        case .center: .center
        case .trailing: .trailing
        default: .leading
        }
    }
}

struct ResearchPublicationLoaderView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SpontraStore.self) private var store

    let publicationId: String
    var showCloseButton: Bool = true
    var topPadding: CGFloat = 16

    @State private var detail: ResearchPublicationDetailDTO?
    @State private var loading = true
    @State private var errorMessage: String?

    var body: some View {
        NavigationStack {
            Group {
                if loading && detail == nil {
                    StageLoadingRow("正在加载研究报告…", axis: .vertical, verticalPadding: 0)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                } else if let detail {
                    ResearchMarkdownView(
                        publication: detail,
                        onSelectVersion: { ver in
                            Task { await load(version: ver) }
                        },
                        topPadding: topPadding
                    )
                } else {
                    ContentUnavailableView {
                        Label("报告暂不可用", systemImage: "doc.text")
                    } description: {
                        Text(errorMessage ?? "未找到对应研究报告")
                    } actions: {
                        Button("重试") { Task { await load() } }
                    }
                }
            }
            .navigationTitle(detail?.title ?? "研究报告")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if showCloseButton {
                    ToolbarItem(placement: .topBarTrailing) {
                        SheetCloseButton(fallbackTitle: "关闭") { dismiss() }
                    }
                }
            }
        }
        .task(id: publicationId) {
            await load()
        }
    }

    private func load(version: Int? = nil) async {
        loading = true
        errorMessage = nil
        do {
            detail = try await store.loadResearchPublicationDetail(publicationId: publicationId, version: version)
        } catch {
            errorMessage = error.localizedDescription
        }
        loading = false
    }
}
