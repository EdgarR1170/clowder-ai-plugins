import Foundation

extension MessageBlock {
    /// A small HTML page the cat made (host `html_widget`), without its HTML: the phone reads the page when it shows it.
    public struct Widget: Codable, Hashable, Sendable {
        public var id: String
        public var title: String?
        /// The height the cat asked for, 50-2000 px.
        public var height: Int?

        public init(id: String, title: String? = nil, height: Int? = nil) {
            self.id = id
            self.title = title
            self.height = height
        }
    }
}

/// One widget's page, as the host's block route answers it.
public struct WidgetPage: Hashable, Sendable {
    public var html: String
    public var title: String?
    public var height: Int?

    public init(html: String, title: String? = nil, height: Int? = nil) {
        self.html = html
        self.title = title
        self.height = height
    }

    /// The host's `{threadId, messageId, block: {id, kind, v, html, title?, height?}}`, read as the web reads it
    /// (`parseBlock`): it must be this message's block, an `html_widget` of version 1 with its HTML; anything else is nil.
    public static func parse(_ data: Data, messageId: String, blockId: String) -> WidgetPage? {
        guard let body = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
              body["messageId"] as? String == messageId,
              let block = body["block"] as? [String: Any],
              block["id"] as? String == blockId,
              block["kind"] as? String == "html_widget",
              (block["v"] as? NSNumber)?.intValue == 1,
              let html = block["html"] as? String else { return nil }
        return WidgetPage(html: html, title: block["title"] as? String, height: (block["height"] as? NSNumber)?.intValue)
    }
}

/// The height a widget's box takes, as the web chat's `reduceWidgetLayout` decides it: the page's own height, measured
/// in the box, except when the page's height follows the box's (`min-height: 100vh`, or `height: 100%` with a margin).
/// Then each height the box takes makes the page taller again, so the box keeps the height it has and the widget says
/// so (web `viewport-feedback`).
public struct WidgetHeight: Equatable, Sendable {
    /// One measure of the page: its height, and the box it was laid out in (`innerHeight`, `innerWidth`).
    public struct Sample: Equatable, Sendable {
        public var content: Double
        public var viewportHeight: Double
        public var viewportWidth: Double

        public init(content: Double, viewportHeight: Double, viewportWidth: Double) {
            self.content = content
            self.viewportHeight = viewportHeight
            self.viewportWidth = viewportWidth
        }
    }

    /// Web `HEIGHT_FEEDBACK_EPSILON`.
    static let tolerance = 2.0

    /// The box's height; nil until the page is measured.
    public private(set) var height: Double?
    /// The page's height follows the box's, so the box stopped following the page.
    public private(set) var followsTheBox = false
    /// The measure `height` came from.
    private var basis: Sample?
    /// The latest measure: a page that changes in a box that does not has changed itself.
    private var latest: Sample?

    public init() {}

    public mutating func take(_ sample: Sample) {
        // A web view not laid out yet measures in a box of nothing.
        guard sample.content >= 1, sample.viewportHeight >= 1, sample.viewportWidth >= 1 else { return }
        defer { latest = sample }
        if let latest, Self.near(sample.viewportHeight, latest.viewportHeight),
           Self.near(sample.viewportWidth, latest.viewportWidth), !Self.near(sample.content, latest.content) {
            basis = nil // the web drops its last measure when the page's content changes
        }
        if let basis, let height, Self.feedsBack(from: basis, height: height, to: sample) {
            followsTheBox = true
            return
        }
        height = sample.content
        basis = sample
        followsTheBox = false
    }

    /// Web `parentChildFeedback`: the box took the last height, and the page then moved the same way, by at least as
    /// much as the box did.
    private static func feedsBack(from basis: Sample, height: Double, to sample: Sample) -> Bool {
        let boxMoved = sample.viewportHeight - basis.viewportHeight
        let pageMoved = sample.content - height
        return near(sample.viewportWidth, basis.viewportWidth)
            && near(sample.viewportHeight, height)
            && abs(boxMoved) > tolerance && abs(pageMoved) > tolerance
            && (boxMoved > 0) == (pageMoved > 0)
            && abs(pageMoved) >= abs(boxMoved) - tolerance
    }

    private static func near(_ a: Double, _ b: Double) -> Bool { abs(a - b) <= tolerance }
}

extension GatewayClient {
    /// `GET /v1/conversations/:id/messages/:messageId/widgets/:blockId`: one widget's page. The host answers 404 for a
    /// widget it will not show (`GatewayError.http(status: 404, …)`); an answer that is not this widget throws.
    public func widgetPage(conversationId: String, messageId: String, blockId: String) async throws -> WidgetPage {
        let (data, _) = try await perform("GET", path: ["v1", "conversations", conversationId, "messages", messageId, "widgets", blockId],
                                          timeout: 20)
        guard let page = WidgetPage.parse(data, messageId: messageId, blockId: blockId) else {
            throw GatewayError.decoding("not this widget's page")
        }
        return page
    }
}
