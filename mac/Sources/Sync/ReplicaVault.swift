import Foundation
import CryptoKit

/// One directory is enough to recover without a server, credentials or StateStore.
enum ReplicaVault {
    struct Point: Codable {
        let digest: String, selection: String, label: String, created: Int64, bytes: Int64, files: Int
        var fileName: String { "\(created)-\(digest).json" }
    }
    struct Block: Codable { let sha256: String; let bytes: Int64 }
    struct Entry: Codable {
        let key: String, kind: String, path: [String], mtime: Int64, bytes: Int64
        let sha256: String?, blocks: [Block]?
        var pieces: [Block] { blocks ?? sha256.map { [Block(sha256: $0, bytes: bytes)] } ?? [] }
    }
    struct Index: Decodable {
        let version: Int, space: String, selection: String, label: String, entries: [Entry]

        func selected(_ path: String?) throws -> [Entry] {
            guard let path else { return entries }
            let parts = path.components(separatedBy: "/")
            guard parts.allSatisfy(ReplicaFiles.valid), let item = entries.first(where:{ $0.path == parts }) else {
                throw CocoaError(.fileNoSuchFile)
            }
            return item.kind == "folder" ? entries.filter { $0.path.starts(with: parts) } : [item]
        }
    }
    struct Listed: Encodable {
        let path: String, kind: String, bytes: Int64
    }

    static func contents(root: URL, point: Point) throws -> [Listed] {
        let index = try read(indices(root).appendingPathComponent(point.fileName), digest:point.digest).1
        return index.entries.map { Listed(path:$0.path.joined(separator:"/"), kind:$0.kind, bytes:$0.bytes) }
    }
    struct Plans: Decodable { let selections: [String]; let publish: Bool }
    static let damaged = CocoaError(.fileReadCorruptFile)

    static func decode(_ data: Data, digest: String) throws -> Index {
        guard Hasher256.data(data) == digest else { throw damaged }
        let index = try JSONDecoder().decode(Index.self, from: data)
        guard index.version == 1, UUID(uuidString: index.space) != nil else { throw damaged }
        var paths = Set<String>()
        for e in index.entries {
            guard e.bytes >= 0, e.path.count > 0, e.path.count <= 256, e.path.allSatisfy(ReplicaFiles.valid),
                  paths.insert(e.path.joined(separator: "/")).inserted else { throw damaged }
            if e.kind == "folder" {
                guard e.bytes == 0, e.sha256 == nil, e.blocks == nil else { throw damaged }
                continue
            }
            guard ["item","doc","version","file"].contains(e.kind),
                  let sha = e.sha256, ArchivePath.isValidSha(sha) else { throw damaged }
            var left = e.bytes
            for b in e.pieces {
                guard ArchivePath.isValidSha(b.sha256), b.bytes >= 0, b.bytes <= left else { throw damaged }
                left -= b.bytes
            }
            guard left == 0 else { throw damaged }
        }
        return index
    }

    static func object(_ root: URL, _ hash: String, create: Bool = false) throws -> URL {
        guard ArchivePath.isValidSha(hash) else { throw damaged }
        return try ReplicaFiles.folder(root, [".monet", "objects", String(hash.prefix(2))], create:create).appendingPathComponent(hash)
    }

    static func indices(_ root: URL, create: Bool = false) throws -> URL {
        try ReplicaFiles.folder(root, [".monet", "indices"], create:create)
    }

    static func inventory(_ root: URL) throws -> (points: [Point], unreadable: Int) {
        let dir: URL
        do { dir = try indices(root) }
        catch CocoaError.fileNoSuchFile { return ([],0) }
        var unreadable = 0
        let points = try FileManager.default.contentsOfDirectory(at: dir, includingPropertiesForKeys: nil).compactMap { url -> Point? in
            guard url.pathExtension == "json" else { return nil }
            let parts = url.deletingPathExtension().lastPathComponent.split(separator: "-")
            guard parts.count == 2, let date = Int64(parts[0]), ArchivePath.isValidSha(String(parts[1])),
                  url.lastPathComponent == "\(date)-\(parts[1]).json",
                  let idx = try? read(url, digest: String(parts[1])).1 else { unreadable += 1; return nil }
            let items = idx.entries.filter { $0.sha256 != nil }
            return Point(digest: String(parts[1]), selection: idx.selection, label: idx.label,
                         created: date, bytes: items.reduce(0) { $0 &+ $1.bytes }, files: items.count)
        }.sorted { $0.created > $1.created }
        return (points,unreadable)
    }

    static func read(_ url: URL, digest: String) throws -> (Data, Index) {
        let attr = try FileManager.default.attributesOfItem(atPath: url.path)
        guard attr[.type] as? FileAttributeType == .typeRegular else { throw damaged }
        let data = try Data(contentsOf: url)
        return (data, try decode(data, digest: digest))
    }

    /// Stream a restored file or validate the complete sequence of private blocks.
    static func assemble(_ e: Entry, root: URL, into output: FileHandle? = nil) throws {
        var hash = SHA256()
        for b in e.pieces {
            let path = try object(root, b.sha256)
            let attr = try FileManager.default.attributesOfItem(atPath: path.path)
            guard attr[.type] as? FileAttributeType == .typeRegular,
                  (attr[.size] as? NSNumber)?.int64Value == b.bytes else { throw damaged }
            let input = try FileHandle(forReadingFrom: path)
            defer { try? input.close() }
            while let d = try input.read(upToCount: 1 << 20), !d.isEmpty {
                hash.update(data: d)
                try output?.write(contentsOf: d)
            }
        }
        guard hash.finalize().map({ String(format: "%02x", $0) }).joined() == e.sha256 else { throw damaged }
    }

    struct Unavailable: LocalizedError {
        let name: String
        var errorDescription: String? { "„\(name)“ fehlt, ist beschädigt oder konnte nicht geschrieben werden." }
    }

    struct Check: Encodable {
        var verified = 0, failed = 0, examples: [String] = []
    }

    static func verify(root: URL, point: Point, only: String? = nil) throws -> Check {
        let index = try read(indices(root).appendingPathComponent(point.fileName), digest:point.digest).1
        var result = Check()
        for entry in try index.selected(only) where entry.kind != "folder" {
            try Task.checkCancellation()
            do { try assemble(entry, root:root); result.verified += 1 }
            catch {
                result.failed += 1
                if result.examples.count < 8 { result.examples.append(entry.path.joined(separator:"/")) }
            }
        }
        return result
    }

    static func restore(root: URL, point: Point, destination: URL, only: String? = nil) throws -> Int {
        let fm = FileManager.default
        guard !fm.fileExists(atPath: destination.path) else { throw CocoaError(.fileWriteFileExists) }
        let (data, index) = try read(indices(root).appendingPathComponent(point.fileName), digest: point.digest)
        let selected = try index.selected(only)
        var required = only == nil ? Int64(data.count) : 0
        for entry in selected {
            let (total,overflow) = required.addingReportingOverflow(entry.bytes)
            guard !overflow else { throw damaged }
            required = total
        }
        let parent = destination.deletingLastPathComponent()
        if let available = try parent.resourceValues(forKeys:[.volumeAvailableCapacityKey]).volumeAvailableCapacity,
           Int64(available) - required < 512 << 20 { throw CocoaError(.fileWriteOutOfSpace) }
        let tmp = parent.appendingPathComponent(".restore-\(UUID().uuidString)")
        try fm.createDirectory(at: tmp, withIntermediateDirectories: false, attributes: [.posixPermissions: 0o700])
        defer { try? fm.removeItem(at: tmp) }
        var count = 0
        for e in selected {
            try Task.checkCancellation()
            let dir = try ReplicaFiles.folder(tmp, Array(e.path.dropLast()))
            let url = dir.appendingPathComponent(e.path.last!)
            if e.kind == "folder" {
                _ = try ReplicaFiles.folder(dir, [e.path.last!])
                continue
            }
            try Data().write(to: url, options: .withoutOverwriting)
            let out = try FileHandle(forWritingTo: url)
            defer { try? out.close() }
            do { try assemble(e, root: root, into: out) }
            catch { throw Unavailable(name:e.path.joined(separator:"/")) }
            try out.synchronize()
            try out.close()
            guard try ReplicaFiles.matches(url, sha: e.sha256!, bytes: e.bytes) else { throw damaged }
            try fm.setAttributes([.modificationDate: Date(timeIntervalSince1970: Double(e.mtime) / 1000)], ofItemAtPath: url.path)
            count += 1
        }
        // A selected export must not reveal names, locations or other metadata of siblings.
        if only == nil {
            let manifest = tmp.appendingPathComponent(".monet-\(point.digest).json")
            try data.write(to: manifest, options: .withoutOverwriting)
            guard try ReplicaFiles.matches(manifest, sha:point.digest, bytes:Int64(data.count)) else { throw damaged }
        }
        try fm.moveItem(at: tmp, to: destination)
        return count
    }
}
