import CatCafeKit
import SwiftUI
import WebKit

/// Widget pages read in this conversation, and how each box follows its page's height, so a row that scrolls away and
/// back neither reads the page again nor jumps in height.
@MainActor
final class WidgetPageCache {
    var pages: [String: String] = [:]
    var heights: [String: WidgetHeight] = [:]

    static func key(_ messageId: String, _ blockId: String) -> String { "\(messageId)\u{1F}\(blockId)" }
}

/// A cat's HTML widget, as the web chat shows it (`HtmlWidgetBlock`): one bordered box with the title in a strip on top,
/// the page in its own web view, first at the height the cat asked for (300 when it asked none, at most 720), then at
/// the page's own height. A page taller than 720 folds under a fade, with 「展开完整内容」 in a row at the bottom. The page
/// gets nothing of the app (no script message handler). A link to a web page opens in the browser. A page whose height
/// follows the box's keeps the height it has, with the web's note under it (`WidgetHeight`).
///
/// The phone reads the page when it shows the widget, so it has two states the web chat has not: those take the words
/// of the web's Works page, which reads a widget the same way.
struct HtmlWidgetView: View {
    @Environment(AppModel.self) private var app
    @Environment(\.openURL) private var openURL
    let widget: MessageBlock.Widget
    let conversationId: String
    let messageId: String
    @State private var page: Load = .loading
    @State private var follow = WidgetHeight()
    @State private var expanded = false
    @State private var attempt = 0

    enum Load: Equatable { case loading, ready(String), unavailable, failed }

    /// Web `resolveWidgetPresentation`: at most 720 before the page is opened in full.
    static let cap: CGFloat = 720
    /// Web: the fade over a folded page (`h-24`).
    static let fade: CGFloat = 96

    private var cache: WidgetPageCache { app.store(for: conversationId).widgetPages }
    private var key: String { WidgetPageCache.key(messageId, widget.id) }
    private var asked: CGFloat { min(Self.cap, CGFloat(widget.height ?? 300)) }
    private var full: CGFloat { follow.height.map { CGFloat($0) } ?? asked }
    /// A page past the cap, shown: it folds, with the open/close row.
    private var folds: Bool {
        guard case .ready = page else { return false }
        return full > Self.cap
    }

    var body: some View {
        VStack(spacing: 0) {
            if let title = widget.title, !title.isEmpty {
                Text(title)
                    .font(.system(size: 12, weight: .medium))
                    .foregroundStyle(Palette.muted)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .background(Palette.canvas)
                rule
            }
            content
            if case .ready = page, follow.followsTheBox {
                rule
                Text(String(localized: "内容高度依赖视口，无法确认完整内容可达。"))
                    .font(.system(size: 12))
                    .foregroundStyle(Palette.warningText)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 8)
                    .accessibilityIdentifier("widgetHeightNote-\(widget.id)")
            }
            if folds {
                rule
                Button(expanded ? String(localized: "收起完整内容") : String(localized: "展开完整内容")) { expanded.toggle() }
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Palette.warningText)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 6)
                    .accessibilityIdentifier("widgetExpand-\(widget.id)")
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 2)
                    .background(Palette.surface2)
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: 10))
        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Palette.hairline, lineWidth: 1))
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("widget-\(widget.id)")
        .task(id: "\(key)\u{1F}\(attempt)") { await load() }
    }

    private var rule: some View { Rectangle().fill(Palette.hairline).frame(height: 1) }

    @ViewBuilder private var content: some View {
        switch page {
        case .loading:
            Text(String(localized: "正在准备完整内容…"))
                .font(.system(size: 12))
                .foregroundStyle(Palette.muted)
                .frame(maxWidth: .infinity)
                .frame(height: asked)
                .background(Palette.surface2)
        case .ready(let html):
            WidgetWebView(html: html, onMeasure: measured, onOpen: open)
                .frame(height: expanded ? full : min(full, Self.cap))
                .overlay(alignment: .bottom) {
                    if full > Self.cap && !expanded {
                        LinearGradient(colors: [Palette.surface2.opacity(0), Palette.surface2], startPoint: .top, endPoint: .bottom)
                            .frame(height: Self.fade)
                            .allowsHitTesting(false)
                    }
                }
                .accessibilityIdentifier("widgetPage-\(widget.id)")
        case .unavailable:
            Text(String(localized: "找不到这个 HTML 块，或你没有查看权限。"))
                .font(.system(size: 12))
                .foregroundStyle(Palette.muted)
                .multilineTextAlignment(.center)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
                .padding(.vertical, 24)
        case .failed:
            VStack(spacing: 10) {
                Text(String(localized: "读取 HTML 正文失败。")).font(.system(size: 12)).foregroundStyle(Palette.criticalText)
                Button(String(localized: "重试")) { attempt += 1 }
                    .font(.system(size: 12, weight: .semibold))
                    .foregroundStyle(Palette.warningText)
                    .accessibilityIdentifier("widgetRetry-\(widget.id)")
            }
            .frame(maxWidth: .infinity)
            .padding(.vertical, 24)
        }
    }

    private func measured(_ sample: WidgetHeight.Sample) {
        var next = follow
        next.take(sample)
        guard next != follow else { return }
        follow = next
        cache.heights[key] = next
    }

    private func open(_ url: URL) {
        guard url.scheme == "http" || url.scheme == "https" else { return }
        openURL(url)
    }

    private func load() async {
        if let html = cache.pages[key] {
            follow = cache.heights[key] ?? WidgetHeight()
            page = .ready(html)
            return
        }
        guard let client = app.client else {
            page = .failed
            return
        }
        page = .loading
        do {
            let read = try await client.widgetPage(conversationId: conversationId, messageId: messageId, blockId: widget.id)
            cache.pages[key] = read.html
            page = .ready(read.html)
        } catch GatewayError.http(let status, _, _) where status == 404 || status == 403 {
            page = .unavailable
        } catch {
            // A row that scrolled away is read again when it comes back; only a real failure shows as one.
            if !Task.isCancelled { page = .failed }
        }
    }
}

/// The widget's web view: scrolling off (the row grows instead), no pop-up windows (as in the web's sandbox), the page's
/// height and the box it was laid out in read from the page after it loads and whenever its content size changes.
///
/// The page is laid out at the box's width, as the web's iframe lays it out: without a viewport, iOS lays a page out
/// 980 px wide and shrinks it into the box, so a cat's 16 px words came out about 6 pt tall. The viewport is given
/// before the page has any content, so the page is never laid out at 980 first: in that moment a page sized by its
/// viewport (100vh) measured 562 in a 200 box (the 980 layout's 530, and its margins), and the box took it. A page's
/// own viewport comes later and is the one that holds.
private struct WidgetWebView: UIViewRepresentable {
    static let fitToBox = WKUserScript(source: """
        var m = document.createElement('meta');
        m.name = 'viewport';
        m.content = 'width=device-width, initial-scale=1';
        document.documentElement.appendChild(m);
        """, injectionTime: .atDocumentStart, forMainFrameOnly: true)

    let html: String
    var onMeasure: (WidgetHeight.Sample) -> Void
    var onOpen: (URL) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    func makeUIView(context: Context) -> WKWebView {
        let config = WKWebViewConfiguration()
        config.allowsInlineMediaPlayback = true
        config.userContentController.addUserScript(Self.fitToBox)
        let view = WKWebView(frame: .zero, configuration: config)
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.bounces = false
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        context.coordinator.watch(view)
        context.coordinator.loaded = html
        let pages = PlainHTTPBlock.pages(on: view.configuration.userContentController) { [weak view] page in
            view?.loadHTMLString(page, baseURL: nil)
        }
        context.coordinator.pages = pages
        pages.show(html)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.parent = self
        guard context.coordinator.loaded != html else {
            context.coordinator.pages?.retry()
            return
        }
        context.coordinator.loaded = html
        context.coordinator.pages?.show(html)
    }

    static func dismantleUIView(_ view: WKWebView, coordinator: Coordinator) {
        coordinator.sizeWatch = nil
    }

    final class Coordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
        var parent: WidgetWebView
        var loaded: String?
        /// Loads behind the plain-http rule (`PlainHTTPBlock`): nothing before it is on.
        var pages: RuledPageLoader<WKContentRuleList>?
        var sizeWatch: NSKeyValueObservation?

        init(_ parent: WidgetWebView) { self.parent = parent }

        func watch(_ view: WKWebView) {
            sizeWatch = view.scrollView.observe(\.contentSize, options: [.new]) { [weak self, weak view] _, _ in
                Task { @MainActor in
                    guard let self, let view else { return }
                    self.measure(view)
                }
            }
        }

        @MainActor func measure(_ view: WKWebView) {
            let read = "[Math.ceil(document.documentElement.getBoundingClientRect().height), innerHeight, innerWidth]"
            view.evaluateJavaScript(read) { [weak self] value, _ in
                guard let self, let numbers = value as? [NSNumber], numbers.count == 3 else { return }
                self.parent.onMeasure(.init(content: numbers[0].doubleValue, viewportHeight: numbers[1].doubleValue,
                                            viewportWidth: numbers[2].doubleValue))
            }
        }

        func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
            measure(webView)
        }

        func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                     decisionHandler: @escaping @MainActor (WKNavigationActionPolicy) -> Void) {
            if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url {
                decisionHandler(.cancel)
                parent.onOpen(url)
                return
            }
            decisionHandler(.allow)
        }

        /// `target="_blank"` and `window.open`: no new window; a tapped link opens like any other.
        func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration,
                     for navigationAction: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
            if navigationAction.navigationType == .linkActivated, let url = navigationAction.request.url { parent.onOpen(url) }
            return nil
        }
    }
}
