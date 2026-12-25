import AppKit
import SwiftUI

/// Status item, popover, pairing window, library window and the right-click menu. Left click opens the panel
/// (or the pairing window while the Mac is not paired), right click opens the settings menu. Started or clicked in the
/// Dock, in Spotlight or in the Finder, Monet shows the library.
@MainActor
final class MenuBarApp: NSObject, NSApplicationDelegate {
    private let engine = Engine()
    private let defaultChanges = DispatchQueue(label: "monet.default-apps", qos: .userInitiated)
    private var statusItem: NSStatusItem!
    private let popover = NSPopover()
    private var pairingWindow: NSWindow?
    // The upload is the only viewer action that needs the server, so it is the one that wakes the engine.
    private lazy var viewer = ViewerHost(env: .init(style: { [engine] in engine.style.key },
                                                    api: { [weak self] in self?.wake(); return self?.engine.viewerApi },
                                                    openLibrary: { [weak self] in self?.openLibrary($0) },
                                                    othersOpen: { [weak self] in self?.library.isOpen == true }))
    private lazy var library = LibraryWindow(engine: engine)
    /// Launched only to open files: the engine (and with it the Keychain, whose prompt comes once after every
    /// upgrade of a self-signed app) waits until the menu bar icon or an upload needs it.
    private var dormant = false
    private var launched = false
    private var waitingURLs: [[URL]] = []

    func applicationDidFinishLaunching(_ note: Notification) {
        // false when macOS started the app to open documents (double click, "Öffnen mit"), not by itself
        dormant = (note.userInfo?[NSApplication.launchIsDefaultUserInfoKey] as? Bool) == false
        // the login item starts the backup, nobody asked for a window
        let e = NSAppleEventManager.shared().currentAppleEvent
        let atLogin = e?.eventID == AEEventID(kAEOpenApplication) && e?.paramDescriptor(forKeyword: AEKeyword(keyAEPropData))?.enumCodeValue == OSType(keyAELaunchedAsLogInItem)
        if !dormant { engine.start() }
        statusItem = NSStatusBar.system.statusItem(withLength: NSStatusItem.squareLength)
        statusItem.button?.image = StatusIcon.image()
        statusItem.button?.toolTip = "Monet"
        statusItem.button?.target = self
        statusItem.button?.action = #selector(clicked)
        statusItem.button?.sendAction(on: [.leftMouseUp, .rightMouseUp])

        var a = PanelActions()
        a.toggleSource = { [engine] in engine.toggleSource($0) }
        a.removeSource = { [engine] in engine.removeFolder($0) }
        a.addFolder = { [weak self] in self?.pickFolder() }
        a.copyNow = { [engine] in engine.archiveNow() }
        a.chooseArchive = { [weak self] in self?.pickArchive() }
        a.openMonet = { [weak self] in self?.popover.performClose(nil); self?.openLibrary() }
        a.togglePause = { [engine] in engine.togglePause() }
        let host = NSHostingController(rootView: PanelHost(engine: engine, actions: a))
        host.sizingOptions = []
        popover.contentViewController = host
        popover.contentSize = NSSize(width: 360, height: 600)
        popover.behavior = .transient
        popover.animates = false

        NSApp.servicesProvider = self
        launched = true
        for urls in waitingURLs { viewer.open(urls: urls) }
        waitingURLs = []
        // Started only for files and never woken: the last window's close ends it, as if it had not run.
        viewer.onAllClosed = { [weak self] in if self?.dormant == true { NSApp.terminate(nil) } }
        library.onClosed = { [weak self] in if self?.viewer.windows.isEmpty == true { NSApp.setActivationPolicy(.accessory) } }
        engine.onUnpaired = { [weak self] in self?.library.forget() }
        if !dormant && viewer.windows.isEmpty && (!engine.isPaired || !atLogin) { openLibrary() }
    }

    /// The Dock icon, Spotlight or the Finder on a Monet that runs already.
    func applicationShouldHandleReopen(_ app: NSApplication, hasVisibleWindows: Bool) -> Bool {
        if !hasVisibleWindows { openLibrary() }
        return true
    }

    private func openLibrary(_ url: URL? = nil) {
        wake()
        if engine.isPaired { library.open(url) } else { showPairing() }
    }

    private func wake() {
        guard dormant else { return }
        dormant = false
        engine.start()
    }

    /// Double click or "Öffnen mit": one viewer window for the files of one event.
    func application(_ application: NSApplication, open urls: [URL]) {
        let files = urls.filter(\.isFileURL)
        guard !files.isEmpty else { return }
        if launched { viewer.open(urls: files) } else { waitingURLs.append(files) }
    }

    /// "In Monet anzeigen" in the Services menu of any program with text selected in it (Info.plist, NSServices).
    @objc func showSelection(_ pboard: NSPasteboard, userData: String, error: AutoreleasingUnsafeMutablePointer<NSString>) {
        guard let text = pboard.string(forType: .string), viewer.open(selection: text) != nil else {
            error.pointee = "Es ist kein Text ausgewählt."
            return
        }
    }

    @objc private func clicked() {
        wake()
        if NSApp.currentEvent?.type == .rightMouseUp { showMenu(); return }
        guard engine.isPaired else { showPairing(); return }
        if popover.isShown { popover.performClose(nil); return }
        engine.refreshLight()
        popover.appearance = NSAppearance(named: engine.light == .nacht ? .darkAqua : .aqua)
        if let b = statusItem.button {
            popover.show(relativeTo: b.bounds, of: b, preferredEdge: .minY)
            popover.contentViewController?.view.window?.makeKey()
        }
    }

    private func showMenu() {
        let m = NSMenu()
        let host = engine.serverURL?.host ?? "kein Server"
        let head = NSMenuItem(title: engine.isPaired ? "Verbunden mit \(host)" : "Nicht verbunden", action: nil, keyEquivalent: "")
        head.isEnabled = false
        m.addItem(head)
        m.addItem(.separator())
        let login = NSMenuItem(title: "Beim Anmelden starten", action: #selector(toggleLogin), keyEquivalent: "")
        login.target = self
        login.state = LoginItem.isEnabled ? .on : .off
        m.addItem(login)
        if engine.isPaired {
            let un = NSMenuItem(title: "Gerät trennen …", action: #selector(unpair), keyEquivalent: "")
            un.target = self; m.addItem(un)
        } else {
            let p = NSMenuItem(title: "Mit Monet verbinden …", action: #selector(pairMenu), keyEquivalent: "")
            p.target = self; m.addItem(p)
        }
        m.addItem(.separator())
        let std = NSMenuItem(title: "Als Standard verwenden", action: nil, keyEquivalent: "")
        let sub = NSMenu()
        for (title, g) in [("Bilder", "images"), ("PDF", "pdf"), ("Tabellen", "sheets"), ("Dokumente", "docs"), ("E-Mails", "mail"), ("Text", "text"), ("Alle", "all")] {
            let i = NSMenuItem(title: title, action: #selector(setDefault(_:)), keyEquivalent: "")
            i.target = self; i.representedObject = g; sub.addItem(i)
        }
        sub.addItem(.separator())
        let reset = NSMenuItem(title: "Zurücksetzen", action: #selector(setDefault(_:)), keyEquivalent: "")
        reset.target = self; reset.representedObject = "reset"; sub.addItem(reset)
        std.submenu = sub
        m.addItem(std)
        m.addItem(.separator())
        m.addItem(NSMenuItem(title: "Monet beenden", action: #selector(NSApplication.terminate(_:)), keyEquivalent: "q"))
        statusItem.menu = m
        statusItem.button?.performClick(nil)
        statusItem.menu = nil
    }

    @objc private func setDefault(_ sender: NSMenuItem) {
        guard let word = sender.representedObject as? String else { return }
        let m = LiveDefaultApps.manager()
        let groups = word == "reset" ? DefaultsGroup.allCases : (DefaultsGroup.parse(word) ?? [])
        let n = word == "reset" ? m.pendingReset(groups) : m.pendingSet(groups)
        guard n > 0 else { return }
        if n > 1, let w = DefaultsManager.warning(n) {
            let a = NSAlert()
            a.messageText = word == "reset" ? "Standard-Apps zurückgeben?" : "Monet als Standard verwenden?"
            a.informativeText = w
            a.addButton(withTitle: "Weiter"); a.addButton(withTitle: "Abbrechen")
            guard a.runModal() == .alertFirstButtonReturn else { return }
        }
        defaultChanges.async {
            // Each change reads the memory file after the preceding one has finished writing it.
            let manager = LiveDefaultApps.manager()
            if word == "reset" { manager.reset(groups) } else { manager.set(groups) }
        }
    }

    @objc private func toggleLogin() {
        if let msg = LoginItem.toggle() {
            let a = NSAlert(); a.messageText = "Anmeldeobjekt nicht geändert"; a.informativeText = msg; a.runModal()
        }
    }

    @objc private func pairMenu() { showPairing() }

    @objc private func unpair() {
        let a = NSAlert()
        a.messageText = "Gerät trennen?"
        a.informativeText = "Dieser Mac lädt dann nichts mehr hoch. Bereits gesicherte Fotos bleiben in Monet."
        a.addButton(withTitle: "Trennen"); a.addButton(withTitle: "Abbrechen")
        if a.runModal() == .alertFirstButtonReturn { popover.performClose(nil); engine.unpair() }
    }

    private func showPairing() {
        if pairingWindow == nil {
            let w = NSWindow(contentViewController: NSHostingController(rootView: PairingView(engine: engine) { [weak self] in
                self?.pairingWindow?.close()
            }))
            w.title = "Monet verbinden"
            w.styleMask = [.titled, .closable]
            w.isReleasedWhenClosed = false
            w.center()
            pairingWindow = w
        }
        NSApp.activate(ignoringOtherApps: true)
        pairingWindow?.makeKeyAndOrderFront(nil)
    }

    private func pickFolder() {
        popover.performClose(nil)
        let p = NSOpenPanel()
        p.canChooseDirectories = true; p.canChooseFiles = false; p.allowsMultipleSelection = false
        p.prompt = "Hinzufügen"; p.message = "Welcher Ordner soll in Monet gesichert werden?"
        NSApp.activate(ignoringOtherApps: true)
        if p.runModal() == .OK, let u = p.url { engine.addFolder(u.path) }
    }

    private func pickArchive() {
        popover.performClose(nil)
        let p = NSOpenPanel()
        p.canChooseDirectories = true; p.canChooseFiles = false; p.canCreateDirectories = true
        p.prompt = "Wählen"; p.message = "Auf welchen Datenträger soll die zweite Kopie?"
        p.directoryURL = URL(fileURLWithPath: "/Volumes")
        NSApp.activate(ignoringOtherApps: true)
        if p.runModal() == .OK, let u = p.url { engine.chooseArchive(u.path) }
    }
}
