import Foundation

/// "In die Ablage" from the viewer: one file, source "mac". The server answers `{item}` for a photo or video and
/// `{doc}` for the rest (UploadDone in app/shared/types.ts); Api.parsePut reports which as `isDoc`, and that
/// decides between /foto/<id> and /datei/<id>.
enum ViewerUpload {
    struct Failure: Error { let message: String }

    static func target(base: URL, id: Int?, isDoc: Bool) -> URL {
        guard let id else { return base }
        return base.appendingPathComponent(isDoc ? "datei" : "foto").appendingPathComponent("\(id)")
    }

    static func run(file: ViewerItem, api: Api) async throws -> URL {
        guard file.size > 0 else { throw Failure(message: "Die Datei ist leer.") }
        do {
            let sha = try await Task.detached { try Hasher256.file(file.url) }.value
            let missing = try await api.check(hashes: [sha])
            if !missing.contains(sha) {
                // The server has it: a one byte chunk is answered with item or doc before anything is stored.
                let h = try FileHandle(forReadingFrom: file.url)
                let first = (try h.read(upToCount: 1)) ?? Data()
                try? h.close()
                let r = try await api.put(sha: sha, offset: 0, total: file.size, name: file.name, mtimeMs: file.mtimeMs, source: "mac", chunk: first)
                if case .complete(let id, _, let isDoc) = r { return target(base: api.base, id: id, isDoc: isDoc) }
            }
            let up = Uploader(api: api, store: try StateStore(path: ":memory:"), gate: RunGate { nil }, onEvent: { _ in })
            let job = UploadJob(sha: sha, url: file.url, size: file.size, name: file.name, mtimeMs: file.mtimeMs, source: "mac")
            let r = try await up.sendDetailed(job)
            return target(base: api.base, id: r.id, isDoc: r.isDoc)
        } catch let e as Failure {
            throw e
        } catch let e as ApiError where e.status == 507 {
            throw Failure(message: "Auf dem Server ist zu wenig Speicherplatz frei.")
        } catch {
            throw Failure(message: "Das Hochladen hat nicht geklappt.")
        }
    }
}
