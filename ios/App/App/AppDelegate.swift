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
    private static let defaultUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
    private static let maxImageBytes = 8 * 1024 * 1024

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
            var pending = {};
            var seq = 0;
            window.__vexzhaIOSResolve = function(reqId, result, errMsg) {
                var p = pending[reqId];
                if (!p) return;
                delete pending[reqId];
                if (errMsg) p.reject(new Error(errMsg));
                else p.resolve(result);
            };
            function post(payload) {
                if (window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.vexzhaIOSBridge) {
                    window.webkit.messageHandlers.vexzhaIOSBridge.postMessage(payload);
                }
            }
            function callAsync(action, payload) {
                return new Promise(function(resolve, reject) {
                    if (!(window.webkit && window.webkit.messageHandlers && window.webkit.messageHandlers.vexzhaIOSBridge)) {
                        return reject(new Error('iOS bridge unavailable'));
                    }
                    var reqId = 'ios_' + (++seq);
                    pending[reqId] = { resolve: resolve, reject: reject };
                    var msg = Object.assign({ action: action, reqId: reqId }, payload || {});
                    post(msg);
                });
            }
            window.VexzhaIOSBridge.openSnifferBrowser = function(url) { post({ action: 'openSnifferBrowser', url: String(url || '') }); };
            window.VexzhaIOSBridge.saveToCameraRoll = function(path) { post({ action: 'saveToCameraRoll', path: String(path || '') }); };
            window.VexzhaIOSBridge.setPrivacyBlur = function(hidden) { post({ action: 'setPrivacyBlur', hidden: Boolean(hidden) }); };
            window.VexzhaIOSBridge.fetchImageDataUrl = function(arg1, arg2) {
                var opts = (arg1 && typeof arg1 === 'object') ? arg1 : { url: String(arg1 || ''), referer: String(arg2 || '') };
                return callAsync('fetchImageDataUrl', opts);
            };
            window.VexzhaIOSBridge.httpMultipartUpload = function(opts) {
                return callAsync('httpMultipartUpload', opts || {});
            };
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

    private func resolveAsync(reqId: String, result: [String: Any]?, error: String?) {
        guard let webView = bridgeVC?.webView,
              let idData = try? JSONSerialization.data(withJSONObject: [reqId]),
              let idArrayStr = String(data: idData, encoding: .utf8) else { return }
        let idJson = String(idArrayStr.dropFirst().dropLast())

        var resJson = "null"
        if let result = result,
           let resData = try? JSONSerialization.data(withJSONObject: result),
           let str = String(data: resData, encoding: .utf8) {
            resJson = str
        }

        var errJson = "null"
        if let error = error,
           let errData = try? JSONSerialization.data(withJSONObject: [error]),
           let str = String(data: errData, encoding: .utf8) {
            errJson = String(str.dropFirst().dropLast())
        }

        let js = "window.__vexzhaIOSResolve(\(idJson), \(resJson), \(errJson));"
        DispatchQueue.main.async {
            webView.evaluateJavaScript(js, completionHandler: nil)
        }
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
        } else if action == "fetchImageDataUrl", let reqId = body["reqId"] as? String {
            handleFetchImageDataUrl(reqId: reqId, body: body)
        } else if action == "httpMultipartUpload", let reqId = body["reqId"] as? String {
            handleMultipartUpload(reqId: reqId, body: body)
        }
    }

    private static func sniffImageMime(data: Data, responseMime: String?) -> String {
        if let r = responseMime?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased(),
           r.hasPrefix("image/") {
            return r
        }
        let bytes = [UInt8](data.prefix(12))
        if bytes.count >= 4 {
            if bytes[0] == 0x89 && bytes[1] == 0x50 && bytes[2] == 0x4E && bytes[3] == 0x47 { return "image/png" }
            if bytes[0] == 0xFF && bytes[1] == 0xD8 && bytes[2] == 0xFF { return "image/jpeg" }
            if bytes[0] == 0x47 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x38 { return "image/gif" }
        }
        if bytes.count >= 12,
           bytes[0] == 0x52 && bytes[1] == 0x49 && bytes[2] == 0x46 && bytes[3] == 0x46 &&
           bytes[8] == 0x57 && bytes[9] == 0x45 && bytes[10] == 0x42 && bytes[11] == 0x50 {
            return "image/webp"
        }
        return "image/jpeg"
    }

    private func handleFetchImageDataUrl(reqId: String, body: [String: Any]) {
        let rawUrl = (body["url"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard rawUrl.hasPrefix("http://") || rawUrl.hasPrefix("https://"),
              let url = URL(string: rawUrl) else {
            resolveAsync(reqId: reqId, result: nil, error: "Valid http(s) url is required")
            return
        }
        let referer = (body["referer"] as? String) ?? ""
        let origin = (body["origin"] as? String) ?? ""
        let ua = (body["userAgent"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? Self.defaultUA
        let requestedMax = (body["maxBytes"] as? Int) ?? Self.maxImageBytes
        let maxBytes = min(Self.maxImageBytes, max(65536, requestedMax))

        var req = URLRequest(url: url, timeoutInterval: 20)
        req.setValue(ua, forHTTPHeaderField: "User-Agent")
        req.setValue("image/avif,image/webp,image/apng,image/*,*/*;q=0.8", forHTTPHeaderField: "Accept")
        if !referer.isEmpty { req.setValue(referer, forHTTPHeaderField: "Referer") }
        if !origin.isEmpty { req.setValue(origin, forHTTPHeaderField: "Origin") }

        URLSession.shared.dataTask(with: req) { [weak self] data, response, err in
            if let err = err {
                self?.resolveAsync(reqId: reqId, result: nil, error: err.localizedDescription)
                return
            }
            guard let httpResp = response as? HTTPURLResponse, (200...299).contains(httpResp.statusCode),
                  let data = data else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 0
                self?.resolveAsync(reqId: reqId, result: nil, error: "Image HTTP \(code)")
                return
            }
            if data.count > maxBytes {
                self?.resolveAsync(reqId: reqId, result: nil, error: "Image exceeds maxBytes cap")
                return
            }
            let mime = Self.sniffImageMime(data: data, responseMime: httpResp.mimeType)
            let b64 = data.base64EncodedString()
            self?.resolveAsync(reqId: reqId, result: [
                "ok": true,
                "dataUrl": "data:\(mime);base64,\(b64)",
                "mime": mime,
                "bytes": data.count,
                "finalUrl": httpResp.url?.absoluteString ?? rawUrl
            ], error: nil)
        }.resume()
    }

    private func handleMultipartUpload(reqId: String, body: [String: Any]) {
        let endpoint = ((body["endpoint"] as? String) ?? (body["url"] as? String) ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard endpoint.hasPrefix("http://") || endpoint.hasPrefix("https://"),
              let url = URL(string: endpoint) else {
            resolveAsync(reqId: reqId, result: nil, error: "Valid http(s) endpoint is required")
            return
        }
        var b64 = (body["base64Data"] as? String) ?? (body["base64"] as? String) ?? ""
        if b64.hasPrefix("data:"), let comma = b64.firstIndex(of: ",") {
            b64 = String(b64[b64.index(after: comma)...])
        }
        guard let fileData = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else {
            resolveAsync(reqId: reqId, result: nil, error: "Invalid base64Data")
            return
        }

        let fieldName = (body["fieldName"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "file"
        let filename = (body["filename"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "upload.bin"
        let mimeType = (body["mimeType"] as? String) ?? (body["mime"] as? String) ?? "application/octet-stream"
        let extraFields = (body["extraFields"] as? [String: Any]) ?? [:]
        let customHeaders = (body["headers"] as? [String: String]) ?? [:]
        let timeoutSec = max(5.0, min(120.0, Double((body["timeoutMs"] as? Int) ?? 30000) / 1000.0))

        let boundary = "----VexzhaBoundary\(UUID().uuidString.replacingOccurrences(of: "-", with: ""))"
        var payload = Data()
        for (k, v) in extraFields {
            payload.append("--\(boundary)\r\n".data(using: .utf8)!)
            payload.append("Content-Disposition: form-data; name=\"\(k)\"\r\n\r\n".data(using: .utf8)!)
            payload.append("\(v)\r\n".data(using: .utf8)!)
        }
        let safeFile = filename.replacingOccurrences(of: "\"", with: "_")
        payload.append("--\(boundary)\r\n".data(using: .utf8)!)
        payload.append("Content-Disposition: form-data; name=\"\(fieldName)\"; filename=\"\(safeFile)\"\r\n".data(using: .utf8)!)
        payload.append("Content-Type: \(mimeType)\r\n\r\n".data(using: .utf8)!)
        payload.append(fileData)
        payload.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

        var req = URLRequest(url: url, timeoutInterval: timeoutSec)
        req.httpMethod = "POST"
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        var hasUa = false
        for (k, v) in customHeaders {
            if k.lowercased() != "content-type" {
                req.setValue(v, forHTTPHeaderField: k)
                if k.lowercased() == "user-agent" { hasUa = true }
            }
        }
        if !hasUa { req.setValue(Self.defaultUA, forHTTPHeaderField: "User-Agent") }
        req.httpBody = payload

        URLSession.shared.dataTask(with: req) { [weak self] data, response, err in
            if let err = err {
                self?.resolveAsync(reqId: reqId, result: nil, error: err.localizedDescription)
                return
            }
            let httpResp = response as? HTTPURLResponse
            let status = httpResp?.statusCode ?? 0
            let bodyStr = data.flatMap { String(data: $0, encoding: .utf8) } ?? ""
            var respHeaders: [String: String] = [:]
            if let fields = httpResp?.allHeaderFields {
                for (k, v) in fields {
                    respHeaders[String(describing: k).lowercased()] = String(describing: v)
                }
            }
            self?.resolveAsync(reqId: reqId, result: [
                "ok": (200...299).contains(status),
                "status": status,
                "finalUrl": httpResp?.url?.absoluteString ?? endpoint,
                "body": bodyStr,
                "headers": respHeaders
            ], error: nil)
        }.resume()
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
                if(/\\.(mp4|m3u8|mpd|m4a|webm|mp3|mov)(\\?|$)|mime_type=video|\\/video\\/tos\\/|videoplayback|video\\.twimg\\.com|bilivideo\\./i.test(u)){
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
