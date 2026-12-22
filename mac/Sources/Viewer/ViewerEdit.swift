import Foundation

/// The file side of editing (app/docs/viewer.md, "Editing"): write back, copy, rename, duplicate, trash.
/// Foundation only, so Tests/ViewerTests.swift runs it against a temporary folder.
enum ViewerEdit {
    struct Failure: Error {
        var message: String
        var conflict = false
    }

    static let generic = "Das hat nicht geklappt."

    /// "Bild.jpg" -> ("Bild", "jpg"); a name without extension has an empty one.
    static func split(_ name: String) -> (stem: String, ext: String) {
        let n = name as NSString
        return (n.deletingPathExtension, n.pathExtension)
    }

    private static func join(_ stem: String, _ ext: String) -> String { ext.isEmpty ? stem : "\(stem).\(ext)" }

    /// `name` when it is free, else "<stem> 2.<ext>", "<stem> 3.<ext>" and so on.
    static func numbered(_ name: String, exists: (String) -> Bool) -> String {
        guard exists(name) else { return name }
        let (stem, ext) = split(name)
        var n = 2
        while exists(join("\(stem) \(n)", ext)) { n += 1 }
        return join("\(stem) \(n)", ext)
    }

    /// The duplicate's name: "<stem> Kopie.<ext>", then "<stem> Kopie 2.<ext>".
    static func duplicateName(_ name: String, exists: (String) -> Bool) -> String {
        let (stem, ext) = split(name)
        return numbered(join("\(stem) Kopie", ext), exists: exists)
    }

    /// A name for a new file in a folder: not empty, no "/" and not "." or "..".
    static func validName(_ name: String) -> Bool {
        let n = name.trimmingCharacters(in: .whitespacesAndNewlines)
        return !n.isEmpty && n == name && !n.contains("/") && !n.contains("\0") && n != "." && n != ".." && n.utf8.count <= 255
    }

    /// Whether the viewer may write the file back: the file and its folder are writable (the row's `w`).
    static func isWritable(_ url: URL) -> Bool {
        let fm = FileManager.default
        return fm.isWritableFile(atPath: url.path) && fm.isWritableFile(atPath: url.deletingLastPathComponent().path)
    }

    private static func exists(_ dir: URL) -> (String) -> Bool {
        { FileManager.default.fileExists(atPath: dir.appendingPathComponent($0).path) }
    }

    private static func tempURL(in dir: URL) -> URL {
        dir.appendingPathComponent(".monet-\(UUID().uuidString).tmp")
    }

    /// Moves a finished temporary file to a new name in `dir`, never over something that exists.
    static func place(temp: URL, name: String, in dir: URL) throws -> URL {
        let fm = FileManager.default
        var candidate = numbered(name, exists: exists(dir))
        for _ in 0..<50 {
            let dst = dir.appendingPathComponent(candidate)
            do { try fm.moveItem(at: temp, to: dst); return dst } catch {
                // somebody took the name between the check and the move: take the next one
                guard fm.fileExists(atPath: dst.path) else { throw error }
                candidate = numbered(candidate, exists: exists(dir))
            }
        }
        throw Failure(message: generic)
    }

    /// Swaps the finished temporary file in for the original (same folder, so atomic), keeping the permissions.
    static func replace(_ url: URL, with temp: URL) throws {
        let fm = FileManager.default
        if let perms = (try? fm.attributesOfItem(atPath: url.path))?[.posixPermissions] {
            try? fm.setAttributes([.posixPermissions: perms], ofItemAtPath: temp.path)
        }
        _ = try fm.replaceItemAt(url, withItemAt: temp, backupItemName: nil, options: [])
    }

    /// What comes out of a downloaded file (an attachment of a mail) is as foreign as the file: Gatekeeper's mark goes along.
    static func keepQuarantine(from: URL, to: URL) {
        let key = "com.apple.quarantine"
        let n = getxattr(from.path, key, nil, 0, 0, 0)
        guard n > 0 else { return }
        var buf = [UInt8](repeating: 0, count: n)
        guard getxattr(from.path, key, &buf, n, 0, 0) == n else { return }
        setxattr(to.path, key, buf, n, 0, 0)
    }

    /// `POST /w/<i>`: the new bytes replace the file, or become a new file next to it or in `folder` (`copy` names it).
    /// A replace is refused with `conflict` when the file's size or mtime is no longer what the page opened.
    @discardableResult
    static func write(url: URL, size: Int, mtime: Int64, body: Data, copy: String?, folder: URL? = nil) throws -> URL {
        let dir = copy == nil ? url.deletingLastPathComponent() : folder ?? url.deletingLastPathComponent()
        let fm = FileManager.default
        if let copy {
            guard validName(copy) else { throw Failure(message: "Diesen Namen gibt es nicht.") }
            guard fm.isWritableFile(atPath: dir.path) else { throw Failure(message: "In diesen Ordner lässt sich nichts schreiben.") }
        } else {
            guard let now = ViewerRow.item(url) else { throw Failure(message: "Die Datei gibt es nicht mehr.", conflict: true) }
            guard isWritable(url) else { throw Failure(message: "Diese Datei lässt sich nicht überschreiben.") }
            guard now.size == size, now.mtimeMs == mtime else {
                throw Failure(message: "Die Datei wurde inzwischen geändert.", conflict: true)
            }
        }
        let temp = tempURL(in: dir)
        do {
            try body.write(to: temp)
            if let copy { keepQuarantine(from: url, to: temp); return try place(temp: temp, name: copy, in: dir) }
            try replace(url, with: temp)
            return url
        } catch {
            try? fm.removeItem(at: temp)
            if let f = error as? Failure { throw f }
            throw Failure(message: generic)
        }
    }

    static func rename(url: URL, to name: String) throws -> URL {
        guard validName(name) else { throw Failure(message: "Dieser Name geht nicht.") }
        let dst = url.deletingLastPathComponent().appendingPathComponent(name)
        if name == url.lastPathComponent { return url }
        let caseOnly = name.lowercased() == url.lastPathComponent.lowercased()
        if FileManager.default.fileExists(atPath: dst.path), !caseOnly { throw Failure(message: "Diesen Namen gibt es hier schon.") }
        do { try FileManager.default.moveItem(at: url, to: dst) } catch { throw Failure(message: "Das Umbenennen hat nicht geklappt.") }
        return dst
    }

    static func duplicate(url: URL) throws -> URL {
        let dir = url.deletingLastPathComponent()
        let fm = FileManager.default
        var name = duplicateName(url.lastPathComponent, exists: exists(dir))
        for _ in 0..<50 {
            let dst = dir.appendingPathComponent(name)
            do { try fm.copyItem(at: url, to: dst); return dst } catch {
                guard fm.fileExists(atPath: dst.path) else { throw Failure(message: "Das Duplizieren hat nicht geklappt.") }
                name = duplicateName(url.lastPathComponent, exists: exists(dir))
            }
        }
        throw Failure(message: "Das Duplizieren hat nicht geklappt.")
    }

    static func trash(url: URL) throws {
        do { try FileManager.default.trashItem(at: url, resultingItemURL: nil) } catch {
            throw Failure(message: "Die Datei lässt sich nicht in den Papierkorb legen.")
        }
    }
}
