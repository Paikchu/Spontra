import SwiftUI

/// 公司业务分析舞台：统一展示 ResearchAgent `business` Skill 发布的中文 Markdown 报告。
struct CompanyBusinessMapStageView: View {
    @Environment(SpontraStore.self) private var store

    let ticker: String

    @State private var publication: ResearchPublicationDetailDTO?
    @State private var isLoading = true
    @State private var errorMessage: String?
    @State private var attempt = 0

    var body: some View {
        Group {
            if isLoading && publication == nil {
                StageLoadingRow("正在加载公司业务分析…", axis: .vertical, verticalPadding: 0)
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let publication {
                ResearchMarkdownView(
                    publication: publication,
                    onSelectVersion: { ver in
                        Task { await load(version: ver) }
                    },
                    topPadding: DesignTokens.Layout.topSafeClearance + 8
                )
                .refreshable {
                    await load()
                }
            } else if let errorMessage {
                ContentUnavailableView {
                    Label("公司业务加载失败", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(errorMessage)
                } actions: {
                    Button("重试") { attempt += 1 }
                }
            } else {
                ContentUnavailableView {
                    Label("暂无公司业务分析报告", systemImage: "doc.text.magnifyingglass")
                } description: {
                    Text("开启该公司业务分析任务后，系统会自动生成并发布中文 Markdown 商业与护城河研究报告。")
                } actions: {
                    Button("刷新") { attempt += 1 }
                }
            }
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
        .task(id: "\(ticker):\(attempt)") {
            await load()
        }
    }

    private func load(version: Int? = nil) async {
        isLoading = true
        errorMessage = nil
        do {
            if let version, let current = publication {
                publication = try await store.loadResearchPublicationDetail(
                    publicationId: current.publicationId,
                    version: version
                )
            } else {
                publication = try await store.loadLatestBusinessPublication(ticker: ticker)
            }
        } catch {
            if !Task.isCancelled {
                errorMessage = error.localizedDescription
            }
        }
        isLoading = false
    }
}
