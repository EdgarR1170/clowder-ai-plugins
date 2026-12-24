import CatCafeKit
import SwiftUI

struct ListenBar: View {
    @Environment(AppModel.self) private var app
    @State private var dragging: Double?
    @Environment(\.scenePhase) private var scenePhase

    var body: some View {
        let audio = app.listening
        if audio.active {
            VStack(spacing: 2) {
                HStack(spacing: 8) {
                    if audio.waiting { ProgressView().controlSize(.small) }
                    if let issue = audio.problem {
                        Text(issue.hasPrefix("mobile.") ? app.todo.mobileText(issue) : app.todo.t(issue))
                            .font(.footnote).foregroundStyle(Palette.warningText).fixedSize(horizontal: false, vertical: true)
                        Spacer()
                        Button(app.todo.t("listenModeCopy.retry")) { audio.retry() }
                            .accessibilityIdentifier("listenRetry")
                    } else {
                        Text(verbatim: audio.current.isEmpty ? audio.title : audio.current)
                            .font(.footnote).lineLimit(1).frame(maxWidth: .infinity, alignment: .leading)
                        if audio.count > 1 {
                            Text("\(audio.index + 1)/\(audio.count)").font(.caption.monospacedDigit())
                        }
                    }
                    control("xmark", "closeListen") { audio.stop() }
                }
                if audio.problem == nil {
                    HStack(spacing: 4) {
                        control("backward.end.fill", "previousSentence") { audio.move(-1) }.disabled(audio.index == 0)
                        control(audio.paused ? "play.fill" : "pause.fill", audio.paused ? "play" : "pause") {
                            audio.paused ? audio.resume() : audio.pause()
                        }
                        #if DEBUG
                        .accessibilityValue(audio.sessionActive ? "audio-session-playback" : "audio-session-idle")
                        #endif
                        control("forward.end.fill", "nextSentence") { audio.move(1) }.disabled(audio.index + 1 >= audio.count)
                        if audio.count > 1 {
                            Slider(value: Binding(get: { dragging ?? Double(audio.index) }, set: { dragging = $0 }),
                                   in: 0...Double(audio.count - 1), step: 1) { editing in
                                if !editing, let target = dragging {
                                    audio.seek(Int(target))
                                    dragging = nil
                                }
                            }
                            .accessibilityIdentifier("listenProgress")
                        }
                    }
                }
                if audio.saveFailed {
                    Button(app.todo.mobileText("mobile.listen.save")) { audio.checkpoint() }.font(.caption)
                }
            }
            .buttonStyle(.plain).foregroundStyle(Palette.ink).tint(Palette.primary)
            .padding(.horizontal, 14).padding(.vertical, 4).background(Palette.surface2)
            .accessibilityElement(children: .contain)
            .accessibilityIdentifier("listenBar")
            .onChange(of: scenePhase) { _, phase in if phase != .active { audio.checkpoint() } }
        }
    }

    private func control(_ symbol: String, _ key: String, action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: symbol).frame(width: 36, height: 36).contentShape(Rectangle())
        }
        .accessibilityLabel(app.todo.t("listenModeCopy." + key))
        .accessibilityIdentifier("listen-" + key)
    }
}
