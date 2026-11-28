import SwiftUI

enum ResearchStageKind {
    case macro, industry
}

struct ResearchStageView: View {
    @Environment(SpontraStore.self) private var store
    let kind: ResearchStageKind
    @State private var selectedSummary: PublicReportSummaryDTO?

    private var filteredReports: [PublicReportSummaryDTO] {
        switch kind {
        case .macro: store.researchReports.filter { $0.isMacro }
        case .industry: store.researchReports.filter { !$0.isMacro }
        }
    }

    var body: some View {
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 10) {
                if store.isBootstrapping && store.researchReports.isEmpty {
                    loadingRow(kind == .macro ? "正在加载最新宏观报告..." : "正在加载最新行业报告...")
                } else if filteredReports.isEmpty {
                    emptyRow(kind == .macro ? "暂无已发布的宏观报告" : "暂无已发布的行业报告")
                } else {
                    VStack(spacing: 0) {
                        ForEach(filteredReports) { report in
                            Button {
                                selectedSummary = report
                            } label: {
                                researchRow(report)
                            }
                            .buttonStyle(.plain)

                            if report.id != filteredReports.last?.id {
                                Divider().overlay(DesignTokens.Colors.hairline)
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .refreshable {
            await store.refreshAll()
        }
        .sheet(item: $selectedSummary) { summary in
            ResearchReader(summary: summary)
                .environment(store)
                .presentationDragIndicator(.visible)
        }
    }

    private func researchRow(_ report: PublicReportSummaryDTO) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(report.isMacro ? "宏观" : "行业")
                    .font(.caption2.weight(.bold))
                    .foregroundStyle(report.isMacro ? DesignTokens.Colors.techCyan : DesignTokens.Colors.financialUp)

                Text("· \(report.scopeLine)")
                    .font(.caption2)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(1)

                Spacer()

                Text(report.freshnessLabel)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.financialUp)
            }

            Text(report.title)
                .font(.subheadline.weight(.semibold))
                .fontDesign(.serif)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .multilineTextAlignment(.leading)
                .fixedSize(horizontal: false, vertical: true)

            Text(report.summary)
                .font(.footnote)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
                .lineLimit(3)
                .lineSpacing(3)
                .multilineTextAlignment(.leading)

            HStack {
                Text("截至 \(report.shortDate)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textTertiary)

                if report.coverage == "limited" {
                    Text("· 有限样本")
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.financialShift)
                }

                Spacer()

                HStack(spacing: 3) {
                    Text("阅读全文")
                        .font(.caption2.weight(.semibold))
                    Image(systemName: "arrow.up.right")
                        .font(.caption2.weight(.bold))
                }
                .foregroundStyle(DesignTokens.Colors.techCyan)
            }
        }
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
        .accessibilityElement(children: .combine)
    }

    private func loadingRow(_ text: String) -> some View {
        HStack(spacing: 10) {
            ProgressView().tint(DesignTokens.Colors.techCyan)
            Text(text).font(.footnote).foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .padding(.vertical, 16)
    }

    private func emptyRow(_ text: String) -> some View {
        Text(text)
            .font(.footnote)
            .foregroundStyle(DesignTokens.Colors.textSecondary)
            .padding(.vertical, 16)
    }
}

// MARK: - 宏观 / 行业研报全文阅读 Sheet

private struct ResearchReader: View {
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
            .navigationTitle(summary.isMacro ? "宏观报告" : "行业报告")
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
