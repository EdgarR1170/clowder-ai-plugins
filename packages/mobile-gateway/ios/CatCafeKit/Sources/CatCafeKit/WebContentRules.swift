import Foundation

/// Content rules for the web views that show cats' HTML (widgets in a conversation, HTML works).
///
/// The apps turn ATS off (see the Info.plist comment): the relay line's certificate is pinned by the app, not
/// issued by a public authority, and on a public address ATS refuses it whatever the trust delegate decides.
/// Web content is not pinned, so this gives it back what ATS gave it before: nothing over plain http, neither
/// the page nor anything on it. `https:`, `data:`, `blob:` and `about:` load as they did.
public enum WebContentRules {
    public static let plainHTTPIdentifier = "catcafe.no-plain-http"
    /// WebKit content-rule JSON; `url-filter` is matched case-insensitively unless a rule says otherwise.
    public static let plainHTTPBlocked = #"[{"trigger":{"url-filter":"^http:"},"action":{"type":"block"}}]"#
}
