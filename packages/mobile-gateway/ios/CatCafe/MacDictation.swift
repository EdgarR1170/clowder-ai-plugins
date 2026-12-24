import AVFoundation
import CatCafeKit
import Observation


/// AVAudioEngine calls its tap away from the main actor. Copy/convert the
/// borrowed buffer there. Only immutable samples cross over to the UI.
private final class MicrophoneConverter: @unchecked Sendable {
    let converter: AVAudioConverter
    let output: AVAudioFormat
    init?(_ input: AVAudioFormat) {
        guard input.sampleRate > 0, input.channelCount > 0,
              let format = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 16_000, channels: 1, interleaved: false),
              let converter = AVAudioConverter(from: input, to: format) else { return nil }
        self.converter = converter
        output = format
    }

    func tap(_ receive: @escaping @Sendable ([Int16]) -> Void) -> AVAudioNodeTapBlock {
        { [self] input, _ in
            let count = ceil(Double(input.frameLength) * output.sampleRate / input.format.sampleRate) + 16
            guard let result = AVAudioPCMBuffer(pcmFormat: output, frameCapacity: AVAudioFrameCount(count)) else { return }
            var supplied = false
            let status = converter.convert(to: result, error: nil) { _, flag in
                if supplied { flag.pointee = .noDataNow; return nil }
                supplied = true
                flag.pointee = .haveData
                return input
            }
            if status != .error, let buffer = result.int16ChannelData, result.frameLength > 0 {
                receive(Array(UnsafeBufferPointer(start: buffer[0], count: Int(result.frameLength))))
            }
        }
    }
}

/// Keep at most one recognition request in flight. Previews never overwrite
/// the actual draft. At stop, drop a preview still on its way and finish the current tail.
/// Each sample is uploaded once: the gateway keeps the window and rebuilds it next to the recognizer.
@Observable @MainActor
final class MacDictation {
    enum State { case idle, starting, recording, finishing }
    private(set) var state = State.idle
    private(set) var preview = ""
    var notice: String?
    var canEnable = false
    /// The Mac recognizer is being turned on (the model can take several seconds to load).
    private(set) var enabling = false
    private var engine: AVAudioEngine?
    private var activeSession = false
    private var window = SpeechWindow()
    private var confirmed = ""
    private var client: GatewayClient?
    private var generation = 0
    private var network: Task<Void, Never>?
    /// The recognition request on its way; `number` tells a late answer from a cancelled one.
    private var inflight: (task: Task<Void, Never>, number: Int, committed: Bool)?
    private var requests = 0
    /// Names this dictation's windows at the gateway; `seq` orders every request of it.
    private var session = ""
    private var seq = 0
    private var timing: DictationTiming?
    private var detected = false
    private var heard = false
    private var insert: ((String) -> Void)?

    func begin(app: AppModel, enable: Bool, insert: @escaping (String) -> Void) {
        guard state == .idle else { return }
        guard let client = app.client else { notice = "mobile.input.unreachable"; return }
        self.client = client
        timing = DictationTiming(client)
        self.insert = insert
        canEnable = false
        notice = nil
        session = String(UUID().uuidString.prefix(8))
        seq = 0
        generation += 1
        let ticket = generation
        state = .starting
        network = Task {
            do {
                var status = try await client.speechInputStatus()
                if !status.ready && enable && status.installed && !status.starting {
                    // Same switch as desktop Settings. Loading the model can outlast one request, so
                    // the status decides: unreadable is unreachable, starting is worth waiting for.
                    enabling = true
                    try? await client.startSpeechInput()
                    status = try await client.speechInputStatus()
                }
                let deadline = ContinuousClock.now + .seconds(40)
                while !status.ready && status.starting && ContinuousClock.now < deadline {
                    try await Task.sleep(for: .milliseconds(400))
                    guard ticket == generation else { return }
                    status = try await client.speechInputStatus()
                }
                guard ticket == generation else { return }
                guard app.isCurrent(client) else { cancel(); return }
                guard status.ready else {
                    finish(notice: status.installed ? "mobile.input.off" : "mobile.input.missing")
                    canEnable = status.installed
                    return
                }
                // Reading aloud stops before the microphone takes the audio session; its place is saved.
                app.listening.pause()
                #if DEBUG && targetEnvironment(simulator)
                if ProcessInfo.processInfo.environment["CATCAFE_TEST_PCM"] == "1" {
                    state = .recording
                    enabling = false
                    network = nil
                    receive([Int16](repeating: 1000, count: 10_000), ticket: ticket)
                    return
                }
                #endif
                let allowed = await AVAudioApplication.requestRecordPermission()
                guard ticket == generation else { return }
                guard app.isCurrent(client) else { cancel(); return }
                guard allowed else { finish(notice: "mobile.input.permission"); return }
                let session = AVAudioSession.sharedInstance()
                try session.setCategory(.record, mode: .measurement)
                try session.setActive(true)
                activeSession = true
                let recorder = AVAudioEngine()
                let node = recorder.inputNode
                let format = node.outputFormat(forBus: 0)
                guard let converter = MicrophoneConverter(format) else { throw URLError(.cannotDecodeRawData) }
                node.installTap(onBus: 0, bufferSize: 1024, format: format, block: converter.tap { [weak self] samples in
                    Task { @MainActor in self?.receive(samples, ticket: ticket) }
                })
                engine = recorder
                try recorder.start()
                state = .recording
                enabling = false
                network = nil
            } catch {
                guard ticket == generation else { return }
                finish(notice: Self.issue(error))
            }
        }
    }

    private func receive(_ samples: [Int16], ticket: Int) {
        guard generation == ticket, state == .recording else { return }
        if !detected && samples.contains(where: { $0.magnitude > 500 }) { detected = true; timing?.voice() }
        window.append(samples)
        pump()
    }

    func end() {
        guard state == .recording else { return }
        timing?.stop()
        state = .finishing
        releaseMicrophone()
        // A preview on its way would only be replaced by the final words: stop waiting for it.
        if let preview = inflight, !preview.committed {
            preview.task.cancel()
            inflight = nil
        }
        pump()
    }

    private func pump() {
        guard network == nil, inflight == nil, let client else { return }
        guard let packet = window.take(finishing: state == .finishing) else {
            if state == .finishing {
                finish(notice: confirmed.isEmpty ? "microphoneCopy.noTranscript" : nil)
            }
            return
        }
        send(packet, to: client, again: false)
    }

    private func send(_ packet: SpeechWindow.Packet, to client: GatewayClient, again: Bool) {
        let ticket = generation
        requests += 1
        let number = requests
        seq += 1
        let order = seq
        let name = "\(session)-\(packet.window)"
        let task = Task {
            do {
                let text = try await client.transcribe(window: name, seq: order, from: packet.from, pcm: packet.pcm)
                guard generation == ticket, inflight?.number == number else { return }
                inflight = nil
                window.confirm(packet)
                let result = text.trimmingCharacters(in: .whitespacesAndNewlines)
                let join = confirmed.last?.isASCII == true && result.first?.isASCII == true && result.first?.isLetter == true
                preview = confirmed + (join ? " " : "") + result
                if !heard, detected, !result.isEmpty {
                    timing?.preview()
                    heard = true
                }
                if packet.committed { confirmed = preview }
                pump()
            } catch {
                guard generation == ticket, inflight?.number == number else { return }
                inflight = nil
                // The gateway lost this window, or took this packet but its answer was lost: send once more.
                if let retry = packet.resend(after: error, again: again) {
                    send(retry, to: client, again: true)
                    return
                }
                if !packet.committed && state == .finishing {
                    pump()
                    return
                }
                finish(notice: Self.issue(error))
                canEnable = (error as? GatewayError)?.code == "speech_unavailable"
            }
        }
        inflight = (task, number, packet.committed)
    }

    private static func issue(_ error: Error) -> String {
        if let gateway = error as? GatewayError, gateway.isUnreachable || gateway.code == "upstream_unavailable" {
            return "mobile.input.unreachable"
        }
        if (error as? GatewayError)?.code == "speech_unavailable" { return "mobile.input.off" }
        return "mobile.input.error"
    }

    private func releaseMicrophone() {
        guard activeSession else { return }
        activeSession = false
        engine?.inputNode.removeTap(onBus: 0)
        engine?.stop()
        self.engine = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }

    func cancel() { finish(notice: nil, save: false) }

    func finish(notice: String?, save: Bool = true) {
        generation += 1
        enabling = false
        network?.cancel()
        network = nil
        inflight?.task.cancel()
        inflight = nil
        releaseMicrophone()
        let words = save ? preview : ""
        let deliver = insert
        timing?.finish(accepted: !words.isEmpty && notice == nil)
        timing = nil
        insert = nil
        self.notice = notice
        state = .idle
        heard = false
        client = nil
        window = SpeechWindow()
        confirmed = ""
        preview = ""
        detected = false
        // Last, once the field is editable again and shows no preview: the words join the draft there.
        if !words.isEmpty { deliver?(words) }
    }
}
