import SwiftUI

/// A new task, said out loud, in a recent project.
struct NewTaskView: View {
    @EnvironmentObject private var store: Store
    @Environment(\.dismiss) private var dismiss
    @State private var error: String?
    @State private var busy = false

    var body: some View {
        List {
            if let error { Text(error).font(.footnote).foregroundStyle(.red) }
            if store.home.agents.isEmpty {
                Text("new.none").foregroundStyle(.secondary)
            }
            ForEach(store.home.projects) { project in
                start(Text(project.name), project.id)
            }
            if !store.home.agents.isEmpty {
                start(Text("new.noProject"), nil)
            }
        }
        .disabled(busy)
        .navigationTitle("home.new")
    }

    private func start(_ name: Text, _ project: String?) -> some View {
        TextFieldLink(prompt: Text("new.prompt")) {
            name
        } onSubmit: { text in
            busy = true
            Task {
                do {
                    try await store.api.post("start", ["project": project.map { $0 as Any } ?? NSNull(), "text": text])
                    await store.refresh()
                    dismiss()
                } catch let refused as ApiError {
                    error = refused.text
                } catch {}
                busy = false
            }
        }
        .accessibilityHint(Text("new.prompt"))
    }
}
