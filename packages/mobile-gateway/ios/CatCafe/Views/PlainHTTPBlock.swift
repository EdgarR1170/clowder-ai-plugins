import CatCafeKit
import WebKit

/// The rule every web view showing cats' HTML puts on before it loads anything. The app has ATS off (see
/// Info.plist) so the relay line's pinned certificate can be used at all; this keeps cats' HTML where ATS kept it:
/// no plain http for the page or anything on it.
///
/// Compiled once, the first time a page asks for it (a few milliseconds). Until it is on a web view, that web view
/// loads nothing; if WebKit refuses to compile it, the page stays empty and the web view's next update asks again
/// (`RuledPageLoader`).
@MainActor
enum PlainHTTPBlock {
    static let rule = SharedOnce<WKContentRuleList> { done in
        WKContentRuleListStore.default().compileContentRuleList(
            forIdentifier: WebContentRules.plainHTTPIdentifier,
            encodedContentRuleList: WebContentRules.plainHTTPBlocked
        ) { list, _ in
            Task { @MainActor in done(list) }
        }
    }

    /// The pages of one web view whose content controller is `controller`; `load` loads one page into it.
    static func pages(on controller: WKUserContentController, load: @escaping @MainActor (String) -> Void) -> RuledPageLoader<WKContentRuleList> {
        RuledPageLoader(rule: rule, install: { [weak controller] in controller?.add($0) }, load: load)
    }
}
