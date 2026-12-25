import AppKit
import WebKit
import Quartz

/// The window's content: the web view fills it, the Quick Look view lies over it between two insets.
final class ViewerContainer: NSView {
    var web: NSView?
    var ql: NSView?
    var top: CGFloat = 0 { didSet { needsLayout = true } }
    var bottom: CGFloat = 0 { didSet { needsLayout = true } }
    override var isFlipped: Bool { true }
    override func layout() {
        web?.frame = bounds
        ql?.frame = NSRect(x: 0, y: top, width: bounds.width, height: max(0, bounds.height - top - bottom))
    }
}

/// The page's top bar is 44 px (78 px free on the left for the window buttons) and WKWebView ignores
/// `-webkit-app-region`, so the native side makes it a title bar: a drag that starts in the strip moves the window,
/// a double click on it that is not on a control zooms the window. A plain click still reaches the page, so its
/// buttons work; the page is asked (not guessed) whether a double click hit a control.
final class ViewerWebView: WKWebView {
    static let strip: CGFloat = 44
    private var dragStart: NSPoint?
    private var downEvent: NSEvent?

    static func inStrip(y: CGFloat, height: CGFloat, flipped: Bool) -> Bool {
        flipped ? y <= strip : height - y <= strip
    }

    override func mouseDown(with event: NSEvent) {
        let p = convert(event.locationInWindow, from: nil)
        if Self.inStrip(y: p.y, height: bounds.height, flipped: isFlipped) {
            dragStart = event.locationInWindow; downEvent = event
            if event.clickCount == 2 { zoomUnlessControl(at: p) }
        } else { dragStart = nil }
        super.mouseDown(with: event)
    }

    override func mouseDragged(with event: NSEvent) {
        if let s = dragStart, let down = downEvent, hypot(event.locationInWindow.x - s.x, event.locationInWindow.y - s.y) > 4 {
            dragStart = nil
            window?.performDrag(with: down)
            return
        }
        super.mouseDragged(with: event)
    }

    override func mouseUp(with event: NSEvent) { dragStart = nil; super.mouseUp(with: event) }

    private func zoomUnlessControl(at p: NSPoint) {
        let y = isFlipped ? p.y : bounds.height - p.y
        let js = "(function(){var e=document.elementFromPoint(\(Int(p.x)),\(Int(y)));return !!(e&&e.closest('button,a,input,select,textarea,[role=button],[tabindex]'))})()"
        evaluateJavaScript(js) { [weak self] r, _ in
            if (r as? Bool) != true { self?.window?.performZoom(nil) }
        }
    }
}

/// One viewer window: the page in a WKWebView, the files through the scheme handler, the actions of the bridge.
@MainActor
final class ViewerWindow: NSObject, NSWindowDelegate, WKNavigationDelegate, ViewerActionHandler, QLPreviewPanelDataSource, QLPreviewPanelDelegate {
    struct Options {
        var offscreen = false
        var size = CGSize(width: 1100, height: 760)
        var style = "monet"
        var logActions = false
        /// The row is a temporary file: a text selected elsewhere (the page works out what it is) or an attachment.
        var selection = false
    }

    var row: ViewerRow { router.row }
    private let router: ViewerRouter
    private var closeConfirmed = false
    let window: NSWindow
    let webView: ViewerWebView
    private let container = ViewerContainer()
    private let ql: QLPreviewView
    private let handler: ViewerSchemeHandler
    let options: Options
    private let api: () -> Api?
    private var keyMonitor: Any?
    private var current: Int
    private var panelIndex: Int
    var onReady: (() -> Void)?
    var onClose: ((ViewerWindow) -> Void)?
    var onOpen: ((ViewerWindow, URL) -> Void)?
    var onKey: (() -> Void)?
    var openLibrary: (URL) -> Void = { NSWorkspace.shared.open($0) }
    private(set) var isReady = false

    init(row: ViewerRow, options: Options, api: @escaping () -> Api?) {
        self.options = options; self.api = api
        current = row.start; panelIndex = row.start
        let services = SystemViewerServices()
        let router = ViewerRouter(row: row, services: services) {
            Bundle.main.url(forResource: "viewer", withExtension: "html").flatMap { try? Data(contentsOf: $0) }
        }
        self.router = router
        handler = ViewerSchemeHandler(router: router)
        let cfg = WKWebViewConfiguration()
        cfg.setURLSchemeHandler(handler, forURLScheme: ViewerSchemeHandler.scheme)
        webView = ViewerWebView(frame: NSRect(origin: .zero, size: options.size), configuration: cfg)
        ql = QLPreviewView(frame: .zero, style: .normal)!
        let rect = NSRect(origin: options.offscreen ? NSPoint(x: -20000, y: -20000) : .zero, size: options.size)
        if options.offscreen {
            window = NSWindow(contentRect: rect, styleMask: [.borderless], backing: .buffered, defer: false)
            window.collectionBehavior = [.transient, .ignoresCycle, .stationary, .canJoinAllSpaces]
            window.ignoresMouseEvents = true
        } else {
            window = NSWindow(contentRect: rect, styleMask: [.titled, .closable, .resizable, .miniaturizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
            window.titlebarAppearsTransparent = true
            window.titleVisibility = .hidden
            window.minSize = NSSize(width: 480, height: 360)
        }
        super.init()
        services.handler = self
        router.onChange = { [weak self] in DispatchQueue.main.async { self?.rowChanged() } }
        router.onOpen = { [weak self] u in DispatchQueue.main.async { if let self { self.onOpen?(self, u) } } }
        window.isReleasedWhenClosed = false
        window.delegate = self
        window.title = row.items[row.start].name
        if !options.offscreen { window.representedURL = row.items[row.start].url }
        ql.isHidden = true
        container.web = webView; container.ql = ql
        container.addSubview(webView); container.addSubview(ql)
        window.contentView = container
        webView.navigationDelegate = self
        webView.allowsBackForwardNavigationGestures = false
        container.frame = NSRect(origin: .zero, size: options.size)
        if !options.offscreen {
            if !window.setFrameUsingName("MonetViewer") { window.center() }
            window.setFrameAutosaveName("MonetViewer")
        }
        var c = URLComponents(); c.scheme = ViewerSchemeHandler.scheme; c.host = "viewer"; c.path = "/viewer.html"
        c.queryItems = [URLQueryItem(name: "style", value: options.style), URLQueryItem(name: "platform", value: "mac")]
        if options.selection { c.queryItems?.append(URLQueryItem(name: "auswahl", value: "1")) }
        webView.load(URLRequest(url: c.url!))
    }

    func show() {
        if options.offscreen { window.orderBack(nil) } else {
            window.makeKeyAndOrderFront(nil)
            window.makeFirstResponder(webView)
        }
    }

    // MARK: Bridge

    func handleAction(name: String, i: Int?, params: [String: String]) async -> [String: Any] {
        if options.logActions { FileHandle.standardError.write(Data("act \(name) \(params.sorted { $0.key < $1.key }.map { "\($0.key)=\($0.value)" }.joined(separator: " "))\n".utf8)) }
        switch name {
        case "shown":
            if let i, row.items.indices.contains(i) { setCurrent(i) }
            return ["ok": true]
        case "ready":
            isReady = true; onReady?()
            return ["ok": true]
        case "close":
            let force = params["force"] == "1"
            DispatchQueue.main.async { [weak self] in
                guard let self else { return }
                if force { self.closeConfirmed = true; self.window.close() } else { self.requestClose() }
            }
            return ["ok": true]
        case "upload":
            guard let i, row.items.indices.contains(i) else { return ["ok": false] }
            guard let a = api() else { return ["ok": false, "message": "Dieser Mac ist nicht mit Monet verbunden."] }
            do {
                let url = try await ViewerUpload.run(file: row.items[i], api: a)
                openLibrary(url)
                return ["ok": true, "url": url.absoluteString]
            } catch let f as ViewerUpload.Failure {
                return ["ok": false, "message": f.message]
            } catch { return ["ok": false, "message": "Das Hochladen hat nicht geklappt."] }
        case "preview":
            guard let i else { return ["ok": false] }
            preview(i: i, top: params["top"].flatMap(Double.init) ?? 0, bottom: params["bottom"].flatMap(Double.init) ?? 0)
            return ["ok": true]
        case "edit":
            guard let i, row.items.indices.contains(i) else { return ["ok": false] }
            let url = row.items[i].url
            let me = Bundle.main.bundleURL.standardizedFileURL.path
            guard let app = NSWorkspace.shared.urlsForApplications(toOpen: url).first(where: { $0.standardizedFileURL.path != me }) else {
                return ["ok": false, "message": "Keine andere App kann diese Datei öffnen."]
            }
            NSWorkspace.shared.open([url], withApplicationAt: app, configuration: NSWorkspace.OpenConfiguration(), completionHandler: nil)
            return ["ok": true]
        case "reveal":
            guard let i, row.items.indices.contains(i) else { return ["ok": false] }
            NSWorkspace.shared.activateFileViewerSelecting([row.items[i].url])
            return ["ok": true]
        case "original":
            guard let i, row.items.indices.contains(i) else { return ["ok": false] }
            showOriginal(i)
            return ["ok": true]
        default:
            return ["ok": false]
        }
    }

    /// An edit changed the row: the title follows the file on show, and an empty row has nothing left to show.
    private func rowChanged() {
        let r = row
        guard !r.items.isEmpty else { closeConfirmed = true; window.close(); return }
        current = min(current, r.items.count - 1)
        window.title = r.items[current].name
        if !options.offscreen { window.representedURL = r.items[current].url }
    }

    /// Closing asks the page first (`monetViewer.closing()`): true or no answer closes, false means the page asks the
    /// person and calls `/act/close?force=1` itself.
    private func requestClose() {
        webView.evaluateJavaScript("window.monetViewer && monetViewer.closing ? monetViewer.closing() : true") { [weak self] r, _ in
            guard let self else { return }
            if let n = r as? NSNumber, CFGetTypeID(n) == CFBooleanGetTypeID(), !n.boolValue { return }
            self.closeConfirmed = true
            self.window.close()
        }
    }

    func windowShouldClose(_ sender: NSWindow) -> Bool {
        if closeConfirmed { return true }
        requestClose()
        return false
    }

    private func setCurrent(_ i: Int) {
        guard i != current else { return }
        current = i
        window.title = row.items[i].name
        if !options.offscreen { window.representedURL = row.items[i].url }
    }

    // MARK: Quick Look overlay

    private func preview(i: Int, top: Double, bottom: Double) {
        guard i >= 0, row.items.indices.contains(i) else { hidePreview(); return }
        container.top = CGFloat(max(0, top)); container.bottom = CGFloat(max(0, bottom))
        ql.previewItem = row.items[i].url as NSURL
        ql.isHidden = false
        container.needsLayout = true
        installKeyMonitor()
    }

    private func hidePreview() {
        ql.isHidden = true
        ql.previewItem = nil
        if let m = keyMonitor { NSEvent.removeMonitor(m); keyMonitor = nil }
    }

    /// While the Quick Look view has focus the page gets no key events, so the keys it uses are passed on.
    private func installKeyMonitor() {
        guard keyMonitor == nil else { return }
        keyMonitor = NSEvent.addLocalMonitorForEvents(matching: .keyDown) { [weak self] e in
            guard let self, e.window === self.window, !self.ql.isHidden else { return e }
            if let r = self.window.firstResponder as? NSView, r.isDescendant(of: self.webView) { return e }
            guard e.modifierFlags.intersection([.command, .control, .option]).isEmpty else { return e }
            let names: [UInt16: String] = [123: "ArrowLeft", 124: "ArrowRight", 5: "g", 32: "u", 14: "e", 49: " ", 53: "Escape"]
            guard let k = names[e.keyCode] else { return e }
            self.sendKey(k)
            return nil
        }
    }

    func sendKey(_ name: String) {
        let esc = name.replacingOccurrences(of: "\\", with: "\\\\").replacingOccurrences(of: "'", with: "\\'")
        webView.evaluateJavaScript("window.monetViewer && monetViewer.key('\(esc)')", completionHandler: nil)
    }

    /// ⌘F: the page owns its find bar, so the shortcut is handed to it as the key event it listens for.
    func sendFind() {
        webView.evaluateJavaScript("document.dispatchEvent(new KeyboardEvent('keydown',{key:'f',code:'KeyF',metaKey:true,bubbles:true,cancelable:true}))", completionHandler: nil)
    }

    // MARK: Original (system Quick Look panel)

    private func showOriginal(_ i: Int) {
        panelIndex = i
        guard let p = QLPreviewPanel.shared() else { return }
        p.dataSource = self; p.delegate = self
        p.reloadData()
        p.makeKeyAndOrderFront(nil)
    }

    nonisolated func numberOfPreviewItems(in panel: QLPreviewPanel!) -> Int { 1 }
    nonisolated func previewPanel(_ panel: QLPreviewPanel!, previewItemAt index: Int) -> (any QLPreviewItem)! {
        MainActor.assumeIsolated { row.items[panelIndex].url as NSURL }
    }

    // MARK: Window and navigation

    func windowDidBecomeKey(_ notification: Notification) { onKey?() }

    func windowWillClose(_ notification: Notification) {
        hidePreview()
        handler.cancelAll()
        webView.stopLoading()
        if QLPreviewPanel.sharedPreviewPanelExists(), let p = QLPreviewPanel.shared(), p.dataSource === self { p.orderOut(nil); p.dataSource = nil }
        onClose?(self)
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let s = action.request.url?.scheme
        decisionHandler(s == ViewerSchemeHandler.scheme || s == "about" || s == "blob" ? .allow : .cancel)
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }

    func close() { window.close() }
}

/// Keeps the open viewer windows. The first one makes the agent a regular app (so the window can be key and has
/// a menu), the last one's closing makes it an accessory again.
@MainActor
final class ViewerHost: NSObject {
    struct Environment {
        var style: () -> String
        var api: () -> Api?
        /// Shows a page of the library (nil: the library as it is); the CLI has no library window and uses the browser.
        var openLibrary: ((URL?) -> Void)?
        /// Whether another window of the app is open, which keeps it a regular app.
        var othersOpen: () -> Bool = { false }
    }

    var env: Environment
    private(set) var windows: [ViewerWindow] = []
    var onAllClosed: (() -> Void)?
    var managesApp = true

    init(env: Environment) { self.env = env }

    @discardableResult
    func open(urls: [URL], options: ViewerWindow.Options? = nil) -> ViewerWindow? {
        guard let row = ViewerRow.make(urls: urls) else { return nil }
        return open(row: row, options: options)
    }

    /// Text from another program's selection, shown as what it is.
    @discardableResult
    func open(selection text: String, options: ViewerWindow.Options? = nil) -> ViewerWindow? {
        guard let row = try? ViewerSelection.row(for: text) else { return nil }
        var o = options ?? ViewerWindow.Options(); o.selection = true
        if options == nil { o.style = env.style() }
        return open(row: row, options: o)
    }

    /// An attachment of the mail in `parent`, in a window of its own a little below it: closing it leads back to the mail.
    private func open(attachment file: URL, from parent: ViewerWindow) {
        guard let item = ViewerRow.item(file) else { return }
        var o = parent.options; o.selection = true
        guard let w = open(row: ViewerRow(items: [item], start: 0, folder: nil), options: o), !o.offscreen else { return }
        let f = parent.window.frame
        if !parent.window.styleMask.contains(.fullScreen) { w.window.setFrame(f.offsetBy(dx: 28, dy: -28), display: true) }
    }

    private func open(row: ViewerRow, options: ViewerWindow.Options?) -> ViewerWindow? {
        var o = options ?? ViewerWindow.Options()
        if options == nil { o.style = env.style() }
        let w = ViewerWindow(row: row, options: o, api: env.api)
        w.onClose = { [weak self] w in self?.closed(w) }
        w.onOpen = { [weak self] w, file in self?.open(attachment: file, from: w) }
        // each kind of window has its own menu bar, and the key window's is the one shown
        w.onKey = { [weak self] in if self?.managesApp == true && !o.offscreen { self?.installMenu() } }
        if let show = env.openLibrary { w.openLibrary = { show($0) } }
        windows.append(w)
        if managesApp && !o.offscreen {
            NSApp.setActivationPolicy(.regular)
            installMenu()
            NSApp.activate(ignoringOtherApps: true)
        }
        w.show()
        return w
    }

    private func closed(_ w: ViewerWindow) {
        windows.removeAll { $0 === w }
        guard windows.isEmpty, !env.othersOpen() else { return }
        if managesApp { NSApp.setActivationPolicy(.accessory) }
        onAllClosed?()
    }

    private var front: ViewerWindow? { windows.first { $0.window.isKeyWindow } ?? windows.last }

    @objc private func find() { front?.sendFind() }
    @objc private func save() { front?.sendKey("save") }
    @objc private func saveCopy() { front?.sendKey("savecopy") }
    @objc private func showLibrary() { env.openLibrary?(nil) }
    @objc private func undo() { front?.sendKey("undo") }
    @objc private func redo() { front?.sendKey("redo") }

    /// ⌘Q closes every viewer window, each asking about unsaved changes like the red button does. A Monet that was
    /// started only to show files quits with its last window (MenuBarApp); one whose backup engine runs stays in the
    /// menu bar, so a ⌘Q in a viewer never stops the backup. The menu bar icon's "Monet beenden" quits all of it.
    @objc private func quit() {
        for w in windows { w.window.performClose(nil) }
    }

    private func installMenu() {
        let main = NSMenu()
        func add(_ title: String, _ items: [NSMenuItem]) {
            let top = NSMenuItem(); let m = NSMenu(title: title)
            items.forEach(m.addItem); top.submenu = m; main.addItem(top)
        }
        func item(_ t: String, _ a: Selector?, _ k: String, target: AnyObject? = nil, shift: Bool = false) -> NSMenuItem {
            let i = NSMenuItem(title: t, action: a, keyEquivalent: k); i.target = target
            if shift { i.keyEquivalentModifierMask = [.command, .shift] }
            return i
        }
        add("Monet", [item("Monet ausblenden", #selector(NSApplication.hide(_:)), "h"),
                      .separator(),
                      item("Monet beenden", #selector(quit), "q", target: self)])
        add("Datei", [item("Sichern", #selector(save), "s", target: self),
                      item("Kopie sichern", #selector(saveCopy), "s", target: self, shift: true),
                      .separator(),
                      item("Schließen", #selector(NSWindow.performClose(_:)), "w")])
        add("Bearbeiten", [item("Widerrufen", #selector(undo), "z", target: self),
                           item("Wiederholen", #selector(redo), "z", target: self, shift: true),
                           .separator(),
                           item("Ausschneiden", #selector(NSText.cut(_:)), "x"),
                           item("Kopieren", #selector(NSText.copy(_:)), "c"),
                           item("Einsetzen", #selector(NSText.paste(_:)), "v"),
                           item("Alles auswählen", #selector(NSText.selectAll(_:)), "a"),
                           item("Suchen", #selector(find), "f", target: self)])
        add("Fenster", [item("Minimieren", #selector(NSWindow.performMiniaturize(_:)), "m")]
            + (env.openLibrary == nil ? [] : [.separator(), item("Mediathek", #selector(showLibrary), "1", target: self)]))
        NSApp.mainMenu = main
    }
}
