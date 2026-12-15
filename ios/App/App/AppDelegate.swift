import UIKit
import WebKit
import Photos
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var privacyBlurView: UIVisualEffectView?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        DispatchQueue.main.async { [weak self] in
            if let bridgeVC = self?.window?.rootViewController as? CAPBridgeViewController {
                VexzhaIOSBridgeManager.shared.attach(to: bridgeVC)
            }
        }
        return true
    }

    func applicationWillResignActive(_ application: UIApplication) {
        if VexzhaIOSBridgeManager.shared.recentsBlurEnabled, let win = window, privacyBlurView == nil {
            let blur = UIVisualEffectView(effect: UIBlurEffect(style: .dark))
            blur.frame = win.bounds
            blur.autoresizingMask = [.flexibleWidth, .flexibleHeight]
            win.addSubview(blur)
            privacyBlurView = blur
        }
    }

    func applicationDidBecomeActive(_ application: UIApplication) {
        privacyBlurView?.removeFromSuperview()
        privacyBlurView = nil
    }

    func application(_ app: UIApplication, open url: URL, options: [UIApplication.OpenURLOptionsKey: Any] = [:]) -> Bool {
        if url.scheme?.lowercased() == "vexzha",
           let comps = URLComponents(url: url, resolvingAgainstBaseURL: false),
           let target = comps.queryItems?.first(where: { $0.name == "url" })?.value {
            VexzhaIOSBridgeManager.shared.dispatchSharedUrl(target)
        }
        return ApplicationDelegateProxy.shared.application(app, open: url, options: options)
    }

    func application(_ application: UIApplication, continue userActivity: NSUserActivity, restorationHandler: @escaping ([UIUserActivityRestoring]?) -> Void) -> Bool {
        return ApplicationDelegateProxy.shared.application(application, continue: userActivity, restorationHandler: restorationHandler)
    }
}

final class VexzhaIOSBridgeManager: NSObject, WKScriptMessageHandler {
    static let shared = VexzhaIOSBridgeManager()
    private weak var bridgeVC: CAPBridgeViewController?
    private var attached = false
    var recentsBlurEnabled = true

    func attach(to vc: CAPBridgeViewController) {
        self.bridgeVC = vc
        _ = vc.view
        guard let webView = vc.webView, !attached else { return }
        attached = true

        webView.configuration.userContentController.add(self, name: "vexzhaIOSBridge")
        let bridgeJS = """
        (function() {
            window.VexzhaIOSBridge = window.VexzhaIOSBridge || {};
            function post(payload) {
                if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.vexzhaIOSBridge) {
                    window.webkit.messageHandlers.vexzhaIOSBridge.postMessage(payload);
                }
            }
            window.VexzhaIOSBridge.openSnifferBrowser = function(url) { post({ action: 'openSnifferBrowser', url: String(url || '') }); };
            window.VexzhaIOSBridge.saveToCameraRoll = function(path) { post({ action: 'saveToCameraRoll', path: String(path || '') }); };
            window.VexzhaIOSBridge.setPrivacyBlur = function(hidden) { post({ action: 'setPrivacyBlur', hidden: Boolean(hidden) }); };
        })();
        """
        let script = WKUserScript(source: bridgeJS, injectionTime: .atDocumentStart, forMainFrameOnly: false)
        webView.configuration.userContentController.addUserScript(script)
        webView.evaluateJavaScript(bridgeJS, completionHandler: nil)
    }

    func dispatchSharedUrl(_ url: String) {
        guard let webView = bridgeVC?.webView,
              let jsonData = try? JSONSerialization.data(withJSONObject: ["url": url]),
              let jsonStr = String(data: jsonData, encoding: .utf8) else { return }
        let js = "window.dispatchEvent(new CustomEvent('vexzhaSharedUrl',{detail:\(jsonStr)}));"
        DispatchQueue.main.async { webView.evaluateJavaScript(js, completionHandler: nil) }
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard message.name == "vexzhaIOSBridge",
              let body = message.body as? [String: Any],
              let action = body["action"] as? String else { return }

        if action == "openSnifferBrowser" {
            let target = (body["url"] as? String) ?? "https://"
            DispatchQueue.main.async { [weak self] in
                guard let hostVC = self?.bridgeVC else { return }
                let sniffer = VexzhaSnifferViewController(initialUrl: target) { pickedUrl in
                    self?.dispatchSharedUrl(pickedUrl)
                }
                sniffer.modalPresentationStyle = .fullScreen
                hostVC.present(sniffer, animated: true)
            }
        } else if action == "saveToCameraRoll", let rawPath = body["path"] as? String {
            saveToCameraRoll(rawPath: rawPath)
        } else if action == "setPrivacyBlur", let hidden = body["hidden"] as? Bool {
            recentsBlurEnabled = hidden
        }
    }

    private func saveToCameraRoll(rawPath: String) {
        let cleaned = rawPath.replacingOccurrences(of: "file://", with: "")
        let fileURL = URL(fileURLWithPath: cleaned)
        guard FileManager.default.fileExists(atPath: fileURL.path) else { return }
        let ext = fileURL.pathExtension.lowercased()
        let isVideo = ["mp4", "mov", "m4v", "3gp"].contains(ext)
        let isImage = ["jpg", "jpeg", "png", "webp", "gif", "heic"].contains(ext)
        guard isVideo || isImage else { return }

        let execute = {
            PHPhotoLibrary.shared().performChanges({
                if isVideo {
                    PHAssetChangeRequest.creationRequestForAssetFromVideo(atFileURL: fileURL)
                } else {
                    PHAssetChangeRequest.creationRequestForAssetFromImage(atFileURL: fileURL)
                }
            }, completionHandler: nil)
        }

        if #available(iOS 14, *) {
            PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
                if status == .authorized || status == .limited { execute() }
            }
        } else {
            PHPhotoLibrary.requestAuthorization { status in
                if status == .authorized { execute() }
            }
        }
    }
}

final class VexzhaSnifferViewController: UIViewController, WKNavigationDelegate, WKScriptMessageHandler {
    private let initialUrl: String
    private let onPickStream: (String) -> Void
    private var webView: WKWebView!
    private var captured: [String] = []
    private let badgeBtn = UIButton(type: .system)

    init(initialUrl: String, onPickStream: @escaping (String) -> Void) {
        self.initialUrl = initialUrl.isEmpty ? "https://" : initialUrl
        self.onPickStream = onPickStream
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.06, green: 0.06, blue: 0.06, alpha: 1.0)

        let topBar = UIStackView()
        topBar.axis = .horizontal
        topBar.spacing = 12
        topBar.alignment = .center
        topBar.translatesAutoresizingMaskIntoConstraints = false

        let closeBtn = UIButton(type: .system)
        closeBtn.setTitle("Close", for: .normal)
        closeBtn.setTitleColor(.white, for: .normal)
        closeBtn.addTarget(self, action: #selector(dismissSelf), for: .touchUpInside)

        badgeBtn.setTitle("0 streams", for: .normal)
        badgeBtn.setTitleColor(.systemOrange, for: .normal)
        badgeBtn.isEnabled = false
        badgeBtn.addTarget(self, action: #selector(pickLatest), for: .touchUpInside)

        topBar.addArrangedSubview(closeBtn)
        topBar.addArrangedSubview(UIView())
        topBar.addArrangedSubview(badgeBtn)
        view.addSubview(topBar)

        let cfg = WKWebViewConfiguration()
        cfg.allowsInlineMediaPlayback = true
        let hookJS = """
        (function(){
            function emit(u){
                if(!u||typeof u!=='string')return;
                if(/\\.(mp4|m3u8|mpd|m4a|webm)(\\?|$)/i.test(u)){
                    window.webkit.messageHandlers.vexzhaSniffer.postMessage(u);
                }
            }
            var origFetch=window.fetch;
            window.fetch=function(res){ emit(typeof res==='string'?res:res&&res.url); return origFetch.apply(this,arguments); };
            setInterval(function(){
                document.querySelectorAll('video,audio,source').forEach(function(e){ emit(e.currentSrc||e.src); });
            }, 1500);
        })();
        """
        cfg.userContentController.add(self, name: "vexzhaSniffer")
        cfg.userContentController.addUserScript(WKUserScript(source: hookJS, injectionTime: .atDocumentStart, forMainFrameOnly: false))

        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.navigationDelegate = self
        webView.translatesAutoresizingMaskIntoConstraints = false
        view.addSubview(webView)

        NSLayoutConstraint.activate([
            topBar.topAnchor.constraint(equalTo: view.safeAreaLayoutGuide.topAnchor, constant: 8),
            topBar.leadingAnchor.constraint(equalTo: view.leadingAnchor, constant: 16),
            topBar.trailingAnchor.constraint(equalTo: view.trailingAnchor, constant: -16),
            webView.topAnchor.constraint(equalTo: topBar.bottomAnchor, constant: 8),
            webView.leadingAnchor.constraint(equalTo: view.leadingAnchor),
            webView.trailingAnchor.constraint(equalTo: view.trailingAnchor),
            webView.bottomAnchor.constraint(equalTo: view.bottomAnchor)
        ])

        if let url = URL(string: initialUrl) {
            webView.load(URLRequest(url: url))
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        if let scheme = navigationAction.request.url?.scheme?.lowercased(), scheme != "http" && scheme != "https" {
            decisionHandler(.cancel)
            return
        }
        decisionHandler(.allow)
    }

    func userContentController(_ userContentController: WKUserContentController, didReceive message: WKScriptMessage) {
        guard let url = message.body as? String, !captured.contains(url) else { return }
        captured.append(url)
        badgeBtn.setTitle("Extract (\(captured.count))", for: .normal)
        badgeBtn.isEnabled = true
    }

    @objc private func pickLatest() {
        guard let latest = captured.last else { return }
        dismiss(animated: true) { [onPickStream] in onPickStream(latest) }
    }

    @objc private func dismissSelf() {
        dismiss(animated: true)
    }
}
