import CatCafeKit
import Network
import os

/// Local timing only. A phone on Wi-Fi may still be paired through a tunnel.
/// No audio, transcripts, device identifiers, network names or hostnames are logged.
@MainActor
final class DictationTiming {
    private static let log = Logger(subsystem: "CatCafe", category: "Dictation")
    private static var buckets: [String: [Int]] = [:]
    private let monitor = NWPathMonitor()
    private let route: String
    private var first: Int?
    private var stopped: ContinuousClock.Instant?
    private var onset: ContinuousClock.Instant?
    private let clock = ContinuousClock()

    init(_ client: GatewayClient) {
        route = client.endpoint.publicHost == nil ? "direct" : "tunnel"
        monitor.start(queue: DispatchQueue(label: "CatCafe.dictation.link"))
    }

    func voice() { if onset == nil { onset = clock.now } }
    func stop() { stopped = clock.now }
    func preview() {
        if first == nil, let onset { first = milliseconds(since: onset) }
    }

    func finish(accepted: Bool) {
        defer { monitor.cancel() }
        guard accepted, let stopped, let first else { return }
        let path = monitor.currentPath
        let link = path.usesInterfaceType(.wifi) ? "wifi" : path.usesInterfaceType(.cellular) ? "cellular" : "other"
        #if targetEnvironment(simulator)
        let platform = "simulator"
        #else
        let platform = "phone"
        #endif
        let duration = milliseconds(since: stopped)
        for (name, value) in [("first", first), ("final", duration)] {
            let key = "\(platform)-\(link)-\(route)-\(name)"
            Self.buckets[key, default: []].append(value)
            let sorted = Self.buckets[key, default: []].sorted()
            let p50 = sorted[(sorted.count - 1) / 2]
            let p90 = sorted[(sorted.count * 9 - 1) / 10]
            Self.log.notice("\(key, privacy: .public) ms=\(value) n=\(sorted.count) p50=\(p50) p90=\(p90)")
        }
    }

    private func milliseconds(since start: ContinuousClock.Instant) -> Int {
        let elapsed = (clock.now - start).components
        return Int(elapsed.seconds * 1_000 + elapsed.attoseconds / 1_000_000_000_000_000)
    }
}
