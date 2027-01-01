import SwiftUI

struct CompanyBusinessMapStageView: View {
    @Environment(SpontraStore.self) private var store

    let ticker: String

    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let page = store.researchPage(.business(ticker))
        let padding = DesignTokens.Layout.topSafeClearance + 8
        Group {
            if let publication = page.document {
                ResearchMarkdownView(publication: publication, topPadding: padding)
                    .refreshable { await page.load(force: true) }
                    .cachedReportNotice(page)
            } else if let errorMessage = page.error {
                ContentUnavailableView {
                    Label("公司业务加载失败", systemImage: "wifi.exclamationmark")
                } description: {
                    Text(errorMessage)
                } actions: {
                    Button("重试") { Task { await page.load(force: true) } }
                }
            } else if page.missing {
                ContentUnavailableView {
                    Label("暂无 \(ticker) 业务分析报告", systemImage: "doc.text.magnifyingglass")
                } description: {
                    Text("该公司的深度商业与护城河研究尚未发布，你可以先浏览财报与管理层动态，或直接让 Spontra 为你梳理核心业务。")
                } actions: {
                    Button {
                        let name = store.selectedCompany?.displayName ?? ticker
                        store.askAgent(
                            prompt: "帮我梳理 \(ticker)（\(name)）的核心商业模式、收入结构、竞争壁垒与主要风险。",
                            attachments: [.init(kind: "ticker", ticker: ticker, label: ticker)]
                        )
                    } label: {
                        Label("让 Spontra 梳理业务", systemImage: "sparkles")
                    }
                    .buttonStyle(.borderedProminent)

                    Button("查看财报与动态") {
                        DesignTokens.selectionTick()
                        store.companySubView = .stream
                    }

                    Button("刷新") { Task { await page.load(force: true) } }
                }
            } else {
                ReportPlaceholder(topPadding: padding)
            }
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
        .task(id: ObjectIdentifier(page)) { await page.load() }
        .onChange(of: scenePhase) { _, phase in
            if phase == .active && store.companySubView == .businessMap {
                Task { await page.load() }
            }
        }
    }
}
