import Foundation

/// The second copy: originals the server has, written to <folder>/<yyyy>/<mm>/<sha256>.<ext>.
enum ArchiveCopier {
    struct Result { var copied = 0; var skipped = 0; var failed = 0; var lastId = 0; var snapshots = 0 }

    /// Volume name for an external disk, otherwise the folder name.
    static func displayName(root: URL) -> String {
        if root.path.hasPrefix("/Volumes/"),
           let n = try? root.resourceValues(forKeys: [.volumeNameKey]).volumeName { return n }
        return root.lastPathComponent
    }

    static func isAvailable(root: URL) -> Bool {
        var isDir: ObjCBool = false
        return FileManager.default.fileExists(atPath: root.path, isDirectory: &isDir) && isDir.boolValue
    }

    /// The mount path survives replacing a disk. Never start writing to a substitute
    /// until the owner selects it, even if a different volume has the same name.
    static func bind(api: Api, store: StateStore, root: URL, adopt: Bool) async throws {
        let fm = FileManager.default
        let marker = root.appendingPathComponent(".monet/storage")
        let volume = try root.resourceValues(forKeys: [.volumeUUIDStringKey]).volumeUUIDString ?? ""
        let previous = store.meta("archiveStorage")
        var id: String?
        if fm.fileExists(atPath: marker.path) {
            let dir = try ReplicaFiles.folder(root, [".monet"])
            let info = try fm.attributesOfItem(atPath: marker.path)
            guard info[.type] as? FileAttributeType == .typeRegular, (info[.size] as? NSNumber)?.intValue == 36,
                  let uuid = UUID(uuidString: try String(contentsOf: dir.appendingPathComponent("storage"), encoding: .utf8)) else {
                throw CocoaError(.fileReadCorruptFile)
            }
            id = uuid.uuidString
        }
        if let previous, id.map({ $0 + "." + volume }) != previous || adopt {
            let (data, response) = try await api.send(api.request("POST","/api/export/checks",json:["reset":true]))
            try api.check(data,response)
            guard adopt else { throw ApiError(status:409,message:"Datenträger gewechselt. Wähle den Ordner neu.") }
        }
        if id == nil {
            _ = try ReplicaFiles.folder(root, [".monet"])
            let fresh = UUID().uuidString
            try Data(fresh.utf8).write(to:marker,options:.withoutOverwriting)
            id = fresh
        }
        if let id { store.setMeta("archiveStorage", id + "." + volume) }
    }

    static func run(api: Api, store: StateStore, root: URL, gate: RunGate, adopt: Bool = false, mediaArchive: Bool = true,
                    onProgress: @Sendable (Int) -> Void = { _ in }) async throws -> Result {
        guard isAvailable(root: root) else { throw CocoaError(.fileNoSuchFile) }
        try await bind(api:api,store:store,root:root,adopt:adopt)
        let fm = FileManager.default
        var res = Result()
        var media: [String: URL] = [:]
        // A cursor only paginates this pass. It says nothing about a file still being on disk.
        var after = 0
        while mediaArchive {
            try Task.checkCancellation()
            let list = try await api.exportList(after: after).sorted { $0.id < $1.id }
            let fresh = list.filter { $0.id > after }
            if fresh.isEmpty { break }
            var checked: [(ExportEntry, Bool)] = []
            for e in fresh {
                await gate.wait()
                try Task.checkCancellation()
                after = e.id
                guard ArchivePath.isValidSha(e.sha256) else { res.failed += 1; continue }
                let dest = ArchivePath.build(root: root, takenAtMs: e.takenAt, sha256: e.sha256, ext: e.ext)
                do {
                    let parts = dest.deletingLastPathComponent().pathComponents.suffix(2)
                    _ = try ReplicaFiles.folder(root, Array(parts))
                    if try ReplicaFiles.matches(dest, sha: e.sha256, bytes: e.bytes) {
                        res.skipped += 1
                    } else {
                        if let n = e.bytes, let available = try root.resourceValues(forKeys:[.volumeAvailableCapacityKey]).volumeAvailableCapacity,
                           Int64(available) - n < 512 << 20 { throw CocoaError(.fileWriteOutOfSpace) }
                        let tmp = try await api.downloadOriginal(id: e.id)
                        defer { try? fm.removeItem(at: tmp) }
                        try ReplicaFiles.install(tmp, at: dest, sha: e.sha256, bytes: e.bytes)
                        res.copied += 1
                    }
                } catch {
                    res.failed += 1
                    checked.append((e, false))
                    continue
                }
                res.lastId = e.id
                media[e.sha256] = dest
                checked.append((e, true))
                onProgress(res.copied + res.skipped)
            }
            try await api.archiveChecks(checked)
        }
        res.snapshots = try await ReplicaVault.replicate(api: api, root: root, gate: gate, media: media)
        return res
    }
}
