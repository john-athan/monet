import AppKit
import SwiftUI
import WebKit

/// What the window shows in place of the library: the question for a passkey, or a server that does not answer.
@MainActor
final class LibraryGate: ObservableObject {
    enum State: Equatable { case ask, waiting, offline(String) }
    @Published var state: State = .ask
    @Published var error: String?
    var approve: () -> Void = {}
    var again: () -> Void = {}
    var retry: () -> Void = {}
}

struct LibraryGateView: View {
    @ObservedObject var gate: LibraryGate
    @ObservedObject var engine: Engine

    var body: some View {
        let p = engine.style.palette(engine.light)
        VStack(alignment: .leading, spacing: 14) {
            PaintedHeader(style: engine.style, title: title, palette: p)
            Text(text).foregroundStyle(p.muted).fixedSize(horizontal: false, vertical: true)
            if let e = gate.error { Text(e).foregroundStyle(p.ink).fontWeight(.medium).fixedSize(horizontal: false, vertical: true) }
            Button(action: action) {
                Text(label).fontWeight(.semibold).foregroundStyle(p.onInk)
                    .frame(maxWidth: .infinity).frame(height: 40)
                    .box(engine.style, p, fill: p.ink, pill: true, inner: false)
            }
            .buttonStyle(.plain).keyboardShortcut(.defaultAction)
        }
        .font(Fonts.body()).foregroundStyle(p.ink)
        .frame(width: 352)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(p.ground)
    }

    private var title: String { if case .offline = gate.state { return "Monet ist nicht erreichbar" } else { return "Mediathek öffnen" } }
    private var text: String {
        switch gate.state {
        case .ask: return "Bestätige einmal mit deinem Passkey. Dafür öffnet Monet eine Seite in deinem Browser, danach bleibt dieses Fenster angemeldet."
        case .waiting: return "Bestätige jetzt im Browser mit deinem Passkey. Danach erscheint deine Mediathek hier."
        case .offline(let why): return why
        }
    }
    private var label: String {
        switch gate.state {
        case .ask: return "Im Browser freigeben"
        case .waiting: return "Seite noch einmal öffnen"
        case .offline: return "Erneut versuchen"
        }
    }
    private func action() {
        switch gate.state {
        case .ask: gate.approve()
        case .waiting: gate.again()
        case .offline: gate.retry()
        }
    }
}

/// The library: the web app in a window of its own, so one Monet on the Mac does everything. Backup and local files
/// need no session; this window has its own (WindowSession.swift), apart from the hidden indexer's device session.
@MainActor
final class LibraryWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, WKUIDelegate, WKDownloadDelegate {
    private let engine: Engine
    private let store: WKWebsiteDataStore
    private(set) var window: NSWindow?
    private(set) var webView: WKWebView?
    private var watches: [NSKeyValueObservation] = []
    let gate = LibraryGate()
    private var request: WindowRequest?
    private var waiting: Task<Void, Never>?
    private var wanted: URL?
    private var downloads: [ObjectIdentifier: URL] = [:]
    private let menu = NSMenu()
    /// Where approval pages and outside links open; a test puts its own browser here.
    var openOutside: (URL) -> Void = { NSWorkspace.shared.open($0) }
    var onClosed: () -> Void = {}

    var isOpen: Bool { window != nil }

    init(engine: Engine) {
        self.engine = engine
        store = WKWebsiteDataStore(forIdentifier: LibraryLink.storeID(home: Paths.home))
        super.init()
        gate.approve = { [weak self] in self?.approve() }
        gate.again = { [weak self] in if let u = self?.request?.link { self?.openOutside(u) } }
        gate.retry = { [weak self] in self?.enter() }
        buildMenu()
    }

    /// Opens the window, or brings it to the front. `url`: a page of the library, else the one on show stays.
    func open(_ url: URL? = nil) {
        guard let base = engine.serverURL else { return }
        let fresh = window == nil
        if fresh { makeWindow() }
        NSApp.setActivationPolicy(.regular)
        NSApp.activate(ignoringOtherApps: true)
        window?.makeKeyAndOrderFront(nil)
        if let url, LibraryLink.sameOrigin(url, base) { wanted = url }
        if fresh || (wanted != nil && webView != nil) { enter() }
    }

    func close() { window?.close() }

    /// The Mac was disconnected or paired anew: the session ends on the server and here.
    func forget() {
        // The transfer session is already retired. Logout needs just the
        // previous origin and its own window cookie.
        let api = engine.libraryApi.map { Api(base:$0.base,token:nil) }, store = store
        close()
        Task {
            for c in await store.httpCookieStore.allCookies() where c.name.hasPrefix("__Host-") { await api?.endWindow(c) }
            await store.removeData(ofTypes: WKWebsiteDataStore.allWebsiteDataTypes(), modifiedSince: .distantPast)
        }
    }

    private func makeWindow() {
        let w = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1280, height: 860),
                         styleMask: [.titled, .closable, .resizable, .miniaturizable], backing: .buffered, defer: false)
        w.isReleasedWhenClosed = false
        w.title = "Monet"
        // the title bar takes the page's ground colour (its theme-color), so window and page are one surface
        w.titlebarAppearsTransparent = true
        w.titleVisibility = .hidden
        w.minSize = NSSize(width: 420, height: 480)
        w.collectionBehavior = [.fullScreenPrimary]
        w.tabbingMode = .disallowed
        w.delegate = self
        if !w.setFrameUsingName("MonetLibrary") { w.center() }
        w.setFrameAutosaveName("MonetLibrary")
        window = w
    }

    // MARK: Session

    /// The library when the window has a session, else the question for one.
    private func enter() {
        guard let base = engine.serverURL else { return }
        Task {
            let host = base.host ?? ""
            let known = await store.httpCookieStore.allCookies().contains { $0.name.hasPrefix("__Host-") && $0.domain == host }
            guard window != nil else { return }
            if known { load() } else { showGate(.ask) }
        }
    }

    private func load() {
        guard let base = engine.serverURL, let w = window else { return }
        let wv = webView ?? makeWebView()
        if w.contentView !== wv { w.contentView = wv }
        w.makeFirstResponder(wv)
        wv.load(URLRequest(url: wanted ?? wv.url.flatMap { LibraryLink.sameOrigin($0, base) && !LibraryLink.signedOut($0) ? $0 : nil } ?? base))
        wanted = nil
    }

    private func showGate(_ s: LibraryGate.State, error: String? = nil) {
        guard let w = window else { return }
        gate.state = s; gate.error = error
        dropWebView()
        let frame = w.frame
        w.contentViewController = nil
        let host = NSHostingView(rootView: LibraryGateView(gate: gate, engine: engine))
        host.sizingOptions = []
        w.contentView = host
        w.setFrame(frame, display: true)
        w.title = "Monet"
        w.backgroundColor = NSColor(engine.style.palette(engine.light).ground)
    }

    private func approve() {
        waiting?.cancel()
        gate.error = nil
        guard let api = engine.libraryApi else { return }
        waiting = Task { [weak self] in
            do {
                let r = try await api.askWindow()
                guard let self, !Task.isCancelled else { return }
                self.request = r
                self.gate.state = .waiting
                self.openOutside(r.link)
                while !Task.isCancelled {
                    try await Task.sleep(nanoseconds: 1_500_000_000)
                    let c: HTTPCookie?
                    // a dropped connection while waiting is no answer; the server's own refusal is
                    do { c = try await api.claimWindow(r) } catch let e as ApiError { throw e } catch {
                        if Date() > r.expiresAt { throw error }
                        continue
                    }
                    guard let c else { continue }
                    guard !Task.isCancelled else { return }
                    await self.store.httpCookieStore.setCookie(c)
                    self.request = nil
                    self.load()
                    NSApp.activate(ignoringOtherApps: true)
                    self.window?.makeKeyAndOrderFront(nil)
                    return
                }
            } catch is CancellationError {
            } catch let e as URLError where e.code == .cancelled {
            } catch let e as ApiError {
                self?.refused(Self.sentence(e))
            } catch { self?.refused("Der Server ist nicht erreichbar.") }
        }
    }

    private func refused(_ why: String) { request = nil; gate.state = .ask; gate.error = why }

    static func sentence(_ e: ApiError) -> String {
        switch e.status {
        case 401: return "Dieser Mac ist nicht mehr mit Monet verbunden. Verbinde ihn über das Symbol in der Menüleiste neu."
        case 404 where e.message.isEmpty || e.message.hasPrefix("no "), 405: return "Der Server ist noch zu alt für dieses Fenster."
        default: return e.message.isEmpty ? "Das hat nicht geklappt." : e.message
        }
    }

    // MARK: The page

    private func makeWebView() -> WKWebView {
        let cfg = WKWebViewConfiguration()
        cfg.websiteDataStore = store
        // the page knows by this that the app analyses photos itself (client/lib/state.svelte.ts, inMacApp)
        let version = Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "0"
        cfg.applicationNameForUserAgent = "Version/26.0 Safari/605.1.15 MonetMac/\(version)"
        cfg.preferences.isElementFullscreenEnabled = true
        let wv = WKWebView(frame: window?.contentLayoutRect ?? .zero, configuration: cfg)
        wv.navigationDelegate = self
        wv.uiDelegate = self
        wv.allowsBackForwardNavigationGestures = true
        wv.allowsMagnification = false
        let zoom = UserDefaults.standard.double(forKey: "libraryZoom")
        wv.pageZoom = zoom > 0 ? zoom : 1
        wv.underPageBackgroundColor = window?.backgroundColor
        watches = [
            wv.observe(\.title) { [weak self] v, _ in MainActor.assumeIsolated { if let t = v.title, !t.isEmpty { self?.window?.title = t } } },
            wv.observe(\.themeColor) { [weak self] v, _ in MainActor.assumeIsolated {
                if let c = v.themeColor { self?.window?.backgroundColor = c; v.underPageBackgroundColor = c }
            } },
            // the web app goes to /login by itself when the session is over; a web view cannot answer a passkey there
            wv.observe(\.url) { [weak self] v, _ in MainActor.assumeIsolated { if LibraryLink.signedOut(v.url) { self?.sessionOver() } } },
        ]
        webView = wv
        return wv
    }

    private func dropWebView() {
        watches = []
        webView?.stopLoading()
        webView?.navigationDelegate = nil; webView?.uiDelegate = nil
        webView = nil
    }

    private func sessionOver() {
        guard webView != nil else { return }
        Task {
            for c in await store.httpCookieStore.allCookies() where c.name.hasPrefix("__Host-") { await store.httpCookieStore.deleteCookie(c) }
            showGate(.ask)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        guard let u = action.request.url, let base = engine.serverURL else { decisionHandler(.cancel); return }
        // frames inside the page (a mail's body, a PDF) follow the page's own policy
        if let f = action.targetFrame, !f.isMainFrame { decisionHandler(.allow); return }
        switch LibraryLink.target(u, base: base) {
        case .here: decisionHandler(action.shouldPerformDownload ? .download : .allow)
        case .outside: decisionHandler(.cancel); openOutside(u)
        case .nowhere: decisionHandler(.cancel)
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor response: WKNavigationResponse, decisionHandler: @escaping (WKNavigationResponsePolicy) -> Void) {
        let attached = (response.response as? HTTPURLResponse)?.value(forHTTPHeaderField: "Content-Disposition")?.lowercased().hasPrefix("attachment") == true
        decisionHandler(attached || !response.canShowMIMEType ? .download : .allow)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        let e = error as NSError
        // -999: replaced by another navigation; 102: it became a download
        if e.code == NSURLErrorCancelled || (e.domain == "WebKitErrorDomain" && e.code == 102) { return }
        wanted = (e.userInfo[NSURLErrorFailingURLErrorKey] as? URL).flatMap { u in engine.serverURL.flatMap { LibraryLink.sameOrigin(u, $0) ? u : nil } }
        showGate(.offline("Der Server antwortet nicht. Dateien vom Mac öffnet Monet trotzdem."))
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    // MARK: What a browser does around a page

    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction, windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url, let base = engine.serverURL {
            switch LibraryLink.target(u, base: base) {
            case .here: webView.load(action.request)
            case .outside: openOutside(u)
            case .nowhere: break
            }
        }
        return nil
    }

    func webView(_ webView: WKWebView, runJavaScriptAlertPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping () -> Void) {
        ask(message, cancel: false) { _ in completionHandler() }
    }

    func webView(_ webView: WKWebView, runJavaScriptConfirmPanelWithMessage message: String, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping (Bool) -> Void) {
        ask(message, cancel: true, then: completionHandler)
    }

    /// The page may use the microphone for a recording (app/docs/recordings.md): only the library itself, nothing it shows
    /// inside, and never the camera. macOS asks the person once for the app; a second question here would add nothing.
    func webView(_ webView: WKWebView, requestMediaCapturePermissionFor origin: WKSecurityOrigin, initiatedByFrame frame: WKFrameInfo, type: WKMediaCaptureType, decisionHandler: @escaping (WKPermissionDecision) -> Void) {
        let library = engine.serverURL.map { LibraryLink.isServer(scheme: origin.protocol, host: origin.host, port: origin.port, $0) } ?? false
        decisionHandler(type == .microphone && frame.isMainFrame && library ? .grant : .deny)
    }

    /// A web view does not ask before it leaves a page that records, as a browser does. True: go on.
    private func leaveRecording(_ label: String, then: @escaping () -> Void) -> Bool {
        guard let wv = webView, wv.microphoneCaptureState != .none, let w = window else { return true }
        let a = NSAlert()
        a.messageText = "Es läuft noch eine Aufnahme"
        a.informativeText = "Sie endet dabei. Was du bis jetzt gesagt hast, ist gesichert und liegt bei den Aufnahmen, sobald deine Mediathek wieder offen ist."
        a.addButton(withTitle: "Weiter aufnehmen"); a.addButton(withTitle: label)
        a.beginSheetModal(for: w) { if $0 == .alertSecondButtonReturn { then() } }
        return false
    }

    private func ask(_ message: String, cancel: Bool, then: @escaping (Bool) -> Void) {
        let a = NSAlert(); a.messageText = message
        a.addButton(withTitle: "OK"); if cancel { a.addButton(withTitle: "Abbrechen") }
        guard let w = window else { then(false); return }
        a.beginSheetModal(for: w) { then($0 == .alertFirstButtonReturn) }
    }

    func webView(_ webView: WKWebView, runOpenPanelWith parameters: WKOpenPanelParameters, initiatedByFrame frame: WKFrameInfo, completionHandler: @escaping ([URL]?) -> Void) {
        let p = NSOpenPanel()
        p.allowsMultipleSelection = parameters.allowsMultipleSelection
        p.canChooseDirectories = parameters.allowsDirectories
        p.canChooseFiles = true
        guard let w = window else { completionHandler(nil); return }
        p.beginSheetModal(for: w) { completionHandler($0 == .OK ? p.urls : nil) }
    }

    func webView(_ webView: WKWebView, navigationAction: WKNavigationAction, didBecome download: WKDownload) { download.delegate = self }
    func webView(_ webView: WKWebView, navigationResponse: WKNavigationResponse, didBecome download: WKDownload) { download.delegate = self }

    func download(_ download: WKDownload, decideDestinationUsing response: URLResponse, suggestedFilename: String, completionHandler: @escaping (URL?) -> Void) {
        let dir = FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask)[0]
        let u = LibraryLink.freeName(suggestedFilename, in: dir)
        downloads[ObjectIdentifier(download)] = u
        completionHandler(u)
    }

    func downloadDidFinish(_ download: WKDownload) {
        guard let u = downloads.removeValue(forKey: ObjectIdentifier(download)) else { return }
        // the Downloads stack in the Dock hops, as it does for a browser
        DistributedNotificationCenter.default().post(name: Notification.Name("com.apple.DownloadFileFinished"), object: u.path)
    }

    func download(_ download: WKDownload, didFailWithError error: Error, resumeData: Data?) {
        downloads[ObjectIdentifier(download)] = nil
        guard let w = window else { return }
        let a = NSAlert(); a.messageText = "Der Download hat nicht geklappt."; a.informativeText = error.localizedDescription
        a.beginSheetModal(for: w)
    }

    // MARK: Window and menu

    func windowDidBecomeKey(_ notification: Notification) { NSApp.mainMenu = menu }

    func windowShouldClose(_ sender: NSWindow) -> Bool { leaveRecording("Schließen") { [weak self] in self?.close() } }

    func windowWillClose(_ notification: Notification) {
        waiting?.cancel(); waiting = nil; request = nil; wanted = nil
        dropWebView()
        window?.delegate = nil
        window = nil
        onClosed()
    }

    @objc private func reload() {
        guard let wv = webView else { enter(); return }
        if leaveRecording("Neu laden", then: { wv.reload() }) { wv.reload() }
    }
    @objc private func back() { webView?.goBack() }
    @objc private func forward() { webView?.goForward() }
    @objc private func zoomIn() { zoom(by: 1.1) }
    @objc private func zoomOut() { zoom(by: 1 / 1.1) }
    @objc private func zoomReset() { zoom(by: nil) }
    private func zoom(by f: Double?) {
        guard let wv = webView else { return }
        wv.pageZoom = f.map { min(3, max(0.5, wv.pageZoom * $0)) } ?? 1
        UserDefaults.standard.set(Double(wv.pageZoom), forKey: "libraryZoom")
    }

    private func buildMenu() {
        func item(_ t: String, _ a: Selector, _ k: String = "", own: Bool = false, mask: NSEvent.ModifierFlags = .command) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k)
            if own { i.target = self }
            i.keyEquivalentModifierMask = mask
            return i
        }
        func add(_ title: String, _ items: [NSMenuItem]) {
            let top = NSMenuItem(), m = NSMenu(title: title)
            items.forEach(m.addItem); top.submenu = m; menu.addItem(top)
        }
        // ⌘Q closes the window; the backup goes on in the menu bar, as it does after a viewer (ViewerHost.quit)
        add("Monet", [item("Monet ausblenden", #selector(NSApplication.hide(_:)), "h"), .separator(),
                      item("Monet beenden", #selector(NSWindow.performClose(_:)), "q")])
        add("Ablage", [item("Schließen", #selector(NSWindow.performClose(_:)), "w")])
        add("Bearbeiten", [item("Widerrufen", Selector(("undo:")), "z"), item("Wiederholen", Selector(("redo:")), "z", mask: [.command, .shift]), .separator(),
                           item("Ausschneiden", #selector(NSText.cut(_:)), "x"), item("Kopieren", #selector(NSText.copy(_:)), "c"),
                           item("Einsetzen", #selector(NSText.paste(_:)), "v"), item("Alles auswählen", #selector(NSText.selectAll(_:)), "a")])
        add("Darstellung", [item("Neu laden", #selector(reload), "r", own: true), .separator(),
                            item("Originalgröße", #selector(zoomReset), "0", own: true), item("Vergrößern", #selector(zoomIn), "+", own: true),
                            item("Verkleinern", #selector(zoomOut), "-", own: true), .separator(),
                            item("Vollbild", #selector(NSWindow.toggleFullScreen(_:)), "f", mask: [.command, .control])])
        add("Verlauf", [item("Zurück", #selector(back), "[", own: true), item("Vorwärts", #selector(forward), "]", own: true)])
        add("Fenster", [item("Minimieren", #selector(NSWindow.performMiniaturize(_:)), "m"), item("Zoomen", #selector(NSWindow.performZoom(_:)))])
    }
}
