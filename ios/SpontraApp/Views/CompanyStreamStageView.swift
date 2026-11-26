import SwiftUI
import WebKit

struct CompanyStreamStageView: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.verticalSizeClass) private var verticalSizeClass
    @Environment(\.dynamicTypeSize) private var typeSize
    @State private var enabledCategories: Set<StreamFilterCategory> = [.reports, .management]
    @State private var selectedItem: CompanyStreamItem?
    @State private var sheetDetent: PresentationDetent = .medium

    private func adaptiveRow<Content: View>(spacing: CGFloat, @ViewBuilder content: () -> Content) -> some View {
        let layout = typeSize.isAccessibilitySize
            ? AnyLayout(VStackLayout(alignment: .leading, spacing: spacing))
            : AnyLayout(HStackLayout(alignment: .firstTextBaseline, spacing: spacing))
        return layout { content() }
    }

    var body: some View {
        ScrollView(showsIndicators: false) {
            LazyVStack(alignment: .leading, spacing: 14) {
                // 1. 公司核心数据条（去卡片化，直接平铺于画布，用细分隔线界定层次）
                if let company = store.selectedCompany {
                    companyOverviewSection(company)
                    Divider().overlay(DesignTokens.Colors.hairline)
                }

                if let report = store.latestPeriodicReport {
                    Button {
                        selectedItem = report
                    } label: {
                        Label("最新财报 · \(report.quarterHeading)", systemImage: "doc.text")
                            .font(.subheadline.weight(.semibold))
                            .frame(minHeight: 44)
                    }
                    .tint(DesignTokens.Colors.techCyan)
                }

                // 2. 多选过滤胶囊：✓ 财报 | ✓ 管理层动态（紧凑尺寸）
                adaptiveRow(spacing: 8) {
                    ForEach(StreamFilterCategory.allCases) { category in
                        let isOn = enabledCategories.contains(category)
                        Button {
                            toggleCategory(category)
                        } label: {
                            HStack(spacing: 4) {
                                if isOn {
                                    Image(systemName: "checkmark")
                                        .font(.system(size: 10, weight: .bold))
                                }
                                Text(category.label)
                                    .font(.caption.weight(.medium))
                            }
                            .foregroundStyle(
                                isOn
                                    ? DesignTokens.Colors.textPrimary
                                    : DesignTokens.Colors.textSecondary
                            )
                            .padding(.horizontal, 12)
                            .padding(.vertical, 5)
                            .frame(minHeight: 30)
                            .liquidGlass(
                                Capsule(),
                                tint: isOn ? DesignTokens.Colors.techBlue.opacity(0.32) : nil
                            )
                        }
                        .accessibilityAddTraits(isOn ? .isSelected : [])
                        .buttonStyle(LiquidGlassPressStyle())
                    }
                }
                .padding(.top, 2)

                // 3. 按网页同款时间线渲染：同财季定期财报与业绩 8-K 成组，其余事件按披露日倒序排列
                ForEach([CompanyFeed.filings, .events], id: \.self) { feed in
                    switch store.phase(feed) {
                    case .failed:
                        CompanyFeedFailure(feed: feed)
                    case .loading, nil:
                        if !store.hasCachedData(feed) { loadingRow("正在加载\(feed.rawValue)…") }
                    case .ready:
                        if !store.hasCachedData(feed) { emptyRow("暂无已发布的\(feed.rawValue)") }
                    }
                }
                if !store.currentStreamBlocks.isEmpty {
                    VStack(alignment: .leading, spacing: 0) {
                        ForEach(store.currentStreamBlocks) { block in
                            switch block {
                            case .quarter(_, let heading, let periodEnd, let items):
                                let visible = items.filter { enabledCategories.contains($0.category) }
                                if !visible.isEmpty {
                                    quarterSectionView(
                                        quarterHeading: heading,
                                        periodEndLabel: periodEnd,
                                        items: visible
                                    )
                                    Divider()
                                        .overlay(DesignTokens.Colors.hairline)
                                        .padding(.top, 4)
                                }
                            case .insiderDay(let day, let trades):
                                if enabledCategories.contains(.management) {
                                    DisclosureGroup {
                                        ForEach(trades) { trade in
                                            streamItemRow(trade)
                                        }
                                    } label: {
                                        Text("\(FinanceFormat.dotDate(day)) · \(trades.count) 条内部人交易")
                                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                                            .font(.subheadline.weight(.semibold))
                                            .frame(minHeight: 44, alignment: .leading)
                                    }
                                    Divider()
                                }
                            case .standalone(let item):
                                if enabledCategories.contains(item.category) {
                                    streamItemRow(item)
                                    Divider()
                                        .overlay(DesignTokens.Colors.hairline)
                                        .padding(.leading, 28)
                                }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: DesignTokens.Layout.readingWidth, alignment: .leading)
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
            .frame(maxWidth: .infinity)
            .padding(.top, DesignTokens.Layout.topSafeClearance)
            .padding(.bottom, DesignTokens.Layout.companyDockClearance)
        }
        .modifier(CompanyStageRefresh())
        .overlay(alignment: .bottom) {
            // iOS 26/27 悬浮 Sheet 底部有微弱圆角间隙，弹窗开启时遮蔽最底缘避免底层文字漏出
            DesignTokens.Colors.canvas
                .frame(height: 44)
                .ignoresSafeArea(edges: .bottom)
                .opacity(selectedItem != nil ? 1 : 0)
                .animation(.easeOut(duration: 0.18), value: selectedItem != nil)
                .allowsHitTesting(false)
        }
        .sheet(item: $selectedItem) { item in
            CompanyStreamDetailSheet(
                ticker: store.selectedTicker,
                item: item,
                isExpanded: verticalSizeClass == .compact || sheetDetent == .large
            )
            .environment(store)
            .presentationDetents([.medium, .large], selection: $sheetDetent)
            .presentationDragIndicator(.visible)
            .presentationBackground(DesignTokens.Colors.canvas)
            .presentationBackgroundInteraction(.disabled)
            .presentationContentInteraction(.scrolls)
        }
        .onChange(of: selectedItem?.id) { _, newValue in
            if newValue != nil {
                sheetDetent = ProcessInfo.processInfo.arguments.contains("-expandArticle") ? .large : .medium
            }
        }
        .onChange(of: store.currentStreamBlocks.count) { _, _ in
            openArticleIfRequested()
        }
        .onAppear {
            openArticleIfRequested()
        }
    }

    private func openArticleIfRequested() {
        guard selectedItem == nil else { return }
        let args = ProcessInfo.processInfo.arguments
        let allItems = store.currentStreamBlocks.flatMap(\.items)
        if let idx = args.firstIndex(of: "-openAccession"), idx + 1 < args.count {
            let target = args[idx + 1]
            if let match = allItems.first(where: { $0.accessionNumber == target }) {
                selectedItem = match
            }
            return
        }
        if args.contains("-openFirstArticle"),
           let first = allItems.first(where: { $0.accessionNumber != nil }) {
            selectedItem = first
        }
    }

    private func companyOverviewSection(_ company: HomeCompanyDTO) -> some View {
        VStack(alignment: .leading, spacing: 10) {
            adaptiveRow(spacing: 4) {
                Text(company.name)
                    .font(.caption2.weight(.medium))
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .lineLimit(typeSize.isAccessibilitySize ? nil : 1)
                if !typeSize.isAccessibilitySize { Spacer() }
                Text(company.formattedFiscalLabel)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textTertiary)
            }

            adaptiveRow(spacing: 16) {
                VStack(alignment: .leading, spacing: 2) {
                    Text("单季营收")
                        .font(.caption2)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    adaptiveRow(spacing: 4) {
                        Text(FinanceFormat.compactMoney(company.revenue?.value, currency: company.revenue?.currency ?? "USD"))
                            .font(.headline.weight(.bold).monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                        if let yoy = company.revenue?.yoyPct {
                            Text(FinanceFormat.signedPercent(yoy))
                                .font(.caption2.weight(.semibold).monospacedDigit())
                                .foregroundStyle(yoy >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                        }
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)

                if let om = company.operatingMargin {
                    VStack(alignment: .leading, spacing: 2) {
                        Text("营业利润率")
                            .font(.caption2)
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        adaptiveRow(spacing: 4) {
                            Text(String(format: "%.1f%%", om.pct))
                                .font(.headline.weight(.bold).monospacedDigit())
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                            if let ago = om.yearAgoPct {
                                let diff = om.pct - ago
                                Text("\(diff >= 0 ? "+" : "−")\(String(format: "%.1f", abs(diff))) pts")
                                    .font(.caption2.weight(.semibold).monospacedDigit())
                                    .foregroundStyle(diff >= 0 ? DesignTokens.Colors.financialUp : DesignTokens.Colors.financialDown)
                            }
                        }
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                }
            }

            if let topFinding = company.topFindings?.first {
                HStack(alignment: .top, spacing: 7) {
                    Circle()
                        .fill(topFinding.kind == "risk" ? DesignTokens.Colors.financialDown : DesignTokens.Colors.techCyan)
                        .frame(width: 5, height: 5)
                        .padding(.top, 5)
                    Text(topFinding.title)
                        .font(.footnote)
                        .fontDesign(.serif)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(typeSize.isAccessibilitySize ? nil : 2)
                        .lineSpacing(2)
                }
                .padding(.top, 2)
            }
        }
        .padding(.vertical, 4)
    }

    private func quarterSectionView(
        quarterHeading: String,
        periodEndLabel: String,
        items: [CompanyStreamItem]
    ) -> some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text(quarterHeading)
                    .font(.footnote.weight(.bold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                Text("截至 \(periodEndLabel)")
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
            }
            .padding(.top, 10)
            .padding(.bottom, 2)

            VStack(spacing: 0) {
                ForEach(items) { item in
                    streamItemRow(item)

                    if item.id != items.last?.id {
                        Divider()
                            .overlay(DesignTokens.Colors.hairline)
                            .padding(.leading, 28)
                    }
                }
            }
        }
    }

    private func streamItemRow(_ item: CompanyStreamItem) -> some View {
        Button {
            selectedItem = item
        } label: {
            HStack(alignment: .top, spacing: 10) {
                Image(systemName: item.iconName)
                    .font(.system(size: 14, weight: .regular))
                    .foregroundStyle(
                        item.isNegativeSignal
                            ? DesignTokens.Colors.textSecondary
                            : DesignTokens.Colors.textPrimary
                    )
                    .frame(width: 18, alignment: .center)
                    .padding(.top, 2)

                VStack(alignment: .leading, spacing: 3) {
                    Text(item.title)
                        .font(.subheadline.weight(.medium))
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .multilineTextAlignment(.leading)
                        .lineLimit(2)

                    Text(item.metaLine)
                        .font(.caption2.monospacedDigit())
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                        .lineLimit(1)
                }
                Spacer(minLength: 4)
            }
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func toggleCategory(_ category: StreamFilterCategory) {
        DesignTokens.selectionTick()
        if enabledCategories.contains(category) {
            if enabledCategories.count > 1 {
                enabledCategories.remove(category)
            }
        } else {
            enabledCategories.insert(category)
        }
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

struct CompanyStreamDetailSheet: View {
    @Environment(SpontraStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @Environment(\.colorScheme) private var colorScheme
    let ticker: String
    let item: CompanyStreamItem
    let isExpanded: Bool

    @State private var detail: FilingDetailAPIResponse?
    @State private var isLoadingArticle = false

    var body: some View {
        ZStack(alignment: .topLeading) {
            DesignTokens.Colors.canvas.ignoresSafeArea()

            if isLoadingArticle {
                VStack(spacing: 10) {
                    ProgressView().tint(DesignTokens.Colors.techCyan)
                    Text("正在加载线上文章...")
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if let artifact = detail?.artifact, let html = artifact.html, !html.isEmpty {
                ArtifactWebView(
                    html: html,
                    css: artifact.css ?? "",
                    lang: artifact.lang ?? "zh-CN",
                    metaLine: item.metaLine,
                    edgarUrl: item.edgarUrl,
                    isDark: colorScheme == .dark,
                    topPadding: isExpanded ? 64 : 22
                )
                .ignoresSafeArea(edges: .bottom)
            } else {
                fallbackScrollContent
            }

            // 全屏详情使用返回按钮，半屏详情使用系统拖动条。
            Button {
                dismiss()
            } label: {
                Image(systemName: "chevron.left")
                    .font(.system(size: 15, weight: .semibold))
                    .foregroundStyle(DesignTokens.Colors.textPrimary)
                    .frame(width: 38, height: 38)
                    .liquidGlass(Circle())
            }
            .buttonStyle(LiquidGlassPressStyle())
            .accessibilityLabel("返回")
            .padding(.leading, 16)
            .padding(.top, 14)
            .opacity(isExpanded ? 1 : 0)
            .scaleEffect(isExpanded ? 1.0 : 0.84)
            .blur(radius: isExpanded ? 0 : 6)
            .allowsHitTesting(isExpanded)
        }
        .animation(DesignTokens.Motion.transitionSpring, value: isExpanded)
        .task(id: item.id) {
            guard let accession = item.accessionNumber else { return }
            isLoadingArticle = true
            detail = await store.loadFilingDetail(ticker: ticker, accession: accession)
            isLoadingArticle = false
        }
    }

    private var fallbackScrollContent: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(item.metaLine)
                    .font(.caption2.monospacedDigit())
                    .foregroundStyle(DesignTokens.Colors.textSecondary)

                Text(item.title)
                    .font(.headline.weight(.bold))
                    .fontDesign(.serif)
                    .foregroundStyle(DesignTokens.Colors.textPrimary)

                Divider().overlay(DesignTokens.Colors.hairline)

                if let reportMarkdown = detail?.filing?.summary?.report, !reportMarkdown.isEmpty {
                    Text(reportMarkdown)
                        .font(.footnote)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineSpacing(4)
                } else {
                    VStack(alignment: .leading, spacing: 8) {
                        Text("披露摘要")
                            .font(.caption2.weight(.semibold))
                            .foregroundStyle(DesignTokens.Colors.textSecondary)
                        Text(item.detailBody)
                            .font(.footnote)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .lineSpacing(4)
                        Text(item.sourceLabel)
                            .font(.caption2.monospacedDigit())
                            .foregroundStyle(DesignTokens.Colors.textTertiary)
                    }
                }

                if let raw = item.edgarUrl, let url = URL(string: raw) {
                    Link(destination: url) {
                        HStack {
                            Image(systemName: "safari")
                            Text("在 SEC EDGAR 查看原始文件")
                                .font(.footnote.weight(.semibold))
                            Spacer()
                            Image(systemName: "arrow.up.right")
                                .font(.caption2.weight(.bold))
                        }
                        .foregroundStyle(.white)
                        .padding(.horizontal, 14)
                        .frame(height: 42)
                        .background(DesignTokens.Colors.techBlue, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
                    }
                    .padding(.top, 4)
                }
            }
            .padding(.horizontal, 20)
            .padding(.top, isExpanded ? 64 : 22)
            .padding(.bottom, 32)
        }
        .background(DesignTokens.Colors.canvas.ignoresSafeArea())
    }
}

// MARK: - 线上 HTML 文章 WebKit 渲染器（完整复用 Web 端 artifact-frame 的 tokens.css + frame.css + artifact.css，还原指标网格、表格与 SVG 图表）

private struct ArtifactWebView: UIViewRepresentable {
    let html: String
    let css: String
    let lang: String
    let metaLine: String
    let edgarUrl: String?
    let isDark: Bool
    let topPadding: CGFloat

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let webView = WKWebView(frame: .zero, configuration: config)
        webView.navigationDelegate = context.coordinator
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.scrollView.showsVerticalScrollIndicator = false
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.overrideUserInterfaceStyle = isDark ? .dark : .light
        context.coordinator.loadIfNeeded(
            webView: webView,
            html: html,
            css: css,
            lang: lang,
            metaLine: metaLine,
            edgarUrl: edgarUrl,
            isDark: isDark,
            topPadding: topPadding
        )
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        webView.overrideUserInterfaceStyle = isDark ? .dark : .light
        context.coordinator.loadIfNeeded(
            webView: webView,
            html: html,
            css: css,
            lang: lang,
            metaLine: metaLine,
            edgarUrl: edgarUrl,
            isDark: isDark,
            topPadding: topPadding
        )
        context.coordinator.syncPresentation(webView: webView, isDark: isDark, topPadding: topPadding)
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        private var loadedKey: String?
        private var lastIsDark: Bool?
        private var lastTopPadding: CGFloat?

        func loadIfNeeded(
            webView: WKWebView,
            html: String,
            css: String,
            lang: String,
            metaLine: String,
            edgarUrl: String?,
            isDark: Bool,
            topPadding: CGFloat
        ) {
            let key = "\(html.hashValue):\(css.hashValue):\(metaLine)"
            guard loadedKey != key else { return }
            loadedKey = key
            lastIsDark = isDark
            lastTopPadding = topPadding
            let doc = Self.buildDocument(
                html: html,
                css: css,
                lang: lang,
                metaLine: metaLine,
                edgarUrl: edgarUrl,
                isDark: isDark,
                topPadding: topPadding
            )
            webView.loadHTMLString(doc, baseURL: nil)
        }

        func syncPresentation(webView: WKWebView, isDark: Bool, topPadding: CGFloat) {
            guard lastIsDark != isDark || lastTopPadding != topPadding else { return }
            lastIsDark = isDark
            lastTopPadding = topPadding
            let js = """
            (() => {
              document.documentElement.classList.toggle('dark', \(isDark ? "true" : "false"));
              document.documentElement.classList.toggle('light', \(isDark ? "false" : "true"));
              document.documentElement.style.setProperty('--ios-top-pad', '\(Int(topPadding))px');
            })();
            """
            webView.evaluateJavaScript(js, completionHandler: nil)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            #if DEBUG
            let args = ProcessInfo.processInfo.arguments
            if let idx = args.firstIndex(of: "-articleScrollY"),
               idx + 1 < args.count,
               let y = Double(args[idx + 1]), y > 0 {
                webView.evaluateJavaScript("window.scrollTo(0, \(y));", completionHandler: nil)
            }
            #endif
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.navigationType == .linkActivated,
               let url = action.request.url,
               url.scheme == "https" || url.scheme == "http" {
                _ = await UIApplication.shared.open(url)
                return .cancel
            }
            return .allow
        }

        private static func escapeHTML(_ text: String) -> String {
            text
                .replacingOccurrences(of: "&", with: "&amp;")
                .replacingOccurrences(of: "<", with: "&lt;")
                .replacingOccurrences(of: ">", with: "&gt;")
                .replacingOccurrences(of: "\"", with: "&quot;")
        }

        private static func buildDocument(
            html: String,
            css: String,
            lang: String,
            metaLine: String,
            edgarUrl: String?,
            isDark: Bool,
            topPadding: CGFloat
        ) -> String {
            let safeLang = lang.filter { $0.isLetter || $0 == "-" }
            let themeClass = isDark ? "dark" : "light"
            let escapedMeta = escapeHTML(metaLine)
            let edgarFooter: String
            if let edgarUrl, !edgarUrl.isEmpty {
                edgarFooter = """
                <footer class="ios-edgar-footer">
                  <a href="\(escapeHTML(edgarUrl))">在 SEC EDGAR 查看原始申报 ↗</a>
                </footer>
                """
            } else {
                edgarFooter = ""
            }

            return """
            <!doctype html>
            <html lang="\(safeLang.isEmpty ? "zh-CN" : safeLang)" class="\(themeClass)" style="--ios-top-pad:\(Int(topPadding))px;">
            <head>
              <meta charset="UTF-8">
              <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
              <meta name="color-scheme" content="light dark">
              <style id="spontra-tokens-and-frame">
              \(Self.webFrameStyles)
              </style>
              <style id="artifact-css">
              \(css)
              </style>
            </head>
            <body>
              <main class="ios-article-shell">
                <div class="ios-article-meta">\(escapedMeta)</div>
                \(html)
                \(edgarFooter)
              </main>
              <script>
              \(Self.webFrameScript)
              </script>
            </body>
            </html>
            """
        }

        /// 与 Web 端 `apps/business-site/src/tokens.css` + `apps/business-site/src/artifact-frame/frame.css` 同源的样式定义
        private static let webFrameStyles = """
        :root {
          color-scheme: dark;
          --report-measure: 760px;
          --background: #000000;
          --surface: #0d0d0d;
          --surface-raised: #161616;
          --border: #2a2a2a;
          --hairline: #ffffff14;
          --foreground: #ededed;
          --muted-foreground: #a1a1a1;
          --faint: #8b8b8b;
          --grid: #666666;
          --fill: #141414;
          --card: #0d0d0d;
          --brand: #eff457;
          --sp-accent: #eff457;
          --focus-ring: #eff457;
          --up: #79d9cd;
          --loss: #f08e83;
          --chart-1: #93b799;
          --chart-2: #79d9cd;
          --chart-3: #e8b777;
          --chart-4: #96aeca;
          --biz-0: #7d8f88;
          --biz-1: #4489e0;
          --biz-2: #d2578c;
          --biz-3: #8a7ae8;
          --biz-4: #2ea6b8;
          --sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", system-ui, sans-serif;
          --mono: ui-monospace, "SF Mono", Menlo, monospace;
          --display: "New York", "Songti SC", "STSong", Georgia, serif;
        }
        :root.light {
          color-scheme: light;
          --background: #f3f5f2;
          --surface: #ffffff;
          --surface-raised: #ffffff;
          --border: #dbe3dd;
          --hairline: #0b1f1a12;
          --foreground: #13231f;
          --muted-foreground: #55685f;
          --faint: #606d68;
          --grid: #74827c;
          --fill: #e9efea;
          --card: #ffffff;
          --brand: #5e6510;
          --sp-accent: #5e6510;
          --focus-ring: #0e8b7c;
          --up: #096b5f;
          --loss: #a33d34;
          --chart-1: #637f9e;
          --chart-2: #0e8b7c;
          --chart-3: #b96a26;
          --chart-4: #68875d;
          --biz-0: #8a9a93;
          --biz-1: #2a78d6;
          --biz-2: #c44b80;
          --biz-3: #6a58d0;
          --biz-4: #1a8cab;
        }
        :root, :root.light {
          --card-foreground: var(--foreground);
          --popover: var(--surface-raised);
          --popover-foreground: var(--foreground);
          --primary: var(--brand);
          --primary-foreground: var(--background);
          --secondary: var(--fill);
          --secondary-foreground: var(--foreground);
          --muted: var(--fill);
          --accent: var(--fill);
          --accent-foreground: var(--foreground);
          --destructive: var(--loss);
          --input: var(--border);
          --ring: var(--focus-ring);
          --chart-5: var(--biz-0);
          --gain: var(--up);
          --gain-soft: color-mix(in srgb, var(--up) 16%, transparent);
          --loss-soft: color-mix(in srgb, var(--loss) 16%, transparent);
          --caution: var(--chart-3);
          --caution-soft: color-mix(in srgb, var(--chart-3) 16%, transparent);
          --brand-soft: color-mix(in srgb, var(--brand) 16%, transparent);
          --sp-accent-soft: color-mix(in srgb, var(--sp-accent) 20%, transparent);
          --radius: 10px;
          --font-sans: var(--sans);
        }

        html, body {
          margin: 0;
          padding: 0;
          background: var(--background);
          color: var(--foreground);
          font: 15px/1.7 var(--sans);
          -webkit-font-smoothing: antialiased;
          -webkit-text-size-adjust: 100%;
          overflow-x: hidden;
        }
        * { box-sizing: border-box; }

        .ios-article-shell {
          width: 100%;
          max-width: var(--report-measure);
          margin: 0 auto;
          padding: var(--ios-top-pad, 22px) 18px calc(36px + env(safe-area-inset-bottom, 0px));
        }
        .ios-article-meta {
          font-size: 12px;
          line-height: 1.4;
          color: var(--muted-foreground);
          font-variant-numeric: tabular-nums;
          margin-bottom: 10px;
        }
        .ios-edgar-footer {
          margin-top: 20px;
          padding-top: 14px;
          border-top: 1px solid var(--hairline);
        }
        .ios-edgar-footer a {
          color: var(--focus-ring);
          text-decoration: none;
          font-size: 13px;
          font-weight: 600;
        }

        article[data-artifact] { width: 100%; max-width: var(--report-measure); min-width: 0; margin-inline: auto; overflow-wrap: anywhere; }
        article[data-artifact] > *, article[data-artifact] :where(section, header, footer, aside, figure, div, dl) { min-width: 0; max-width: 100%; }
        article[data-artifact] [data-slot="table-container"] { width: 100%; max-width: 100%; min-width: 0; overflow-x: auto; -webkit-overflow-scrolling: touch; overscroll-behavior-inline: contain; }
        article[data-artifact] :is(pre, .katex-display) { max-width: 100%; overflow-x: auto; }

        @layer base {
          article[data-artifact] { container-type: inline-size; display: flex; flex-direction: column; gap: 24px; padding: 0 0 12px; }
          article[data-artifact] > section { min-width: 0; width: 100%; }
          article[data-artifact] > section + section { border-top: 1px solid var(--hairline); padding-top: 22px; }
          article[data-artifact] h2 { font: 600 19px/1.35 var(--sans); letter-spacing: -0.01em; margin: 0 0 10px; color: var(--foreground); }
          article[data-artifact] h3 { font: 600 15.5px/1.4 var(--sans); margin: 16px 0 6px; color: var(--foreground); }
          article[data-artifact] h4 { font: 600 14px/1.4 var(--sans); margin: 14px 0 4px; color: var(--muted-foreground); }
          article[data-artifact] p { margin: 0 0 10px; }
          article[data-artifact] ul, article[data-artifact] ol { margin: 0 0 10px; padding-left: 1.25em; }
          article[data-artifact] li + li { margin-top: 5px; }
          article[data-artifact] a { color: var(--foreground); text-decoration: underline; text-decoration-color: var(--border); text-underline-offset: 3px; }
          article[data-artifact] blockquote { margin: 10px 0; padding-left: 14px; border-left: 2px solid var(--border); color: var(--muted-foreground); }
          article[data-artifact] data, article[data-artifact] td, article[data-artifact] th { font-variant-numeric: tabular-nums; }
          article[data-artifact] table { width: 100%; border-collapse: collapse; font-size: 13.5px; }
          article[data-artifact] th { text-align: left; font-weight: 500; color: var(--muted-foreground); padding: 7px 8px; border-bottom: 1px solid var(--border); white-space: nowrap; }
          article[data-artifact] td { padding: 8px 8px; border-bottom: 1px solid var(--hairline); vertical-align: top; }
          article[data-artifact] th:first-child, article[data-artifact] td:first-child { padding-left: 0; white-space: normal; }
          article[data-artifact] th:last-child, article[data-artifact] td:last-child { padding-right: 0; }
          article[data-artifact] [data-slot="table-container"] { overflow-x: auto; margin: 8px 0 14px; }
          @container (max-width: 560px) {
            article[data-artifact] [data-slot="table-container"] table { font-size: 12.5px; min-width: 100%; }
            article[data-artifact] [data-slot="table-container"] th,
            article[data-artifact] [data-slot="table-container"] td { padding: 7px 6px; }
            article[data-artifact] [data-slot="table-container"] th:first-child,
            article[data-artifact] [data-slot="table-container"] td:first-child {
              position: sticky;
              left: 0;
              z-index: 1;
              background: var(--background);
              padding-left: 0;
              padding-right: 10px;
              min-width: 112px;
            }
          }
          article[data-artifact] figure { margin: 12px 0; }
          article[data-artifact] figure svg { display: block; width: 100%; height: auto; }
          article[data-artifact] figcaption { font-size: 12.5px; color: var(--muted-foreground); margin-top: 6px; }
          article[data-artifact] [data-slot="separator"] { height: 1px; background: var(--hairline); margin: 16px 0; }
          :where(article[data-artifact] button) { font: inherit; color: inherit; background: none; border: 0; padding: 0; cursor: pointer; text-align: left; }

          [data-slot="tabs-list"] { display: flex; gap: 4px; border-bottom: 1px solid var(--hairline); margin-bottom: 12px; overflow-x: auto; scrollbar-width: none; }
          [data-slot="tabs-trigger"] { padding: 6px 10px; color: var(--muted-foreground); border-bottom: 2px solid transparent; margin-bottom: -1px; white-space: nowrap; }
          [data-slot="tabs-trigger"][aria-selected="true"] { color: var(--foreground); border-bottom-color: var(--foreground); }
          [data-slot="accordion-item"] { border-bottom: 1px solid var(--hairline); }
          [data-slot="accordion-trigger"], [data-slot="collapsible-trigger"] { display: flex; width: 100%; justify-content: space-between; gap: 12px; padding: 10px 0; font-weight: 500; }
          [data-slot="accordion-trigger"]::after, [data-slot="collapsible-trigger"]::after { content: "+"; color: var(--muted-foreground); }
          [data-slot="accordion-trigger"][aria-expanded="true"]::after, [data-slot="collapsible-trigger"][aria-expanded="true"]::after { content: "−"; }
          [data-slot="progress"] { position: relative; height: 6px; border-radius: 999px; background: var(--fill); overflow: hidden; }
          [data-slot="carousel-content"] { display: flex; overflow-x: auto; scroll-snap-type: x mandatory; gap: 12px; }
          [data-slot="carousel-item"] { flex: 0 0 100%; scroll-snap-align: start; min-width: 0; }

          [data-pattern="metrics"] { display: grid; grid-template-columns: repeat(2, minmax(0, 1fr)); gap: 14px 20px; margin: 12px 0 16px; padding: 12px 0; border-top: 1px solid var(--hairline); border-bottom: 1px solid var(--hairline); }
          [data-pattern="metrics"] > div { min-width: 0; }
          [data-pattern="metrics"] dt { font-size: 12.5px; line-height: 1.4; color: var(--muted-foreground); }
          [data-pattern="metrics"] dd { margin: 0; font-size: 12.5px; line-height: 1.45; color: var(--muted-foreground); }
          [data-pattern="metrics"] dt + dd { margin-top: 2px; font: 600 19px/1.25 var(--sans); letter-spacing: -0.01em; color: var(--foreground); font-variant-numeric: tabular-nums; }
          @container (min-width: 520px) { [data-pattern="metrics"] { grid-template-columns: repeat(3, minmax(0, 1fr)); } }
          @container (min-width: 700px) { [data-pattern="metrics"]:has(> div:nth-child(4)) { grid-template-columns: repeat(4, minmax(0, 1fr)); } }

          [data-pattern="compare"] th:not(:first-child), [data-pattern="compare"] td:not(:first-child) { text-align: right; white-space: nowrap; }
          [data-pattern="compare"] td:first-child { color: var(--foreground); }
          [data-pattern="compare"] tbody tr:last-child td { border-bottom-color: var(--border); }

          [data-pattern="figure-note"] { display: grid; grid-template-columns: minmax(0, 1fr); gap: 10px 24px; align-items: start; margin: 12px 0; }
          [data-pattern="figure-note"] > figure { margin: 0; }
          [data-pattern="figure-note"] > div { font-size: 14px; color: var(--muted-foreground); }
          @container (min-width: 640px) { [data-pattern="figure-note"] { grid-template-columns: minmax(0, 3fr) minmax(0, 2fr); } }

          article[data-artifact] ol[data-pattern="timeline"] { list-style: none; margin: 12px 0; padding: 0 0 0 16px; border-left: 1px solid var(--border); }
          [data-pattern="timeline"] > li { position: relative; padding: 0 0 12px; }
          article[data-artifact] [data-pattern="timeline"] > li + li { margin-top: 0; }
          [data-pattern="timeline"] > li::before { content: ""; position: absolute; left: -20px; top: 8px; width: 7px; height: 7px; border-radius: 50%; background: var(--muted-foreground); }
          [data-pattern="timeline"] > li > strong { display: block; font-size: 12.5px; font-weight: 500; color: var(--muted-foreground); }
          [data-pattern="timeline"] > li > p { margin: 2px 0 0; }

          [data-pattern="qa"] { margin: 12px 0; }
          [data-pattern="qa"] dt { font-weight: 600; padding-top: 12px; border-top: 1px solid var(--hairline); }
          [data-pattern="qa"] dt:first-child { border-top: 0; padding-top: 0; }
          [data-pattern="qa"] dd { margin: 4px 0 12px; }
          [data-pattern="qa"] dd + dd { margin-top: -6px; color: var(--muted-foreground); font-size: 14px; }

          th[data-sort] { cursor: pointer; user-select: none; }
          th[data-sort][aria-sort="ascending"]::after { content: " ↑"; }
          th[data-sort][aria-sort="descending"]::after { content: " ↓"; }
        }

        [data-slot="tabs-content"][hidden], [data-slot="accordion-content"][hidden], [data-slot="collapsible-content"][hidden] { display: none; }
        [data-slot="progress"] > [data-artifact-progress] { position: absolute; inset: 0 auto 0 0; background: var(--foreground); border-radius: inherit; }
        """

        /// 对齐 Web 端 `apps/business-site/src/artifact-frame/main.ts` 的表格容器包装与交互行为
        private static let webFrameScript = """
        (() => {
          const root = document.body;
          const within = (el, name) => [...el.querySelectorAll('[data-slot="' + name + '"]')];

          // 1. 表格外层自动包裹横向滚动容器 + 表头排序
          for (const table of [...root.querySelectorAll('table')]) {
            if (!table.closest('[data-slot="table-container"]')) {
              const box = document.createElement('div');
              box.setAttribute('data-slot', 'table-container');
              table.replaceWith(box);
              box.appendChild(table);
            }
          }
          for (const th of [...root.querySelectorAll('th[data-sort]')]) {
            th.tabIndex = 0;
            th.addEventListener('click', () => {
              const table = th.closest('table'), body = table && table.tBodies[0];
              if (!body) return;
              const index = [...th.parentElement.children].indexOf(th);
              const dir = th.getAttribute('aria-sort') === 'ascending' ? -1 : 1;
              table.querySelectorAll('th[data-sort]').forEach(h => h.removeAttribute('aria-sort'));
              th.setAttribute('aria-sort', dir === 1 ? 'ascending' : 'descending');
              const key = (row) => {
                const cell = row.cells[index];
                const v = (cell && (cell.dataset.sortValue || cell.textContent)) || '';
                const n = Number(v.replace(/[^0-9.-]/g, ''));
                return th.dataset.sort === 'text' || Number.isNaN(n) || !/\\d/.test(v) ? v.trim().toLowerCase() : n;
              };
              [...body.rows].sort((a, b) => {
                const x = key(a), y = key(b);
                return (x < y ? -1 : x > y ? 1 : 0) * dir;
              }).forEach(r => body.appendChild(r));
            });
          }

          // 2. Tabs
          for (const group of within(root, 'tabs')) {
            const triggers = within(group, 'tabs-trigger').filter(t => t.closest('[data-slot="tabs"]') === group);
            const panels = within(group, 'tabs-content').filter(p => p.closest('[data-slot="tabs"]') === group);
            const select = (value) => {
              triggers.forEach(t => {
                const on = t.dataset.value === value;
                t.setAttribute('aria-selected', String(on));
                t.dataset.state = on ? 'active' : 'inactive';
              });
              panels.forEach(p => {
                const on = p.dataset.value === value;
                p.hidden = !on;
                p.dataset.state = on ? 'active' : 'inactive';
              });
            };
            triggers.forEach(t => t.addEventListener('click', () => select(t.dataset.value || '')));
            select(group.dataset.default || (triggers[0] && triggers[0].dataset.value) || '');
          }

          // 3. Accordion & Collapsible
          for (const [itemSlot, triggerSlot, contentSlot] of [
            ['accordion-item', 'accordion-trigger', 'accordion-content'],
            ['collapsible', 'collapsible-trigger', 'collapsible-content']
          ]) {
            for (const item of within(root, itemSlot)) {
              const trigger = within(item, triggerSlot)[0];
              const content = within(item, contentSlot)[0];
              if (!trigger || !content) continue;
              const accordion = item.closest('[data-slot="accordion"]');
              const set = (open) => {
                trigger.setAttribute('aria-expanded', String(open));
                content.hidden = !open;
                item.setAttribute('data-state', open ? 'open' : 'closed');
              };
              trigger.addEventListener('click', () => {
                const open = trigger.getAttribute('aria-expanded') !== 'true';
                if (open && accordion && accordion.dataset.type !== 'multiple') {
                  within(accordion, triggerSlot).forEach(other => {
                    if (other !== trigger && other.getAttribute('aria-expanded') === 'true') other.click();
                  });
                }
                set(open);
              });
              set(item.getAttribute('data-default') === 'open' || (accordion && accordion.dataset.default === item.dataset.value));
            }
          }

          // 4. Progress bars
          for (const bar of within(root, 'progress')) {
            const value = Number(bar.dataset.value), max = Number(bar.dataset.max || 100) || 100;
            if (!Number.isFinite(value)) continue;
            const fill = within(bar, 'progress-indicator')[0] || bar.appendChild(document.createElement('div'));
            fill.setAttribute('data-artifact-progress', '');
            fill.style.width = Math.max(0, Math.min(100, (value / max) * 100)) + '%';
          }
        })();
        """
    }
}

struct CompanyFeedFailure: View {
    @Environment(SpontraStore.self) private var store
    let feed: CompanyFeed

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Text(store.hasCachedData(feed)
                 ? "\(feed.rawValue)更新失败，正在显示上次数据。"
                 : "\(feed.rawValue)加载失败。")
            Button("重试\(feed.rawValue)") {
                let ticker = store.selectedTicker
                Task { await store.loadFeed(feed, ticker: ticker) }
            }
        }
        .font(.subheadline)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}
