import Foundation
import XCTest
#if canImport(WebKit)
import WebKit
#endif
@testable import CatCafeKit

/// The two apps' ATS settings, and the web-content rule that stands in for ATS in the web views.
final class TransportSecurityTests: XCTestCase {
    /// `packages/mobile-gateway/ios/`, found from this file's path.
    private static let iosDirectory = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent() // -> CatCafeKitTests/
        .deletingLastPathComponent() // -> Tests/
        .deletingLastPathComponent() // -> CatCafeKit/
        .deletingLastPathComponent() // -> ios/

    private func transportSecurity(of app: String) throws -> [String: Any] {
        let url = Self.iosDirectory.appendingPathComponent(app).appendingPathComponent("Info.plist")
        let plist = try PropertyListSerialization.propertyList(from: Data(contentsOf: url), format: nil) as? [String: Any]
        return try XCTUnwrap(plist?["NSAppTransportSecurity"] as? [String: Any], app)
    }

    /// The relay line is a public address whose certificate the app pins and no public authority issued. ATS
    /// refuses that handshake whatever the trust delegate says (system trust fails: not anchored, no host name),
    /// so ATS is off; and none of the keys that make iOS ignore NSAllowsArbitraryLoads is present.
    func testBothAppsTurnATSOffWithoutTheKeysThatCancelIt() throws {
        for app in ["CatCafe", "CatCafeWatch"] {
            let ats = try transportSecurity(of: app)
            XCTAssertEqual(ats["NSAllowsArbitraryLoads"] as? Bool, true, app)
            for key in ["NSAllowsLocalNetworking", "NSAllowsArbitraryLoadsInWebContent", "NSAllowsArbitraryLoadsForMedia"] {
                XCTAssertNil(ats[key], "\(app): \(key) makes iOS ignore NSAllowsArbitraryLoads")
            }
        }
    }

    func testWebContentRuleBlocksPlainHTTPAndNothingElse() throws {
        let json = try JSONSerialization.jsonObject(with: Data(WebContentRules.plainHTTPBlocked.utf8))
        let rules = try XCTUnwrap(json as? [[String: [String: String]]])
        XCTAssertEqual(rules.count, 1)
        XCTAssertEqual(rules[0]["action"]?["type"], "block")
        XCTAssertNil(rules[0]["trigger"]?["url-filter-is-case-sensitive"])
        let regex = try NSRegularExpression(pattern: XCTUnwrap(rules[0]["trigger"]?["url-filter"]), options: [.caseInsensitive])
        func blocked(_ url: String) -> Bool { regex.firstMatch(in: url, range: NSRange(url.startIndex..., in: url)) != nil }
        for url in ["http://example.com/a.png", "HTTP://example.com/", "http://10.0.0.2:8080/x.js"] {
            XCTAssertTrue(blocked(url), url)
        }
        for url in ["https://example.com/a.png", "about:blank", "data:image/png;base64,AA", "blob:https://example.com/1"] {
            XCTAssertFalse(blocked(url), url)
        }
    }

    #if canImport(WebKit) && os(macOS)
    /// The same compiler the app uses accepts the rule; a rule it refused would leave every page unloaded.
    @MainActor
    func testWebContentRuleCompiles() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent("catcafe-rules-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: directory) }
        let store = try XCTUnwrap(WKContentRuleListStore(url: directory))
        let list = try await store.compileContentRuleList(
            forIdentifier: WebContentRules.plainHTTPIdentifier,
            encodedContentRuleList: WebContentRules.plainHTTPBlocked
        )
        XCTAssertEqual(list?.identifier, WebContentRules.plainHTTPIdentifier)
    }
    #endif
}
