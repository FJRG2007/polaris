import UIKit
import UniformTypeIdentifiers

/// Where the phone is told which Polaris to open: by scanning a QR, typing the address or importing a list. Whatever
/// comes in is checked before it is kept, with the reason on screen when it is not a Polaris.
final class ServerViewController: UIViewController, UITextFieldDelegate, UIDocumentPickerDelegate {
    private let done: () -> Void
    private let field = PolarisField()
    private var connect: UIButton!
    private let problem = UILabel()
    private let busy = UIActivityIndicatorView(style: .medium)
    private var attempt = 0

    init(done: @escaping () -> Void) {
        self.done = done
        super.init(nibName: nil, bundle: nil)
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background

        let title = UILabel()
        title.text = String(localized: "server.title")
        title.font = Plex.font(.semibold, 22, .title2)
        title.textColor = Palette.foreground
        title.numberOfLines = 0
        title.adjustsFontForContentSizeCategory = true

        let hint = UILabel()
        hint.text = String(localized: "server.hint")
        hint.font = Plex.font(.regular, 15, .subheadline)
        hint.textColor = Palette.muted
        hint.numberOfLines = 0
        hint.adjustsFontForContentSizeCategory = true

        field.setHint("polaris.example.com")
        field.keyboardType = .URL
        field.textContentType = .URL
        field.autocapitalizationType = .none
        field.autocorrectionType = .no
        field.returnKeyType = .go
        field.delegate = self

        problem.textColor = Palette.danger
        problem.font = Plex.font(.regular, 14, .footnote)
        problem.adjustsFontForContentSizeCategory = true
        problem.numberOfLines = 0
        problem.isHidden = true

        connect = PolarisButton.primary(String(localized: "server.connect"), UIAction { [weak self] _ in self?.submit() })

        busy.color = Palette.primary
        busy.hidesWhenStopped = true

        let logo = UIImageView(image: UIImage(named: "Logo"))
        logo.contentMode = .scaleAspectFit
        logo.layer.cornerRadius = 16
        logo.clipsToBounds = true
        logo.widthAnchor.constraint(equalToConstant: 64).isActive = true
        logo.heightAnchor.constraint(equalToConstant: 64).isActive = true
        let logoRow = UIStackView(arrangedSubviews: [logo, UIView()])

        let scan = UILabel()
        scan.text = String(localized: "server.scanHint")
        scan.font = Plex.font(.regular, 13, .footnote)
        scan.textColor = Palette.muted
        scan.numberOfLines = 0
        scan.adjustsFontForContentSizeCategory = true

        let scanButton = PolarisButton.primary(String(localized: "server.scan"), UIAction { [weak self] _ in
            self?.scanQr()
        })
        let typeLabel = UILabel()
        typeLabel.text = String(localized: "server.type")
        typeLabel.font = Plex.font(.medium, 15, .subheadline)
        typeLabel.textColor = Palette.foreground
        typeLabel.numberOfLines = 0
        typeLabel.adjustsFontForContentSizeCategory = true
        let importButton = PolarisButton.ghost(String(localized: "server.import"), UIAction { [weak self] action in
            self?.chooseImport(from: action.sender as? UIView)
        })

        var rows: [UIView] = [logoRow, title, hint, scanButton, scan, typeLabel, field, problem, connect, busy, importButton]
        // Back to the Polaris open before, when this screen was reached to add another.
        if ServerStore.active != nil {
            rows.append(PolarisButton.ghost(String(localized: "dialog.cancel"), UIAction { [weak self] _ in self?.done() }))
        }
        let stack = UIStackView(arrangedSubviews: rows)
        stack.axis = .vertical
        stack.spacing = 12
        stack.setCustomSpacing(24, after: logoRow)
        stack.setCustomSpacing(24, after: hint)
        stack.setCustomSpacing(24, after: scan)
        stack.translatesAutoresizingMaskIntoConstraints = false
        // Scrolls on a small phone, with large text or under the keyboard, so no way in is ever out of reach.
        let scroller = UIScrollView()
        scroller.keyboardDismissMode = .interactive
        scroller.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(scroller)
        scroller.addSubview(stack)
        let guide = view.readableContentGuide
        let content = scroller.contentLayoutGuide
        NSLayoutConstraint.activate([
            scroller.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor),
            scroller.bottomAnchor.constraint(equalTo: view.keyboardLayoutGuide.topAnchor),
            scroller.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            scroller.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            content.widthAnchor.constraint(equalTo: scroller.frameLayoutGuide.widthAnchor),
            stack.topAnchor.constraint(equalTo: content.topAnchor, constant: 16),
            stack.bottomAnchor.constraint(equalTo: content.bottomAnchor, constant: -16),
            stack.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: guide.trailingAnchor)
        ])
    }

    // MARK: Scanning and importing

    private func scanQr() {
        view.endEditing(true)
        present(QrScannerViewController { [weak self] text in self?.take(text) }, animated: true)
    }

    /// A list exported by Polaris, as a file or as the code it copies.
    private func chooseImport(from source: UIView?) {
        view.endEditing(true)
        let sheet = UIAlertController(title: nil, message: nil, preferredStyle: .actionSheet)
        sheet.addAction(UIAlertAction(title: String(localized: "server.importFile"), style: .default) { [weak self] _ in
            guard let self else { return }
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: [.json, .plainText], asCopy: true)
            picker.delegate = self
            self.present(picker, animated: true)
        })
        sheet.addAction(UIAlertAction(title: String(localized: "server.importPaste"), style: .default) { [weak self] _ in
            self?.takeList(UIPasteboard.general.string)
        })
        sheet.addAction(UIAlertAction(title: String(localized: "dialog.cancel"), style: .cancel))
        sheet.popoverPresentationController?.sourceView = source ?? view
        sheet.popoverPresentationController?.sourceRect = (source ?? view).bounds
        present(sheet, animated: true)
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        // Larger than any list HostList reads is refused before the file is opened.
        guard let url = urls.first,
              let size = try? url.resourceValues(forKeys: [.fileSizeKey]).fileSize, size <= 64 * 1024 else {
            return show(String(localized: "link.hostsInvalid"))
        }
        takeList(try? String(contentsOf: url, encoding: .utf8))
    }

    private func takeList(_ text: String?) {
        guard let list = HostList.read(text), !list.isEmpty else { return show(String(localized: "link.hostsInvalid")) }
        ServerStore.importHosts(list)
        done()
    }

    /// What a QR held: a list of servers, a link to a page of one, or an address.
    private func take(_ text: String) {
        if HostList.read(text) != nil { return takeList(text) }
        field.text = DeepLink.read(text)?.server ?? text
        submit()
    }

    func textFieldShouldReturn(_ textField: UITextField) -> Bool {
        submit()
        return true
    }

    private func submit() {
        // The code the desktop app copies, pasted here instead of an address: every server on it, at once.
        if HostList.read(field.text) != nil { return takeList(field.text) }
        let link = AccessLink.parse(field.text)
        guard let origin = link?.origin ?? ServerAddress.origin(field.text) else {
            show(String(localized: "server.invalid"))
            return
        }
        attempt += 1
        let mine = attempt
        setBusy(true)
        problem.isHidden = true
        Task { @MainActor in
            // An access link (IpAccess): its token is exchanged for the credential before the address is checked.
            if let link, let refused = await IpAccess.redeem(link) {
                guard mine == attempt else { return }
                setBusy(false)
                return show(refused)
            }
            let verdict = await ServerProbe.probe(origin)
            guard mine == attempt else { return }
            setBusy(false)
            if verdict == .polaris {
                ServerStore.add(origin)
                done()
            } else {
                show(reason(verdict))
            }
        }
    }

    private func reason(_ verdict: ServerProbe.Verdict) -> String {
        switch verdict {
        case .starting: return String(localized: "server.starting")
        case .redirects: return String(localized: "server.redirects")
        case .unreachable: return String(localized: "server.unreachable")
        default: return String(localized: "server.notPolaris")
        }
    }

    private func setBusy(_ on: Bool) {
        on ? busy.startAnimating() : busy.stopAnimating()
        connect.isEnabled = !on
        field.isEnabled = !on
    }

    private func show(_ text: String) {
        problem.text = text
        problem.isHidden = false
        UIAccessibility.post(notification: .announcement, argument: text)
    }
}
