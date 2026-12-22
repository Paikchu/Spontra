import SwiftUI

// MARK: - 宏观 / 行业研报全文阅读 Sheet

struct ResearchReader: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let summary: PublicReportSummaryDTO

    @State private var position = ScrollPosition(idType: Int.self)
    @State private var blocks: [Paragraph] = []
    @State private var isLoading = true
    @State private var failed = false
    @State private var attempt = 0

    private struct Paragraph: Identifiable {
        let id: Int
        let level: Int
        let text: String
    }

    var body: some View {
        NavigationStack {
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 14) {
                    Text("截至 \(summary.shortDate)").font(.subheadline).foregroundStyle(.secondary)
                    Text(summary.title).font(.title2.bold()).accessibilityAddTraits(.isHeader)
                    Text(summary.summary).font(.body)
                    Divider()

                    if isLoading {
                        ProgressView("正在加载正文")
                    } else if failed {
                        Button("正文加载失败，重试") { attempt += 1 }
                    } else if blocks.isEmpty {
                        Text("暂无已发布正文")
                    }
                    ForEach(blocks) { block in
                        if block.level > 0 {
                            Text(block.text)
                                .font(block.level <= 2 ? .title3.bold() : .headline)
                                .accessibilityAddTraits(.isHeader)
                                .padding(.top, 6)
                        } else {
                            Text((try? AttributedString(markdown: block.text, options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace))) ?? AttributedString(block.text))
                                .font(.body)
                                .lineSpacing(4)
                        }
                    }
                }
                .scrollTargetLayout()
                .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
                .padding(.horizontal, 20)
                .padding(.vertical, 16)
                .frame(maxWidth: .infinity)
            }
            .scrollPosition($position)
            .background(DesignTokens.Colors.canvas)
            .navigationTitle(summary.researchKind.reportTitle)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("关闭") { dismiss() }
                }
                if !blocks.isEmpty {
                    ToolbarItem(placement: .primaryAction) {
                        Menu("目录", systemImage: "list.bullet") {
                            Button("文末") { position.scrollTo(edge: .bottom) }
                            ForEach(blocks.filter { (1...2).contains($0.level) }) { heading in
                                Button(heading.text) { position.scrollTo(id: heading.id, anchor: .top) }
                            }
                        }
                    }
                }
            }
        }
        .task(id: attempt) {
            isLoading = true
            let detail = await store.loadResearchDetail(for: summary)
            failed = detail == nil
            blocks = paragraphs(detail?.bodyMarkdown ?? "")
            isLoading = false
        }
    }

    private func paragraphs(_ markdown: String) -> [Paragraph] {
        var result: [Paragraph] = []
        var lines: [String] = []
        func flush() {
            if !lines.isEmpty {
                result.append(Paragraph(id: result.count, level: 0, text: lines.joined(separator: "\n")))
                lines.removeAll(keepingCapacity: true)
            }
        }
        for raw in markdown.components(separatedBy: .newlines) {
            let line = raw.trimmingCharacters(in: .whitespaces)
            let level = line.prefix(while: { $0 == "#" }).count
            if line.isEmpty {
                flush()
            } else if (1...6).contains(level), line.dropFirst(level).first == " " {
                flush()
                result.append(Paragraph(id: result.count, level: level, text: String(line.dropFirst(level + 1))))
            } else {
                lines.append(raw)
            }
        }
        flush()
        return result
    }
}
