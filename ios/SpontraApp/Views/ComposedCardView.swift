import SwiftUI
import WebKit

enum ChatVisualResource {
    // The page contains only our compiled catalog and CSS. Data is passed
    // separately after navigation. There is no remote resource fallback.
    static let html: String? = {
        guard let url = Bundle.main.url(forResource: "ChatVisuals", withExtension: "deflate"),
              let compressed = try? Data(contentsOf: url),
              let decoded = try? (compressed as NSData).decompressed(using: .zlib),
              decoded.count < 4 * 1024 * 1024 else { return nil }
        return String(data: decoded as Data, encoding: .utf8)
    }()

    static let load = Task.detached(priority: .userInitiated) { ChatVisualResource.html }
}

// An unused page only contains the bundled component catalog. Once it has
// been claimed by a card, it is never handed to another card or conversation.
@MainActor @Observable
final class ChatVisualPages {
    @ObservationIgnored private var spare: ChartPage?
    @ObservationIgnored weak var host: UIView?
    var hasSpare: Bool { spare != nil }

    func prepare() async {
        guard spare == nil, !Task.isCancelled else { return }
        let html = await ChatVisualResource.load.value
        guard let html, !Task.isCancelled, spare == nil else { return }
        let page = ChartPage(html: html)
        if let host {
            page.web.frame = host.bounds
            host.addSubview(page.web)
        }
        spare = page
    }

    func take(html: String) -> ChartPage {
        spare?.web.removeFromSuperview()
        defer { spare = nil }
        return spare ?? ChartPage(html: html)
    }

    func discard() {
        spare?.web.removeFromSuperview()
        spare?.invalidate()
        spare = nil
    }
}

// Keep the empty catalog in the window, behind the opaque chat background.
// Detached pages can pause before painting their first frame after attachment.
struct ChatVisualStandby: UIViewRepresentable {
    let pages: ChatVisualPages

    func makeUIView(context: Context) -> UIView {
        let host = UIView()
        host.isUserInteractionEnabled = false
        host.accessibilityElementsHidden = true
        pages.host = host
        return host
    }

    func updateUIView(_ view: UIView, context: Context) {}
}

struct ComposedCardView: View {
    struct LayoutReady: PreferenceKey {
        static let defaultValue = false

        static func reduce(value: inout Bool, nextValue: () -> Bool) {
            value = value || nextValue()
        }
    }

    let surface: ComposedSurface
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(ChatVisualPages.self) private var pages: ChatVisualPages?
    @ScaledMetric(relativeTo: .body) private var typeSize = 16.0
    @State private var slot = ChartSlot()
    @State private var visible = false

    var body: some View {
        let shouldRender = visible && !slot.failed
        VStack(spacing: 0) {
            if slot.failed {
                fallback
            } else {
                chart
            }
        }
        .cardSurface(lineWidth: 0.75)
        .preference(key: LayoutReady.self, value: slot.ready || slot.failed)
        .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
        .task(id: shouldRender) {
            if shouldRender { await slot.show(using: pages) } else { slot.hide() }
        }
        .onDisappear {
            visible = false
            slot.hide()
        }
    }

    private var chart: some View {
        ZStack(alignment: .topLeading) {
            if !slot.ready {
                HStack(spacing: 8) {
                    Text(surface.title)
                        .font(DesignTokens.Typography.cardTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                    Spacer()
                    ProgressView().controlSize(.small)
                }
                .padding(DesignTokens.Layout.cardSpacing)
                .accessibilityHidden(true)
            }
            GeometryReader { frame in
                if let page = slot.page {
                    CatalogWebView(page: page, request: .init(
                        id: surface.id, payload: surface.json, width: frame.size.width.rounded(),
                        dark: scheme == .dark, contrast: contrast == .increased, size: typeSize
                    ))
                    .id(ObjectIdentifier(page))
                    .frame(height: slot.height ?? surface.estimatedHeight, alignment: .top)
                    .opacity(slot.ready ? 1 : 0.01)
                    .allowsHitTesting(false)
                    .accessibilityHidden(true)
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .topLeading)
        .frame(height: slot.height, alignment: .top)
        .clipped()
        .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
        .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: slot.height)
        .accessibilityRepresentation {
            readings
                .accessibilityElement(children: .contain)
                .accessibilityIdentifier(slot.ready ? "a2ui.readonly" : "a2ui.loading")
        }
    }

    private var fallback: some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text("图表暂不可用")
                    .font(DesignTokens.Typography.bodyCompact)
                    .foregroundStyle(DesignTokens.Colors.textSecondary)
                    .accessibilityIdentifier("a2ui.fallback")
                Spacer()
                Button(action: slot.retry) {
                    Label("重试", systemImage: "arrow.clockwise")
                        .font(DesignTokens.Typography.ctaLabel)
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                        .frame(minWidth: 44, minHeight: 44)
                }
                .buttonStyle(LiquidGlassPressStyle())
                .accessibilityIdentifier("a2ui.retry")
            }
            if surface.plots.reduce(0, { $0 + $1.rows.count }) > 6 {
                ScrollView { readings }.frame(height: 260)
            } else {
                readings
            }
        }
        .padding(DesignTokens.Layout.cardSpacing)
    }

    private var readings: some View {
        VStack(alignment: .leading, spacing: 8) {
            ForEach(surface.plots.indices, id: \.self) { index in
                let plot = surface.plots[index]
                Text(verbatim: plot.title)
                    .font(DesignTokens.Typography.cardTitle)
                    .accessibilityAddTraits(.isHeader)
                ForEach(plot.rows.indices, id: \.self) { row in
                    Text(verbatim: plot.rows[row])
                        .font(DesignTokens.Typography.bodyCompactNumeric)
                        .fixedSize(horizontal: false, vertical: true)
                        .accessibilityIdentifier("a2ui.plot.\(index).row.\(row)")
                }
            }
        }
        .foregroundStyle(DesignTokens.Colors.textPrimary)
        .frame(maxWidth: .infinity, alignment: .leading)
    }
}

// LazyVStack may temporarily detach a row while an adjacent card expands.
// Keep its rendered page through that transition, then release it off screen.
@MainActor @Observable
final class ChartSlot {
    private(set) var page: ChartPage?
    private(set) var height: CGFloat?
    private(set) var failed = false
    private(set) var ready = false
    @ObservationIgnored private var release: Task<Void, Never>?
    #if DEBUG && SPONTRA_LOCAL_REPLAY && targetEnvironment(simulator)
    @ObservationIgnored private var failFirstRender = ProcessInfo.processInfo.arguments.contains("-failFirstChartRender")
    #endif

    func show(using pages: ChatVisualPages?) async {
        release?.cancel()
        release = nil
        guard page == nil, !failed else { return }
        let html = await ChatVisualResource.load.value
        guard !Task.isCancelled, page == nil, !failed else { return }
        guard let html else { failed = true; return }
        let renderer = pages?.take(html: html) ?? ChartPage(html: html)
        renderer.measure = { [weak self, weak renderer] measuredHeight in
            guard let self, let renderer, self.page === renderer else { return }
            #if DEBUG && SPONTRA_LOCAL_REPLAY && targetEnvironment(simulator)
            let h = failFirstRender ? nil : measuredHeight
            failFirstRender = false
            #else
            let h = measuredHeight
            #endif
            guard let h else {
                renderer.invalidate()
                page = nil
                height = nil
                ready = false
                failed = true
                return
            }
            height = h
            ready = true
        }
        page = renderer
    }

    // Re-enable the visibility-bound task so scrolling away still cancels a retry.
    func retry() {
        failed = false
    }

    func hide() {
        guard page != nil, release == nil else { return }
        release = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            page?.invalidate()
            page = nil
            ready = false
            release = nil
        }
    }
}

private struct CatalogWebView: UIViewRepresentable {
    let page: ChartPage
    let request: ChartPage.Request

    func makeUIView(context: Context) -> WKWebView { page.web }

    func updateUIView(_ web: WKWebView, context: Context) {
        page.submit(request)
    }
}

@MainActor
final class ChartPage: NSObject, WKNavigationDelegate {
    struct Request: Equatable {
        let id: String
        let payload: String
        let width: CGFloat
        let dark: Bool
        let contrast: Bool
        let size: Double
    }

    let web: WKWebView
    private var request: Request?
    private var ready = false
    private var failed = false
    private var generation = 0
    private var recovered = false
    var measure: ((CGFloat?) -> Void)?

    init(html: String) {
        let config = WKWebViewConfiguration()
        config.websiteDataStore = .nonPersistent()
        config.preferences.javaScriptCanOpenWindowsAutomatically = false
        web = WKWebView(frame: .zero, configuration: config)
        super.init()
        web.isOpaque = false
        web.backgroundColor = .clear
        web.underPageBackgroundColor = .clear
        web.scrollView.backgroundColor = .clear
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.isScrollEnabled = false
        web.isUserInteractionEnabled = false
        web.allowsLinkPreview = false
        web.accessibilityElementsHidden = true
        web.navigationDelegate = self
        web.loadHTMLString(html, baseURL: nil)
    }

    func invalidate() {
        generation += 1
        ready = false
        request = nil
        measure = nil
        web.navigationDelegate = nil
        web.stopLoading()
    }

    func submit(_ next: Request) {
        guard next != request else { return }
        request = next
        generation += 1
        let ticket = generation
        if failed {
            Task { @MainActor [weak self] in self?.measure?(nil) }
        } else if ready {
            Task { @MainActor [weak self] in
                await Task.yield()
                guard let self, self.generation == ticket else { return }
                self.render()
            }
        }
    }

    private func render() {
        guard ready, let request, request.width > 0 else { return }
        generation += 1
        let ticket = generation
        // An argument boundary, never script interpolation. WebKit can
        // return only the measured height. No native message handlers.
        web.callAsyncJavaScript(
            "return await window.renderSpontra(payload, dark, size, contrast)",
            arguments: ["payload": request.payload, "dark": request.dark,
                        "size": request.size, "contrast": request.contrast],
            in: nil, in: .page
        ) { [weak self] result in
            guard let self, self.generation == ticket else { return }
            guard case .success(let response) = result, let value = response as? NSNumber,
                  value.doubleValue.isFinite, (24...1600).contains(value.doubleValue) else {
                self.measure?(nil)
                return
            }
            self.measure?(ceil(CGFloat(value.doubleValue)))
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
        decisionHandler(action.request.url?.absoluteString == "about:blank" && action.targetFrame?.isMainFrame == true
                        ? .allow : .cancel)
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        ready = true
        render()
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        failed = true
        measure?(nil)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        failed = true
        measure?(nil)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        generation += 1
        ready = false
        guard !recovered, let html = ChatVisualResource.html else {
            failed = true
            measure?(nil)
            return
        }
        recovered = true
        webView.loadHTMLString(html, baseURL: nil)
    }
}
