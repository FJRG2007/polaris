import AVFoundation
import UIKit

/// The camera reading one QR code: a desktop app's servers, or the one Account > Downloads shows. What it reads is
/// handed back as text, to be checked like anything typed.
final class QrScannerViewController: UIViewController, AVCaptureMetadataOutputObjectsDelegate {
    private let found: (String) -> Void
    private let session = AVCaptureSession()
    private let queue = DispatchQueue(label: "polaris.qr")
    private var preview: AVCaptureVideoPreviewLayer?
    private var answered = false
    private let note = UILabel()
    private var openSettings: UIButton!

    init(found: @escaping (String) -> Void) {
        self.found = found
        super.init(nibName: nil, bundle: nil)
        modalPresentationStyle = .fullScreen
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) { fatalError("not used") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = Palette.background

        note.text = String(localized: "scan.hint")
        note.font = Plex.font(.regular, 15, .subheadline)
        note.textColor = Palette.foreground
        note.backgroundColor = Palette.background
        note.textAlignment = .center
        note.numberOfLines = 0
        note.adjustsFontForContentSizeCategory = true

        openSettings = PolarisButton.primary(String(localized: "scan.openSettings"), UIAction { _ in
            if let url = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(url) }
        })
        openSettings.isHidden = true

        let cancel = PolarisButton.primary(String(localized: "dialog.cancel"), UIAction { [weak self] _ in
            self?.dismiss(animated: true)
        })

        let stack = UIStackView(arrangedSubviews: [note, openSettings, cancel])
        stack.axis = .vertical
        stack.spacing = 12
        stack.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(stack)
        let guide = view.readableContentGuide
        NSLayoutConstraint.activate([
            stack.leadingAnchor.constraint(equalTo: guide.leadingAnchor),
            stack.trailingAnchor.constraint(equalTo: guide.trailingAnchor),
            stack.bottomAnchor.constraint(equalTo: view.safeAreaLayoutGuide.bottomAnchor, constant: -16)
        ])

        AVCaptureDevice.requestAccess(for: .video) { [weak self] granted in
            Task { @MainActor in
                guard let self else { return }
                if granted {
                    self.start()
                } else {
                    self.fail(String(localized: "scan.denied"), settings: true)
                }
            }
        }
    }

    override func viewDidLayoutSubviews() {
        super.viewDidLayoutSubviews()
        preview?.frame = view.bounds
    }

    override func viewWillDisappear(_ animated: Bool) {
        super.viewWillDisappear(animated)
        let session = session
        queue.async { session.stopRunning() }
    }

    private func start() {
        let output = AVCaptureMetadataOutput()
        guard let camera = AVCaptureDevice.default(for: .video),
              let input = try? AVCaptureDeviceInput(device: camera),
              session.canAddInput(input), session.canAddOutput(output) else {
            return fail(String(localized: "scan.noCamera"), settings: false)
        }
        session.addInput(input)
        session.addOutput(output)
        output.setMetadataObjectsDelegate(self, queue: .main)
        output.metadataObjectTypes = [.qr]
        let layer = AVCaptureVideoPreviewLayer(session: session)
        layer.videoGravity = .resizeAspectFill
        layer.frame = view.bounds
        view.layer.insertSublayer(layer, at: 0)
        preview = layer
        let session = session
        queue.async { session.startRunning() }
    }

    private func fail(_ text: String, settings: Bool) {
        note.text = text
        openSettings.isHidden = !settings
        UIAccessibility.post(notification: .announcement, argument: text)
    }

    func metadataOutput(
        _ output: AVCaptureMetadataOutput, didOutput objects: [AVMetadataObject], from connection: AVCaptureConnection
    ) {
        guard !answered, let code = objects.first as? AVMetadataMachineReadableCodeObject,
              let text = code.stringValue else { return }
        answered = true
        dismiss(animated: true) { [found] in found(text) }
    }
}
