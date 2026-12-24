#if os(iOS) || os(macOS)
import AVFoundation

/// Plays one sentence's audio as it streams in, the chunks joined without gaps.
///
/// The Mac sends a sentence as ~0.5 s WAV chunks. One `AVAudioPlayer` per chunk left a gap at every
/// boundary (the sentence stuttered even when all audio had arrived). Here every chunk is decoded and
/// scheduled on one player node, back to back. Playback starts once about a second is buffered (or the
/// sentence has fully arrived), and when the link falls behind and the buffer runs dry it waits for
/// another second instead of playing each late chunk the moment it lands.
///
/// When the engine stops under it (a route change, a call), the node drops everything still queued and reports
/// it as played. Only buffers reported while the engine runs count as heard; the rest of the sentence is kept here
/// and queued again from what was heard when the engine starts again.
@MainActor
public final class StreamingVoice {
    /// How much audio to hold before starting, or before going on after running dry.
    public static let bufferSeconds = 1.0
    public static let format = AVAudioFormat(standardFormatWithSampleRate: 24_000, channels: 1)!

    private let engine = AVAudioEngine()
    private let node = AVAudioPlayerNode()
    private let pitch = AVAudioUnitTimePitch()
    private var converters: [Double: AVAudioConverter] = [:]
    /// Bumped whenever what is queued on the node is thrown away (a new sentence, a restart, shutdown):
    /// callbacks from an older queue do not count.
    private var generation = 0
    /// The sentence's audio as scheduled, in order, so it can be queued again after the engine stopped.
    private var audio: [AVAudioPCMBuffer] = []
    private var skip: AVAudioFramePosition = 0
    private var skipped: AVAudioFramePosition = 0
    private var scheduled: AVAudioFramePosition = 0
    private var played: AVAudioFramePosition = 0
    private var held: [AVAudioPCMBuffer] = []
    private var heldFrames: AVAudioFramePosition = 0
    private var buffering = true
    private var ended = false
    private var paused = true
    nonisolated(unsafe) private var reconfigured: NSObjectProtocol?
    /// Called when `waiting` may have changed.
    public var changed: () -> Void = {}

    public init() {
        engine.attach(node)
        engine.attach(pitch)
        engine.connect(node, to: pitch, format: Self.format)
        engine.connect(pitch, to: engine.mainMixerNode, format: Self.format)
        // A route change stopped the engine and dropped the queue: go on from what was heard (or wait, if paused).
        // One change can be announced two or three times; a later notice finds the engine already restarted,
        // and nothing was dropped since, so it leaves the queue alone.
        reconfigured = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine,
                                                              queue: .main) { [weak self] _ in
            MainActor.assumeIsolated {
                guard let self, !self.engine.isRunning, !self.paused else { return }
                try? self.resume()
            }
        }
    }

    deinit {
        if let reconfigured { NotificationCenter.default.removeObserver(reconfigured) }
    }

    /// Still filling the buffer (start of a sentence, or after the link fell behind).
    public var waiting: Bool { buffering && !finished }
    /// Every sample of the sentence has arrived and been played.
    public var finished: Bool { ended && held.isEmpty && played == scheduled }
    /// Seconds into the sentence that have been played (a skipped start counts).
    public var position: Double { Double(skipped + played) / Self.format.sampleRate }

    public var rate: Float {
        get { pitch.rate }
        set { pitch.rate = newValue }
    }

    /// A new sentence, its first `skipping` seconds already heard.
    public func begin(skipping seconds: Double) {
        generation += 1
        node.stop()
        audio = []
        skip = AVAudioFramePosition(max(0, seconds) * Self.format.sampleRate)
        skipped = 0
        scheduled = 0
        played = 0
        held = []
        heldFrames = 0
        buffering = true
        ended = false
        if !paused && engine.isRunning { node.play() }
        changed()
    }

    /// One chunk as the Mac sent it (a WAV, or an MP3 for a cached sentence).
    public func append(_ data: Data) throws {
        guard let buffer = try trim(convert(Self.decode(data))) else { return }
        if buffering {
            held.append(buffer)
            heldFrames += AVAudioFramePosition(buffer.frameLength)
            if Double(heldFrames) >= Self.bufferSeconds * Self.format.sampleRate { release() }
        } else {
            schedule(buffer)
        }
    }

    /// The sentence has fully arrived: play whatever is held.
    public func end() {
        ended = true
        release()
    }

    public func pause() {
        paused = true
        node.pause()
    }

    /// Takes the output; call with the audio session active. An engine that had stopped lost its queue:
    /// the rest of the sentence is queued again from what was heard.
    public func resume() throws {
        paused = false
        if !engine.isRunning {
            requeue()
            try engine.start()
        }
        node.play()
    }

    public func shutdown() {
        generation += 1
        paused = true
        node.stop()
        engine.stop()
        held = []
        audio = []
    }

    private func release() {
        let waiting = held
        held = []
        heldFrames = 0
        buffering = false
        for buffer in waiting { schedule(buffer) }
        changed()
    }

    private func schedule(_ buffer: AVAudioPCMBuffer) {
        audio.append(buffer)
        scheduled += AVAudioFramePosition(buffer.frameLength)
        enqueue(buffer)
    }

    private func enqueue(_ buffer: AVAudioPCMBuffer) {
        let frames = AVAudioFramePosition(buffer.frameLength)
        let ticket = generation
        node.scheduleBuffer(buffer, completionCallbackType: .dataPlayedBack) { [weak self] _ in
            Task { @MainActor in self?.playedBack(frames, generation: ticket) }
        }
    }

    /// Clears the node and queues the sentence again from the first frame not yet heard.
    private func requeue() {
        generation += 1
        node.stop()
        var at: AVAudioFramePosition = 0
        for buffer in audio {
            let length = AVAudioFramePosition(buffer.frameLength)
            defer { at += length }
            guard at + length > played else { continue }
            let offset = max(0, played - at)
            if offset == 0 {
                enqueue(buffer)
            } else if let rest = Self.slice(buffer, from: offset) {
                enqueue(rest)
            }
        }
    }

    private func playedBack(_ frames: AVAudioFramePosition, generation ticket: Int) {
        // A buffer reported while the engine is stopped was dropped, not heard.
        guard ticket == generation, engine.isRunning else { return }
        played += frames
        // Ran dry before the sentence finished arriving: hold the next second rather than stutter.
        if played == scheduled && !ended && !buffering {
            buffering = true
        }
        changed()
    }

    /// Drops the part of the sentence already heard before a resume.
    private func trim(_ buffer: AVAudioPCMBuffer) -> AVAudioPCMBuffer? {
        let remaining = skip - skipped
        guard remaining > 0 else { return buffer }
        let length = AVAudioFramePosition(buffer.frameLength)
        if length <= remaining {
            skipped += length
            return nil
        }
        skipped = skip
        return Self.slice(buffer, from: remaining) ?? buffer
    }

    /// The buffer from frame `offset` on (mono Float32).
    static func slice(_ buffer: AVAudioPCMBuffer, from offset: AVAudioFramePosition) -> AVAudioPCMBuffer? {
        let length = AVAudioFramePosition(buffer.frameLength)
        guard offset > 0, offset < length else { return offset <= 0 ? buffer : nil }
        let keep = AVAudioFrameCount(length - offset)
        guard let rest = AVAudioPCMBuffer(pcmFormat: buffer.format, frameCapacity: keep),
              let from = buffer.floatChannelData, let to = rest.floatChannelData else { return nil }
        to[0].update(from: from[0].advanced(by: Int(offset)), count: Int(keep))
        rest.frameLength = keep
        return rest
    }

    private func convert(_ buffer: AVAudioPCMBuffer) throws -> AVAudioPCMBuffer {
        let target = Self.format
        if buffer.format == target { return buffer }
        let rate = buffer.format.sampleRate
        let converter: AVAudioConverter
        if let known = converters[rate], known.inputFormat == buffer.format {
            converter = known
            converter.reset()
        } else {
            guard let made = AVAudioConverter(from: buffer.format, to: target) else { throw URLError(.cannotDecodeContentData) }
            converters[rate] = made
            converter = made
        }
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * target.sampleRate / rate) + 32
        guard let output = AVAudioPCMBuffer(pcmFormat: target, frameCapacity: capacity) else { throw URLError(.cannotDecodeContentData) }
        var supplied = false
        var failure: NSError?
        let status = converter.convert(to: output, error: &failure) { _, state in
            if supplied { state.pointee = .endOfStream; return nil }
            supplied = true
            state.pointee = .haveData
            return buffer
        }
        if status == .error { throw failure ?? URLError(.cannotDecodeContentData) }
        return output
    }

    /// A 16-bit PCM WAV is read directly; anything else (an MP3) goes through a temporary file.
    static func decode(_ data: Data) throws -> AVAudioPCMBuffer {
        if let buffer = pcm16Wav(data) { return buffer }
        let file = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString + ".audio")
        try data.write(to: file)
        defer { try? FileManager.default.removeItem(at: file) }
        let audio = try AVAudioFile(forReading: file)
        guard let buffer = AVAudioPCMBuffer(pcmFormat: audio.processingFormat, frameCapacity: AVAudioFrameCount(audio.length)) else {
            throw URLError(.cannotDecodeContentData)
        }
        try audio.read(into: buffer)
        return buffer
    }

    /// Mono 16-bit PCM WAV to Float32, or nil for any other layout.
    static func pcm16Wav(_ data: Data) -> AVAudioPCMBuffer? {
        let bytes = [UInt8](data)
        func word(_ at: Int) -> Int { Int(bytes[at]) | Int(bytes[at + 1]) << 8 }
        func long(_ at: Int) -> Int { word(at) | word(at + 2) << 16 }
        guard bytes.count >= 12, bytes[0..<4].elementsEqual("RIFF".utf8), bytes[8..<12].elementsEqual("WAVE".utf8) else { return nil }
        var at = 12
        var rate = 0
        var pcm16Mono = false
        while at + 8 <= bytes.count {
            let size = long(at + 4)
            let body = at + 8
            if bytes[at..<at + 4].elementsEqual("fmt ".utf8), body + 16 <= bytes.count {
                pcm16Mono = word(body) == 1 && word(body + 2) == 1 && word(body + 14) == 16
                rate = long(body + 4)
            } else if bytes[at..<at + 4].elementsEqual("data".utf8) {
                guard pcm16Mono, rate > 0,
                      let format = AVAudioFormat(standardFormatWithSampleRate: Double(rate), channels: 1) else { return nil }
                let count = min(size, bytes.count - body) / 2
                guard let buffer = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: AVAudioFrameCount(count)),
                      let out = buffer.floatChannelData?[0] else { return nil }
                for i in 0..<count {
                    out[i] = Float(Int16(bitPattern: UInt16(word(body + 2 * i)))) / 32_768
                }
                buffer.frameLength = AVAudioFrameCount(count)
                return buffer
            }
            at = body + size + (size & 1)
        }
        return nil
    }
}

extension StreamingVoice {
    /// Tests: what the system does on a route change. The engine stops (the node drops its queue and reports it
    /// as played), then, `notify`ing, says its configuration changed. `stop: false` is a repeated notice of a
    /// change already handled.
    func routeChanged(stop: Bool = true, notify: Bool) {
        if stop { engine.stop() }
        if notify { NotificationCenter.default.post(name: .AVAudioEngineConfigurationChange, object: engine) }
    }
}
#endif
