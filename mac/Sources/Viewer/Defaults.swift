import Foundation

/// `monet defaults`: which app opens each kind. Pure table and bookkeeping here; the system calls sit behind
/// DefaultAppsBackend so the tests run with a fake and never touch the real Launch Services settings.
enum DefaultsGroup: String, CaseIterable {
    case images, pdf, sheets, docs, text

    var utis: [String] {
        switch self {
        case .images: return ["public.image"]
        case .pdf: return ["com.adobe.pdf"]
        case .sheets: return ["org.openxmlformats.spreadsheetml.sheet", "public.comma-separated-values-text", "public.tab-separated-values-text"]
        case .docs: return ["org.openxmlformats.wordprocessingml.document"]
        case .text: return ["public.plain-text", "net.daringfireball.markdown", "public.json", "public.xml", "public.source-code"]
        }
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

    /// Makes Monet the default for the groups and remembers each type's previous app (once: a second `set` keeps the first).
    @discardableResult
    func set(_ groups: [DefaultsGroup]) -> [String] {
        var out: [String] = []
        for u in groups.flatMap(\.utis) {
            let cur = backend.current(u)
            if cur == ownPath { out.append("\(u): schon Monet"); continue }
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
