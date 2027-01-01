import AVFoundation
import SwiftUI

/// Talking with Polar: record, hear it as text, the answer written and said sentence by sentence.
@MainActor
final class Talk: NSObject, ObservableObject, AVAudioPlayerDelegate, AVSpeechSynthesizerDelegate {
    enum Phase: String { case idle, listening, thinking, speaking }

    @Published var phase = Phase.idle
    @Published var muted = false
    @Published var answer = ""
    @Published var error: String?

    private var api = Api(origin: "", token: nil)
    private var turns: [[String: String]] = []
    private var recorder: AVAudioRecorder?
    private var player: AVAudioPlayer?
    private let voice = AVSpeechSynthesizer()
    private var work: Task<Void, Never>?
    private var finished: CheckedContinuation<Void, Never>?
    private let file = FileManager.default.temporaryDirectory.appendingPathComponent("talk.m4a")

    func start(_ api: Api) {
        self.api = api
        voice.delegate = self
    }

    func listen() {
        guard !muted else { return }
        end(keeping: true)
        error = nil
        do {
            try AVAudioSession.sharedInstance().setCategory(.playAndRecord, mode: .spokenAudio)
            try AVAudioSession.sharedInstance().setActive(true)
            let recorder = try AVAudioRecorder(url: file, settings: [
                AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 16000, AVNumberOfChannelsKey: 1
            ])
            // Bounded, so a recording left running never grows past what one turn may send.
            guard recorder.record(forDuration: 60) else { throw ApiError(status: 0, key: "talk.noMic", message: nil) }
            self.recorder = recorder
            phase = .listening
        } catch {
            self.error = NSLocalizedString("talk.noMic", comment: "")
        }
    }

    func send() {
        guard let recorder, phase == .listening else { return }
        let length = Int(recorder.currentTime * 1000)
        recorder.stop()
        self.recorder = nil
        phase = .thinking
        answer = ""
        work = Task {
            do {
                let recording = try Data(contentsOf: file)
                try? FileManager.default.removeItem(at: file)
                let said = try await api.hear(recording, milliseconds: length)
                if !said.isEmpty {
                    turns.append(["role": "user", "text": said])
                    try await api.talk(Array(turns.suffix(19))) { sentence in await self.say(sentence) }
                    turns.append(["role": "assistant", "text": answer])
                }
            } catch let refused as ApiError {
                error = refused.text
            } catch {}
            if !Task.isCancelled { phase = .idle }
        }
    }

    private func say(_ sentence: String) async {
        answer += (answer.isEmpty ? "" : " ") + sentence
        guard !muted, !Task.isCancelled else { return }
        phase = .speaking
        let audio = try? await api.post("say", ["text": String(sentence.prefix(900))])
        guard !muted, !Task.isCancelled else { return }
        await withCheckedContinuation { done in
            finished = done
            if let audio, let player = try? AVAudioPlayer(data: audio) {
                player.delegate = self
                self.player = player
                if player.play() { return }
                done_()
            } else {
                // No key here can say it: the watch's own voice.
                voice.speak(AVSpeechUtterance(string: sentence))
            }
        }
    }

    private func done_() {
        finished?.resume()
        finished = nil
    }

    func toggleMute() {
        muted.toggle()
        if muted {
            recorder?.stop()
            recorder = nil
            player?.stop()
            voice.stopSpeaking(at: .immediate)
            done_()
            if phase == .listening || phase == .speaking { phase = .idle }
        }
    }

    /// Stops what is going on; `keeping` holds on to the conversation.
    func end(keeping: Bool = false) {
        work?.cancel()
        recorder?.stop()
        recorder = nil
        player?.stop()
        voice.stopSpeaking(at: .immediate)
        done_()
        phase = .idle
        if !keeping {
            turns = []
            answer = ""
            try? AVAudioSession.sharedInstance().setActive(false)
        }
    }

    nonisolated func audioPlayerDidFinishPlaying(_ player: AVAudioPlayer, successfully flag: Bool) {
        Task { @MainActor in self.done_() }
    }

    nonisolated func speechSynthesizer(_ synthesizer: AVSpeechSynthesizer, didFinish utterance: AVSpeechUtterance) {
        Task { @MainActor in self.done_() }
    }
}

struct TalkView: View {
    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss
    @StateObject private var talk = Talk()
    @State private var pressedAt: Date?

    var body: some View {
        ScrollView {
            VStack(spacing: 8) {
                Image(systemName: talk.phase == .listening ? "waveform.circle.fill" : "mic.circle.fill")
                    .font(.system(size: 64))
                    .foregroundStyle(talk.phase == .listening ? Color.red : Color.polaris)
                    .opacity(talk.muted ? 0.4 : 1)
                    // Tap to start and tap to send, or hold and let go.
                    .gesture(DragGesture(minimumDistance: 0)
                        .onChanged { _ in
                            guard pressedAt == nil else { return }
                            pressedAt = Date()
                            if talk.phase == .listening { talk.send() } else { talk.listen() }
                        }
                        .onEnded { _ in
                            if let pressedAt, Date().timeIntervalSince(pressedAt) > 0.6, talk.phase == .listening { talk.send() }
                            pressedAt = nil
                        })
                    .accessibilityLabel(Text(talk.phase == .listening ? "talk.send" : "talk.start"))
                    .accessibilityAddTraits(.isButton)
                    .accessibilityAction { talk.phase == .listening ? talk.send() : talk.listen() }
                Text(LocalizedStringKey(talk.muted ? "talk.muted" : "talk.\(talk.phase.rawValue)"))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                if !talk.answer.isEmpty { Text(talk.answer) }
                if let error = talk.error { Text(error).font(.footnote).foregroundStyle(.red) }
                HStack {
                    Button { talk.toggleMute() } label: { Image(systemName: talk.muted ? "mic.slash.fill" : "mic.slash") }
                        .accessibilityLabel(Text(talk.muted ? "talk.unmute" : "talk.mute"))
                    Button(role: .destructive) { dismiss() } label: { Image(systemName: "xmark") }
                        .accessibilityLabel(Text("talk.end"))
                }
            }
        }
        .navigationTitle("home.talk")
        .onAppear { talk.start(store.api) }
        .onDisappear { talk.end() }
    }
}
