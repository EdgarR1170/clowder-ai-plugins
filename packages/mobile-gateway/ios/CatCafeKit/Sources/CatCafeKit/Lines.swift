import Foundation

/// The relay line as `GET /v1/routes` describes it: where to dial, which certificate to pin there (the relay
/// certificate, not the one that names the Mac), and what to call the line when the gateway names it.
public struct RelayRoute: Codable, Hashable, Sendable {
    public var host: String
    public var port: Int
    /// SHA-256 of the relay certificate (DER), lowercase hex.
    public var fingerprint: String
    public var label: String?

    public init(host: String, port: Int, fingerprint: String, label: String? = nil) {
        self.host = host.lowercased()
        self.port = port
        self.fingerprint = CertificatePin.normalize(fingerprint)
        self.label = label
    }

    /// `https://<host>:<port>`, or nil when this is not an address the app dials (an IPv4 address or a DNS name,
    /// a port, a whole fingerprint).
    public var baseURL: URL? {
        guard (1...65535).contains(port), CertificatePin.isValidFingerprint(fingerprint),
              Self.isIPv4(host) || GatewayEndpoint.isHostname(host)
        else { return nil }
        var components = URLComponents()
        components.scheme = "https"
        components.host = host
        components.port = port
        return components.url
    }

    static func isIPv4(_ text: String) -> Bool {
        let parts = text.split(separator: ".", omittingEmptySubsequences: false)
        return parts.count == 4 && parts.allSatisfy { part in
            (1...3).contains(part.count) && part.allSatisfy(\.isASCII) && part.allSatisfy(\.isNumber)
                && (part.count == 1 || part.first != "0") && Int(part).map { $0 <= 255 } == true
        }
    }
}

public struct RoutesResponse: Decodable, Sendable {
    public let relay: RelayRoute?
}

/// Which way the phone reaches a gateway that is behind a tunnel: whichever answered faster when last measured,
/// or always the relay, or always the tunnel. A gateway on the LAN has one way and is not affected.
public enum Line: String, Codable, CaseIterable, Sendable {
    case auto
    case relay
    case tunnel
}

/// The addresses to try, in order, for a gateway behind a tunnel. Pure, so the order is tested without a network.
public struct LinePlan: Equatable, Sendable {
    public var tunnel: URL
    /// Nil until the gateway has said where its relay is (or while it has none).
    public var relay: URL?
    public var choice: Line
    /// The line that answered faster when last measured; nil before that.
    public var faster: Line?

    public init(tunnel: URL, relay: URL?, choice: Line, faster: Line?) {
        self.tunnel = tunnel
        self.relay = relay
        self.choice = choice
        self.faster = faster
    }

    /// The owner's choice alone when he made one; on 自动 the faster line first and the other behind it.
    /// Without a relay (not known yet, or switched off on the Mac) only the tunnel, whatever the choice.
    public var bases: [URL] {
        guard let relay else { return [tunnel] }
        switch choice {
        case .tunnel: return [tunnel]
        case .relay: return [relay]
        case .auto: return faster == .relay ? [relay, tunnel] : [tunnel, relay]
        }
    }

    /// From two measurements (ms, nil = no answer): the line to try first on 自动.
    public static func faster(tunnelMs: Int?, relayMs: Int?) -> Line? {
        switch (tunnelMs, relayMs) {
        case let (t?, r?): return r < t ? .relay : .tunnel
        case (nil, _?): return .relay
        case (_?, nil): return .tunnel
        case (nil, nil): return nil
        }
    }
}
