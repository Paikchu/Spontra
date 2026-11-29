import SwiftUI
import WebKit

private struct GuideJump: Equatable {
    let id = UUID()
    let anchor: String
}

struct BusinessGuideStage: View {
    let directory: BusinessDirectory
    @State private var selection: BusinessDirectory.Business
    @State private var document: BusinessGuideDocument?
    @State private var loadFailed = false
    @State private var attempt = 0
    @State private var overviewHeight: CGFloat = 0
    @State private var controlsHeight: CGFloat = 0
    @State private var offset: CGFloat = 0
    @State private var activeAnchor: String?
    @State private var jump: GuideJump?
    @State private var dragOrigin: CGFloat?
    @State private var headerScroll: CGFloat?
    @State private var pendingSave: Task<Void, Never>?
    @Environment(\.colorScheme) private var scheme
    @Environment(\.scenePhase) private var scenePhase
    @ScaledMetric(relativeTo: .title2) private var titleSize: CGFloat = 22
    @ScaledMetric(relativeTo: .headline) private var headingSize: CGFloat = 17
    @ScaledMetric(relativeTo: .caption) private var captionSize: CGFloat = 12
    @ScaledMetric(relativeTo: .body) private var bodySize: CGFloat = 17

    init(directory: BusinessDirectory) {
        self.directory = directory
        let key = "guide.selection.\(directory.ticker).\(directory.publicationVersion)"
        let selected = UserDefaults.standard.string(forKey: key)
        _selection = State(initialValue: directory.businesses.first { $0.id == selected }
            ?? directory.businesses.first { $0.id == directory.defaultBusinessId }!)
    }

    private var positionKey: String {
        "guide.offset.\(directory.ticker).\(selection.id).\(selection.documentId)"
    }

    var body: some View {
        GeometryReader { geometry in
            stage(top: geometry.safeAreaInsets.top + DesignTokens.Layout.topSafeClearance,
                  bottom: geometry.safeAreaInsets.bottom)
                .ignoresSafeArea(.container, edges: .vertical)
        }
    }

    private func stage(top: CGFloat, bottom: CGFloat) -> some View {
        ZStack(alignment: .top) {
            if let document, overviewHeight > 0, controlsHeight > 0 {
                GuideReader(
                    document: document, dark: scheme == .dark, titleSize: titleSize, headingSize: headingSize, captionSize: captionSize, bodySize: bodySize,
                    overviewHeight: overviewHeight, bottomClearance: bottom, controlsHeight: controlsHeight + top,
                    initialOffset: offset, bookmarks: selection.bookmarks.map(\.anchor), jump: jump, headerScroll: headerScroll
                ) { documentId, position, anchor in
                    guard documentId == selection.documentId else { return }
                    offset = position
                    activeAnchor = anchor
                    pendingSave?.cancel()
                    let key = positionKey
                    pendingSave = Task {
                        do { try await Task.sleep(for: .milliseconds(200)) } catch { return }
                        UserDefaults.standard.set(position, forKey: key)
                    }
                }
                .id(document.documentId)
            } else {
                VStack {
                    if loadFailed {
                        Button("重新加载正文") { attempt += 1 }
                    } else { ProgressView() }
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .padding(.top, max(0, overviewHeight - offset) + controlsHeight)
            }

            VStack(spacing: 0) {
                overview
                    .background(Color(uiColor: .systemBackground))
                    .opacity(offset >= overviewHeight && overviewHeight > 0 ? 0 : 1)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { overviewHeight = $0 }
                    .simultaneousGesture(DragGesture(minimumDistance: 6)
                        .onChanged { drag in
                            if dragOrigin == nil { dragOrigin = offset }
                            headerScroll = max(0, (dragOrigin ?? 0) - drag.translation.height)
                        }
                        .onEnded { _ in dragOrigin = nil; headerScroll = nil })
                    .accessibilityHidden(offset >= overviewHeight && overviewHeight > 0)
                navigation
                    .background(.regularMaterial)
                    .onGeometryChange(for: CGFloat.self) { $0.size.height } action: { controlsHeight = $0 }
            }
            .padding(.top, top)
            .offset(y: -min(max(0, offset), overviewHeight))
        }
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .clipped()
        .onAppear { offset = UserDefaults.standard.double(forKey: positionKey) }
        .onDisappear { savePosition() }
        .onChange(of: scenePhase) { _, phase in if phase != .active { savePosition() } }
        .task(id: "\(selection.documentId).\(attempt)") {
            let target = selection.documentId
            do {
                let result = try await SpontraAPIClient.shared.businessDocument(
                    ticker: directory.ticker, publication: directory.publicationVersion, documentId: target
                )
                try Task.checkCancellation()
                guard selection.documentId == target else { return }
                document = result
            } catch {
                if !Task.isCancelled && selection.documentId == target { loadFailed = true }
            }
        }
    }

    private var overview: some View {
        VStack(alignment: .leading, spacing: 9) {
            Text(directory.overview).font(.body).fixedSize(horizontal: false, vertical: true)
            Text("分部收入 · \(directory.periodEnd)").font(.caption).foregroundStyle(.secondary)
            if let total = directory.totalRevenue {
                Text(FinanceFormat.compactMoney(total, currency: directory.currency))
                    .font(.title2.bold().monospacedDigit())
                    .accessibilityLabel("总营收 \(FinanceFormat.compactMoney(total, currency: directory.currency))")
            }
            let maximum = directory.businesses.compactMap(\.revenue).max() ?? 0
            ForEach(directory.businesses) { business in
                if let revenue = business.revenue, maximum > 0 {
                    Button { select(business) } label: {
                        VStack(spacing: 4) {
                            HStack {
                                Text(business.title).font(.subheadline.weight(.medium))
                                Spacer()
                                Text(FinanceFormat.compactMoney(revenue, currency: directory.currency))
                                    .font(.caption.monospacedDigit())
                            }
                            GeometryReader { geometry in
                                Capsule().fill(DesignTokens.Colors.fill)
                                Capsule().fill(DesignTokens.Colors.chart2)
                                    .frame(width: geometry.size.width * max(0, revenue) / maximum)
                            }.frame(height: 5)
                        }
                        .padding(.vertical, 4).contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityIdentifier("guide.revenue.\(business.id)")
                }
            }
            if let total = directory.totalRevenue, directory.businesses.allSatisfy({ $0.revenue != nil }) {
                let difference = total - directory.businesses.compactMap(\.revenue).reduce(0, +)
                if abs(difference) >= 1 {
                    Text("合并营收与分部合计相差 \(FinanceFormat.compactMoney(abs(difference), currency: directory.currency))")
                        .font(.caption).foregroundStyle(.secondary)
                }
            }
        }
        .padding(.horizontal, DesignTokens.Layout.horizontalPadding)
        .padding(.vertical, 10)
    }

    private var navigation: some View {
        VStack(alignment: .leading, spacing: 0) {
            ScrollViewReader { proxy in
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 4) {
                        ForEach(directory.businesses) { item in
                            Button(item.title) { select(item) }
                                .font(.subheadline.weight(item.id == selection.id ? .semibold : .regular))
                                .padding(.horizontal, 10).padding(.vertical, 7)
                                .background(item.id == selection.id ? DesignTokens.Colors.elevated : .clear, in: Capsule())
                                .accessibilityAddTraits(item.id == selection.id ? .isSelected : [])
                                .accessibilityIdentifier("guide.tab.\(item.id)")
                                .id(item.id)
                        }
                    }.padding(.horizontal, 12)
                }
                .onChange(of: selection.id, initial: true) { _, id in proxy.scrollTo(id, anchor: .center) }
            }
            if !selection.bookmarks.isEmpty {
                ScrollView(.horizontal, showsIndicators: false) {
                    HStack(spacing: 16) {
                        ForEach(selection.bookmarks) { bookmark in
                            Button(bookmark.title) { jump = GuideJump(anchor: bookmark.anchor) }
                                .font(.footnote.weight(bookmark.anchor == activeAnchor ? .semibold : .regular))
                                .foregroundStyle(bookmark.anchor == activeAnchor ? DesignTokens.Colors.techCyan : .secondary)
                                .padding(.vertical, 8)
                                .accessibilityIdentifier("guide.bookmark.\(bookmark.anchor)")
                        }
                    }.padding(.horizontal, DesignTokens.Layout.horizontalPadding)
                }.disabled(document == nil)
            }
            Divider()
        }
        .buttonStyle(.plain)
        .padding(.top, 4)
    }

    private func savePosition() {
        pendingSave?.cancel()
        if document?.documentId == selection.documentId { UserDefaults.standard.set(offset, forKey: positionKey) }
    }

    private func select(_ item: BusinessDirectory.Business) {
        guard item.id != selection.id else { return }
        savePosition()
        let previousOffset = offset
        selection = item
        document = nil
        loadFailed = false
        activeAnchor = nil
        jump = nil
        UserDefaults.standard.set(item.id, forKey: "guide.selection.\(directory.ticker).\(directory.publicationVersion)")
        offset = (UserDefaults.standard.object(forKey: positionKey) as? Double) ?? min(previousOffset, overviewHeight)
    }
}

private struct GuideReader: UIViewRepresentable {
    let document: BusinessGuideDocument
    let dark: Bool
    let titleSize: CGFloat
    let headingSize: CGFloat
    let captionSize: CGFloat
    let bodySize: CGFloat
    let overviewHeight: CGFloat
    let bottomClearance: CGFloat
    let controlsHeight: CGFloat
    let initialOffset: CGFloat
    let bookmarks: [String]
    let jump: GuideJump?
    var headerScroll: CGFloat?
    let onScroll: (String, CGFloat, String?) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(context.coordinator, name: "guideLayout")
        let web = WKWebView(frame: .zero, configuration: configuration)
        web.isOpaque = false
        web.backgroundColor = .clear
        web.scrollView.backgroundColor = .systemBackground
        web.scrollView.bounces = false
        web.underPageBackgroundColor = .systemBackground
        web.scrollView.contentInsetAdjustmentBehavior = .never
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
        private var inset: CGFloat { view.overviewHeight + view.controlsHeight }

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
                ("canvas", Color(uiColor: .systemBackground)), ("ink", DesignTokens.Colors.textPrimary),
                ("secondary", DesignTokens.Colors.textSecondary), ("rule", DesignTokens.Colors.hairline),
                ("track", DesignTokens.Colors.fill), ("bar", DesignTokens.Colors.chart2),
                ("raised", DesignTokens.Colors.elevated)
            ]
            return colors.map { name, color in
                var r: CGFloat = 0, g: CGFloat = 0, b: CGFloat = 0, a: CGFloat = 0
                UIColor(color).resolvedColor(with: traits).getRed(&r, green: &g, blue: &b, alpha: &a)
                return "--guide-\(name):rgba(\(Int((r*255).rounded())),\(Int((g*255).rounded())),\(Int((b*255).rounded())),\(a))"
            }.joined(separator: ";")
        }

        func configure(_ web: WKWebView) {
            web.overrideUserInterfaceStyle = view.dark ? .dark : .light
            web.scrollView.contentInset.bottom = view.bottomClearance
            web.scrollView.contentInset.top = inset
            sizeObservation = web.scrollView.observe(\.contentSize, options: [.new]) { [weak self, weak web] _, _ in
                Task { @MainActor in
                    if let self, let web { self.restoreWhenLaidOut(web) }
                }
            }
            let page = """
            <!doctype html><html lang="zh-CN" class="\(view.dark ? "dark" : "light")" style="\(typography)">
            <meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
            <meta name="color-scheme" content="light dark">
            <style>\(ArtifactWebView.Coordinator.webFrameStyles)
            \(view.document.css)
            html.light{\(palette(.light))}html.dark{\(palette(.dark))}
            html,body{background:var(--guide-canvas);color:var(--guide-ink)}
            body{font:var(--body)/1.5 -apple-system,BlinkMacSystemFont,sans-serif;margin:0;padding:0 \(DesignTokens.Layout.horizontalPadding)px \(DesignTokens.Layout.bottomSafeClearance)px}
            .business-guide{font:inherit}
            .business-guide h1{font-size:var(--title);font-weight:700;line-height:1.25;margin:8px 0}
            .business-guide h2{font-size:var(--heading);font-weight:600;line-height:1.3;margin:0 0 6px}
            .business-guide p{margin:4px 0}
            .business-guide section,.business-guide footer{border-color:var(--guide-rule);margin-top:20px;padding-top:\(DesignTokens.Layout.cardSpacing)px}
            .business-guide footer,.business-guide footer small,.business-guide .series div{font-size:var(--caption);color:var(--guide-secondary)}
            .business-guide details,.business-guide .options input:checked+label{background:var(--guide-raised);color:var(--guide-ink)}
            .business-guide .options label{border-color:var(--guide-rule)}
            .business-guide .series div{font-variant-numeric:tabular-nums}
            .business-guide meter{appearance:none;-webkit-appearance:none;height:5px;border-radius:3px;overflow:hidden;background:var(--guide-track);margin:4px 0 12px}
            .business-guide meter::-webkit-meter-inner-element{display:block}
            .business-guide meter::-webkit-meter-bar{height:5px;border:0;border-radius:3px;background:var(--guide-track)}
            .business-guide meter::-webkit-meter-optimum-value{background:var(--guide-bar);border-radius:3px}
            </style><body>\(view.document.html)
            <script>
            const reportLayout = () => window.webkit.messageHandlers.guideLayout.postMessage(
              {height: document.documentElement.scrollHeight, anchors:
                Object.fromEntries(Array.from(document.querySelectorAll('section[id]'), section =>
                [section.id, section.getBoundingClientRect().top + window.scrollY]))}
            );
            new ResizeObserver(reportLayout).observe(document.body);
            document.addEventListener('toggle', reportLayout, true);
            document.addEventListener('change', () => requestAnimationFrame(reportLayout));
            document.fonts.ready.then(reportLayout);
            </script></body></html>
            """
            web.loadHTMLString(page, baseURL: nil)
        }

        func update(_ next: GuideReader, web: WKWebView) {
            let themeChanged = next.dark != view.dark || next.bodySize != view.bodySize
            let previousInset = inset
            let headerDragChanged = next.headerScroll != view.headerScroll
            view = next
            if web.scrollView.contentInset.bottom != next.bottomClearance { web.scrollView.contentInset.bottom = next.bottomClearance }
            if previousInset != inset {
                let oldPosition = web.scrollView.contentOffset.y + previousInset
                web.scrollView.contentInset.top = inset
                setPosition(oldPosition, web: web)
            }
            if themeChanged {
                web.overrideUserInterfaceStyle = next.dark ? .dark : .light
                web.evaluateJavaScript("document.documentElement.className='\(next.dark ? "dark" : "light")';document.documentElement.style.cssText='\(typography)'")
            }
            if ready, headerDragChanged, let position = next.headerScroll {
                setPosition(position, web: web)
            }
            applyJump(web)
        }

        private func setPosition(_ position: CGFloat, web: WKWebView) {
            let scroll = web.scrollView
            let limit = max(-inset, scroll.contentSize.height - scroll.bounds.height + scroll.adjustedContentInset.bottom)
            scroll.setContentOffset(CGPoint(x: 0, y: max(-inset, min(position - inset, limit))), animated: false)
        }

        private func applyJump(_ web: WKWebView) {
            guard ready, let jump = view.jump, jump.id != lastJump, let y = anchors[jump.anchor] else { return }
            lastJump = jump.id
            setPosition(view.overviewHeight + y, web: web)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            guard let web = message.webView, let layout = message.body as? [String: Any],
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
            setPosition(savedOffset, web: web)
            applyJump(web)
        }

        func scrollViewDidScroll(_ scrollView: UIScrollView) {
            guard ready else { return }
            let offset = max(0, scrollView.contentOffset.y + inset)
            let visibleY = offset - view.overviewHeight + 2
            let atBottom = scrollView.contentOffset.y + scrollView.bounds.height >= scrollView.contentSize.height - 2
            let active = atBottom ? view.bookmarks.last : view.bookmarks.last { anchor in anchors[anchor].map { $0 <= visibleY } ?? false }
            // WKWebView also reports scrolling while SwiftUI updates native insets.
            let report = view.onScroll
            let id = view.document.documentId
            DispatchQueue.main.async { report(id, offset, active) }
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            await ArtifactWebView.Coordinator.navigationPolicy(for: action)
        }
    }
}
