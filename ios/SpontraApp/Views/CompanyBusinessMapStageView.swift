import SwiftUI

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
                    Label("暂无 \(ticker) 业务分析报告", systemImage: "doc.text.magnifyingglass")
                } description: {
                    Text("该公司的深度商业与护城河研究尚未发布，你可以先浏览财报与管理层动态，或直接让 Spontra 为你梳理核心业务。")
                } actions: {
                    Button {
                        let name = store.selectedCompany?.displayName ?? ticker
                        store.askAgent(
                            prompt: "帮我梳理 \(ticker)（\(name)）的核心商业模式、收入结构、竞争壁垒与主要风险。",
                            attachments: [.init(kind: "ticker", ticker: ticker, label: ticker)],
                            autoSend: true
                        )
                    } label: {
                        Label("让 Spontra 梳理业务", systemImage: "sparkles")
                    }
                    .buttonStyle(.borderedProminent)

                    Button("查看财报与动态") {
                        DesignTokens.selectionTick()
                        store.companySubView = .stream
                    }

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
