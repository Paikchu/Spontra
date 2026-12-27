import SwiftUI

struct PrivateResearchRoute: Identifiable {
    let id: String
    let generation: Int
}

struct PrivateResearchView: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(SpontraStore.self) private var store
    let route: PrivateResearchRoute
    @State private var report: PrivateResearchReport?
    @State private var error: String?
    @State private var retry = 0

    private var isCurrent: Bool {
        store.account.isSignedIn && route.generation == store.account.sessionGeneration
    }

    var body: some View {
        NavigationStack {
            Group {
                if isCurrent, let report {
                    PrivateResearchReader(report: report)
                } else if let error {
                    ContentUnavailableView {
                        Label("暂时无法打开报告", systemImage: "doc.text")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("重试") { retry += 1 }
                    }
                } else {
                    StageLoadingRow("正在加载深度研究…", axis: .vertical, verticalPadding: 0)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationTitle("深度研究")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .topBarLeading) {
                    Button("关闭") { dismiss() }
                }
            }
        }
        .onChange(of: isCurrent, initial: true) { _, current in
            if !current { dismiss() }
        }
        .task(id: retry) {
            guard isCurrent else { return }
            error = nil
            do {
                let result = try await store.account.fetchPrivateResearch(id: route.id)
                guard isCurrent, !Task.isCancelled else { return }
                report = result
            } catch {
                guard isCurrent, !Task.isCancelled else { return }
                self.error = error.localizedDescription
            }
        }
    }
}

private struct PrivateResearchReader: View {
    let report: PrivateResearchReport

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 24) {
                VStack(alignment: .leading, spacing: 10) {
                    Text(report.title)
                        .font(DesignTokens.Typography.reportTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    Text("资料截至 \(FinanceFormat.isoDay(report.asOf)) · \(report.sources.count) 处原文")
                        .font(DesignTokens.Typography.metaNumeric)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Text(report.summary)
                        .font(DesignTokens.Typography.reportSummary)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineSpacing(5)
                }
                ForEach(report.findings.indices, id: \.self) { i in
                    finding(report.findings[i])
                }
                Divider()
                finding(report.counterpoint, prefix: "反面证据")
                paragraph("还有哪些未知", report.unknowns)
                paragraph("后续观察", report.watch)
                if !report.gaps.isEmpty {
                    paragraph("资料缺口", report.gaps.joined(separator: "\n"))
                }
                Text("AI 根据公开申报整理。请结合原文和自身风险承受能力作出判断。")
                    .font(DesignTokens.Typography.meta)
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }
            .frame(maxWidth: 680, alignment: .leading)
            .padding(.horizontal, 22)
            .padding(.vertical, 24)
            .frame(maxWidth: .infinity)
            .textSelection(.enabled)
        }
        .background(DesignTokens.Colors.canvas)
    }

    private func paragraph(_ heading: String, _ text: String) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            Text(heading)
                .font(DesignTokens.Typography.reportHeading1)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .accessibilityAddTraits(.isHeader)
            Text(text)
                .font(DesignTokens.Typography.reportBody)
                .foregroundStyle(DesignTokens.Colors.textPrimary)
                .lineSpacing(5)
        }
    }

    private func finding(_ finding: PrivateResearchReport.Finding, prefix: String? = nil) -> some View {
        let sources = finding.refs.compactMap { id in report.sources.first { $0.id == id } }
        return VStack(alignment: .leading, spacing: 12) {
            if let prefix {
                Text(prefix)
                    .font(DesignTokens.Typography.sectionEyebrow)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            paragraph(finding.heading, finding.analysis)
            if !sources.isEmpty {
                DisclosureGroup {
                    ForEach(sources) { source in
                        VStack(alignment: .leading, spacing: 8) {
                            Text("〔\(source.id)〕\(source.ticker) · \(source.form) · \(source.reportDate)")
                                .font(DesignTokens.Typography.bodyCompactEmphasis)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            Text(source.text)
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineSpacing(3)
                            if let original = source.original {
                                Link(destination: original) {
                                    Label("查看 SEC 文件 · \(source.filingDate)", systemImage: "arrow.up.right.square")
                                        .font(DesignTokens.Typography.metaEmphasis)
                                        .frame(minHeight: 40)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 10)
                    }
                } label: {
                    Label("核对原文（\(sources.count)）", systemImage: "doc.text.magnifyingglass")
                        .font(DesignTokens.Typography.rowTitle)
                        .frame(minHeight: 36)
                }
                .tint(DesignTokens.Colors.techBlue)
            }
        }
    }
}
