import SwiftUI

/// 估值分析模块暂未开放：保留干净空占位视图，不加载任何旧估值数据。
struct ValuationStageView: View {
    @Environment(SpontraStore.self) private var store

    var body: some View {
        ContentUnavailableView {
            Label("公司估值暂未开放", systemImage: "chart.bar.xaxis")
        } description: {
            Text(
                store.selectedTicker.isEmpty
                    ? "估值板块尚未上线，后续将以独立研究能力重新开放。"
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
