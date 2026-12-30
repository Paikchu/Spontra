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
    @State private var requestID = UUID()

    private var visibleReport: PrivateResearchReport? {
        guard isCurrent else { return nil }
        if let report, report.id == route.id { return report }
        guard let cached = store.lastPrivateReport, cached.owner == store.normalizedAccountOwner,
              cached.generation == route.generation, cached.report.id == route.id else { return nil }
        return cached.report
    }
    @State private var error: String?
    @State private var retry = 0

    private var isCurrent: Bool {
        store.account.isSignedIn && route.generation == store.account.sessionGeneration
    }

    var body: some View {
        NavigationStack {
            Group {
                if let report = visibleReport {
                    PrivateResearchReader(report: report) {
                        dismiss()
                        store.askAgent(
                            prompt: "针对刚刚的深度研究《\(report.title)》，帮我进一步推演最关键的变量和验证节点。",
                            attachments: []
                        )
                    }
                    .refreshable { await load() }
                    .safeAreaInset(edge: .bottom) {
                        if error != nil {
                            Button("刷新失败，显示上次内容 · 重试") { retry += 1 }
                                .font(.footnote).frame(minHeight: 44)
                        }
                    }
                } else if let error {
                    ContentUnavailableView {
                        Label("暂时无法打开报告", systemImage: "doc.text")
                    } description: {
                        Text(error)
                    } actions: {
                        Button("重试") { retry += 1 }
                            .buttonStyle(.borderedProminent)
                    }
                } else {
                    StageLoadingRow("正在加载深度研究…", axis: .vertical, verticalPadding: 0)
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .navigationTitle("深度研究")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                if let report = visibleReport {
                    ToolbarItem(placement: .topBarLeading) {
                        ShareLink(item: Self.shareText(for: report), subject: Text(report.title)) {
                            Image(systemName: "square.and.arrow.up")
                        }
                        .accessibilityLabel("分享深度研究报告")
                    }
                }
                ToolbarItem(placement: .topBarTrailing) {
                    SheetCloseButton(fallbackTitle: "关闭") { dismiss() }
                }
            }
        }
        .onChange(of: isCurrent, initial: true) { _, current in
            if !current { dismiss() }
        }
        .task(id: retry) { await load() }
    }

    private func load() async {
        guard isCurrent else { return }
        let token = UUID()
        requestID = token
        let owner = store.normalizedAccountOwner
        error = nil
        do {
            let result = try await store.account.fetchPrivateResearch(id: route.id)
            guard token == requestID, isCurrent, !Task.isCancelled, owner == store.normalizedAccountOwner else { return }
            report = result
            if let owner { store.lastPrivateReport = (route.generation, owner, result) }
        } catch {
            guard token == requestID, isCurrent, !Task.isCancelled, owner == store.normalizedAccountOwner else { return }
            switch error {
            case is URLError, ProfileLoginError.http(500...599), ProfileLoginError.serverMessage(500...599, _):
                break
            default:
                report = nil
                if store.lastPrivateReport?.report.id == route.id { store.lastPrivateReport = nil }
            }
            self.error = error.localizedDescription
        }
    }

    private static func shareText(for report: PrivateResearchReport) -> String {
        var lines: [String] = [report.title, "", report.summary]
        for item in report.findings {
            lines.append("")
            lines.append("## \(item.heading)")
            lines.append(item.analysis)
        }
        lines.append("")
        lines.append("## 反面证据：\(report.counterpoint.heading)")
        lines.append(report.counterpoint.analysis)
        lines.append("")
        lines.append("## 后续观察")
        lines.append(report.watch)
        return lines.joined(separator: "\n")
    }
}

private struct PrivateResearchReader: View {
    let report: PrivateResearchReport
    let onFollowUp: () -> Void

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
                if let tests = report.tests, !tests.isEmpty {
                    DisclosureGroup("研究假设与验证方法") {
                        ForEach(tests.indices, id: \.self) { index in
                            let item = tests[index]
                            paragraph(item.claim, item.test + "\n\n推翻条件 · " + item.refute)
                                .frame(maxWidth: .infinity, alignment: .leading)
                                .padding(.top, 12)
                        }
                    }
                    .font(DesignTokens.Typography.rowTitle)
                }
                ForEach(report.findings.indices, id: \.self) { i in
                    finding(report.findings[i], impact: i == report.findings.count - 1 ? report.impact : nil)
                }
                Divider()
                finding(report.counterpoint, prefix: "反面证据")
                paragraph("还有哪些未知", report.unknowns)
                paragraph("后续观察", report.watch)
                if !report.gaps.isEmpty {
                    paragraph("资料缺口", report.gaps.joined(separator: "\n"))
                }
                Button(action: onFollowUp) {
                    HStack(spacing: 8) {
                        Image(systemName: "sparkles")
                            .font(DesignTokens.Typography.metaEmphasis)
                        Text("在对话中继续追问 Spontra")
                            .font(DesignTokens.Typography.ctaLabel)
                        Spacer()
                        Image(systemName: "arrow.up.right")
                            .font(DesignTokens.Typography.meta)
                    }
                    .foregroundStyle(DesignTokens.Colors.techBlue)
                    .padding(.horizontal, 14)
                    .frame(minHeight: 48)
                    .background(DesignTokens.Colors.techBlue.opacity(0.10), in: RoundedRectangle(cornerRadius: 14, style: .continuous))
                }
                .buttonStyle(LiquidGlassPressStyle())

                Text("AI 根据公开资料整理。请结合原文和自身风险承受能力作出判断。")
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

    private func finding(_ finding: PrivateResearchReport.Finding, prefix: String? = nil, impact: PrivateResearchReport.Impact? = nil) -> some View {
        let sources = finding.refs.compactMap { id in report.sources.first { $0.id == id } }
        return VStack(alignment: .leading, spacing: 12) {
            if let prefix {
                Text(prefix)
                    .font(DesignTokens.Typography.sectionEyebrow)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            if let impact {
                PrivateResearchImpact(impact: impact)
            } else {
                paragraph(finding.heading, finding.analysis)
            }
            if !sources.isEmpty {
                DisclosureGroup {
                    ForEach(sources) { source in
                        VStack(alignment: .leading, spacing: 8) {
                            Text("〔\(source.id)〕\(source.sourceLabel)")
                                .font(DesignTokens.Typography.bodyCompactEmphasis)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            if let title = source.title, !title.isEmpty {
                                Text(title)
                                    .font(DesignTokens.Typography.meta)
                                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                            }
                            Text(source.text)
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                                .lineSpacing(3)
                            if let original = source.original {
                                Link(destination: original) {
                                    Label(source.kind == "web" || source.kind == "transcript"
                                          ? "查看来源 · " + (original.host ?? "")
                                          : "查看 SEC 文件 · \(source.filingDate)", systemImage: "arrow.up.right.square")
                                        .font(DesignTokens.Typography.metaEmphasis)
                                        .frame(minHeight: 44)
                                }
                            }
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 10)
                    }
                } label: {
                    Label("核对原文（\(sources.count)）", systemImage: "doc.text.magnifyingglass")
                        .font(DesignTokens.Typography.rowTitle)
                        .frame(minHeight: 44)
                }
                .tint(DesignTokens.Colors.techBlue)
            }
        }
    }
}

private struct PrivateResearchImpact: View {
    let impact: PrivateResearchReport.Impact

    private func display(_ value: Double) -> String {
        value.formatted(.number.precision(.significantDigits(1...6)))
    }

    private func input(_ value: Double, _ reference: Int?) -> String {
        display(value) + (reference.map { "〔\($0)〕" } ?? "（假设）")
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("情景测算 · " + impact.target)
                .font(DesignTokens.Typography.reportHeading1)
                .accessibilityAddTraits(.isHeader)
            Text([impact.horizon + "，" + impact.mechanism, impact.transmission].compactMap { $0 }.joined(separator: "\n\n"))
                .font(DesignTokens.Typography.reportBody)
                .lineSpacing(5)

            VStack(alignment: .leading, spacing: 6) {
                Text(impact.metric + " · " + impact.unit)
                    .font(DesignTokens.Typography.meta)
                Text("\(display(impact.base)) → \(display(impact.stress))")
                    .font(DesignTokens.Typography.reportHeading1.monospacedDigit())
                if let percent = impact.changePct {
                    Text("较基准变化 \(display(percent))%")
                } else {
                    Text("较基准变化 \(display(impact.change)) " + (impact.unit == "%" ? "个百分点" : impact.unit))
                }
            }
            .font(DesignTokens.Typography.bodyCompact)
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(14)
            .background(DesignTokens.Colors.elevated, in: RoundedRectangle(cornerRadius: 14))

            DisclosureGroup("查看计算式和假设") {
                VStack(alignment: .leading, spacing: 12) {
                    Text(impact.metric + " = " + impact.formula).font(.system(.subheadline, design: .monospaced))
                    ForEach(impact.inputs, id: \.key) { variable in
                        VStack(alignment: .leading, spacing: 5) {
                            Text(variable.key + " · " + variable.label + "（" + variable.unit + "）")
                                .font(DesignTokens.Typography.bodyCompactEmphasis)
                            Text(input(variable.base, variable.baseRef) + " → " + input(variable.stress, variable.stressRef))
                                .monospacedDigit()
                            Text(variable.basis).foregroundStyle(DesignTokens.Colors.textSecondary)
                        }
                    }
                }
                .font(DesignTokens.Typography.bodyCompact)
                .frame(maxWidth: .infinity, alignment: .leading)
                .padding(.top, 10)
            }
            .font(DesignTokens.Typography.rowTitle)
            Text((impact.inputs.allSatisfy { $0.baseRef == nil && $0.stressRef == nil }
                  ? "全部输入均为假设，仅展示影响机制。" : "条件测算，不代表公司指引。") + impact.limit)
                .font(DesignTokens.Typography.bodyCompact)
                .foregroundStyle(DesignTokens.Colors.textSecondary)
        }
        .foregroundStyle(DesignTokens.Colors.textPrimary)
    }
}
