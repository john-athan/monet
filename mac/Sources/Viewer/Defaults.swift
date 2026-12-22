import Foundation
import UniformTypeIdentifiers

/// `monet defaults`: which app opens each kind. Pure table and bookkeeping here; the system calls sit behind
/// DefaultAppsBackend so the tests run with a fake and never touch the real Launch Services settings.
enum DefaultsGroup: String, CaseIterable {
    case images, pdf, sheets, docs, mail, text

    /// The umbrella type first, then the concrete type of every extension the viewer draws (docs/viewer.md, "What
    /// is shown how"). The umbrella alone is not enough: a concrete type with its own default (public.jpeg in
    /// Preview) keeps it when only public.image changes. Left out: html (the browser's), and extensions without a
    /// declared type, since a dynamic type cannot be given a default.
    var utis: [String] {
        let umbrella: [String]
        let exts: String
        switch self {
        case .images: umbrella = ["public.image"]; exts = "jpg png gif webp avif heic heif tiff bmp dng cr2 cr3 nef arw raf orf rw2"
        case .pdf: umbrella = ["com.adobe.pdf"]; exts = ""
        case .sheets: umbrella = []; exts = "xlsx xlsm csv tsv"
        case .docs: umbrella = []; exts = "docx"
        case .mail: umbrella = []; exts = "eml emlx msg oft"
        case .text: umbrella = ["public.plain-text", "public.source-code"]
            exts = "txt md log json xml yaml toml ini sh py js swift c h css sql"
        }
        var out = umbrella
        for e in exts.split(separator: " ") {
            guard let t = UTType(filenameExtension: String(e)), !t.isDynamic, !out.contains(t.identifier) else { continue }
            out.append(t.identifier)
        }
        return out
    }

    /// "images", ..., "all".
    static func parse(_ word: String?) -> [DefaultsGroup]? {
        guard let w = word else { return DefaultsGroup.allCases }
        if w == "all" { return DefaultsGroup.allCases }
        return DefaultsGroup(rawValue: w).map { [$0] }
    }
}

protocol DefaultAppsBackend {
    /// Path of the app that opens the type now, nil for none or an unknown type.
    func current(_ uti: String) -> String?
    func set(_ uti: String, appPath: String) throws
}

/// What each type had before Monet took it, kept in a small JSON file so `reset` works in a later run.
final class DefaultsMemory {
    private let url: URL?
    private(set) var previous: [String: String]
    init(url: URL?) {
        self.url = url
        previous = url.flatMap { try? Data(contentsOf: $0) }.flatMap { try? JSONDecoder().decode([String: String].self, from: $0) } ?? [:]
    }
    func remember(_ uti: String, _ app: String) { previous[uti] = app; save() }
    func forget(_ uti: String) { previous[uti] = nil; save() }
    private func save() {
        guard let url, let d = try? JSONEncoder().encode(previous) else { return }
        try? FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
        try? d.write(to: url, options: .atomic)
    }
}

struct DefaultsManager {
    let backend: DefaultAppsBackend
    let memory: DefaultsMemory
    let ownPath: String

    /// One line per type: "<group>  <uti>  <app name or ->".
    func report(_ groups: [DefaultsGroup] = DefaultsGroup.allCases) -> [String] {
        groups.flatMap { g in g.utis.map { u in
            let app = backend.current(u).map { ($0 as NSString).lastPathComponent.replacingOccurrences(of: ".app", with: "") } ?? "-"
            return "\(g.rawValue)\t\(u)\t\(app)"
        } }
    }

    /// How many types `set` would change, which is how many times macOS asks: it confirms each change of a
    /// default app in a dialog of its own, so `all` once meant about 40 dialogs nobody was told about.
    func pendingSet(_ groups: [DefaultsGroup]) -> Int {
        groups.flatMap(\.utis).filter { !isOwn(backend.current($0)) }.count
    }

    /// Any copy of Monet counts: Launch Services keeps the default by bundle identifier, so a build copy setting
    /// what /Applications/Monet.app already has only asks again for nothing (it did, 41 times).
    func isOwn(_ path: String?) -> Bool {
        guard let path else { return false }
        if path == ownPath { return true }
        guard let mine = Bundle(path: ownPath)?.bundleIdentifier else { return false }
        return Bundle(path: path)?.bundleIdentifier == mine
    }

    /// The same for `reset`: only types with a remembered app that is not the current one.
    func pendingReset(_ groups: [DefaultsGroup]) -> Int {
        groups.flatMap(\.utis).filter { u in memory.previous[u].map { !$0.isEmpty && backend.current(u) != $0 } ?? false }.count
    }

    /// The line said before either runs, nil when macOS will not ask at all.
    static func warning(_ n: Int) -> String? {
        n == 0 ? nil : n == 1 ? "macOS fragt gleich einmal nach, bitte bestätigen."
            : "macOS fragt gleich \(n)-mal nach, einmal je Dateityp. Jede Frage bestätigen."
    }

    /// Makes Monet the default for the groups and remembers each type's previous app (once: a second `set` keeps the first).
    @discardableResult
    func set(_ groups: [DefaultsGroup]) -> [String] {
        var out: [String] = []
        for u in groups.flatMap(\.utis) {
            let cur = backend.current(u)
            if isOwn(cur) { out.append("\(u): schon Monet"); continue }
            if memory.previous[u] == nil { memory.remember(u, cur ?? "") }
            do { try backend.set(u, appPath: ownPath); out.append("\(u): Monet") }
            catch { out.append("\(u): nicht geändert (\(error.localizedDescription))") }
        }
        return out
    }

    /// Gives back what was remembered. A type that had no app before stays as it is.
    @discardableResult
    func reset(_ groups: [DefaultsGroup]) -> [String] {
        var out: [String] = []
        for u in groups.flatMap(\.utis) {
            guard let prev = memory.previous[u] else { out.append("\(u): nichts gemerkt"); continue }
            if prev.isEmpty { memory.forget(u); out.append("\(u): hatte keine App"); continue }
            do { try backend.set(u, appPath: prev); memory.forget(u); out.append("\(u): \((prev as NSString).lastPathComponent)") }
            catch { out.append("\(u): nicht geändert (\(error.localizedDescription))") }
        }
        return out
    }
}
