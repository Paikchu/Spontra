import SwiftUI

struct ValuationStageView: View {
    @Environment(SpontraStore.self) private var store

    var body: some View {
        ContentUnavailableView {
            Label("公司估值暂未开放", systemImage: "chart.bar.xaxis")
        } description: {
            Text(
                store.selectedTicker.isEmpty
                    ? "选择一家公司后，可在「动态」和「业务」中查看已发布的研究报告。"
                    : "\(store.selectedTicker) 的估值板块尚未上线，请先查看「动态」与「业务」中的最新中文研究报告。"
            )
        } actions: {
            if !store.selectedTicker.isEmpty {
                Button("查看财报与动态") {
                    DesignTokens.selectionTick()
                    store.companySubView = .stream
                }
                .buttonStyle(.borderedProminent)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .padding(.top, DesignTokens.Layout.topSafeClearance)
        .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
    }
}
