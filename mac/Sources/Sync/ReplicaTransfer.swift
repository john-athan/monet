import Foundation

extension Api {
    func replicas<T: Decodable>(_ path: String, _ body: [String: Any]? = nil, as: T.Type = T.self) async throws -> T {
        let (data, response) = try await send(request(body == nil ? "GET" : "POST", "/api/replicas/" + path, json: body))
        try check(data, response)
        return try JSONDecoder().decode(T.self, from: data)
    }

    func confirm(_ point: ReplicaVault.Point, grant: String, ok: Bool) async throws {
        let (data, h) = try await send(request("POST", "/api/replicas/verified", json: [
            "selection": grant, "digest": point.digest, "ok": ok
        ]))
        try check(data, h)
    }

    func fetchBlock(point: String, block: ReplicaVault.Block, dest: URL, gate: RunGate) async throws {
        let fm = FileManager.default
        let part = dest.appendingPathExtension("part")
        if !fm.fileExists(atPath: part.path) { try Data().write(to: part, options: .withoutOverwriting) }
        let info = try fm.attributesOfItem(atPath: part.path)
        guard info[.type] as? FileAttributeType == .typeRegular, (info[.referenceCount] as? NSNumber)?.intValue == 1 else {
            throw CocoaError(.fileWriteNoPermission)
        }
        let out = try FileHandle(forWritingTo: part)
        defer { try? out.close() }
        var position = Int64(try out.seekToEnd())
        guard position <= block.bytes else { try fm.removeItem(at: part); throw ReplicaVault.damaged }
        while position < block.bytes {
            await gate.wait()
            try Task.checkCancellation()
            var r = request("GET", "/api/replicas/data/\(point)/\(block.sha256)")
            let end = position + min(8 << 20, block.bytes - position) - 1
            r.setValue("bytes=\(position)-\(end)", forHTTPHeaderField: "Range")
            let (data, response) = try await send(r)
            try check(data, response)
            guard response.statusCode == 206, data.count == end - position + 1,
                  response.value(forHTTPHeaderField: "Content-Range") == "bytes \(position)-\(end)/\(block.bytes)" else {
                throw ReplicaVault.damaged
            }
            try out.write(contentsOf: data)
            position = end + 1
        }
        try out.synchronize()
        try out.close()
        guard try ReplicaFiles.matches(part, sha: block.sha256, bytes: block.bytes) else {
            try fm.removeItem(at: part)
            throw ReplicaVault.damaged
        }
        try ReplicaFiles.install(part, at: dest, sha: block.sha256, bytes: block.bytes, staged: true)
    }
}

extension ReplicaVault {
    static func replicate(api: Api, root: URL, gate: RunGate, media: [String: URL]) async throws -> Int {
        let plans: Plans = try await api.replicas("plans")
        var count = 0
        var firstFailure: Error?
        for key in plans.selections {
            try Task.checkCancellation()
            do {
                try await copySelection(key, api: api, root: root, gate: gate, media: media)
                count += 1
            } catch {
                try Task.checkCancellation()
                if firstFailure == nil { firstFailure = error }
            }
        }
        if let firstFailure { throw firstFailure }
        return count
    }

    private static func copySelection(_ key:String, api:Api, root:URL, gate:RunGate, media:[String:URL]) async throws {
        let point: Point = try await api.replicas("prepare", ["selection": key])
        let matches = key.hasPrefix("saved:")
            ? (key == "saved:" + point.digest && point.selection.hasPrefix("private:"))
            : point.selection == key
        guard ArchivePath.isValidSha(point.digest), matches else { throw damaged }
        do {
            try await receive(api: api, root: root, point: point, gate: gate, media: media)
        } catch {
            try? await api.confirm(point, grant:key, ok:false)
            throw error
        }
        try await api.confirm(point, grant:key, ok:true)
    }

    static func receive(api: Api, root: URL, point: Point, gate: RunGate, media: [String: URL]) async throws {
        let (bytes, response) = try await api.send(api.request("GET", "/api/replicas/index/" + point.digest))
        try api.check(bytes, response)
        let index = try decode(bytes, digest: point.digest)
        guard index.selection == point.selection else { throw damaged }
        let fm = FileManager.default
        let path = try indices(root,create:true).appendingPathComponent(point.fileName)
        let needsIndex = try !ReplicaFiles.matches(path, sha:point.digest, bytes:Int64(bytes.count))
        var required: Int64 = needsIndex ? Int64(bytes.count) : 0
        var fetched = [String:Int64]()
        var downloads: [(block: Block, url: URL, remaining:Int64)] = []
        // Check the whole selection before downloading any part of it. Account
        // for verified objects, hard links and the prefix of a resumed transfer.
        for e in index.entries where e.kind != "folder" {
            for b in e.pieces {
                if let size = fetched[b.sha256] {
                    guard size == b.bytes else { throw damaged }
                    continue
                }
                fetched[b.sha256] = b.bytes
                await gate.wait()
                try Task.checkCancellation()
                let url = try object(root, b.sha256, create:true)
                if try ReplicaFiles.matches(url, sha: b.sha256, bytes: b.bytes) { continue }
                if let original = media[b.sha256], !fm.fileExists(atPath: url.path),
                   (try? fm.linkItem(at: original, to: url)) != nil,
                   try ReplicaFiles.matches(url, sha: b.sha256, bytes: b.bytes) { continue }
                let part = url.appendingPathExtension("part")
                let prefix = (try? fm.attributesOfItem(atPath:part.path)[.size] as? NSNumber)?.int64Value ?? 0
                let n = (0...b.bytes).contains(prefix) ? b.bytes-prefix : b.bytes
                let (total,overflow) = required.addingReportingOverflow(n)
                guard !overflow else { throw damaged }
                required = total
                downloads.append((b,url,n))
            }
        }
        func checkSpace(_ remaining: Int64) throws {
            guard remaining > 0, let available = try root.resourceValues(forKeys:[.volumeAvailableCapacityKey]).volumeAvailableCapacity else { return }
            let free = max(0,Int64(available) - (512 << 20))
            guard remaining > free else { return }
            let missing = ByteCountFormatter.string(fromByteCount:remaining-free,countStyle:.file)
            throw ApiError(status:507,message:"Zu wenig Platz. Es fehlen \(missing).")
        }
        try checkSpace(required)
        for d in downloads {
            await gate.wait()
            try Task.checkCancellation()
            try checkSpace(d.remaining)
            try await api.fetchBlock(point:point.digest,block:d.block,dest:d.url,gate:gate)
        }
        for e in index.entries where e.blocks != nil {
            try Task.checkCancellation()
            try assemble(e, root: root)
        }
        if needsIndex {
            try checkSpace(Int64(bytes.count))
            try bytes.write(to: path, options: .atomic)
            guard try ReplicaFiles.matches(path, sha: point.digest, bytes: Int64(bytes.count)) else { throw damaged }
        }
    }
}
