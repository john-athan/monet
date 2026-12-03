import Foundation

struct ViewerItem: Equatable {
    let url: URL
    var name: String { url.lastPathComponent }
    let size: Int
    let mtimeMs: Int64
}

/// The files the viewer moves through (app/docs/viewer.md, "The Lichttisch").
struct ViewerRow: Equatable {
    var items: [ViewerItem]
    var start: Int
    var folder: String?

    /// One URL: the files of its folder in Finder's order, starting at it. Several: those, in the order given.
    static func make(urls: [URL]) -> ViewerRow? {
        let fm = FileManager.default
        let item = ViewerRow.item
        if urls.count == 1, let one = urls.first {
            guard let me = item(one) else { return nil }
            let dir = one.deletingLastPathComponent()
            let listed = (try? fm.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil, options: [])) ?? []
            var items = listed.filter { isVisible($0.lastPathComponent) }.compactMap(item)
            let mine = one.standardizedFileURL.path
            if !items.contains(where: { $0.url.standardizedFileURL.path == mine }) { items.append(me) }
            items = ordered(items)
            let start = items.firstIndex { $0.url.standardizedFileURL.path == mine } ?? 0
            return ViewerRow(items: items, start: start, folder: listed.isEmpty ? nil : dir.lastPathComponent)
        }
        let items = urls.compactMap(item)
        return items.isEmpty ? nil : ViewerRow(items: items, start: 0, folder: nil)
    }

    /// The file as the row reports it: size and mtime in ms (rounded), nil for a folder or a missing file.
    static func item(_ url: URL) -> ViewerItem? {
        var u = url
        u.removeAllCachedResourceValues()      // a URL remembers its size and mtime: an edited file must be read again
        guard let v = try? u.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]),
              v.isDirectory != true else { return nil }
        return ViewerItem(url: u, size: v.fileSize ?? 0, mtimeMs: Int64(((v.contentModificationDate ?? .distantPast).timeIntervalSince1970 * 1000).rounded()))
    }

    /// Hidden files and .DS_Store are not part of a folder's row.
    static func isVisible(_ name: String) -> Bool { !name.hasPrefix(".") }

    /// Finder's order: "Bild 2" before "Bild 10", umlauts with their letters.
    static func ordered(_ items: [ViewerItem]) -> [ViewerItem] {
        items.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}

/// What an edit did to the row (app/docs/viewer.md, "Editing"): the row is read again, with the same semantics.
/// A folder row stays the folder (listed anew), an opened set keeps its order and gains a copy after the original.
extension ViewerRow {
    enum Change {
        case refreshed(URL)
        case added(URL, after: URL)
        case renamed(from: URL, to: URL)
        case removed(URL)
    }

    static func path(_ u: URL) -> String { u.standardizedFileURL.path }

    func index(of u: URL) -> Int? { items.firstIndex { Self.path($0.url) == Self.path(u) } }

    /// The row after `c`; nil when nothing is left in it.
    func applying(_ c: Change) -> ViewerRow? {
        var focus: URL? = items.indices.contains(start) ? items[start].url : nil
        switch c {
        case .renamed(let a, let b):
            if let f = focus, Self.path(f) == Self.path(a) { focus = b }
        case .removed(let u):
            if let f = focus, Self.path(f) == Self.path(u), let at = index(of: u) {
                focus = items.indices.contains(at + 1) ? items[at + 1].url : (at > 0 ? items[at - 1].url : nil)
            }
        default: break
        }
        if folder != nil {
            guard let seed = focus, var r = ViewerRow.make(urls: [seed]) else { return nil }
            if r.folder == nil { r.folder = folder }
            return r
        }
        var its = items
        switch c {
        case .refreshed(let u):
            if let at = index(of: u), let it = ViewerRow.item(u) { its[at] = it }
        case .added(let u, let after):
            if index(of: u) == nil, let it = ViewerRow.item(u) { its.insert(it, at: (index(of: after) ?? its.count - 1) + 1) }
        case .renamed(let a, let b):
            if let at = index(of: a), let it = ViewerRow.item(b) { its[at] = it }
        case .removed(let u):
            if let at = index(of: u) { its.remove(at: at) }
        }
        guard !its.isEmpty else { return nil }
        let at = focus.flatMap { f in its.firstIndex { Self.path($0.url) == Self.path(f) } } ?? min(start, its.count - 1)
        return ViewerRow(items: its, start: at, folder: nil)
    }
}
