import AppKit
import LocalAuthentication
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
        if !Self.showsWindow(app.windows) { openLibrary() }
        return true
    }

    /// `hasVisibleWindows` counts the indexer's window, parked off the screen for as long as Monet runs. Only a
    /// window with a title bar is one the owner can see.
    static func showsWindow(_ windows: [NSWindow]) -> Bool {
        windows.contains { $0.isVisible && $0.styleMask.contains(.titled) }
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
        m.addItem(.separator())
        if engine.isPaired {
            let add = NSMenuItem(title: "Privat sichern …", action: #selector(pickPrivate), keyEquivalent: "")
            add.target = self; m.addItem(add)
            for source in engine.config.privateSources ?? [] {
                let name = (source.path as NSString).lastPathComponent
                let item = NSMenuItem(title:"Sicherung von „\(name)“ beenden …", action:#selector(stopPrivate(_:)), keyEquivalent:"")
                item.toolTip = source.path; item.target = self; item.representedObject = source.id; m.addItem(item)
            }
        }
        let restore = NSMenuItem(title:"Sicherung wiederherstellen …", action:#selector(restoreArchive), keyEquivalent:"")
        restore.target = self; m.addItem(restore)
        m.addItem(.separator())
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
        a.informativeText = "Die Übertragung endet. Fotos und Sicherungen bleiben erhalten. Wenn du dich erneut verbindest, wählst du die Fotoordner, privaten Quellen und das Ziel für Sicherungen neu. Entferne den Mac auch auf dem bisherigen Server unter Geräte."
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

    @objc private func pickPrivate() {
        NSApp.activate(ignoringOtherApps: true)
        let p = NSOpenPanel()
        p.canChooseDirectories = true; p.canChooseFiles = true
        p.prompt = "Auswahl prüfen"
        p.message = "Datei oder Ordner samt versteckten Dateien auf deinem Server sichern. Erlaube diesem Mac unter Geräte private Sicherungen. Der Haushalt sieht sie nicht."
        guard p.runModal() == .OK, let url = p.url else { return }
        let current = engine.config
        guard let connection = engine.viewerApi else { return }
        let archive = current.archivePath.map { URL(fileURLWithPath:$0) }
        let media = current.folders.filter(\.enabled).map(\.path)
        let source = PrivateSource(path:url.path)
        Task {
            guard let result = try? await Task.detached(operation:{
                try source.inspect(archive:archive,media:media)
            }).value else { return }
            guard engine.viewerApi === connection else { return }
            let a = NSAlert()
            let size = ByteCountFormatter.string(fromByteCount:result.bytes,countStyle:.file)
            let files = result.files == 1 ? "1 Datei" : "\(Phrase.count(result.files)) Dateien"
            let summary = "\(files), \(Phrase.count(result.folders)) Ordner · \(size)\nDavon versteckt · \(Phrase.count(result.hidden))"
            if result.issues > 0 {
                a.messageText = "Sicherung noch nicht möglich"
                a.informativeText = summary + "\n\nBitte prüfe die Auswahl. Es wurde nichts gesendet.\n" + result.examples.joined(separator:"\n")
                a.addButton(withTitle:"Schließen")
                a.runModal()
                return
            }
            a.messageText = "„\(url.lastPathComponent)“ privat sichern?"
            a.informativeText = summary + "\n\nZiel · \(current.serverURL)\nDein Server erhält auch versteckte Dateien."
            if result.mediaOverlap {
                a.alertStyle = .warning
                a.informativeText += "\n\nDiese Auswahl überschneidet sich mit einem Fotoordner. Bilder und Videos daraus können über die Mediathek für deinen Haushalt sichtbar sein."
            }
            a.addButton(withTitle:"Privat sichern"); a.addButton(withTitle:"Abbrechen")
            guard a.runModal() == .alertFirstButtonReturn, engine.viewerApi === connection else { return }
            engine.addPrivate(url.path)
        }
    }

    @objc private func stopPrivate(_ sender: NSMenuItem) {
        guard let id = sender.representedObject as? String else { return }
        let a = NSAlert()
        a.messageText = "Sicherung beenden?"
        a.informativeText = "Die bisherigen Kopien bleiben erhalten."
        a.addButton(withTitle:"Beenden"); a.addButton(withTitle:"Abbrechen")
        if a.runModal() == .alertFirstButtonReturn { engine.removePrivate(id) }
    }

    @objc private func restoreArchive() {
        NSApp.activate(ignoringOtherApps:true)
        let pick = NSOpenPanel()
        pick.canChooseDirectories = true; pick.canChooseFiles = false
        pick.message = "Wo liegt deine Sicherung?"
        if let root = engine.config.archivePath { pick.directoryURL = URL(fileURLWithPath:root) }
        guard pick.runModal() == .OK, let root = pick.url else { return }
        Task {
            let context = LAContext()
            guard (try? await context.evaluatePolicy(.deviceOwnerAuthentication, localizedReason:"Deine Monet-Sicherung öffnen")) == true else { return }
            do {
                let (points,unreadable) = try await Task.detached { try ReplicaVault.inventory(root) }.value
                if unreadable > 0 {
                    let warning = NSAlert()
                    warning.messageText = "Nicht lesbare Verzeichnisse: \(unreadable)"
                    warning.informativeText = "Prüfe die Sicherungen erneut. Behalte deine anderen Kopien."
                    warning.runModal()
                    if points.isEmpty { return }
                }
                guard !points.isEmpty else { throw CocoaError(.fileNoSuchFile) }
                let chooser = NSAlert()
                chooser.messageText = "Welchen Stand möchtest du öffnen?"
                chooser.informativeText = "Du kannst die Sicherung offline prüfen oder Dateien in einen neuen Ordner kopieren."
                let menu = NSPopUpButton(frame:NSRect(x:0,y:0,width:400,height:28))
                for (i,p) in points.enumerated() {
                    let date = Date(timeIntervalSince1970:Double(p.created)/1000).formatted(date:.numeric,time:.shortened)
                    let amount = p.files == 1 ? "1 Datei" : "\(p.files) Dateien"
                    menu.addItem(withTitle:"\(i+1). \(p.label) · \(date) · \(amount) · \(p.digest.prefix(8))")
                }
                chooser.accessoryView = menu
                chooser.addButton(withTitle:"Weiter"); chooser.addButton(withTitle:"Abbrechen")
                guard chooser.runModal() == .alertFirstButtonReturn, menu.indexOfSelectedItem >= 0 else { return }
                let point = points[menu.indexOfSelectedItem]
                let entries = try await Task.detached { try ReplicaVault.contents(root:root,point:point) }.value
                let amount = ByteCountFormatter.string(fromByteCount:point.bytes,countStyle:.file)
                let picker = RecoveryPicker(label:point.label + " · " + amount,entries:entries)
                let next = picker.alert.runModal()
                let only: String?
                switch picker.choice {
                case .none: return
                case .all: only = nil
                case .only(let name): only = name
                }
                if next == .alertSecondButtonReturn {
                    let result = try await Task.detached { try ReplicaVault.verify(root:root,point:point,only:only) }.value
                    let report = NSAlert()
                    report.messageText = result.failed == 0 ? "Alle Dateien geprüft" : "Sicherung unvollständig"
                    report.informativeText = (["In Ordnung: \(result.verified). Fehler: \(result.failed)."] + result.examples).joined(separator:"\n")
                    report.runModal()
                    return
                }
                guard next == .alertFirstButtonReturn else { return }
                let parent = NSOpenPanel()
                parent.message = "Wo soll der neue Ordner liegen?"
                parent.canChooseDirectories = true; parent.canChooseFiles = false
                parent.prompt = "Wiederherstellen"
                guard parent.runModal() == .OK, let base = parent.url else { return }
                let dest = base.appendingPathComponent("Monet \(String(point.digest.prefix(10))) \(String(UUID().uuidString.prefix(6)))")
                _ = try await Task.detached { try ReplicaVault.restore(root:root,point:point,destination:dest,only:only) }.value
                NSWorkspace.shared.open(dest)
            } catch {
                let a = NSAlert()
                a.messageText = "Wiederherstellung nicht möglich"
                a.informativeText = "Prüfe, ob die Sicherung vollständig und der Datenträger angeschlossen ist. \(error.localizedDescription)"
                a.runModal()
            }
        }
    }

    private func pickArchive() {
        popover.performClose(nil)
        let p = NSOpenPanel()
        p.canChooseDirectories = true; p.canChooseFiles = false; p.canCreateDirectories = true
        p.prompt = "Wählen"; p.message = "Hier landen die unter Geräte ausgewählten Sicherungen. Du kannst zusätzlich alle Fotos und Videos als einzelne Dateien ablegen."
        let photos = NSButton(checkboxWithTitle:"Alle Fotos und Videos zusätzlich ablegen",target:nil,action:nil)
        photos.state = (engine.config.mediaArchive ?? (engine.config.archivePath != nil)) ? .on : .off
        p.accessoryView = photos
        p.isAccessoryViewDisclosed = true
        p.directoryURL = URL(fileURLWithPath: "/Volumes")
        NSApp.activate(ignoringOtherApps: true)
        if p.runModal() == .OK, let u = p.url { engine.chooseArchive(u.path,mediaArchive:photos.state == .on) }
    }
}
