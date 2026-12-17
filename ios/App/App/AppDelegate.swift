import UIKit
import WebKit
import Photos
import AVFoundation
import UniformTypeIdentifiers
import Capacitor

@UIApplicationMain
class AppDelegate: UIResponder, UIApplicationDelegate {

    var window: UIWindow?
    private var privacyBlurView: UIVisualEffectView?

    func application(_ application: UIApplication, didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]?) -> Bool {
        if let win = window, !(win.rootViewController is VexzhaBridgeViewController) {
            win.rootViewController = VexzhaBridgeViewController()
            win.makeKeyAndVisible()
        }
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

final class VexzhaBridgeViewController: CAPBridgeViewController {
    override func webViewConfiguration(for instanceConfiguration: InstanceConfiguration) -> WKWebViewConfiguration {
        let config = super.webViewConfiguration(for: instanceConfiguration)
        config.setURLSchemeHandler(VxImgSchemeHandler.shared, forURLScheme: "vximg")
        return config
    }

    override var preferredStatusBarStyle: UIStatusBarStyle {
        return VexzhaIOSBridgeManager.shared.isDarkStatusBar ? .lightContent : .darkContent
    }

    override func capacitorDidLoad() {
        super.capacitorDidLoad()
        VexzhaIOSBridgeManager.shared.attach(to: self)
    }
}

final class VxImgSchemeHandler: NSObject, WKURLSchemeHandler {
    static let shared = VxImgSchemeHandler()

    private let lock = NSLock()
    private var activeTasks: [ObjectIdentifier: URLSessionDataTask] = [:]
    private var stoppedTasks: Set<ObjectIdentifier> = []

    private lazy var session: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.urlCache = URLCache(memoryCapacity: 8 * 1024 * 1024, diskCapacity: 40 * 1024 * 1024, diskPath: "vximg_cache")
        cfg.requestCachePolicy = .useProtocolCachePolicy
        cfg.httpMaximumConnectionsPerHost = 4
        cfg.timeoutIntervalForRequest = 20
        return URLSession(configuration: cfg)
    }()

    func webView(_ webView: WKWebView, start urlSchemeTask: WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask)
        guard let reqUrl = urlSchemeTask.request.url,
              let comps = URLComponents(url: reqUrl, resolvingAgainstBaseURL: false),
              let rawTarget = comps.queryItems?.first(where: { $0.name == "u" })?.value?.trimmingCharacters(in: .whitespacesAndNewlines),
              rawTarget.hasPrefix("http://") || rawTarget.hasPrefix("https://"),
              let targetUrl = URL(string: rawTarget) else {
            failTask(urlSchemeTask, key: key, code: 400, message: "Invalid vximg URL")
            return
        }

        let referer = comps.queryItems?.first(where: { $0.name == "r" || $0.name == "referer" })?.value ?? ""
        let req = VexzhaIOSBridgeManager.buildImageRequest(url: targetUrl, referer: referer, userAgent: nil)

        let dataTask = session.dataTask(with: req) { [weak self] data, response, err in
            guard let self = self else { return }
            self.lock.lock()
            let stopped = self.stoppedTasks.remove(key) != nil
            self.activeTasks.removeValue(forKey: key)
            self.lock.unlock()
            if stopped { return }

            if let err = err {
                urlSchemeTask.didFailWithError(err)
                return
            }
            guard let httpResp = response as? HTTPURLResponse,
                  (200...299).contains(httpResp.statusCode),
                  let data = data,
                  let mime = VexzhaIOSBridgeManager.verifyImageMime(data: data, responseMime: httpResp.mimeType) else {
                let code = (response as? HTTPURLResponse)?.statusCode ?? 502
                self.sendErrorResponse(urlSchemeTask, originalUrl: reqUrl, status: 502, message: "Rejected non-image or HTTP \(code)")
                return
            }

            let resp = HTTPURLResponse(
                url: reqUrl,
                statusCode: 200,
                httpVersion: "HTTP/1.1",
                headerFields: [
                    "Content-Type": mime,
                    "Content-Length": "\(data.count)",
                    "Cache-Control": "public, max-age=86400",
                    "Access-Control-Allow-Origin": "*"
                ]
            )!
            urlSchemeTask.didReceive(resp)
            urlSchemeTask.didReceive(data)
            urlSchemeTask.didFinish()
        }

        lock.lock()
        activeTasks[key] = dataTask
        lock.unlock()
        dataTask.resume()
    }

    func webView(_ webView: WKWebView, stop urlSchemeTask: WKURLSchemeTask) {
        let key = ObjectIdentifier(urlSchemeTask)
        lock.lock()
        stoppedTasks.insert(key)
        let task = activeTasks.removeValue(forKey: key)
        lock.unlock()
        task?.cancel()
    }

    private func failTask(_ task: WKURLSchemeTask, key: ObjectIdentifier, code: Int, message: String) {
        lock.lock()
        let stopped = stoppedTasks.remove(key) != nil
        lock.unlock()
        if stopped { return }
        if let url = task.request.url {
            sendErrorResponse(task, originalUrl: url, status: code, message: message)
        } else {
            task.didFailWithError(NSError(domain: "VxImg", code: code, userInfo: [NSLocalizedDescriptionKey: message]))
        }
    }

    private func sendErrorResponse(_ task: WKURLSchemeTask, originalUrl: URL, status: Int, message: String) {
        let body = Data(message.utf8)
        let resp = HTTPURLResponse(
            url: originalUrl,
            statusCode: status,
            httpVersion: "HTTP/1.1",
            headerFields: [
                "Content-Type": "text/plain; charset=utf-8",
                "Cache-Control": "no-store"
            ]
        )!
        task.didReceive(resp)
        task.didReceive(body)
        task.didFinish()
    }
}

final class VexzhaIOSBridgeManager: NSObject, WKScriptMessageHandler, UIDocumentPickerDelegate, URLSessionDownloadDelegate {
    static let shared = VexzhaIOSBridgeManager()
    static let defaultUA = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1"
    private static let maxImageDataUrlBytes = Int(1.5 * 1024 * 1024) // 1.5 MB cap
    private static let cookiePrefsKey = "vexzha_cookies_v1"
    private static let cookieMetaKey = "vexzha_cookies_meta_v1"

    private weak var bridgeVC: CAPBridgeViewController?
    private var attached = false
    var recentsBlurEnabled = true
    var isDarkStatusBar = false

    private var lastClipboardChangeCount = -1
    private var lastClipboardText = ""
    private var pendingPickReqId: String?

    private let dlLock = NSLock()
    private var inflightDownloads: [String: URLSessionDownloadTask] = [:]
    private var downloadContexts: [Int: DownloadJobContext] = [:]
    private lazy var downloadSession: URLSession = {
        let cfg = URLSessionConfiguration.default
        cfg.timeoutIntervalForRequest = 30
        return URLSession(configuration: cfg, delegate: self, delegateQueue: nil)
    }()

    private struct DownloadJobContext {
        let reqId: String
        let taskId: String
        let filename: String
        let mime: String
        let subdir: String
        let saveToPhotos: Bool
        let startedAt: Date
        var lastEmitAt: Date
    }

    static func normalizeDomain(_ raw: String) -> String {
        var clean = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if clean.isEmpty { return "" }
        if clean.hasPrefix("http://") || clean.hasPrefix("https://"), let h = URL(string: clean)?.host {
            clean = h.lowercased()
        }
        if clean.hasPrefix("www.") {
            clean = String(clean.dropFirst(4))
        }
        if let colon = clean.firstIndex(of: ":") {
            clean = String(clean[..<colon])
        }
        return clean
    }

    static func countCookies(_ header: String) -> Int {
        return header.split(separator: ";").filter { $0.contains("=") }.count
    }

    static func savedCookieHeader(forDomain rawDomain: String) -> String {
        let dict = UserDefaults.standard.dictionary(forKey: cookiePrefsKey) as? [String: String] ?? [:]
        var dom = normalizeDomain(rawDomain)
        if dom.isEmpty { return "" }
        if let exact = dict[dom], !exact.isEmpty { return exact }
        while let dot = dom.firstIndex(of: ".") {
            let parent = String(dom[dom.index(after: dot)...])
            if !parent.contains(".") { break }
            if let found = dict[parent], !found.isEmpty { return found }
            dom = parent
        }
        return ""
    }

    private static func hostMatches(_ host: String, _ suffix: String) -> Bool {
        return host == suffix || host.hasSuffix("." + suffix)
    }

    static func buildImageRequest(url: URL, referer: String, userAgent: String?) -> URLRequest {
        let host = (url.host ?? "").lowercased()
        let ua = (userAgent?.isEmpty == false ? userAgent! : defaultUA)
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.setValue(ua, forHTTPHeaderField: "User-Agent")
        req.setValue("image/webp,image/apng,image/png,image/jpeg,image/*,*/*;q=0.8", forHTTPHeaderField: "Accept")

        let isGoogle = hostMatches(host, "ggpht.com") || hostMatches(host, "ytimg.com") || hostMatches(host, "googleusercontent.com")
        let isPixiv = hostMatches(host, "pximg.net")
        let isSocial = hostMatches(host, "fbcdn.net") || hostMatches(host, "cdninstagram.com") || hostMatches(host, "tiktokcdn.com") || hostMatches(host, "tiktokcdn-us.com") || hostMatches(host, "tiktokcdn-eu.com")

        if isGoogle {
            // Google CDNs reject mismatched Referer/Origin
        } else if isPixiv {
            req.setValue("https://www.pixiv.net/", forHTTPHeaderField: "Referer")
        } else if isSocial {
            req.setValue(defaultUA, forHTTPHeaderField: "User-Agent")
        } else if referer.hasPrefix("http://") || referer.hasPrefix("https://") {
            req.setValue(referer, forHTTPHeaderField: "Referer")
        }

        if !isGoogle {
            let ck = savedCookieHeader(forDomain: host)
            if !ck.isEmpty {
                req.setValue(ck, forHTTPHeaderField: "Cookie")
            }
        }
        return req
    }

    static func verifyImageMime(data: Data, responseMime: String?) -> String? {
        if let r = responseMime?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased(),
           r.hasPrefix("image/") {
            return r
        }
        let clean = responseMime?.split(separator: ";").first?.trimmingCharacters(in: .whitespaces).lowercased() ?? ""
        let allowSniff = clean.isEmpty || clean == "application/octet-stream" || clean == "binary/octet-stream"
        guard allowSniff else { return nil }

        let bytes = [UInt8](data.prefix(32))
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
        if let head = String(data: data.prefix(32), encoding: .utf8)?.trimmingCharacters(in: .whitespacesAndNewlines).lowercased(),
           head.hasPrefix("<svg") || head.contains("<svg") {
            return "image/svg+xml"
        }
        return nil
    }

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
            var listeners = {};
            var seq = 0;
            window.__vexzhaIOSResolve = function(reqId, result, errMsg) {
                var p = pending[reqId];
                if (!p) return;
                delete pending[reqId];
                if (errMsg) p.reject(new Error(errMsg));
                else p.resolve(result);
            };
            window.__vexzhaIOSEmit = function(eventName, payload) {
                var arr = listeners[eventName] || [];
                for (var i = 0; i < arr.length; i++) {
                    try { arr[i](payload); } catch (e) {}
                }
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
            function addListener(ev, fn) {
                listeners[ev] = listeners[ev] || [];
                listeners[ev].push(fn);
                return { remove: function() { listeners[ev] = (listeners[ev] || []).filter(function(f){ return f !== fn; }); } };
            }

            var nativeApi = {
                setSystemBarAppearance: function(o) { return callAsync('setSystemBarAppearance', o); },
                readClipboard: function() { return callAsync('readClipboard', {}); },
                writeClipboard: function(o) { return callAsync('writeClipboard', o); },
                downloadFile: function(o) { return callAsync('downloadFile', o); },
                cancelDownload: function(o) { return callAsync('cancelDownload', o); },
                saveFileBytes: function(o) { return callAsync('saveFileBytes', o); },
                pickFile: function(o) { return callAsync('pickFile', o); },
                fileExists: function(o) { return callAsync('fileExists', o); },
                listJobs: function() { return callAsync('listJobs', {}); },
                generateVideoThumbnail: function(o) { return callAsync('generateVideoThumbnail', (typeof o === 'string') ? { path: o } : o); },
                openCookieLogin: function(o) { return callAsync('openCookieLogin', o); },
                getSavedCookies: function(o) { return callAsync('getSavedCookies', o); },
                listCookieDomains: function() { return callAsync('listCookieDomains', {}); },
                clearSavedCookies: function(o) { return callAsync('clearSavedCookies', o); },
                openSniffer: function(o) { return callAsync('openLiveSniffer', o); },
                openLiveSniffer: function(o) { return callAsync('openLiveSniffer', o); },
                fetchImageDataUrl: function(arg1, arg2) {
                    var opts = (arg1 && typeof arg1 === 'object') ? arg1 : { url: String(arg1 || ''), referer: String(arg2 || '') };
                    return callAsync('fetchImageDataUrl', opts);
                },
                httpRequest: function(o) { return callAsync('httpRequest', o); },
                httpMultipartUpload: function(o) { return callAsync('httpMultipartUpload', o); },
                setRecentsHidden: function(o) { post({ action: 'setPrivacyBlur', hidden: Boolean(o && o.hidden) }); return Promise.resolve({ ok: true }); },
                getSafeAreaInsets: function() { return callAsync('getSafeAreaInsets', {}); },
                openFile: function(o) { return callAsync('openFile', o); },
                shareFile: function(o) { return callAsync('shareFile', o); },
                addListener: addListener
            };
            var engineApi = {
                getEngineStatus: function() { return callAsync('getEngineStatus', {}); }
            };

            window.VexzhaIOSBridge.openSnifferBrowser = function(url) { post({ action: 'openSnifferBrowser', url: String(url || '') }); };
            window.VexzhaIOSBridge.saveToCameraRoll = function(path) { post({ action: 'saveToCameraRoll', path: String(path || '') }); };
            window.VexzhaIOSBridge.setPrivacyBlur = function(hidden) { post({ action: 'setPrivacyBlur', hidden: Boolean(hidden) }); };
            window.VexzhaIOSBridge.fetchImageDataUrl = nativeApi.fetchImageDataUrl;
            window.VexzhaIOSBridge.httpMultipartUpload = nativeApi.httpMultipartUpload;

            window.VexzhaNative = Object.assign(window.VexzhaNative || {}, nativeApi);
            window.VexzhaEngine = Object.assign(window.VexzhaEngine || {}, engineApi);
            window.Capacitor = window.Capacitor || {};
            window.Capacitor.Plugins = window.Capacitor.Plugins || {};
            window.Capacitor.Plugins.VexzhaNative = Object.assign(window.Capacitor.Plugins.VexzhaNative || {}, nativeApi);
            window.Capacitor.Plugins.VexzhaEngine = Object.assign(window.Capacitor.Plugins.VexzhaEngine || {}, engineApi);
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

    private func emitEvent(name: String, payload: [String: Any]) {
        guard let webView = bridgeVC?.webView,
              let nameData = try? JSONSerialization.data(withJSONObject: [name]),
              let nameArr = String(data: nameData, encoding: .utf8),
              let payData = try? JSONSerialization.data(withJSONObject: payload),
              let payJson = String(data: payData, encoding: .utf8) else { return }
        let nameJson = String(nameArr.dropFirst().dropLast())
        let js = "window.__vexzhaIOSEmit && window.__vexzhaIOSEmit(\(nameJson), \(payJson));"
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
        let reqId = body["reqId"] as? String

        switch action {
        case "openSnifferBrowser", "openLiveSniffer":
            let target = (body["url"] as? String) ?? "https://"
            let autoGrab = (body["autoGrab"] as? Bool) ?? false
            DispatchQueue.main.async { [weak self] in
                guard let hostVC = self?.bridgeVC else {
                    if let rid = reqId {
                        self?.resolveAsync(reqId: rid, result: nil, error: "ViewController unavailable")
                    }
                    return
                }
                let sniffer = VexzhaSnifferViewController(initialUrl: target, autoGrab: autoGrab) { ok, pickedUrl, cookies in
                    if let rid = reqId {
                        if ok {
                            self?.resolveAsync(reqId: rid, result: [
                                "ok": true,
                                "streamUrl": pickedUrl,
                                "cookies": cookies
                            ], error: nil)
                        } else {
                            self?.resolveAsync(reqId: rid, result: [
                                "ok": false,
                                "cancelled": true
                            ], error: nil)
                        }
                    } else if ok && !pickedUrl.isEmpty {
                        self?.dispatchSharedUrl(pickedUrl)
                    }
                }
                sniffer.modalPresentationStyle = .fullScreen
                hostVC.present(sniffer, animated: true)
            }
        case "openCookieLogin":
            guard let rid = reqId else { return }
            let domain = (body["domain"] as? String) ?? ""
            let url = (body["url"] as? String) ?? ""
            DispatchQueue.main.async { [weak self] in
                guard let hostVC = self?.bridgeVC else {
                    self?.resolveAsync(reqId: rid, result: nil, error: "ViewController unavailable")
                    return
                }
                let cookieVC = VexzhaIOSCookieViewController(domain: domain, initialUrl: url) { ok, savedDomain, header, count in
                    self?.resolveAsync(reqId: rid, result: [
                        "ok": ok,
                        "domain": savedDomain,
                        "cookies": header,
                        "cookieCount": count,
                        "hasCookies": count > 0
                    ], error: nil)
                }
                cookieVC.modalPresentationStyle = .fullScreen
                hostVC.present(cookieVC, animated: true)
            }
        case "getSavedCookies":
            guard let rid = reqId else { return }
            let raw = (body["domain"] as? String) ?? (body["url"] as? String) ?? ""
            let domain = Self.normalizeDomain(raw)
            let header = Self.savedCookieHeader(forDomain: domain)
            let count = Self.countCookies(header)
            resolveAsync(reqId: rid, result: [
                "ok": true,
                "domain": domain,
                "cookies": header,
                "cookieHeader": header,
                "cookieCount": count,
                "hasCookies": count > 0
            ], error: nil)
        case "listCookieDomains":
            guard let rid = reqId else { return }
            let dict = UserDefaults.standard.dictionary(forKey: Self.cookiePrefsKey) as? [String: String] ?? [:]
            let meta = UserDefaults.standard.dictionary(forKey: Self.cookieMetaKey) as? [String: Double] ?? [:]
            var domains: [String] = []
            let rows: [[String: Any]] = dict.compactMap { (k, v) in
                let count = Self.countCookies(v)
                if count <= 0 { return nil }
                domains.append(k)
                return ["domain": k, "cookieCount": count, "updatedAt": Int64(meta[k] ?? 0)]
            }
            resolveAsync(reqId: rid, result: ["ok": true, "domains": domains, "domainDetails": rows], error: nil)
        case "clearSavedCookies":
            guard let rid = reqId else { return }
            let raw = (body["domain"] as? String) ?? ""
            var dict = UserDefaults.standard.dictionary(forKey: Self.cookiePrefsKey) as? [String: String] ?? [:]
            var meta = UserDefaults.standard.dictionary(forKey: Self.cookieMetaKey) as? [String: Double] ?? [:]
            if raw.trimmingCharacters(in: .whitespaces).isEmpty || raw == "*" {
                dict.removeAll()
                meta.removeAll()
                WKWebsiteDataStore.default().removeData(ofTypes: [WKWebsiteDataTypeCookies], modifiedSince: Date(timeIntervalSince1970: 0)) {}
            } else {
                let norm = Self.normalizeDomain(raw)
                dict.removeValue(forKey: norm)
                meta.removeValue(forKey: norm)
            }
            UserDefaults.standard.set(dict, forKey: Self.cookiePrefsKey)
            UserDefaults.standard.set(meta, forKey: Self.cookieMetaKey)
            resolveAsync(reqId: rid, result: ["ok": true, "cleared": true], error: nil)
        case "setSystemBarAppearance":
            guard let rid = reqId else { return }
            let isDark = (body["isDark"] as? Bool) ?? false
            let canvasHex = (body["canvasHex"] as? String) ?? ""
            isDarkStatusBar = isDark
            DispatchQueue.main.async { [weak self] in
                if let bg = Self.parseHexColor(canvasHex) {
                    self?.bridgeVC?.view.backgroundColor = bg
                    self?.bridgeVC?.webView?.backgroundColor = bg
                    self?.bridgeVC?.webView?.scrollView.backgroundColor = bg
                }
                self?.bridgeVC?.setNeedsStatusBarAppearanceUpdate()
                self?.resolveAsync(reqId: rid, result: ["ok": true, "isDark": isDark], error: nil)
            }
        case "readClipboard":
            guard let rid = reqId else { return }
            handleReadClipboard(reqId: rid)
        case "writeClipboard":
            guard let rid = reqId else { return }
            let text = (body["text"] as? String) ?? ""
            UIPasteboard.general.string = text
            lastClipboardText = text
            lastClipboardChangeCount = UIPasteboard.general.changeCount
            resolveAsync(reqId: rid, result: ["ok": true], error: nil)
        case "pickFile":
            guard let rid = reqId else { return }
            handlePickFile(reqId: rid, accept: (body["accept"] as? String) ?? "*/*")
        case "downloadFile":
            guard let rid = reqId else { return }
            handleDownloadFile(reqId: rid, body: body)
        case "cancelDownload":
            guard let rid = reqId else { return }
            let taskId = (body["taskId"] as? String) ?? ""
            dlLock.lock()
            let task = inflightDownloads.removeValue(forKey: taskId)
            dlLock.unlock()
            task?.cancel()
            resolveAsync(reqId: rid, result: ["ok": true, "cancelled": task != nil], error: nil)
        case "saveFileBytes":
            guard let rid = reqId else { return }
            handleSaveFileBytes(reqId: rid, body: body)
        case "fileExists":
            guard let rid = reqId else { return }
            let target = (body["uri"] as? String) ?? (body["path"] as? String) ?? ""
            let exists = Self.checkFileExists(target)
            resolveAsync(reqId: rid, result: ["ok": true, "exists": exists], error: nil)
        case "listJobs":
            guard let rid = reqId else { return }
            resolveAsync(reqId: rid, result: ["ok": true, "jobs": []], error: nil)
        case "generateVideoThumbnail":
            guard let rid = reqId else { return }
            let target = (body["uri"] as? String) ?? (body["path"] as? String) ?? ""
            handleGenerateVideoThumbnail(reqId: rid, target: target)
        case "openFile", "shareFile":
            guard let rid = reqId else { return }
            handleOpenOrShareFile(reqId: rid, rawUri: (body["uri"] as? String) ?? "")
        case "getSafeAreaInsets":
            guard let rid = reqId else { return }
            DispatchQueue.main.async { [weak self] in
                let ins = self?.bridgeVC?.view.safeAreaInsets ?? .zero
                self?.resolveAsync(reqId: rid, result: [
                    "top": Int(round(ins.top)),
                    "bottom": Int(round(ins.bottom)),
                    "left": Int(round(ins.left)),
                    "right": Int(round(ins.right))
                ], error: nil)
            }
        case "getEngineStatus":
            guard let rid = reqId else { return }
            resolveAsync(reqId: rid, result: [
                "ok": true,
                "ready": false,
                "platform": "ios-lite",
                "ytdlpVersion": "",
                "ffmpegAvailable": false,
                "aria2cAvailable": false,
                "galleryDlAvailable": false,
                "curlCffiAvailable": false,
                "engines": [
                    "vexzhaJs": true,
                    "ytDlp": false,
                    "galleryDl": false,
                    "ffmpeg": false,
                    "aria2c": false,
                    "curlCffi": false
                ]
            ], error: nil)
        case "saveToCameraRoll":
            if let rawPath = body["path"] as? String { saveToCameraRoll(rawPath: rawPath) }
        case "setPrivacyBlur":
            if let hidden = body["hidden"] as? Bool { recentsBlurEnabled = hidden }
        case "fetchImageDataUrl":
            if let rid = reqId { handleFetchImageDataUrl(reqId: rid, body: body) }
        case "httpRequest":
            if let rid = reqId { handleHttpRequest(reqId: rid, body: body) }
        case "httpMultipartUpload":
            if let rid = reqId { handleMultipartUpload(reqId: rid, body: body) }
        default:
            if let rid = reqId {
                resolveAsync(reqId: rid, result: nil, error: "Unsupported iOS bridge action: \(action)")
            }
        }
    }

    private func handleReadClipboard(reqId: String) {
        let pb = UIPasteboard.general
        let cc = pb.changeCount
        if cc == lastClipboardChangeCount {
            resolveAsync(reqId: reqId, result: [
                "text": lastClipboardText,
                "changed": false,
                "timestamp": cc
            ], error: nil)
            return
        }
        pb.detectPatterns(for: [.probableWebURL]) { [weak self] result in
            guard let self = self else { return }
            switch result {
            case .success(let patterns) where patterns.contains(.probableWebURL):
                let str = pb.string ?? ""
                let changed = (str != self.lastClipboardText) || (cc != self.lastClipboardChangeCount)
                self.lastClipboardText = str
                self.lastClipboardChangeCount = cc
                self.resolveAsync(reqId: reqId, result: [
                    "text": str,
                    "changed": changed,
                    "timestamp": cc
                ], error: nil)
            default:
                self.lastClipboardChangeCount = cc
                self.resolveAsync(reqId: reqId, result: [
                    "text": "",
                    "changed": false,
                    "timestamp": cc
                ], error: nil)
            }
        }
    }

    private func handlePickFile(reqId: String, accept: String) {
        DispatchQueue.main.async { [weak self] in
            guard let self = self, let hostVC = self.bridgeVC else {
                self?.resolveAsync(reqId: reqId, result: nil, error: "ViewController unavailable")
                return
            }
            var types: [UTType] = []
            for raw in accept.split(separator: ",") {
                let p = raw.trimmingCharacters(in: .whitespaces).lowercased()
                if p.contains("pdf") { types.append(.pdf) }
                else if p.contains("video") || p.contains("mp4") { types.append(.movie) }
                else if p.contains("audio") || p.contains("mp3") || p.contains("m4a") { types.append(.audio) }
                else if p.contains("image") || p.contains("jpg") || p.contains("png") || p.contains("webp") { types.append(.image) }
            }
            if types.isEmpty { types = [.item] }
            self.pendingPickReqId = reqId
            let picker = UIDocumentPickerViewController(forOpeningContentTypes: types, asCopy: true)
            picker.delegate = self
            picker.allowsMultipleSelection = false
            hostVC.present(picker, animated: true)
        }
    }

    func documentPickerWasCancelled(_ controller: UIDocumentPickerViewController) {
        if let rid = pendingPickReqId {
            pendingPickReqId = nil
            resolveAsync(reqId: rid, result: ["ok": false, "cancelled": true], error: nil)
        }
    }

    func documentPicker(_ controller: UIDocumentPickerViewController, didPickDocumentsAt urls: [URL]) {
        guard let rid = pendingPickReqId else { return }
        pendingPickReqId = nil
        guard let url = urls.first else {
            resolveAsync(reqId: rid, result: ["ok": false, "cancelled": true], error: nil)
            return
        }
        let attrs = try? FileManager.default.attributesOfItem(atPath: url.path)
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        let ext = url.pathExtension.lowercased()
        let mime = UTType(filenameExtension: ext)?.preferredMIMEType ?? "application/octet-stream"
        resolveAsync(reqId: rid, result: [
            "ok": true,
            "uri": url.absoluteString,
            "name": url.lastPathComponent,
            "size": size,
            "mime": mime
        ], error: nil)
    }

    private static func sanitizeSubdirSegments(_ rawSubdir: String?) -> [String] {
        guard let raw = rawSubdir?.trimmingCharacters(in: .whitespacesAndNewlines), !raw.isEmpty else {
            return []
        }
        let norm = raw.replacingOccurrences(of: "\\", with: "/")
        if norm.contains("://") || norm.hasPrefix("/") { return [] }
        let rawParts = norm.split(separator: "/").map { String($0).trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty && $0 != "." }
        if rawParts.contains(where: { $0 == ".." || $0.contains("..") }) {
            return []
        }
        var startIdx = 0
        if rawParts.count >= 2 {
            let head = "\(rawParts[0].lowercased())/\(rawParts[1].lowercased())"
            if ["download/vexzha", "downloads/vexzha", "music/vexzha", "documents/vexzha", "pictures/vexzha", "movies/vexzha"].contains(head) {
                startIdx = 2
            }
        }
        let disallowedRoots: Set<String> = ["download", "downloads", "music", "documents", "pictures", "movies", "dcim", "android", "etc", "system"]
        if startIdx == 0, let first = rawParts.first?.lowercased(), disallowedRoots.contains(first) {
            return []
        }
        var out: [String] = []
        for seg in rawParts.dropFirst(startIdx).prefix(3) {
            let clean = seg
                .replacingOccurrences(of: ":", with: "_")
                .replacingOccurrences(of: "/", with: "_")
                .trimmingCharacters(in: .whitespacesAndNewlines)
            if !clean.isEmpty && clean != "." && clean != ".." {
                out.append(String(clean.prefix(48)))
            }
        }
        return out
    }

    private static func documentsVexzhaDir(subdir: String? = nil) -> (URL, String) {
        let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first!
        var dir = docs.appendingPathComponent("Vexzha", isDirectory: true)
        var displayPrefix = "Files/Vexzha"
        for seg in sanitizeSubdirSegments(subdir) {
            dir = dir.appendingPathComponent(seg, isDirectory: true)
            displayPrefix += "/\(seg)"
        }
        if !FileManager.default.fileExists(atPath: dir.path) {
            try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        }
        return (dir, displayPrefix)
    }

    private static func uniqueDestinationUrl(filename: String, subdir: String? = nil) -> (URL, String) {
        let (dir, displayPrefix) = documentsVexzhaDir(subdir: subdir)
        let safe = filename
            .replacingOccurrences(of: "..", with: "_")
            .replacingOccurrences(of: "/", with: "_")
            .replacingOccurrences(of: ":", with: "_")
        var candidate = dir.appendingPathComponent(safe.isEmpty ? "vexzha_media.bin" : safe)
        if !FileManager.default.fileExists(atPath: candidate.path) { return (candidate, displayPrefix) }
        let stem = (safe as NSString).deletingPathExtension
        let ext = (safe as NSString).pathExtension
        for idx in 1..<9999 {
            let name = ext.isEmpty ? "\(stem)_\(idx)" : "\(stem)_\(idx).\(ext)"
            candidate = dir.appendingPathComponent(name)
            if !FileManager.default.fileExists(atPath: candidate.path) { return (candidate, displayPrefix) }
        }
        return (dir.appendingPathComponent("\(Int(Date().timeIntervalSince1970))_\(safe)"), displayPrefix)
    }

    private static func checkFileExists(_ rawUriOrPath: String) -> Bool {
        let trimmed = rawUriOrPath.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else { return false }
        let path: String
        if trimmed.hasPrefix("file://"), let u = URL(string: trimmed) {
            path = u.path
        } else {
            path = trimmed.replacingOccurrences(of: "file://", with: "")
        }
        var isDir: ObjCBool = false
        guard FileManager.default.fileExists(atPath: path, isDirectory: &isDir), !isDir.boolValue else {
            return false
        }
        let attrs = try? FileManager.default.attributesOfItem(atPath: path)
        let size = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
        return size > 0
    }

    private func handleGenerateVideoThumbnail(reqId: String, target: String) {
        let trimmed = target.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            resolveAsync(reqId: reqId, result: nil, error: "uri or path required")
            return
        }
        let fileUrl: URL
        if trimmed.hasPrefix("file://"), let u = URL(string: trimmed) {
            fileUrl = u
        } else {
            fileUrl = URL(fileURLWithPath: trimmed.replacingOccurrences(of: "file://", with: ""))
        }
        guard FileManager.default.fileExists(atPath: fileUrl.path) else {
            resolveAsync(reqId: reqId, result: ["ok": false, "thumbUri": "", "thumbPath": ""], error: nil)
            return
        }

        DispatchQueue.global(qos: .userInitiated).async { [weak self] in
            let thumbsDir = FileManager.default.temporaryDirectory.appendingPathComponent("vexzha_thumbs", isDirectory: true)
            if !FileManager.default.fileExists(atPath: thumbsDir.path) {
                try? FileManager.default.createDirectory(at: thumbsDir, withIntermediateDirectories: true)
            }
            let hash = abs(fileUrl.path.hashValue)
            let outUrl = thumbsDir.appendingPathComponent("\(hash).jpg")
            if !FileManager.default.fileExists(atPath: outUrl.path) {
                let asset = AVURLAsset(url: fileUrl)
                let gen = AVAssetImageGenerator(asset: asset)
                gen.appliesPreferredTrackTransform = true
                gen.maximumSize = CGSize(width: 640, height: 640)
                let t1 = CMTime(seconds: 1.0, preferredTimescale: 600)
                var cgImg = try? gen.copyCGImage(at: t1, actualTime: nil)
                if cgImg == nil {
                    cgImg = try? gen.copyCGImage(at: .zero, actualTime: nil)
                }
                if let cgImg = cgImg {
                    let uiImg = UIImage(cgImage: cgImg)
                    if let jpg = uiImg.jpegData(compressionQuality: 0.8) {
                        try? jpg.write(to: outUrl, options: .atomic)
                    }
                }
            }
            let ok = FileManager.default.fileExists(atPath: outUrl.path)
            self?.resolveAsync(reqId: reqId, result: [
                "ok": ok,
                "thumbUri": ok ? outUrl.absoluteString : "",
                "thumbPath": ok ? outUrl.path : ""
            ], error: nil)
        }
    }

    private func handleDownloadFile(reqId: String, body: [String: Any]) {
        let rawUrl = (body["url"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard rawUrl.hasPrefix("http://") || rawUrl.hasPrefix("https://"),
              let url = URL(string: rawUrl) else {
            resolveAsync(reqId: reqId, result: nil, error: "Valid http(s) url is required")
            return
        }
        let filename = (body["filename"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "vexzha_media.mp4"
        let mime = (body["mime"] as? String) ?? "application/octet-stream"
        let taskId = (body["taskId"] as? String) ?? "dl_\(UUID().uuidString)"
        let subdir = (body["subdir"] as? String) ?? ""
        let saveToPhotos = (body["saveToPhotos"] as? Bool) ?? true
        let customHeaders = (body["headers"] as? [String: String]) ?? [:]

        var req = URLRequest(url: url, timeoutInterval: 120)
        var hasUa = false
        for (k, v) in customHeaders where !v.isEmpty {
            req.setValue(v, forHTTPHeaderField: k)
            if k.lowercased() == "user-agent" { hasUa = true }
        }
        if !hasUa { req.setValue(Self.defaultUA, forHTTPHeaderField: "User-Agent") }

        let task = downloadSession.downloadTask(with: req)
        let ctx = DownloadJobContext(
            reqId: reqId,
            taskId: taskId,
            filename: filename,
            mime: mime,
            subdir: subdir,
            saveToPhotos: saveToPhotos,
            startedAt: Date(),
            lastEmitAt: Date.distantPast
        )
        dlLock.lock()
        inflightDownloads[taskId] = task
        downloadContexts[task.taskIdentifier] = ctx
        dlLock.unlock()
        emitEvent(name: "downloadState", payload: [
            "taskId": taskId,
            "state": "running",
            "reason": "",
            "uri": "",
            "displayPath": "",
            "filename": filename,
            "mime": mime,
            "bytes": 0,
            "diag": ""
        ])
        task.resume()
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didWriteData bytesWritten: Int64, totalBytesWritten: Int64, totalBytesExpectedToWrite: Int64) {
        dlLock.lock()
        guard var ctx = downloadContexts[downloadTask.taskIdentifier] else {
            dlLock.unlock()
            return
        }
        let now = Date()
        if now.timeIntervalSince(ctx.lastEmitAt) < 0.2 {
            dlLock.unlock()
            return
        }
        ctx.lastEmitAt = now
        downloadContexts[downloadTask.taskIdentifier] = ctx
        dlLock.unlock()

        let pct = totalBytesExpectedToWrite > 0 ? min(99, Int(round(Double(totalBytesWritten) * 100.0 / Double(totalBytesExpectedToWrite)))) : 35
        let elapsed = max(0.1, now.timeIntervalSince(ctx.startedAt))
        let speedBps = Int64(Double(totalBytesWritten) / elapsed)
        let etaSec = (totalBytesExpectedToWrite > totalBytesWritten && speedBps > 0)
            ? Int64((totalBytesExpectedToWrite - totalBytesWritten) / speedBps)
            : -1
        emitEvent(name: "downloadProgress", payload: [
            "taskId": ctx.taskId,
            "phase": "downloading",
            "bytes": totalBytesWritten,
            "total": max(0, totalBytesExpectedToWrite),
            "percent": pct,
            "speed": speedBps,
            "eta": etaSec,
            "engine": "http"
        ])
    }

    func urlSession(_ session: URLSession, downloadTask: URLSessionDownloadTask, didFinishDownloadingTo location: URL) {
        dlLock.lock()
        let ctx = downloadContexts.removeValue(forKey: downloadTask.taskIdentifier)
        if let ctx = ctx { inflightDownloads.removeValue(forKey: ctx.taskId) }
        dlLock.unlock()
        guard let ctx = ctx else { return }

        let httpStatus = (downloadTask.response as? HTTPURLResponse)?.statusCode ?? 200
        guard (200...299).contains(httpStatus) else {
            let reason = httpStatus == 403 ? "http_403" : ((400...499).contains(httpStatus) ? "http_4xx" : "")
            emitEvent(name: "downloadState", payload: [
                "taskId": ctx.taskId, "state": "error", "reason": reason, "uri": "", "displayPath": "",
                "filename": ctx.filename, "mime": ctx.mime, "bytes": 0, "diag": "HTTP \(httpStatus)"
            ])
            resolveAsync(reqId: ctx.reqId, result: nil, error: "Download HTTP \(httpStatus)")
            return
        }

        let (dest, displayPrefix) = Self.uniqueDestinationUrl(filename: ctx.filename, subdir: ctx.subdir)
        do {
            try FileManager.default.moveItem(at: location, to: dest)
            let attrs = try? FileManager.default.attributesOfItem(atPath: dest.path)
            let bytes = (attrs?[.size] as? NSNumber)?.int64Value ?? 0
            if ctx.saveToPhotos {
                saveToCameraRoll(rawPath: dest.path)
            }
            let ext = dest.pathExtension.lowercased()
            let resolvedMime = UTType(filenameExtension: ext)?.preferredMIMEType ?? ctx.mime
            let displayPath = "\(displayPrefix)/\(dest.lastPathComponent)"
            emitEvent(name: "downloadState", payload: [
                "taskId": ctx.taskId,
                "state": "completed",
                "reason": "",
                "uri": dest.absoluteString,
                "displayPath": displayPath,
                "filename": dest.lastPathComponent,
                "mime": resolvedMime,
                "bytes": bytes,
                "diag": ""
            ])
            resolveAsync(reqId: ctx.reqId, result: [
                "ok": true,
                "bytes": bytes,
                "filename": dest.lastPathComponent,
                "uri": dest.absoluteString,
                "path": dest.absoluteString,
                "displayPath": displayPath,
                "mime": resolvedMime
            ], error: nil)
        } catch {
            emitEvent(name: "downloadState", payload: [
                "taskId": ctx.taskId, "state": "error", "reason": "", "uri": "", "displayPath": "",
                "filename": ctx.filename, "mime": ctx.mime, "bytes": 0, "diag": error.localizedDescription
            ])
            resolveAsync(reqId: ctx.reqId, result: nil, error: error.localizedDescription)
        }
    }

    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) {
        guard let error = error else { return }
        dlLock.lock()
        let ctx = downloadContexts.removeValue(forKey: task.taskIdentifier)
        if let ctx = ctx { inflightDownloads.removeValue(forKey: ctx.taskId) }
        dlLock.unlock()
        if let ctx = ctx {
            let nsErr = error as NSError
            let isCancel = nsErr.code == NSURLErrorCancelled
            let msg = isCancel ? "Download cancelled" : error.localizedDescription
            emitEvent(name: "downloadState", payload: [
                "taskId": ctx.taskId,
                "state": isCancel ? "canceled" : "error",
                "reason": isCancel ? "user_cancel" : "",
                "uri": "",
                "displayPath": "",
                "filename": ctx.filename,
                "mime": ctx.mime,
                "bytes": 0,
                "diag": isCancel ? "" : msg
            ])
            resolveAsync(reqId: ctx.reqId, result: nil, error: msg)
        }
    }

    private func handleSaveFileBytes(reqId: String, body: [String: Any]) {
        let filename = (body["filename"] as? String).flatMap { $0.isEmpty ? nil : $0 } ?? "vexzha_file.bin"
        let mime = (body["mime"] as? String) ?? "application/octet-stream"
        let subdir = (body["subdir"] as? String) ?? ""
        var b64 = (body["base64"] as? String) ?? ""
        if b64.hasPrefix("data:"), let comma = b64.firstIndex(of: ",") {
            b64 = String(b64[b64.index(after: comma)...])
        }
        guard let data = Data(base64Encoded: b64, options: .ignoreUnknownCharacters) else {
            resolveAsync(reqId: reqId, result: nil, error: "Invalid base64 payload")
            return
        }
        let saveToPhotos = (body["saveToPhotos"] as? Bool) ?? true
        let (dest, displayPrefix) = Self.uniqueDestinationUrl(filename: filename, subdir: subdir)
        do {
            try data.write(to: dest, options: .atomic)
            if saveToPhotos {
                saveToCameraRoll(rawPath: dest.path)
            }
            resolveAsync(reqId: reqId, result: [
                "ok": true,
                "uri": dest.absoluteString,
                "path": dest.absoluteString,
                "displayPath": "\(displayPrefix)/\(dest.lastPathComponent)",
                "filename": dest.lastPathComponent,
                "mime": mime,
                "bytes": data.count
            ], error: nil)
        } catch {
            resolveAsync(reqId: reqId, result: nil, error: error.localizedDescription)
        }
    }

    private func handleOpenOrShareFile(reqId: String, rawUri: String) {
        let clean = rawUri.replacingOccurrences(of: "file://", with: "")
        let fileUrl = URL(fileURLWithPath: clean)
        guard FileManager.default.fileExists(atPath: fileUrl.path) else {
            resolveAsync(reqId: reqId, result: nil, error: "File not found")
            return
        }
        DispatchQueue.main.async { [weak self] in
            guard let hostVC = self?.bridgeVC else {
                self?.resolveAsync(reqId: reqId, result: nil, error: "ViewController unavailable")
                return
            }
            let avc = UIActivityViewController(activityItems: [fileUrl], applicationActivities: nil)
            if let pop = avc.popoverPresentationController {
                pop.sourceView = hostVC.view
                pop.sourceRect = CGRect(x: hostVC.view.bounds.midX, y: hostVC.view.bounds.midY, width: 1, height: 1)
            }
            hostVC.present(avc, animated: true)
            self?.resolveAsync(reqId: reqId, result: ["ok": true], error: nil)
        }
    }

    private func handleHttpRequest(reqId: String, body: [String: Any]) {
        let rawUrl = (body["url"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard rawUrl.hasPrefix("http://") || rawUrl.hasPrefix("https://"),
              let url = URL(string: rawUrl) else {
            resolveAsync(reqId: reqId, result: nil, error: "Valid http(s) url is required")
            return
        }
        let method = ((body["method"] as? String) ?? "GET").uppercased()
        let customHeaders = (body["headers"] as? [String: String]) ?? [:]
        let timeoutSec = max(5.0, min(180.0, Double((body["timeoutMs"] as? Int) ?? 30000) / 1000.0))

        var req = URLRequest(url: url, timeoutInterval: timeoutSec)
        req.httpMethod = method
        var hasUa = false
        for (k, v) in customHeaders where !v.isEmpty {
            req.setValue(v, forHTTPHeaderField: k)
            if k.lowercased() == "user-agent" { hasUa = true }
        }
        if !hasUa { req.setValue(Self.defaultUA, forHTTPHeaderField: "User-Agent") }
        if let bodyStr = body["body"] as? String, ["POST", "PUT", "PATCH", "DELETE"].contains(method) {
            req.httpBody = bodyStr.data(using: .utf8)
        }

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
                "status": status,
                "finalUrl": httpResp?.url?.absoluteString ?? rawUrl,
                "body": bodyStr,
                "headers": respHeaders
            ], error: nil)
        }.resume()
    }

    private func handleFetchImageDataUrl(reqId: String, body: [String: Any]) {
        let rawUrl = (body["url"] as? String ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
        guard rawUrl.hasPrefix("http://") || rawUrl.hasPrefix("https://"),
              let url = URL(string: rawUrl) else {
            resolveAsync(reqId: reqId, result: nil, error: "Valid http(s) url is required")
            return
        }
        let referer = (body["referer"] as? String) ?? ""
        let ua = body["userAgent"] as? String
        let requestedMax = (body["maxBytes"] as? Int) ?? Self.maxImageDataUrlBytes
        let maxBytes = min(Self.maxImageDataUrlBytes, max(65536, requestedMax))

        let req = Self.buildImageRequest(url: url, referer: referer, userAgent: ua)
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
                self?.resolveAsync(reqId: reqId, result: nil, error: "Image exceeds 1.5 MB cap")
                return
            }
            guard let mime = Self.verifyImageMime(data: data, responseMime: httpResp.mimeType) else {
                self?.resolveAsync(reqId: reqId, result: nil, error: "Non-image response rejected")
                return
            }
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

        PHPhotoLibrary.requestAuthorization(for: .addOnly) { status in
            if status == .authorized || status == .limited { execute() }
        }
    }

    private static func parseHexColor(_ hex: String) -> UIColor? {
        var clean = hex.trimmingCharacters(in: .whitespacesAndNewlines)
        if clean.hasPrefix("#") { clean.removeFirst() }
        guard clean.count == 6, let val = UInt64(clean, radix: 16) else { return nil }
        let r = CGFloat((val >> 16) & 0xFF) / 255.0
        let g = CGFloat((val >> 8) & 0xFF) / 255.0
        let b = CGFloat(val & 0xFF) / 255.0
        return UIColor(red: r, green: g, blue: b, alpha: 1.0)
    }

    static func persistCookies(domain: String, header: String) -> Int {
        let norm = normalizeDomain(domain)
        guard !norm.isEmpty else { return 0 }
        let count = countCookies(header)
        var dict = UserDefaults.standard.dictionary(forKey: cookiePrefsKey) as? [String: String] ?? [:]
        var meta = UserDefaults.standard.dictionary(forKey: cookieMetaKey) as? [String: Double] ?? [:]
        if count == 0 {
            dict.removeValue(forKey: norm)
            meta.removeValue(forKey: norm)
        } else {
            dict[norm] = header
            meta[norm] = Date().timeIntervalSince1970 * 1000.0
        }
        UserDefaults.standard.set(dict, forKey: cookiePrefsKey)
        UserDefaults.standard.set(meta, forKey: cookieMetaKey)
        return count
    }
}

final class VexzhaIOSCookieViewController: UIViewController, WKNavigationDelegate {
    private let targetDomain: String
    private let initialUrl: String
    private let onDone: (Bool, String, String, Int) -> Void
    private var webView: WKWebView!
    private let domainLabel = UILabel()

    init(domain: String, initialUrl: String, onDone: @escaping (Bool, String, String, Int) -> Void) {
        let norm = VexzhaIOSBridgeManager.normalizeDomain(domain.isEmpty ? initialUrl : domain)
        self.targetDomain = norm
        if !initialUrl.isEmpty {
            self.initialUrl = initialUrl.hasPrefix("http") ? initialUrl : "https://\(initialUrl)"
        } else if !norm.isEmpty {
            self.initialUrl = "https://\(norm)"
        } else {
            self.initialUrl = "https://"
        }
        self.onDone = onDone
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.08, green: 0.08, blue: 0.07, alpha: 1.0)

        let topBar = UIStackView()
        topBar.axis = .horizontal
        topBar.spacing = 10
        topBar.alignment = .center
        topBar.translatesAutoresizingMaskIntoConstraints = false

        let closeBtn = UIButton(type: .system)
        closeBtn.setTitle("Close", for: .normal)
        closeBtn.setTitleColor(.white, for: .normal)
        closeBtn.addTarget(self, action: #selector(cancelTapped), for: .touchUpInside)

        domainLabel.text = targetDomain.isEmpty ? "Sign In" : targetDomain
        domainLabel.textColor = .lightGray
        domainLabel.font = .systemFont(ofSize: 13, weight: .medium)
        domainLabel.lineBreakMode = .byTruncatingMiddle

        let clearBtn = UIButton(type: .system)
        clearBtn.setTitle("Clear", for: .normal)
        clearBtn.setTitleColor(.systemRed, for: .normal)
        clearBtn.addTarget(self, action: #selector(clearTapped), for: .touchUpInside)

        let saveBtn = UIButton(type: .system)
        saveBtn.setTitle("Save Cookies", for: .normal)
        saveBtn.setTitleColor(.systemYellow, for: .normal)
        saveBtn.titleLabel?.font = .systemFont(ofSize: 14, weight: .semibold)
        saveBtn.addTarget(self, action: #selector(saveTapped), for: .touchUpInside)

        topBar.addArrangedSubview(closeBtn)
        topBar.addArrangedSubview(domainLabel)
        topBar.addArrangedSubview(clearBtn)
        topBar.addArrangedSubview(saveBtn)
        view.addSubview(topBar)

        let cfg = WKWebViewConfiguration()
        webView = WKWebView(frame: .zero, configuration: cfg)
        webView.navigationDelegate = self
        webView.customUserAgent = VexzhaIOSBridgeManager.defaultUA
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

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        if let host = webView.url?.host {
            domainLabel.text = VexzhaIOSBridgeManager.normalizeDomain(host)
        }
    }

    @objc private func cancelTapped() {
        dismiss(animated: true) { [onDone, targetDomain] in
            onDone(false, targetDomain, "", 0)
        }
    }

    @objc private func clearTapped() {
        let dom = targetDomain
        _ = VexzhaIOSBridgeManager.persistCookies(domain: dom, header: "")
        webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            for c in cookies where dom.isEmpty || c.domain.lowercased().contains(dom) {
                self?.webView.configuration.websiteDataStore.httpCookieStore.delete(c)
            }
            DispatchQueue.main.async {
                self?.webView.reload()
            }
        }
    }

    @objc private func saveTapped() {
        let currentHost = VexzhaIOSBridgeManager.normalizeDomain(webView.url?.host ?? "")
        let finalDom = targetDomain.isEmpty ? currentHost : targetDomain
        webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            let matching = cookies.filter { c in
                let cd = c.domain.lowercased()
                return finalDom.isEmpty || cd.contains(finalDom) || (!currentHost.isEmpty && cd.contains(currentHost))
            }
            let header = matching.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
            let count = VexzhaIOSBridgeManager.persistCookies(domain: finalDom, header: header)
            DispatchQueue.main.async {
                self?.dismiss(animated: true) { [onDone = self?.onDone] in
                    onDone?(true, finalDom, header, count)
                }
            }
        }
    }
}

final class VexzhaSnifferViewController: UIViewController, WKNavigationDelegate, WKScriptMessageHandler {
    private let initialUrl: String
    private let autoGrab: Bool
    private let onPickStream: (Bool, String, String) -> Void
    private var webView: WKWebView!
    private var captured: [String] = []
    private var returned = false
    private let badgeBtn = UIButton(type: .system)

    init(initialUrl: String, autoGrab: Bool = false, onPickStream: @escaping (Bool, String, String) -> Void) {
        self.initialUrl = initialUrl.isEmpty ? "https://" : initialUrl
        self.autoGrab = autoGrab
        self.onPickStream = onPickStream
        super.init(nibName: nil, bundle: nil)
    }

    required init?(coder: NSCoder) { fatalError("init(coder:) not supported") }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = UIColor(red: 0.08, green: 0.08, blue: 0.07, alpha: 1.0)

        let topBar = UIStackView()
        topBar.axis = .horizontal
        topBar.spacing = 12
        topBar.alignment = .center
        topBar.translatesAutoresizingMaskIntoConstraints = false

        let closeBtn = UIButton(type: .system)
        closeBtn.setTitle("Close", for: .normal)
        closeBtn.setTitleColor(.white, for: .normal)
        closeBtn.addTarget(self, action: #selector(dismissSelf), for: .touchUpInside)

        badgeBtn.setTitle(autoGrab ? "Auto-Grabbing..." : "0 streams", for: .normal)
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
        webView.customUserAgent = VexzhaIOSBridgeManager.defaultUA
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
        guard !returned, let url = message.body as? String, !captured.contains(url) else { return }
        captured.append(url)
        badgeBtn.setTitle("Extract (\(captured.count))", for: .normal)
        badgeBtn.isEnabled = true
        let low = url.lowercased()
        if autoGrab && (low.contains(".m3u8") || low.contains(".mp4") || low.contains(".mpd") || low.contains("videoplayback")) {
            finishWithStream(url)
        }
    }

    private func finishWithStream(_ streamUrl: String) {
        guard !returned else { return }
        returned = true
        let pageHost = VexzhaIOSBridgeManager.normalizeDomain(webView.url?.host ?? initialUrl)
        webView.configuration.websiteDataStore.httpCookieStore.getAllCookies { [weak self] cookies in
            let matching = cookies.filter { pageHost.isEmpty || $0.domain.lowercased().contains(pageHost) }
            let header = matching.map { "\($0.name)=\($0.value)" }.joined(separator: "; ")
            if !header.isEmpty && !pageHost.isEmpty {
                _ = VexzhaIOSBridgeManager.persistCookies(domain: pageHost, header: header)
            }
            DispatchQueue.main.async {
                self?.dismiss(animated: true) { [onPickStream = self?.onPickStream] in
                    onPickStream?(true, streamUrl, header)
                }
            }
        }
    }

    @objc private func pickLatest() {
        guard let latest = captured.last else { return }
        finishWithStream(latest)
    }

    @objc private func dismissSelf() {
        guard !returned else {
            dismiss(animated: true)
            return
        }
        returned = true
        dismiss(animated: true) { [onPickStream = self.onPickStream] in
            onPickStream(false, "", "")
        }
    }
}
