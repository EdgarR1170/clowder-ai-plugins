import CatCafeKit
import Foundation

/// The last timing of one line in 设置 → 线路.
enum LineReading: Equatable {
    case measuring
    case ms(Int)
    case down
}

/// 设置 → 线路 for a Mac behind a tunnel: the tunnel and, when the Mac has one, its relay line (protocol "Relay
/// line"). 自动 uses whichever answered faster last time and falls back to the other; the other two use that line
/// alone. A Mac on the LAN has one way in and shows none of this.
extension AppModel {
    nonisolated private static let lineKey = "catcafe.line.v1"

    nonisolated static func savedLineChoice() -> Line {
        UserDefaults.standard.string(forKey: lineKey).flatMap(Line.init(rawValue:)) ?? .auto
    }

    var linesShown: Bool { paired?.endpoint.tunnelHost != nil }

    /// What the relay line is called: the name the Mac gives it, else 「中转」.
    var relayName: String {
        let label = client?.relayRoute?.label ?? paired?.endpoint.relay?.label
        return label.flatMap { $0.isEmpty ? nil : $0 } ?? "中转"
    }

    var hasRelay: Bool { client?.relayRoute != nil }

    func applyLineChoice() {
        client?.useLines(relay: client?.relayRoute ?? paired?.endpoint.relay, choice: lineChoice)
    }

    func chooseLine(_ line: Line) {
        lineChoice = line
        UserDefaults.standard.set(line.rawValue, forKey: Self.lineKey)
        applyLineChoice()
    }

    /// Asks the Mac where its relay is (over a line already trusted), then times each line once more.
    func refreshLines() async {
        guard linesShown, let client, !linesRefreshing else { return }
        linesRefreshing = true
        defer { linesRefreshing = false }
        if let routes = try? await client.routes() {
            let relay = routes.relay?.baseURL != nil ? routes.relay : nil
            guard self.client === client else { return }
            client.useLines(relay: relay, choice: lineChoice)
            keepRelay(relay)
        }
        var measuring: [Line: LineReading] = [.tunnel: .measuring]
        if hasRelay { measuring[.relay] = .measuring }
        lineReadings = measuring
        async let tunnelMs = client.measure(.tunnel)
        async let relayMs = client.measure(.relay)
        let (t, r) = await (tunnelMs, relayMs)
        guard self.client === client else { return }
        var readings: [Line: LineReading] = [.tunnel: t.map(LineReading.ms) ?? .down]
        if client.relayRoute != nil { readings[.relay] = r.map(LineReading.ms) ?? .down }
        lineReadings = readings
        lineFaster = LinePlan.faster(tunnelMs: t, relayMs: client.relayRoute != nil ? r : nil)
        client.setFaster(lineFaster)
    }
}
