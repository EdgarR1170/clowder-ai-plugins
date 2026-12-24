import Foundation

/// One mono, 16 kHz PCM window. Interim hypotheses replace each other. Commit
/// at pauses, with a hard upper bound even when the speaker never takes a breath.
///
/// The gateway keeps the window being spoken into and rebuilds it next to the recognizer, so each
/// sample crosses the phone's link once: a packet carries only the samples after `from`, the first one
/// the gateway has not confirmed. `full` keeps the whole window in case the gateway asks for it again.
public struct SpeechWindow {
    public struct Packet: Sendable {
        /// Which window of this dictation (1, 2, …).
        public var window: Int
        /// The first sample sent, counted from the start of the window.
        public var from: Int
        /// The whole window up to the end of this packet.
        public var full: [Int16]
        public var committed: Bool

        public var end: Int { full.count }

        /// 16-bit little-endian PCM of the samples from `from` on.
        public var pcm: Data {
            full[from...].withUnsafeBufferPointer { samples in
                var data = Data(capacity: samples.count * 2)
                for sample in samples {
                    withUnsafeBytes(of: sample.littleEndian) { data.append(contentsOf: $0) }
                }
                return data
            }
        }

        /// The same packet, sent from the start of its window.
        public func fromStart() -> Packet {
            var copy = self
            copy.from = 0
            return copy
        }

        /// What to send once more after the gateway refused this packet, or nil to give up.
        /// `window_restart`: the gateway lost the start of this window (it restarted, or the window sat idle), so the
        /// whole window goes again. `window_stale` for the request still waited on: this very packet reached the
        /// gateway already and only its answer was lost (the client then tried the next address with the same
        /// number), so the same samples go again under a new number. Only once either way.
        public func resend(after error: Error, again: Bool) -> Packet? {
            guard !again else { return nil }
            switch (error as? GatewayError)?.code {
            case "window_restart": return fromStart()
            case "window_stale": return self
            default: return nil
            }
        }
    }

    private var samples: [Int16] = []
    private var offered = 0
    /// Samples of the current window the gateway has confirmed holding.
    private var held = 0
    public private(set) var window = 1
    public init() {}
    public mutating func append(_ buffer: [Int16]) { samples += buffer }

    public mutating func take(finishing: Bool) -> Packet? {
        guard !samples.isEmpty else { return nil }
        let maximum = 6 * 16_000
        let paused = samples.count > 32_000 && samples.suffix(3_200).allSatisfy { $0.magnitude < 500 }
        let seal = finishing || samples.count >= maximum || paused
        guard seal || samples.count - offered >= 9_600 else { return nil }
        var count = min(maximum, samples.count)
        if samples.count >= maximum {
            // Cut in the quietest 20 ms near the end, never drop the tail.
            count = stride(from: maximum - 8_000, through: maximum, by: 320)
                .min { energy($0) < energy($1) } ?? maximum
        }
        let packet = Packet(window: window, from: min(held, count), full: Array(samples.prefix(count)), committed: seal)
        if seal {
            samples.removeFirst(count)
            offered = 0
            held = 0
            window += 1
        } else {
            offered = count
        }
        return packet
    }

    /// The gateway now holds the window up to the end of `packet`; the next packet starts there.
    public mutating func confirm(_ packet: Packet) {
        guard !packet.committed, packet.window == window else { return }
        held = packet.end
    }

    private func energy(_ end: Int) -> Int {
        samples[(end - 320)..<end].reduce(0) { $0 + Int($1.magnitude) }
    }
}
