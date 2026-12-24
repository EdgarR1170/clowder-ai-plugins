import AVFoundation
import CatCafeKit
import MediaPlayer
import Observation
import UIKit

/// One player per pairing. Its lifetime is independent of the chat and work views.
/// Only the current sentence and the next one can have outstanding audio: the next sentence is fetched
/// once the current one has fully arrived, and each sentence plays without gaps (`StreamingVoice`).
@Observable @MainActor
final class ListeningPlayer {
    private(set) var title = ""
    private(set) var index = 0
    private(set) var current = ""
    private(set) var active = false
    private(set) var paused = false
    private(set) var waiting = false
    private(set) var problem: String?
    private(set) var saveFailed = false
    var count: Int { lines.count }

    private var lines: [String] = []
    private var document: ListeningDocument?
    private var client: GatewayClient?
    private var catId: String?
    private var request: (thread: String, ref: String, revision: Int)?
    private var transport: Task<Void, Never>?
    private var save: Task<Void, Never>?
    private var epoch = 0
    private let voice = StreamingVoice()
    private var resumeOffset: Double = 0
    private var persisted = false
    private var commands: [(MPRemoteCommand, Any)] = []
    /// Whether this player holds the audio session for playback; resume() takes it, a paused start does not.
    private(set) var sessionActive = false
    private var interruptions: Task<Void, Never>?
    private var routeChanges: Task<Void, Never>?

    func read(_ text: String, as catId: String?, title: String, via client: GatewayClient?) {
        stop()
        self.title = title
        self.client = client
        self.catId = catId
        // Keep sentences small even for a long pasted answer.
        lines = text.components(separatedBy: "\n").flatMap { paragraph -> [String] in
            var remaining = paragraph[...]
            var parts: [String] = []
            while !remaining.isEmpty {
                let next = remaining.prefix(300)
                let end = next.endIndex == remaining.endIndex ? next.endIndex :
                    (next.lastIndex(where: { "。！？.!?".contains($0) }).map { next.index(after: $0) } ?? next.endIndex)
                let words = remaining[..<end].trimmingCharacters(in: .whitespacesAndNewlines)
                if !words.isEmpty { parts.append(words) }
                remaining = remaining[end...]
            }
            return parts
        }
        play(0)
    }

    func open(thread: String, ref: String, revision: Int, title: String, catId: String?, via client: GatewayClient?) {
        stop()
        self.title = title
        self.catId = catId
        self.client = client
        request = (thread, ref, revision)
        active = true
        waiting = true
        guard let client else { fail(GatewayError.notPaired); return }
        let ticket = epoch
        let previous = save
        transport = Task {
            do {
                await previous?.value
                try Task.checkCancellation()
                let doc = try await client.listeningDocument(threadId: thread, contentRef: ref, revision: revision)
                guard epoch == ticket else { return }
                guard !doc.sentences.isEmpty else { throw GatewayError.decoding("Empty document") }
                document = doc
                lines = doc.sentences.map(\.text)
                // Paused while the document loaded (dictation began, a call came in): it arrives paused.
                play(doc.startIndex, offset: doc.position?.offsetSeconds ?? 0, startPaused: paused)
            } catch { if epoch == ticket { fail(error) } }
        }
    }

    func move(_ delta: Int) { seek(index + delta) }

    func seek(_ target: Int) {
        guard !lines.isEmpty else { return }
        play(min(count - 1, max(0, target)), startPaused: paused)
        checkpoint()
    }

    func retry() {
        if count > 0 { play(index, offset: resumeOffset) }
        else if let r = request {
            open(thread: r.thread, ref: r.ref, revision: r.revision, title: title, catId: catId, via: client)
        } else { play(0) }
    }

    private func activate() throws {
        let session = AVAudioSession.sharedInstance()
        try session.setCategory(.playback, mode: .spokenAudio)
        try session.setActive(true)
        sessionActive = true
        if commands.isEmpty { installRemoteControls() }
    }

    private func play(_ target: Int, offset: Double = 0, startPaused: Bool = false) {
        epoch += 1
        let ticket = epoch
        transport?.cancel()
        voice.changed = { [weak self] in self?.refreshWaiting() }
        index = target
        resumeOffset = offset
        active = true
        problem = nil
        paused = startPaused
        waiting = true
        guard let client else { fail(GatewayError.notPaired); return }
        guard lines.indices.contains(target) else { fail(GatewayError.decoding("Empty text")); return }
        voice.rate = Float(document?.playbackRate ?? 1)
        voice.begin(skipping: offset)
        // A paused start must not take the audio session back from the microphone; resume() activates it.
        if startPaused {
            voice.pause()
        } else {
            do { try activate(); try voice.resume() } catch { fail(error); return }
        }
        current = lines[index]
        nowPlaying()
        transport = Task {
            do {
                var ahead: AsyncThrowingStream<Data, Error>?
                for number in target..<count {
                    try Task.checkCancellation()
                    guard epoch == ticket else { return }
                    if number > target {
                        resumeOffset = 0
                        index = number
                        current = lines[number]
                        voice.begin(skipping: 0)
                        checkpoint()
                        nowPlaying()
                    }
                    let stream = ahead ?? client.speech(text: current, catId: catId)
                    ahead = nil
                    for try await data in stream {
                        try Task.checkCancellation()
                        guard epoch == ticket else { return }
                        try voice.append(data)
                    }
                    guard epoch == ticket else { return }
                    voice.end()
                    // The whole sentence is here (the Mac makes audio about twice as fast as it plays):
                    // fetch the next one while this one plays.
                    if number + 1 < count {
                        ahead = client.speech(text: lines[number + 1], catId: catId)
                    }
                    var tick = 0
                    while !voice.finished {
                        try await Task.sleep(for: .milliseconds(40))
                        guard epoch == ticket else { return }
                        if !paused && !voice.waiting { tick += 1 }
                        if tick == 125 { checkpoint(); tick = 0 }
                    }
                }
                guard epoch == ticket else { return }
                checkpoint(finished: true)
                stop(savePosition: false)
            } catch { if epoch == ticket && !Task.isCancelled { fail(error) } }
        }
    }

    /// Shown as loading while the sentence fills its buffer (at its start, or after the link fell behind).
    private func refreshWaiting() {
        let now = active && problem == nil && voice.waiting
        if waiting != now { waiting = now }
    }

    func pause() {
        guard active && !paused else { return }
        paused = true
        voice.pause()
        checkpoint()
        nowPlaying()
    }

    func resume() {
        guard active, paused else { return }
        if problem != nil { retry(); return }
        do { try activate(); try voice.resume() } catch { fail(error); return }
        paused = false
        nowPlaying()
    }

    private func fail(_ error: Error) {
        waiting = false
        paused = true
        let gateway = error as? GatewayError
        let disconnected = gateway?.isUnreachable == true || gateway?.code == "upstream_unavailable" || gateway == .notPaired
        problem = disconnected ? "mobile.listen.unreachable" : "listenModeCopy.statusError"
        voice.pause()
        resumeOffset = max(resumeOffset, voice.position)
        checkpoint()
        nowPlaying()
    }

    func checkpoint(finished: Bool = false) {
        guard let client, let document, document.sentences.indices.contains(index) else { return }
        let position = ListeningDocument.Position(
            anchor: document.sentences[finished ? 0 : index].anchor,
            offsetSeconds: finished ? 0 : max(resumeOffset, voice.position)
        )
        let stamp = Int64(Date().timeIntervalSince1970 * 1000)
        let previous = save
        let include = !persisted
        save = Task { [weak self] in
            await previous?.value
            do {
                try await client.saveProgress(document, at: position, updatedAt: stamp, includeAnchors: include)
                if self?.document?.identity == document.identity {
                    self?.persisted = true
                    self?.saveFailed = false
                }
            } catch {
                if self?.document?.identity == document.identity {
                    self?.persisted = false
                    self?.saveFailed = true
                }
            }
        }
    }

    func stop(savePosition: Bool = true) {
        if savePosition { checkpoint() }
        epoch += 1
        transport?.cancel()
        transport = nil
        voice.shutdown()
        if sessionActive {
            MPNowPlayingInfoCenter.default().nowPlayingInfo = nil
            for (command, token) in commands { command.removeTarget(token) }
            commands.removeAll()
            interruptions?.cancel()
            interruptions = nil
            routeChanges?.cancel()
            routeChanges = nil
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            sessionActive = false
        }
        lines = []
        document = nil
        request = nil
        client = nil
        title = ""
        current = ""
        active = false
        waiting = false
        paused = false
        saveFailed = false
        persisted = false
        problem = nil
        index = 0
    }

    private func nowPlaying() {
        guard sessionActive else { return }
        MPNowPlayingInfoCenter.default().nowPlayingInfo = [
            MPMediaItemPropertyTitle: title, MPMediaItemPropertyArtist: current,
            MPNowPlayingInfoPropertyPlaybackQueueIndex: index,
            MPNowPlayingInfoPropertyPlaybackQueueCount: count,
            MPNowPlayingInfoPropertyPlaybackRate: paused ? 0 : (document?.playbackRate ?? 1)
        ]
    }

    private func installRemoteControls() {
        let center = MPRemoteCommandCenter.shared()
        func add(_ command: MPRemoteCommand, _ action: @escaping @MainActor @Sendable (ListeningPlayer) -> Void) {
            command.isEnabled = true
            let token = command.addTarget { [weak self] _ in
                Task { @MainActor in if let self { action(self) } }
                return .success
            }
            commands.append((command, token))
        }
        add(center.playCommand) { $0.resume() }
        add(center.pauseCommand) { $0.pause() }
        add(center.togglePlayPauseCommand) { $0.paused ? $0.resume() : $0.pause() }
        add(center.nextTrackCommand) { $0.move(1) }
        add(center.previousTrackCommand) { $0.move(-1) }
        interruptions = Task { [weak self] in
            for await notification in NotificationCenter.default.notifications(named: AVAudioSession.interruptionNotification) {
                if let type = notification.userInfo?[AVAudioSessionInterruptionTypeKey] as? UInt,
                   type == AVAudioSession.InterruptionType.began.rawValue { self?.pause() }
            }
        }
        // As iOS players do: the headphones or speaker it was playing on went away (unplugged, Bluetooth gone),
        // so pause rather than carry on aloud. A device that comes in takes over without a pause.
        routeChanges = Task { [weak self] in
            for await notification in NotificationCenter.default.notifications(named: AVAudioSession.routeChangeNotification) {
                if let reason = notification.userInfo?[AVAudioSessionRouteChangeReasonKey] as? UInt,
                   reason == AVAudioSession.RouteChangeReason.oldDeviceUnavailable.rawValue { self?.pause() }
            }
        }
    }
}
