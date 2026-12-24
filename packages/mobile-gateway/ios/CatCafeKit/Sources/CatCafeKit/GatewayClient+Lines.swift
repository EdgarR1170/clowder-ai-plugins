import Foundation

/// What a client knows about the lines to a gateway behind a tunnel.
struct LineState: Sendable {
    var relay: RelayRoute?
    var choice: Line = .auto
    var faster: Line?
}

/// The relay line next to the tunnel (protocol "Relay line"): learning where it is, the owner's choice of line,
/// and timing each line. A gateway on the LAN has one way in and none of this applies to it.
extension GatewayClient {
    /// `GET /v1/routes`, over whichever line answers. The relay certificate is only ever learned here, over a line
    /// already trusted (the tunnel, or the relay pinned from an earlier answer).
    public func routes() async throws -> RoutesResponse {
        let (data, _) = try await perform("GET", path: ["v1", "routes"])
        return try decode(RoutesResponse.self, data)
    }

    /// The relay to use (nil: none) and the owner's choice. A relay that is not an address the app dials is
    /// treated as none.
    public func useLines(relay: RelayRoute?, choice: Line) {
        let usable = endpoint.tunnelHost != nil && relay?.baseURL != nil ? relay : nil
        trust.pinRelay(usable)
        lines.withLock { state in
            if state.relay != usable { state.faster = nil }
            state.relay = usable
            state.choice = choice
        }
    }

    public var lineChoice: Line { lines.withLock { $0.choice } }
    public var relayRoute: RelayRoute? { lines.withLock { $0.relay } }

    /// Records which line answered faster; on 自动 the next request starts there.
    public func setFaster(_ line: Line?) {
        lines.withLock { $0.faster = line }
        if let line, let base = base(of: line) { preferredBase.withLock { $0 = base } }
    }

    /// How long one small request takes on that line now (ms, the best of three on one connection, so the
    /// handshake does not count), or nil when it does not answer. Always on that line, whatever the choice.
    public func measure(_ line: Line, attempts: Int = 3) async -> Int? {
        guard let base = base(of: line) else { return nil }
        var best: Int?
        for _ in 0..<max(1, attempts) {
            let request = makeRequest("GET", base: base, path: ["v1", "routes"], query: [], body: nil, authorized: true, timeout: 6)
            let clock = ContinuousClock()
            let started = clock.now
            do {
                let (_, response) = try await session.data(for: request)
                guard (response as? HTTPURLResponse)?.statusCode == 200 else { return nil }
            } catch {
                return nil
            }
            let elapsed = started.duration(to: clock.now)
            let ms = Int(elapsed.components.seconds * 1000 + elapsed.components.attoseconds / 1_000_000_000_000_000)
            best = min(best ?? ms, ms)
        }
        return best
    }

    /// The address of one line: the tunnel's hostname, or the relay's address once known.
    func base(of line: Line) -> URL? {
        guard endpoint.tunnelHost != nil else { return nil }
        switch line {
        case .tunnel: return endpoint.baseURLs.first
        case .relay: return lines.withLock { $0.relay }?.baseURL
        case .auto: return nil
        }
    }

    /// Addresses in the order to try them, before the one that last answered is moved to the front.
    func lineBases() -> [URL] {
        guard endpoint.tunnelHost != nil, let tunnel = endpoint.baseURLs.first else { return endpoint.baseURLs }
        let state = lines.withLock { $0 }
        return LinePlan(tunnel: tunnel, relay: state.relay?.baseURL, choice: state.choice, faster: state.faster).bases
    }
}
