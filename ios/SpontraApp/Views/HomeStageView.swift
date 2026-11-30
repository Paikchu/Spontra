import SwiftUI

/// 主页舞台：与侧边栏「宏观」「行业」同级。
/// 后续将按需动态呈现宏观事件与行业事件更新，以及用户持仓的风控数据；当前保持留空架构。
struct HomeStageView: View {
    @Environment(SpontraStore.self) private var store

    var body: some View {
        ScrollView(showsIndicators: false) {
            // 预留：1）宏观与行业动态更新；2）用户持仓风控数据（当前尚无持仓数据，暂留空）
            LazyVStack(alignment: .leading, spacing: DesignTokens.Layout.cardSpacing) {
                EmptyView()
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.bottomSafeClearance)
        }
        .background(DesignTokens.Colors.canvas)
        .refreshable {
            await store.refreshAll()
        }
    }
}
