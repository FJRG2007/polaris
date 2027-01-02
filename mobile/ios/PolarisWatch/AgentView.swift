import SwiftUI

/// One agent: what it does, what it said, what it asks, and the answers.
struct AgentView: View {
    let id: String

    @EnvironmentObject private var store: Store
    @State private var detail: Detail?
    @State private var error: String?
    @State private var busy = false
    @State private var confirmingStop = false

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 8) {
                if let detail {
                    Text(detail.title).font(.headline)
                    if !detail.doing.isEmpty { Text(detail.doing).font(.footnote).foregroundStyle(.secondary) }
                    if let question = detail.question { asked(question) }
                    if !detail.answer.isEmpty { Text(detail.answer) }
                    if detail.canReply { replies }
                    if detail.canStop {
                        Button("agent.stop", role: .destructive) { confirmingStop = true }
                    }
                } else if error == nil {
                    ProgressView()
                }
                if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .disabled(busy)
        }
        .confirmationDialog("agent.stopAsk", isPresented: $confirmingStop) {
            Button("agent.stop", role: .destructive) { send("stop", [:]) }
        }
        .task {
            // Read again while it is on screen; a wrist is looked at for seconds, not minutes.
            while !Task.isCancelled {
                await load()
                try? await Task.sleep(nanoseconds: 5_000_000_000)
            }
        }
    }

    @ViewBuilder
    private func asked(_ question: Question) -> some View {
        Text(question.text).padding(8).background(Color.orange.opacity(0.18), in: RoundedRectangle(cornerRadius: 8))
        if question.kind == "permission" {
            Button("agent.allow") { decide(question, "allow") }.buttonStyle(.borderedProminent)
            Button("agent.deny", role: .destructive) { decide(question, "deny") }
        } else {
            ForEach(question.options, id: \.self) { option in
                Button(option) { decide(question, "allow", option: option) }
            }
        }
    }

    @ViewBuilder
    private var replies: some View {
        TextFieldLink(prompt: Text("agent.reply")) {
            Label("agent.reply", systemImage: "mic.fill")
        } onSubmit: { text in
            send("reply", ["text": text])
        }
        ForEach(["reply.yes", "reply.continue", "reply.no"], id: \.self) { key in
            Button(LocalizedStringKey(key)) { send("reply", ["text": NSLocalizedString(key, comment: "")]) }
        }
    }

    private func decide(_ question: Question, _ choice: String, option: String? = nil) {
        var body = ["requestId": question.requestId, "choice": choice]
        if let option { body["option"] = option }
        send("decision", body)
    }

    private func send(_ action: String, _ body: [String: String]) {
        busy = true
        Task {
            do {
                try await store.api.post("agents/\(id)/\(action)", body)
                error = nil
            } catch let refused as ApiError {
                error = refused.text
            } catch {}
            await load(keepingError: true)
            busy = false
        }
    }

    private func load(keepingError: Bool = false) async {
        do {
            detail = try await store.api.get("agents/\(id)", as: Detail.self)
            if !keepingError { error = nil }
        } catch let refused as ApiError {
            error = refused.text
            if refused.status == 401 { store.signOut() }
        } catch {}
    }
}
