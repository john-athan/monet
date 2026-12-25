import Foundation

/// All paths below a replica are generated locally. Never follow a substituted directory or
/// count a symlink, placeholder or partial transfer as a copy.
enum ReplicaFiles {
    static func folder(_ root: URL, _ components: [String], create: Bool = true) throws -> URL {
        var url = root
        for name in components {
            guard valid(name) else { throw CocoaError(.fileReadInvalidFileName) }
            url.appendPathComponent(name, isDirectory: true)
            let fm = FileManager.default
            if !fm.fileExists(atPath: url.path) {
                guard create else { throw CocoaError(.fileNoSuchFile) }
                try fm.createDirectory(at: url, withIntermediateDirectories: false)
            }
            guard try fm.attributesOfItem(atPath: url.path)[.type] as? FileAttributeType == .typeDirectory else {
                throw CocoaError(.fileWriteNoPermission)
            }
        }
        return url
    }

    static func valid(_ name: String) -> Bool {
        !name.isEmpty && name != "." && name != ".." && !name.contains("/") && !name.contains("\0")
    }

    static func matches(_ url: URL, sha: String, bytes: Int64?) throws -> Bool {
        let fm = FileManager.default
        if !fm.fileExists(atPath: url.path) { return false }
        let info = try fm.attributesOfItem(atPath: url.path)
        guard info[.type] as? FileAttributeType == .typeRegular else { throw CocoaError(.fileReadNoPermission) }
        if let n = bytes, (info[.size] as? NSNumber)?.int64Value != n { return false }
        return try Hasher256.file(url) == sha
    }

    /// Stage beside the destination. A failed transfer never touches the existing file.
    /// Keep a damaged copy, even when it happens to be the same length.
    static func install(_ source: URL, at dest: URL, sha: String, bytes: Int64?, staged: Bool = false) throws {
        let fm = FileManager.default, dir = dest.deletingLastPathComponent()
        let part = staged ? source : dir.appendingPathComponent(".\(UUID().uuidString).part")
        defer { if !staged { try? fm.removeItem(at: part) } }
        if !staged { try fm.copyItem(at: source, to: part) }
        guard try matches(part, sha: sha, bytes: bytes) else { throw CocoaError(.fileReadCorruptFile) }
        if fm.fileExists(atPath: dest.path) {
            guard try fm.attributesOfItem(atPath: dest.path)[.type] as? FileAttributeType == .typeRegular else {
                throw CocoaError(.fileWriteNoPermission)
            }
            let damaged = dir.appendingPathComponent("\(dest.lastPathComponent).\(UUID().uuidString).damaged")
            try fm.moveItem(at: dest, to: damaged)
            do { try fm.moveItem(at: part, to: dest) }
            catch { try? fm.moveItem(at: damaged, to: dest); throw error }
        } else {
            try fm.moveItem(at: part, to: dest)
        }
        guard try matches(dest, sha: sha, bytes: bytes) else { throw CocoaError(.fileReadCorruptFile) }
    }
}
