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
        func item(_ u: URL) -> ViewerItem? {
            guard let v = try? u.resourceValues(forKeys: [.isDirectoryKey, .fileSizeKey, .contentModificationDateKey]),
                  v.isDirectory != true else { return nil }
            return ViewerItem(url: u, size: v.fileSize ?? 0, mtimeMs: Int64(((v.contentModificationDate ?? .distantPast).timeIntervalSince1970 * 1000).rounded()))
        }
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

    /// Hidden files and .DS_Store are not part of a folder's row.
    static func isVisible(_ name: String) -> Bool { !name.hasPrefix(".") }

    /// Finder's order: "Bild 2" before "Bild 10", umlauts with their letters.
    static func ordered(_ items: [ViewerItem]) -> [ViewerItem] {
        items.sorted { $0.name.localizedStandardCompare($1.name) == .orderedAscending }
    }
}
