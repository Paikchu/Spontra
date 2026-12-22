import SwiftUI
import WebKit

// MARK: - Bundled Web frame CSS & JS (single source of truth generated from web/preview/)

enum WebFrameResources {
    static let frameStyles: String = loadResource(name: "frame-styles", ext: "css")
    static let frameScript: String = loadResource(name: "frame-script", ext: "js")

    static let iosShellStyles = """
    :root {
      --grid: #666666;
      background: var(--background);
    }
    :root.light {
      --grid: #74827c;
      background: var(--background);
    }
    :root, :root.light {
      --sans: -apple-system, BlinkMacSystemFont, "PingFang SC", "Hiragino Sans GB", "Noto Sans SC", system-ui, sans-serif;
      --mono: ui-monospace, "SF Mono", Menlo, monospace;
      --display: "New York", "Songti SC", "STSong", Georgia, serif;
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
      font: var(--ios-body-size, 15px)/1.7 var(--sans);
      -webkit-font-smoothing: antialiased;
      -webkit-text-size-adjust: 100%;
      overflow: visible;
      overflow-x: hidden;
      overflow-y: visible;
    }
    article[data-artifact] th { white-space: nowrap; }
    article[data-artifact] th:first-child,
    article[data-artifact] td:first-child { padding-left: 0; white-space: normal; }
    article[data-artifact] th:last-child,
    article[data-artifact] td:last-child { padding-right: 0; }
    @container (max-width: 560px) {
      article[data-artifact] [data-slot="table-container"] table { font-size: 12.5px; min-width: 100%; }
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
    .ios-sources-heading {
      font-size: 12px;
      font-weight: 600;
      color: var(--muted-foreground);
      margin-bottom: 8px;
    }
    .ios-sources-list {
      list-style: none;
      margin: 0;
      padding: 0;
      display: flex;
      flex-direction: column;
      gap: 6px;
    }
    .ios-sources-list li span {
      font-size: 13px;
      color: var(--muted-foreground);
    }
    .ios-edgar-footer a {
      color: var(--focus-ring);
      text-decoration: none;
      font-size: 13px;
      font-weight: 600;
    }
    """

    static var combinedStyles: String {
        "\(frameStyles)\n\(iosShellStyles)"
    }

    private static func loadResource(name: String, ext: String) -> String {
        guard let url = Bundle.main.url(forResource: name, withExtension: ext),
              let content = try? String(contentsOf: url, encoding: .utf8) else {
            #if DEBUG
            assertionFailure("Missing bundled web frame resource: \(name).\(ext)")
            #endif
            return ""
        }
        return content
    }
}

@MainActor
enum DocumentWebViewFactory {
    static func makeWebView(
        configuration: WKWebViewConfiguration,
        isDark: Bool,
        showsVerticalScrollIndicator: Bool = true
    ) -> WKWebView {
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.isOpaque = false
        webView.backgroundColor = .clear
        webView.scrollView.backgroundColor = .clear
        webView.underPageBackgroundColor = UIColor(DesignTokens.Colors.canvas)
        webView.scrollView.showsVerticalScrollIndicator = showsVerticalScrollIndicator
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.overrideUserInterfaceStyle = isDark ? .dark : .light
        return webView
    }
}

@MainActor
enum DocumentWebNavigation {
    static func navigationPolicy(for action: WKNavigationAction) async -> WKNavigationActionPolicy {
        if action.navigationType == .linkActivated,
           let url = action.request.url,
           url.scheme == "https" || url.scheme == "http" {
            _ = await UIApplication.shared.open(url)
            return .cancel
        }
        return .allow
    }
}

// MARK: - 线上 HTML 文章 WebKit 渲染器（复用 Bundled frame-styles.css + frame-script.js）

struct ArtifactWebView: UIViewRepresentable {
    let html: String
    let css: String
    let lang: String
    let metaLine: String
    let edgarUrl: String?
    let sources: [FilingReportSourceDTO]
    let reportVersionNumber: Int?
    let isDark: Bool
    let topPadding: CGFloat
    let bodyFontSize: CGFloat

    func makeCoordinator() -> Coordinator {
        Coordinator()
    }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.defaultWebpagePreferences.allowsContentJavaScript = true
        let webView = DocumentWebViewFactory.makeWebView(
            configuration: config,
            isDark: isDark,
            showsVerticalScrollIndicator: false
        )
        webView.navigationDelegate = context.coordinator
        context.coordinator.loadIfNeeded(
            webView: webView,
            html: html,
            css: css,
            lang: lang,
            metaLine: metaLine,
            edgarUrl: edgarUrl,
            sources: sources,
            reportVersionNumber: reportVersionNumber,
            isDark: isDark,
            topPadding: topPadding,
            bodyFontSize: bodyFontSize
        )
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        webView.underPageBackgroundColor = UIColor(DesignTokens.Colors.canvas)
        webView.overrideUserInterfaceStyle = isDark ? .dark : .light
        context.coordinator.loadIfNeeded(
            webView: webView,
            html: html,
            css: css,
            lang: lang,
            metaLine: metaLine,
            edgarUrl: edgarUrl,
            sources: sources,
            reportVersionNumber: reportVersionNumber,
            isDark: isDark,
            topPadding: topPadding,
            bodyFontSize: bodyFontSize
        )
        context.coordinator.syncPresentation(
            webView: webView,
            isDark: isDark,
            topPadding: topPadding,
            bodyFontSize: bodyFontSize
        )
    }

    final class Coordinator: NSObject, WKNavigationDelegate {
        private var loadedKey: String?
        private var lastIsDark: Bool?
        private var lastTopPadding: CGFloat?
        private var lastBodyFontSize: CGFloat?

        func loadIfNeeded(
            webView: WKWebView,
            html: String,
            css: String,
            lang: String,
            metaLine: String,
            edgarUrl: String?,
            sources: [FilingReportSourceDTO],
            reportVersionNumber: Int?,
            isDark: Bool,
            topPadding: CGFloat,
            bodyFontSize: CGFloat
        ) {
            let sourceKey = sources.map(\.id).joined(separator: ",")
            let key = "\(html.hashValue):\(css.hashValue):\(metaLine):\(sourceKey):\(reportVersionNumber ?? 0)"
            guard loadedKey != key else { return }
            loadedKey = key
            lastIsDark = isDark
            lastTopPadding = topPadding
            lastBodyFontSize = bodyFontSize
            let doc = Self.buildDocument(
                html: html,
                css: css,
                lang: lang,
                metaLine: metaLine,
                edgarUrl: edgarUrl,
                sources: sources,
                reportVersionNumber: reportVersionNumber,
                isDark: isDark,
                topPadding: topPadding,
                bodyFontSize: bodyFontSize
            )
            webView.loadHTMLString(doc, baseURL: nil)
        }

        func syncPresentation(webView: WKWebView, isDark: Bool, topPadding: CGFloat, bodyFontSize: CGFloat) {
            guard lastIsDark != isDark || lastTopPadding != topPadding || lastBodyFontSize != bodyFontSize else { return }
            lastIsDark = isDark
            lastTopPadding = topPadding
            lastBodyFontSize = bodyFontSize
            let js = """
            (() => {
              document.documentElement.classList.toggle('dark', \(isDark ? "true" : "false"));
              document.documentElement.classList.toggle('light', \(isDark ? "false" : "true"));
              document.documentElement.style.setProperty('--ios-top-pad', '\(Int(topPadding))px');
              document.documentElement.style.setProperty('--ios-body-size', '\(Int(bodyFontSize.rounded()))px');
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
            await DocumentWebNavigation.navigationPolicy(for: action)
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
            sources: [FilingReportSourceDTO],
            reportVersionNumber: Int?,
            isDark: Bool,
            topPadding: CGFloat,
            bodyFontSize: CGFloat
        ) -> String {
            let safeLang = lang.filter { $0.isLetter || $0 == "-" }
            let themeClass = isDark ? "dark" : "light"
            let metaBlock = !metaLine.isEmpty
                ? "<div class=\"ios-article-meta\">\(escapeHTML(metaLine))</div>"
                : ""
            let versionTag = (reportVersionNumber ?? 0) > 1 ? " · v\(reportVersionNumber!)" : ""
            let edgarFooter: String
            if !sources.isEmpty {
                let items = sources.map { src -> String in
                    let label = "\(src.form) · \(src.kindLabelZh) · \(src.filingDate)\(src.title.map { " · \($0)" } ?? "")"
                    if let url = src.destinationURLString {
                        return "<li><a href=\"\(escapeHTML(url))\">\(escapeHTML(label)) ↗</a></li>"
                    }
                    return "<li><span>\(escapeHTML(label))</span></li>"
                }.joined(separator: "\n")
                edgarFooter = """
                <footer class="ios-edgar-footer">
                  <div class="ios-sources-heading">数据来源\(escapeHTML(versionTag))</div>
                  <ul class="ios-sources-list">
                    \(items)
                  </ul>
                </footer>
                """
            } else if let edgarUrl, !edgarUrl.isEmpty {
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
            <html lang="\(safeLang.isEmpty ? "zh-CN" : safeLang)" class="\(themeClass)" style="--ios-top-pad:\(Int(topPadding))px; --ios-body-size:\(Int(bodyFontSize.rounded()))px;">
            <head>
              <meta charset="UTF-8">
              <meta name="viewport" content="width=device-width, initial-scale=1, viewport-fit=cover">
              <meta name="color-scheme" content="light dark">
              <style id="spontra-tokens-and-frame">
              \(WebFrameResources.combinedStyles)
              </style>
              <style id="artifact-css">
              \(css)
              </style>
            </head>
            <body>
              <main class="ios-article-shell">
                \(metaBlock)
                \(html)
                \(edgarFooter)
              </main>
              <script>
              \(WebFrameResources.frameScript)
              </script>
            </body>
            </html>
            """
        }
    }
}

// MARK: - L2/L3 业务指南 WKWebView 阅读器

struct GuideReader: UIViewRepresentable {
    let document: BusinessGuideDocument
    let dark: Bool
    let titleSize: CGFloat
    let headingSize: CGFloat
    let captionSize: CGFloat
    let bodySize: CGFloat
    let bottomClearance: CGFloat
    let initialOffset: CGFloat
    let bookmarks: [String]
    let jump: GuideJump?
    let onScroll: (String, CGFloat, String?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(context.coordinator, name: "guideLayout")
        let web = DocumentWebViewFactory.makeWebView(configuration: configuration, isDark: dark)
        web.navigationDelegate = context.coordinator
        web.scrollView.delegate = context.coordinator
        context.coordinator.configure(web)
        return web
    }

    func updateUIView(_ web: WKWebView, context: Context) {
        context.coordinator.update(self, web: web)
    }

    static func dismantleUIView(_ web: WKWebView, coordinator: Coordinator) {
        web.configuration.userContentController.removeScriptMessageHandler(forName: "guideLayout")
        web.scrollView.delegate = nil
        web.navigationDelegate = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, UIScrollViewDelegate, WKScriptMessageHandler {
        var view: GuideReader
        private let savedOffset: CGFloat
        private var lastJump: UUID?
        private var ready = false
        private var anchors = [String: CGFloat]()
        private var contentHeight: CGFloat?
        private var sizeObservation: NSKeyValueObservation?

        init(_ view: GuideReader) {
            self.view = view
            savedOffset = view.initialOffset
        }

        private var typography: String {
            "--body:\(view.bodySize)px;--title:\(view.titleSize)px;--heading:\(view.headingSize)px;--caption:\(view.captionSize)px"
        }

        private func palette(_ style: UIUserInterfaceStyle) -> String {
            let traits = UITraitCollection(userInterfaceStyle: style)
            let colors: [(String, Color)] = [
                ("canvas", DesignTokens.Colors.canvas),
                ("ink", DesignTokens.Colors.textPrimary),
                ("secondary", DesignTokens.Colors.textSecondary),
                ("rule", DesignTokens.Colors.hairline),
                ("track", DesignTokens.Colors.fill),
                ("bar", DesignTokens.Colors.financialUp),
                ("raised", DesignTokens.Colors.elevated),
                ("accent", DesignTokens.Colors.techCyan),
                ("up", DesignTokens.Colors.financialUp),
                ("down", DesignTokens.Colors.financialDown),
                ("shift", DesignTokens.Colors.financialShift)
            ]
            return colors.map { name, color in
                var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
                UIColor(color).resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a)
                return "--guide-\(name):rgba(\(Int((r * 255).rounded())),\(Int((g * 255).rounded())),\(Int((b * 255).rounded())),\(a))"
            }.joined(separator: ";")
        }

        func configure(_ web: WKWebView) {
            web.overrideUserInterfaceStyle = view.dark ? .dark : .light
            web.scrollView.contentInset.top = 8
            web.scrollView.contentInset.bottom = view.bottomClearance
            sizeObservation = web.scrollView.observe(\.contentSize, options: [.new]) { [weak self, weak web] _, _ in
                Task { @MainActor in
                    if let self, let web { self.restoreWhenLaidOut(web) }
                }
            }
            let page = """
            <!doctype html><html lang="zh-CN" class="\(view.dark ? "dark" : "light")" style="\(typography)">
            <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
            <meta name="color-scheme" content="light dark">
            <style>\(WebFrameResources.combinedStyles)
            \(view.document.css)
            html.light{\(palette(.light))}html.dark{\(palette(.dark))}
            html,body{background:var(--guide-canvas);color:var(--guide-ink)}
            body{font:var(--body)/1.6 -apple-system,BlinkMacSystemFont,sans-serif;margin:0 auto;max-width:\(Int(DesignTokens.Layout.readingWidth))px;padding:6px \(Int(DesignTokens.Layout.horizontalPadding))px \(Int(DesignTokens.Layout.bottomSafeClearance))px}
            .business-guide{font:inherit}
            .business-guide h2{font-size:var(--heading);font-weight:650;line-height:1.35;margin:0 0 8px}
            .business-guide p{margin:6px 0}
            .business-guide section,.business-guide footer{border-color:var(--guide-rule);margin-top:22px;padding-top:16px}
            .business-guide footer,.business-guide footer small,.business-guide .series-row{font-size:var(--caption);color:var(--guide-secondary)}
            .business-guide .options input:checked+label{background:var(--guide-raised);border-color:var(--guide-accent);color:var(--guide-ink)}
            .business-guide .options label{border-color:var(--guide-rule)}
            .business-guide meter{appearance:none;-webkit-appearance:none;height:5px;border-radius:3px;overflow:hidden;background:var(--guide-track);margin:4px 0 12px}
            .business-guide meter::-webkit-meter-inner-element{display:block}
            .business-guide meter::-webkit-meter-bar{height:5px;border:0;border-radius:3px;background:var(--guide-track)}
            .business-guide meter::-webkit-meter-optimum-value{background:var(--guide-bar);border-radius:3px}
            </style><body>\(view.document.html)
            <script>
            const reportLayout = () => {
              const anchors = Object.fromEntries(
                Array.from(document.querySelectorAll('section[id], footer[id]'), el => [el.id, el.getBoundingClientRect().top + window.scrollY])
              );
              window.webkit.messageHandlers.guideLayout.postMessage({
                height: document.documentElement.scrollHeight,
                anchors
              });
            };
            new ResizeObserver(reportLayout).observe(document.body);
            document.addEventListener('toggle', () => requestAnimationFrame(reportLayout), true);
            document.addEventListener('change', () => requestAnimationFrame(reportLayout));
            document.fonts.ready.then(reportLayout);
            </script></body></html>
            """
            web.loadHTMLString(page, baseURL: nil)
        }

        func update(_ next: GuideReader, web: WKWebView) {
            let themeChanged = next.dark != view.dark || next.bodySize != view.bodySize
            view = next
            if web.scrollView.contentInset.bottom != next.bottomClearance {
                web.scrollView.contentInset.bottom = next.bottomClearance
            }
            if themeChanged {
                web.overrideUserInterfaceStyle = next.dark ? .dark : .light
                web.evaluateJavaScript("document.documentElement.className='\(next.dark ? "dark" : "light")';document.documentElement.style.cssText='\(typography)'")
            }
            applyJump(web)
        }

        private func setPosition(_ position: CGFloat, web: WKWebView, animated: Bool = false) {
            let scroll = web.scrollView
            let topInset = scroll.adjustedContentInset.top
            let limit = max(-topInset, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
            let targetY = max(-topInset, min(position - topInset, limit))
            scroll.setContentOffset(CGPoint(x: 0, y: targetY), animated: animated)
        }

        private func applyJump(_ web: WKWebView) {
            guard ready, let jump = view.jump, jump.id != lastJump else { return }
            if jump.anchor == "__top__" {
                lastJump = jump.id
                setPosition(0, web: web, animated: true)
                return
            }
            guard let y = anchors[jump.anchor] else { return }
            lastJump = jump.id
            setPosition(y, web: web, animated: true)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let web = message.webView,
                  let layout = message.body as? [String: Any],
                  let values = layout["anchors"] as? [String: NSNumber],
                  let height = layout["height"] as? NSNumber else { return }
            anchors = values.mapValues { CGFloat($0.doubleValue) }
            contentHeight = CGFloat(height.doubleValue)
            restoreWhenLaidOut(web)
            applyJump(web)
            scrollViewDidScroll(web.scrollView)
        }

        private func restoreWhenLaidOut(_ web: WKWebView) {
            guard !ready, let contentHeight, web.bounds.height > 0,
                  web.scrollView.contentSize.height + 2 >= contentHeight else { return }
            ready = true
            if savedOffset > 0 {
                setPosition(savedOffset, web: web)
            }
            applyJump(web)
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard ready else { return }
            let offset = max(0, scrollView.contentOffset.y + scrollView.adjustedContentInset.top)
            let visibleY = offset + 12
            let atBottom = scrollView.contentOffset.y + scrollView.bounds.height >= scrollView.contentSize.height - 2
            let active = atBottom ? view.bookmarks.last : view.bookmarks.last { anchor in
                anchors[anchor].map { $0 <= visibleY } ?? false
            }
            let report = view.onScroll
            let id = view.document.documentId
            DispatchQueue.main.async { report(id, offset, active) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            await DocumentWebNavigation.navigationPolicy(for: action)
        }
    }
}
