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
    let surface: ComposedSurface
    var showsLoadingTitle = true
    var onFailure: (() -> Void)? = nil
    @Environment(\.colorScheme) private var scheme
    @Environment(\.colorSchemeContrast) private var contrast
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Environment(ChatVisualPages.self) private var pages: ChatVisualPages?
    @ScaledMetric(relativeTo: .body) private var typeSize = 16.0
    @State private var slot = ChartSlot()
    @State private var visible = false

    var body: some View {
        Group {
            if slot.failed {
                ComposedCardFallbackView(surface: surface) {
                    Task { await slot.retry(using: pages) }
                }
            } else {
                ZStack(alignment: .topLeading) {
                    if !slot.ready {
                        if let snapshot = slot.snapshot {
                            Image(uiImage: snapshot)
                                .resizable()
                                .scaledToFit()
                                .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
                                .accessibilityHidden(true)
                        } else {
                            ComposedCardSkeleton(
                                title: surface.title,
                                showsTitle: showsLoadingTitle
                            )
                            .accessibilityHidden(true)
                        }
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
                .frame(height: slot.height ?? surface.estimatedHeight, alignment: .top)
                .clipped()
                .clipShape(RoundedRectangle(cornerRadius: DesignTokens.Layout.cardRadius, style: .continuous))
                .cardSurface(lineWidth: 0.75)
                .animation(reduceMotion ? nil : .easeOut(duration: 0.16), value: slot.height)
                .accessibilityRepresentation {
                    VStack(alignment: .leading) {
                        ForEach(surface.plots.indices, id: \.self) { plotIndex in
                            let plot = surface.plots[plotIndex]
                            Text(plot.title)
                                .accessibilityAddTraits(.isHeader)
                            ForEach(plot.rows.indices, id: \.self) { rowIndex in
                                Text(plot.rows[rowIndex].text)
                            }
                        }
                    }
                    .accessibilityElement(children: .contain)
                    .accessibilityIdentifier("a2ui.readonly")
                }
                .onScrollVisibilityChange(threshold: 0.01) { visible = $0 }
                .task(id: visible) {
                    if visible { await slot.show(using: pages) } else { slot.hide() }
                }
                .onDisappear {
                    visible = false
                    slot.hide()
                }
            }
        }
        .onChange(of: slot.failed) { _, failed in
            if failed { onFailure?() }
        }
    }
}

private struct ComposedCardSkeleton: View {
    let title: String
    let showsTitle: Bool
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @State private var pulsing = false

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(spacing: 8) {
                if showsTitle {
                    Text(title)
                        .font(DesignTokens.Typography.cardTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .lineLimit(1)
                } else {
                    RoundedRectangle(cornerRadius: 6, style: .continuous)
                        .fill(DesignTokens.Colors.elevated)
                        .frame(width: 140, height: 15)
                }
                Spacer()
                ProgressView().controlSize(.small)
            }

            RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                .fill(DesignTokens.Colors.elevated.opacity(0.65))
                .frame(maxWidth: .infinity, maxHeight: .infinity)
                .opacity(reduceMotion ? 0.72 : (pulsing ? 0.45 : 0.92))

            HStack(spacing: 10) {
                RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(DesignTokens.Colors.elevated.opacity(0.75))
                    .frame(width: 84, height: 10)
                RoundedRectangle(cornerRadius: 5, style: .continuous)
                    .fill(DesignTokens.Colors.elevated.opacity(0.55))
                    .frame(width: 64, height: 10)
                Spacer()
            }
            .opacity(reduceMotion ? 0.72 : (pulsing ? 0.45 : 0.92))
        }
        .padding(DesignTokens.Layout.cardSpacing)
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .onAppear {
            guard !reduceMotion else { return }
            withAnimation(.easeInOut(duration: 1.05).repeatForever(autoreverses: true)) {
                pulsing = true
            }
        }
    }
}

private struct ComposedCardFallbackView: View {
    let surface: ComposedSurface
    let onRetry: () -> Void

    private var totalRowCount: Int {
        surface.plots.reduce(0) { $0 + $1.rows.count }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            HStack(alignment: .center, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(surface.title)
                        .font(DesignTokens.Typography.cardTitle)
                        .foregroundStyle(DesignTokens.Colors.textPrimary)
                        .accessibilityAddTraits(.isHeader)
                    Text("图表暂不可用")
                        .font(DesignTokens.Typography.meta)
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                }
                Spacer(minLength: 8)
                Button(action: onRetry) {
                    Label("重试", systemImage: "arrow.clockwise")
                        .font(DesignTokens.Typography.ctaLabel)
                        .foregroundStyle(DesignTokens.Colors.techBlue)
                        .padding(.horizontal, 12)
                        .frame(minWidth: 44, minHeight: 44)
                        .background(
                            DesignTokens.Colors.elevated,
                            in: RoundedRectangle(cornerRadius: DesignTokens.Layout.subCardRadius, style: .continuous)
                        )
                        .contentShape(Rectangle())
                }
                .buttonStyle(LiquidGlassPressStyle())
            }

            if totalRowCount > 6 {
                ScrollView {
                    plotsContent
                }
                .frame(maxHeight: 260)
            } else {
                plotsContent
            }
        }
        .padding(DesignTokens.Layout.cardSpacing)
        .frame(maxWidth: .infinity, alignment: .leading)
        .cardSurface(lineWidth: 0.75)
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("a2ui.readonly")
    }

    private var plotsContent: some View {
        VStack(alignment: .leading, spacing: 12) {
            ForEach(surface.plots.indices, id: \.self) { plotIndex in
                let plot = surface.plots[plotIndex]
                VStack(alignment: .leading, spacing: 6) {
                    if surface.plots.count > 1 || plot.title != surface.title {
                        Text(plot.title)
                            .font(DesignTokens.Typography.subSectionTitle)
                            .foregroundStyle(DesignTokens.Colors.textPrimary)
                            .accessibilityAddTraits(.isHeader)
                    }
                    ForEach(plot.rows.indices, id: \.self) { rowIndex in
                        let row = plot.rows[rowIndex]
                        HStack(alignment: .firstTextBaseline, spacing: 8) {
                            Text(row.label)
                                .font(DesignTokens.Typography.bodyCompact)
                                .foregroundStyle(DesignTokens.Colors.textSecondary)
                            Spacer(minLength: 8)
                            Text(row.readings)
                                .font(DesignTokens.Typography.bodyCompactNumeric)
                                .foregroundStyle(DesignTokens.Colors.textPrimary)
                                .multilineTextAlignment(.trailing)
                        }
                        .accessibilityElement(children: .combine)
                        if rowIndex < plot.rows.count - 1 {
                            Divider().overlay(DesignTokens.Colors.hairline)
                        }
                    }
                }
            }
        }
    }
}

// LazyVStack may temporarily detach a row while an adjacent card expands.
// Keep its rendered page through that transition, then release it off screen.
@MainActor @Observable
final class ChartSlot {
    private(set) var page: ChartPage?
    private(set) var height: CGFloat?
    private(set) var snapshot: UIImage?
    private(set) var failed = false
    private(set) var ready = false
    @ObservationIgnored private var release: Task<Void, Never>?

    func show(using pages: ChatVisualPages?) async {
        release?.cancel()
        release = nil
        guard page == nil, !failed else { return }
        let html = await ChatVisualResource.load.value
        guard !Task.isCancelled, page == nil else { return }
        guard let html else { failed = true; return }
        let renderer = pages?.take(html: html) ?? ChartPage(html: html)
        renderer.measure = { [weak self] h in
            guard let self else { return }
            guard let h else {
                page?.invalidate()
                page = nil
                snapshot = nil
                ready = false
                failed = true
                return
            }
            height = h
            ready = true
            snapshot = nil
        }
        page = renderer
    }

    func retry(using pages: ChatVisualPages?) async {
        release?.cancel()
        release = nil
        page?.invalidate()
        page = nil
        snapshot = nil
        ready = false
        failed = false
        await show(using: pages)
    }

    func hide() {
        guard page != nil, release == nil else { return }
        release = Task { @MainActor [weak self] in
            do { try await Task.sleep(for: .milliseconds(500)) } catch { return }
            guard let self, !Task.isCancelled else { return }
            if ready, let web = page?.web, web.bounds.width > 0, web.bounds.height > 0 {
                let config = WKSnapshotConfiguration()
                config.afterScreenUpdates = false
                if let image = try? await web.takeSnapshot(with: config), !Task.isCancelled {
                    snapshot = image
                }
            }
            guard !Task.isCancelled else { return }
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
