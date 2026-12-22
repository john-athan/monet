import Foundation

/// Text selected in another program ("In Monet anzeigen" in its Services menu; app/docs/viewer.md, "Auswahl").
/// It becomes a file of its own in the temporary folder, so the viewer has one thing to show: a file. The page works
/// out what the text is and renames it. Nothing is lost by saving, since a save never goes back into this folder.
enum ViewerSelection {
    static let name = "Auswahl.txt"
    static let root = FileManager.default.temporaryDirectory.appendingPathComponent("monet-auswahl", isDirectory: true)

    /// The row for `text`; nil for nothing but blanks. What is older than a day is thrown away on the way.
    static func row(for text: String, in root: URL = root, now: Date = Date()) throws -> ViewerRow? {
        guard !text.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return nil }
        // programs hand over old Mac and Windows line ends as well
        let lines = text.replacingOccurrences(of: "\r\n", with: "\n").replacingOccurrences(of: "\r", with: "\n")
        let file = try place(Data(lines.utf8), name: name, in: root, now: now)
        return ViewerRow.item(file).map { ViewerRow(items: [$0], start: 0, folder: nil) }
    }

    /// A temporary file in a folder of its own: a selection, or an attachment that is opened.
    static func place(_ data: Data, name: String, in root: URL = root, now: Date = Date()) throws -> URL {
        let fm = FileManager.default
        for old in (try? fm.contentsOfDirectory(at: root, includingPropertiesForKeys: [.contentModificationDateKey])) ?? [] {
            let made = (try? old.resourceValues(forKeys: [.contentModificationDateKey]))?.contentModificationDate ?? now
            if now.timeIntervalSince(made) > 86_400 { try? fm.removeItem(at: old) }
        }
        let dir = root.appendingPathComponent(UUID().uuidString, isDirectory: true)
        try fm.createDirectory(at: dir, withIntermediateDirectories: true, attributes: [.posixPermissions: 0o700])
        let file = dir.appendingPathComponent(name)
        try data.write(to: file)
        return file
    }

    static func owns(_ url: URL, root: URL = root) -> Bool {
        url.resolvingSymlinksInPath().path.hasPrefix(root.resolvingSymlinksInPath().path + "/")
    }

    /// Where a selection, or an attachment out of one, is saved.
    static func saveFolder(for url: URL) -> URL? {
        owns(url) ? FileManager.default.urls(for: .downloadsDirectory, in: .userDomainMask).first : nil
    }
}
