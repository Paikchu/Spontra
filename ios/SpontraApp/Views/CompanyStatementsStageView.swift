import SwiftUI
import WebKit

struct CompanyStatementsStageView: View {
    @Environment(SpontraStore.self) private var store
    @State private var activeComparison: StatementComparison?
    let ticker: String

    var body: some View {
        VStack(spacing: 0) {
            HStack(spacing: 0) {
                HStack(spacing: 0) {
                    ForEach(CompanyStatement.allCases, id: \.self) { statement in
                        control(statement.label, selected: store.companyStatement == statement) {
                            store.companyStatement = statement
                        }
                    }
                }
                .accessibilityElement(children: .contain)
                .accessibilityLabel("报表类型")

                Spacer(minLength: 8)

                HStack(spacing: 0) {
                    ForEach(StatementComparison.allCases, id: \.self) { comparison in
                        control(comparison.label, selected: activeComparison == comparison) {
                            store.statementComparison = comparison
                        }
                    }
                }
                .fixedSize(horizontal: true, vertical: false)
                .disabled(activeComparison == nil)
                .opacity(activeComparison == nil ? 0.5 : 1)
                .accessibilityElement(children: .contain)
                .accessibilityLabel("比较基准")
            }
            .padding(.horizontal, DesignTokens.Layout.horizontalPadding)

            CompanyStatementsPage(
                ticker: ticker,
                statement: store.companyStatement,
                comparison: store.statementComparison,
                onComparisonChange: { activeComparison = $0 }
            )
        }
        .padding(.top, DesignTokens.Layout.topSafeClearance)
    }

    private func control(_ label: String, selected: Bool, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Text(label)
                .font(.footnote.weight(.medium))
                .lineLimit(1)
                .minimumScaleFactor(0.8)
                .foregroundStyle(selected ? DesignTokens.Colors.textPrimary : DesignTokens.Colors.textSecondary)
                .padding(.horizontal, 7)
                .padding(.vertical, 6)
                .background(selected ? DesignTokens.Colors.elevated : .clear, in: Capsule())
                .frame(minWidth: 44, minHeight: 44)
                .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(selected ? .isSelected : [])
    }
}

private struct CompanyStatementsPage: View {
    @Environment(\.colorScheme) private var colorScheme
    @State private var phase: LoadPhase = .loading
    @State private var attempt = 0
    let ticker: String
    let statement: CompanyStatement
    let comparison: StatementComparison?
    let onComparisonChange: (StatementComparison?) -> Void

    enum LoadPhase {
        case loading, visible, failed
    }

    private var url: URL {
        var origin = URL(string: "https://businessview.info")!
        #if DEBUG
        if let address = ProcessInfo.processInfo.environment["SPONTRA_STATEMENTS_ORIGIN"],
           let localOrigin = URL(string: address) {
            origin = localOrigin
        }
        #endif
        let company = origin.appending(path: "companies").appending(component: ticker)
        return company.appending(queryItems: [
            URLQueryItem(name: "lang", value: "zh-CN"),
            URLQueryItem(name: "embed", value: "statement-chart"),
            URLQueryItem(name: "view", value: statement.rawValue)
        ])
    }

    var body: some View {
        ZStack {
            StatementsWebView(
                url: url,
                statement: statement,
                comparison: comparison,
                colorScheme: colorScheme,
                onPhase: { phase = $0 },
                onComparisonChange: onComparisonChange
            )
            .id(attempt)
            .opacity(phase == .visible ? 1 : 0)

            switch phase {
            case .loading:
                ProgressView()
                    .accessibilityLabel("正在加载\(statement.label)")
            case .visible:
                EmptyView()
            case .failed:
                VStack(spacing: 10) {
                    Text("\(statement.label)加载失败")
                        .foregroundStyle(DesignTokens.Colors.textSecondary)
                    Button("重试") {
                        phase = .loading
                        attempt += 1
                    }
                    .tint(DesignTokens.Colors.techCyan)
                }
                .font(.footnote)
            }
        }
    }
}

private struct StatementsWebView: UIViewRepresentable {
    let url: URL
    let statement: CompanyStatement
    let comparison: StatementComparison?
    let colorScheme: ColorScheme
    let onPhase: (CompanyStatementsPage.LoadPhase) -> Void
    let onComparisonChange: (StatementComparison?) -> Void

    func makeCoordinator() -> Coordinator {
        Coordinator(
            url: url,
            statement: statement,
            comparison: comparison,
            onPhase: onPhase,
            onComparisonChange: onComparisonChange
        )
    }

    func makeUIView(context: Context) -> WKWebView {
        let configuration = WKWebViewConfiguration()
        configuration.userContentController.add(context.coordinator, contentWorld: .defaultClient, name: "statementComparison")
        configuration.userContentController.addUserScript(WKUserScript(
            source: Self.comparisonBridge,
            injectionTime: .atDocumentEnd,
            forMainFrameOnly: true,
            in: .defaultClient
        ))
        let webView = WKWebView(frame: .zero, configuration: configuration)
        webView.navigationDelegate = context.coordinator
        webView.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        webView.scrollView.contentInsetAdjustmentBehavior = .never
        webView.scrollView.contentInset.bottom = DesignTokens.Layout.companyDockClearance
        webView.scrollView.verticalScrollIndicatorInsets.bottom = DesignTokens.Layout.companyDockClearance
        webView.load(URLRequest(url: url))
        return webView
    }

    func updateUIView(_ webView: WKWebView, context: Context) {
        webView.overrideUserInterfaceStyle = colorScheme == .dark ? .dark : .light
        context.coordinator.select(statement, comparison: comparison, in: webView)
    }

    // Keep the embedded chart's comparison rules and reflect its available selection in the native row.
    private static let comparisonBridge = """
        (() => {
            const selector = '.statement-chart-figure > figcaption > [role="radiogroup"]';
            const style = document.createElement('style');
            style.textContent = `${selector} { display: none; }`;
            document.head.append(style);

            let requested = 0;
            let reported;
            let clicked;
            const comparisons = new Map([
                ['\(StatementComparison.yearOverYear.label)', \(StatementComparison.yearOverYear.rawValue)],
                ['\(StatementComparison.quarterOverQuarter.label)', \(StatementComparison.quarterOverQuarter.rawValue)]
            ]);
            const basisOf = (radio) => comparisons.get(radio?.textContent.trim());
            const sync = () => {
                const group = document.querySelector(selector);
                const radios = group ? Array.from(group.querySelectorAll('[role="radio"]')) : [];
                const target = radios.find(radio => basisOf(radio) === requested);
                if (target && target !== clicked && target.getAttribute('aria-checked') !== 'true') {
                    clicked = target;
                    target.click();
                    return;
                }
                const checked = radios.find(radio => radio.getAttribute('aria-checked') === 'true');
                const active = basisOf(checked) ?? 0;
                if (active === reported) return;
                reported = active;
                window.webkit.messageHandlers.statementComparison.postMessage(active);
            };

            window.setStatementComparison = (value) => {
                if (value !== requested) clicked = null;
                requested = value;
                sync();
            };
            new MutationObserver(sync).observe(document.getElementById('root'), {
                subtree: true, childList: true, attributes: true, attributeFilter: ['aria-checked']
            });
            sync();
        })();
        """

    final class Coordinator: NSObject, WKNavigationDelegate, WKScriptMessageHandler {
        let url: URL
        let onPhase: (CompanyStatementsPage.LoadPhase) -> Void
        let onComparisonChange: (StatementComparison?) -> Void
        private var statement: CompanyStatement
        private var comparison: StatementComparison?
        private var loaded = false

        init(
            url: URL,
            statement: CompanyStatement,
            comparison: StatementComparison?,
            onPhase: @escaping (CompanyStatementsPage.LoadPhase) -> Void,
            onComparisonChange: @escaping (StatementComparison?) -> Void
        ) {
            self.url = url
            self.statement = statement
            self.comparison = comparison
            self.onPhase = onPhase
            self.onComparisonChange = onComparisonChange
        }

        func select(_ next: CompanyStatement, comparison: StatementComparison?, in webView: WKWebView) {
            guard next != statement || comparison != self.comparison else { return }
            statement = next
            self.comparison = comparison
            if loaded { showSelection(in: webView) }
        }

        private func showSelection(in webView: WKWebView) {
            webView.evaluateJavaScript("""
                (() => {
                    const address = new URL(location.href);
                    if (address.searchParams.get("view") !== "\(statement.rawValue)") {
                        address.searchParams.set("view", "\(statement.rawValue)");
                        history.replaceState(history.state, "", address);
                        window.scrollTo(0, 0);
                        window.dispatchEvent(new PopStateEvent("popstate"));
                    }
                    window.setStatementComparison(\(comparison?.rawValue ?? 0));
                })()
                """, in: nil, in: .defaultClient, completionHandler: nil)
        }

        func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage) {
            onComparisonChange((message.body as? Int).flatMap(StatementComparison.init(rawValue:)))
        }

        func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction) async -> WKNavigationActionPolicy {
            if action.targetFrame?.isMainFrame == false { return .allow }
            guard let destination = action.request.url else { return .cancel }
            if action.targetFrame != nil, destination.scheme == url.scheme, destination.host == url.host,
               destination.port == url.port, destination.path == url.path {
                return .allow
            }
            if action.navigationType == .linkActivated, destination.scheme == "https" {
                _ = await UIApplication.shared.open(destination)
            }
            return .cancel
        }

        func webView(_ webView: WKWebView, didCommit navigation: WKNavigation!) {
            onPhase(.visible)
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            loaded = true
            showSelection(in: webView)
        }

        func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
            onComparisonChange(nil)
            onPhase(.failed)
        }

        func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
            onComparisonChange(nil)
            onPhase(.failed)
        }
    }
}
