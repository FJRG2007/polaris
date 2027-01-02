import SwiftUI

/// Not added yet: type the server's address, then accept the code on the phone or computer.
struct PairView: View {
    @EnvironmentObject private var store: Store

    var body: some View {
        ScrollView {
            VStack(spacing: 10) {
                if let code = store.code {
                    Text("pair.enter")
                        .multilineTextAlignment(.center)
                    Text(code)
                        .font(.title2.monospaced().bold())
                        .minimumScaleFactor(0.5)
                        .lineLimit(1)
                    Text(store.origin + "/account/watch")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                    Button("common.cancel") { store.cancelPairing() }
                } else {
                    Text("pair.intro")
                        .multilineTextAlignment(.center)
                    TextFieldLink(prompt: Text("pair.address")) {
                        Label("pair.address", systemImage: "link")
                    } onSubmit: { address in
                        store.pair(address: address)
                    }
                    .buttonStyle(.borderedProminent)
                }
                if let error = store.error {
                    Text(error).font(.footnote).foregroundStyle(.red)
                }
            }
        }
        .navigationTitle("Polaris")
    }
}
