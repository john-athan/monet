import AppKit
import UniformTypeIdentifiers

/// The real Launch Services calls. Only `monet defaults set|reset` and the right-click menu reach this.
struct LiveDefaultApps: DefaultAppsBackend {
    func current(_ uti: String) -> String? {
        guard let t = UTType(uti) else { return nil }
        return NSWorkspace.shared.urlForApplication(toOpen: t)?.path
    }

    func set(_ uti: String, appPath: String) throws {
        guard let t = UTType(uti) else { throw CocoaError(.fileNoSuchFile) }
        let sem = DispatchSemaphore(value: 0)
        nonisolated(unsafe) var failure: Error?
        NSWorkspace.shared.setDefaultApplication(at: URL(fileURLWithPath: appPath), toOpen: t) { e in failure = e; sem.signal() }
        sem.wait()
        if let failure { throw failure }
    }

    static func manager() -> DefaultsManager {
        DefaultsManager(backend: LiveDefaultApps(), memory: DefaultsMemory(url: Paths.home.appendingPathComponent("defaults-previous.json")),
                        ownPath: Bundle.main.bundleURL.path)
    }
}

/// `monet defaults [set <group>|reset [group]]`. Returns the exit code.
func runDefaultsCLI(_ args: [String]) -> Int32 {
    func say(_ lines: [String]) { for l in lines { print(l) } }
    let m = LiveDefaultApps.manager()
    guard let sub = args.first else { say(m.report()); return 0 }
    switch sub {
    case "set":
        guard let g = DefaultsGroup.parse(args.dropFirst().first), args.count > 1 else {
            FileHandle.standardError.write(Data("usage: monet defaults set <images|pdf|sheets|docs|mail|text|all>\n".utf8)); return 2
        }
        if m.pendingSet(g) == 0 { print("Monet öffnet diese Typen schon."); return 0 }
        if let w = DefaultsManager.warning(m.pendingSet(g)) { print(w) }
        say(m.set(g)); return 0
    case "reset":
        guard let g = DefaultsGroup.parse(args.dropFirst().first) else {
            FileHandle.standardError.write(Data("usage: monet defaults reset [images|pdf|sheets|docs|mail|text|all]\n".utf8)); return 2
        }
        if let w = DefaultsManager.warning(m.pendingReset(g)) { print(w) }
        say(m.reset(g)); return 0
    default:
        FileHandle.standardError.write(Data("usage: monet defaults [set <group>|reset [group]]\n".utf8)); return 2
    }
}
