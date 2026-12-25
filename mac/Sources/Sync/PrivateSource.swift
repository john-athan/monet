import Foundation
import CryptoKit

/// One explicitly chosen file or directory. The server sees a relative tree and a random id.
struct PrivateSource: Codable, Equatable, Sendable {
    let path: String
    var id = UUID().uuidString.lowercased()

    struct Inspection: Encodable, Sendable {
        var files = 0, folders = 0, hidden = 0, issues = 0
        var bytes: Int64 = 0
        var examples: [String] = []
        var mediaOverlap = false

        mutating func record(_ reason: String, _ path: String) {
            issues += 1
            if examples.count < 4 { examples.append(reason + " · " + String(path.suffix(120))) }
        }
    }

    /// Local metadata only. Never open a file, look up a token or follow a directory link.
    func inspect(archive: URL?, media: [String]) throws -> Inspection {
        let root = URL(fileURLWithPath:path).standardizedFileURL
        var result = Inspection()
        let prefix = root.resolvingSymlinksInPath().path + "/"
        func overlaps(_ url: URL) -> Bool {
            let other = url.resolvingSymlinksInPath().path + "/"
            return prefix.hasPrefix(other) || other.hasPrefix(prefix)
        }
        if let archive, overlaps(archive) {
            result.record("Quelle und Sicherungsziel überschneiden sich",root.lastPathComponent)
            return result
        }
        result.mediaOverlap = media.contains { overlaps(URL(fileURLWithPath:$0)) }
        let fm = FileManager.default
        func visit(_ url: URL, relative: String, depth: Int) throws {
            try Task.checkCancellation()
            guard depth <= 256, validName(url.lastPathComponent) else {
                result.record("Name oder Pfad nicht unterstützt",relative)
                return
            }
            if url.lastPathComponent.hasPrefix(".") { result.hidden += 1 }
            do {
                let attrs = try fm.attributesOfItem(atPath:url.path)
                switch attrs[.type] as? FileAttributeType {
                case .typeDirectory:
                    result.folders += 1
                    for child in try fm.contentsOfDirectory(at:url,includingPropertiesForKeys:nil) {
                        try visit(child,relative:relative+"/"+child.lastPathComponent,depth:depth+1)
                        if result.files + result.folders > 100_000 { return }
                    }
                case .typeRegular:
                    let info = try url.resourceValues(forKeys:[.isUbiquitousItemKey,.ubiquitousItemDownloadingStatusKey])
                    if info.isUbiquitousItem == true && info.ubiquitousItemDownloadingStatus == .notDownloaded {
                        result.record("Nicht lokal verfügbar",relative)
                    } else if fm.isReadableFile(atPath:url.path), let n = attrs[.size] as? NSNumber {
                        result.files += 1
                        let (total,overflow) = result.bytes.addingReportingOverflow(n.int64Value)
                        if overflow { result.record("Zu groß",relative) } else { result.bytes = total }
                    } else { result.record("Nicht lesbar",relative) }
                case .typeSymbolicLink: result.record("Verknüpfung",relative)
                default: result.record("Keine normale Datei",relative)
                }
            } catch is CancellationError { throw CancellationError() }
            catch { result.record("Nicht lesbar",relative) }
        }
        try visit(root,relative:root.lastPathComponent,depth:1)
        if result.files + result.folders > 100_000 { result.record("Mehr als 100.000 Einträge",root.lastPathComponent) }
        return result
    }

    private func validName(_ s:String) -> Bool {
        ReplicaFiles.valid(s) && !s.contains("\\") && s.utf8.count <= 255
    }

    func publish(api: Api, archive: URL?, gate: RunGate) async throws -> ReplicaVault.Point {
        let plans: ReplicaVault.Plans = try await api.replicas("plans")
        guard plans.publish else { throw ApiError(status: 403, message: "Erlaube auf der Geräteseite private Sicherungen.") }
        let root = URL(fileURLWithPath: path).standardizedFileURL
        guard UUID(uuidString: id) != nil else { throw ReplicaVault.damaged }
        if let archive {
            let a = archive.resolvingSymlinksInPath().path + "/", b = root.resolvingSymlinksInPath().path + "/"
            if a.hasPrefix(b) || b.hasPrefix(a) { throw CocoaError(.fileWriteInvalidFileName) }
        }
        let fm = FileManager.default
        var entries: [ReplicaVault.Entry] = [], known = Set<String>()
        func visit(_ url: URL, names: [String]) async throws {
            await gate.wait()
            try Task.checkCancellation()
            guard names.count <= 256, names.allSatisfy(validName), entries.count < 100_000 else { throw CocoaError(.fileReadInvalidFileName) }
            let attrs = try fm.attributesOfItem(atPath: url.path)
            let date = (attrs[.modificationDate] as? Date) ?? .distantPast
            let ms = Int64(date.timeIntervalSince1970 * 1000)
            let key = names.joined(separator: "/")
            switch attrs[.type] as? FileAttributeType {
            case .typeDirectory:
                entries.append(.init(key:key, kind:"folder", path:names, mtime:ms, bytes:0, sha256:nil, blocks:nil))
                for child in try fm.contentsOfDirectory(at: url, includingPropertiesForKeys: nil).sorted(by: { $0.path < $1.path }) {
                    try await visit(child, names: names + [child.lastPathComponent])
                }
            case .typeRegular:
                let props = try url.resourceValues(forKeys: [.isUbiquitousItemKey, .ubiquitousItemDownloadingStatusKey])
                if props.isUbiquitousItem == true && props.ubiquitousItemDownloadingStatus == .notDownloaded {
                    throw CocoaError(.fileReadNoSuchFile)
                }
                let input = try FileHandle(forReadingFrom: url)
                defer { try? input.close() }
                var whole = SHA256(), blocks: [ReplicaVault.Block] = [], size: Int64 = 0
                while let data = try input.read(upToCount: 8 << 20), !data.isEmpty {
                    await gate.wait()
                    try Task.checkCancellation()
                    let sha = Hasher256.data(data)
                    if known.insert(sha).inserted { try await api.sendPrivate(data, sha: sha) }
                    whole.update(data: data)
                    blocks.append(.init(sha256:sha, bytes:Int64(data.count)))
                    size += Int64(data.count)
                }
                guard size == (attrs[.size] as? NSNumber)?.int64Value else { throw ReplicaVault.damaged }
                let sha = whole.finalize().map { String(format:"%02x",$0) }.joined()
                entries.append(.init(key:key, kind:"file", path:names, mtime:ms, bytes:size, sha256:sha, blocks:blocks))
            default:
                // A symlink or special file is never followed or silently called a backup.
                throw CocoaError(.fileReadUnsupportedScheme)
            }
            let current = try fm.attributesOfItem(atPath: url.path)
            guard (current[.modificationDate] as? Date) == date,
                  (current[.systemFileNumber] as? NSNumber) == (attrs[.systemFileNumber] as? NSNumber) else {
                throw ApiError(status:409, message:"Die Quelle hat sich geändert. Versuche es erneut.")
            }
        }
        try await visit(root, names: [root.lastPathComponent])
        struct Publication: Encodable { let selection, label: String; let entries: [ReplicaVault.Entry] }
        let payload = try JSONEncoder().encode(Publication(selection:"private:" + id, label:root.lastPathComponent, entries:entries))
        guard payload.count <= 16 << 20 else { throw CocoaError(.fileWriteOutOfSpace) }
        try Task.checkCancellation()
        var request = api.request("POST", "/api/replicas/publish")
        request.setValue("application/json", forHTTPHeaderField:"Content-Type")
        let (data, response) = try await api.send(request, body:payload)
        try api.check(data,response)
        return try JSONDecoder().decode(ReplicaVault.Point.self, from:data)
    }
}

private extension Api {
    func sendPrivate(_ data: Data, sha: String) async throws {
        struct Need: Decodable { let missing: [String] }
        let need: Need = try await replicas("need", ["hashes":[sha]])
        if !need.missing.contains(sha) { return }
        let (bytes, response) = try await send(request("PUT", "/api/replicas/block/" + sha), body:data)
        try check(bytes,response)
    }
}
