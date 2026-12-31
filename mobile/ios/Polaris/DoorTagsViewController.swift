import CoreNFC
import UIKit

/// The person's doors, and "Write a tag for this door": the tag holds a `polaris://places/action` link. Offered only
/// by a build signed with NFC (a paid Apple Developer account); any build can use a tag through a Shortcuts NFC
/// automation instead.
final class DoorTagsViewController: UITableViewController, NFCNDEFReaderSessionDelegate {
    /// Only a provisioning profile can say whether this install may use the reader.
    static let canWriteTags: Bool = {
        guard NFCNDEFReaderSession.readingAvailable,
              let url = Bundle.main.url(forResource: "embedded", withExtension: "mobileprovision"),
              let data = try? Data(contentsOf: url),
              let text = String(data: data, encoding: .isoLatin1) else { return false }
        return text.contains("com.apple.developer.nfc.readersession.formats")
    }()

    private var doors: [Control] = SharedStore.controls().filter { $0.entryAction != nil }
    private var session: NFCNDEFReaderSession?
    private var link: URL?

    override func viewDidLoad() {
        super.viewDidLoad()
        title = String(localized: "tags.title")
        view.backgroundColor = Palette.background
        navigationItem.rightBarButtonItem = UIBarButtonItem(
            systemItem: .done, primaryAction: UIAction { [weak self] _ in self?.dismiss(animated: true) }
        )
        Task { @MainActor [weak self] in
            guard let controls = try? await ControlsApi.refresh() else { return }
            self?.doors = controls.filter { $0.entryAction != nil }
            self?.tableView.reloadData()
        }
    }

    override func tableView(_ tableView: UITableView, numberOfRowsInSection section: Int) -> Int { doors.count }

    override func tableView(_ tableView: UITableView, titleForFooterInSection section: Int) -> String? {
        if doors.isEmpty { return String(localized: "tags.none") }
        return String(localized: Self.canWriteTags ? "tags.hint" : "tags.shortcutsHint")
    }

    override func tableView(_ tableView: UITableView, cellForRowAt indexPath: IndexPath) -> UITableViewCell {
        let cell = UITableViewCell(style: .subtitle, reuseIdentifier: nil)
        var content = cell.defaultContentConfiguration()
        content.text = doors[indexPath.row].name
        if Self.canWriteTags { content.secondaryText = String(localized: "tags.write") }
        cell.contentConfiguration = content
        cell.selectionStyle = Self.canWriteTags ? .default : .none
        return cell
    }

    override func tableView(_ tableView: UITableView, didSelectRowAt indexPath: IndexPath) {
        tableView.deselectRow(at: indexPath, animated: true)
        let door = doors[indexPath.row]
        guard Self.canWriteTags, let action = door.entryAction,
              let url = DoorLink.url(device: door.id, action: action) else { return }
        link = url
        session = NFCNDEFReaderSession(delegate: self, queue: .main, invalidateAfterFirstRead: false)
        session?.alertMessage = String(format: String(localized: "tags.hold"), door.name)
        session?.begin()
    }

    func readerSession(_ session: NFCNDEFReaderSession, didInvalidateWithError error: Error) { self.session = nil }

    func readerSession(_ session: NFCNDEFReaderSession, didDetectNDEFs messages: [NFCNDEFMessage]) {}

    func readerSession(_ session: NFCNDEFReaderSession, didDetect tags: [NFCNDEFTag]) {
        guard let tag = tags.first, let link, let record = NFCNDEFPayload.wellKnownTypeURIPayload(url: link) else {
            return session.invalidate()
        }
        let fail = { session.invalidate(errorMessage: String(localized: "tags.failed")) }
        session.connect(to: tag) { error in
            guard error == nil else { return fail() }
            tag.queryNDEFStatus { status, _, error in
                guard error == nil, status == .readWrite else { return fail() }
                tag.writeNDEF(NFCNDEFMessage(records: [record])) { error in
                    guard error == nil else { return fail() }
                    session.alertMessage = String(localized: "tags.done")
                    session.invalidate()
                }
            }
        }
    }
}
