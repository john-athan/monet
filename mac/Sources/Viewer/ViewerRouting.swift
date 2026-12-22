import Foundation

// The pure half of the viewer's bridge (app/docs/viewer.md): path and query parsing, slice math and the
// routing decisions. No AppKit here, so Tests/ViewerTests.swift covers it without a window.

struct ViewerResponse: Equatable {
    var status: Int
    var headers: [String: String]
    var body: Data
}

enum ViewerRoute: Equatable {
    case page, row
    case file(Int), image(Int), thumb(Int), pdfInfo(Int), pdfPage(Int, Int)
    case act(String)
    case write(Int)
    case notFound

    /// `path` is the URL path of a `monet-file://viewer/...` request.
    static func parse(path: String) -> ViewerRoute {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        func num(_ s: String) -> Int? { Int(s).flatMap { $0 >= 0 ? $0 : nil } }
        switch parts.count {
        case 1 where parts[0] == "viewer.html": return .page
        case 1 where parts[0] == "row": return .row
        case 2 where parts[0] == "act": return .act(parts[1])
        case 2 where parts[0] == "w": return num(parts[1]).map(ViewerRoute.write) ?? .notFound
        case 2 where parts[0] == "f": return num(parts[1]).map(ViewerRoute.file) ?? .notFound
        case 3 where parts[0] == "f":
            guard let i = num(parts[1]) else { return .notFound }
            switch parts[2] {
            case "image": return .image(i)
            case "thumb": return .thumb(i)
            case "pdf": return .pdfInfo(i)
            default: return .notFound
            }
        case 4 where parts[0] == "f" && parts[2] == "pdf":
            guard let i = num(parts[1]), let p = num(parts[3]) else { return .notFound }
            return .pdfPage(i, p)
        default: return .notFound
        }
    }
}

enum ViewerQuery {
    static func parse(_ query: String?) -> [String: String] {
        guard let q = query, !q.isEmpty else { return [:] }
        var c = URLComponents(); c.percentEncodedQuery = q
        var out: [String: String] = [:]
        for item in c.queryItems ?? [] { out[item.name] = item.value ?? "" }
        return out
    }

    /// A pixel width from `?w=`: default when missing or not a number, clamped to a sane range.
    static func width(_ q: [String: String], default d: Int = 1024) -> Int {
        guard let w = q["w"].flatMap({ Int($0) }) else { return d }
        return min(max(w, 16), 8192)
    }
}

enum ViewerSlice {
    static let cap = 16 << 20

    /// The bytes `?o=&l=` ask for: the offset is cut to the file's end, the length to the cap and the end.
    static func range(size: Int, offset: Int?, length: Int?) -> (offset: Int, count: Int) {
        let o = min(max(offset ?? 0, 0), size)
        let l = min(max(length ?? cap, 0), cap)
        return (o, min(l, size - o))
    }
}

/// What the router needs from the system. The real one is SystemViewerServices (ImageIO, Quick Look, PDFKit, the window).
protocol ViewerServices: AnyObject, Sendable {
    func image(url: URL, width: Int) async -> (mime: String, data: Data)?
    func thumb(url: URL, width: Int) async -> (mime: String, data: Data)?
    func pdfPages(url: URL) async -> [[Double]]?
    func pdfPage(url: URL, page: Int, width: Int) async -> Data?
    func act(name: String, i: Int?, params: [String: String]) async -> [String: Any]
}

/// Answers one request of the page. Slow work is awaited, so the scheme handler runs it in a task it can cancel.
final class ViewerRouter: @unchecked Sendable {
    static let actions: Set<String> = ["ready", "close", "upload", "preview", "edit", "reveal", "widen", "original", "shown",
                                       "rename", "duplicate", "trash", "imagesave"]
    private let lock = NSLock()
    private let editLock = NSLock()
    private var current: ViewerRow
    let services: ViewerServices
    let page: () -> Data?
    /// Called after an edit changed the row (the window follows it with its title). Set once, before the first request.
    nonisolated(unsafe) var onChange: (@Sendable () -> Void)?
    /// Called with a temporary file the page wants to see in a window of its own (an attachment). Set once, like onChange.
    nonisolated(unsafe) var onOpen: (@Sendable (URL) -> Void)?

    /// The row as it is now: edits replace it.
    var row: ViewerRow { lock.lock(); defer { lock.unlock() }; return current }
    private func setRow(_ r: ViewerRow) { lock.lock(); current = r; lock.unlock() }

    init(row: ViewerRow, services: ViewerServices, page: @escaping () -> Data?) {
        self.current = row; self.services = services; self.page = page
    }

    private static let noStore = "no-store"
    private static let pageCache = "private, max-age=3600"

    private func reply(_ status: Int, _ type: String, _ body: Data, cache: String = ViewerRouter.noStore) -> ViewerResponse {
        ViewerResponse(status: status, headers: ["Content-Type": type, "Content-Length": "\(body.count)",
                                                 "Cache-Control": cache, "Access-Control-Allow-Origin": "*"], body: body)
    }
    private func notFound(_ why: String = "Nicht gefunden.") -> ViewerResponse { reply(404, "text/plain; charset=utf-8", Data(why.utf8)) }
    private func bad(_ why: String) -> ViewerResponse { reply(400, "text/plain; charset=utf-8", Data(why.utf8)) }
    private func json(_ o: Any, status: Int = 200) -> ViewerResponse {
        let d = (try? JSONSerialization.data(withJSONObject: o, options: [.sortedKeys])) ?? Data("{\"ok\":false}".utf8)
        return reply(status, "application/json; charset=utf-8", d)
    }

    func rowJSON() -> [String: Any] {
        let row = self.row
        return ["items": row.items.enumerated().map { ["i": $0.offset, "name": $0.element.name, "size": $0.element.size, "mtime": $0.element.mtimeMs,
                                                    "w": ViewerEdit.isWritable($0.element.url) && !ViewerSelection.owns($0.element.url)] as [String: Any] },
         "start": row.start, "folder": row.folder.map { $0 as Any } ?? NSNull(), "canWiden": false]
    }

    func respond(path: String, query: String?, method: String = "GET", body: Data? = nil) async -> ViewerResponse {
        let q = ViewerQuery.parse(query)
        let row = self.row
        func item(_ i: Int) -> ViewerItem? { row.items.indices.contains(i) ? row.items[i] : nil }
        switch ViewerRoute.parse(path: path) {
        case .page:
            guard let d = page() else { return notFound("viewer.html fehlt im Programmpaket.") }
            return reply(200, "text/html; charset=utf-8", d)
        case .row:
            return json(rowJSON())
        case .file(let i):
            guard let it = item(i) else { return notFound() }
            return readFile(it, q)
        case .image(let i):
            guard let it = item(i) else { return notFound() }
            guard let r = await services.image(url: it.url, width: ViewerQuery.width(q)) else { return notFound("Das System kann dieses Bild nicht lesen.") }
            return reply(200, r.mime, r.data, cache: ViewerRouter.pageCache)
        case .thumb(let i):
            guard let it = item(i) else { return notFound() }
            guard let r = await services.thumb(url: it.url, width: ViewerQuery.width(q, default: 256)) else { return notFound() }
            return reply(200, r.mime, r.data, cache: ViewerRouter.pageCache)
        case .pdfInfo(let i):
            guard let it = item(i), let pages = await services.pdfPages(url: it.url) else { return notFound() }
            return json(["pages": pages])
        case .pdfPage(let i, let p):
            guard let it = item(i), let d = await services.pdfPage(url: it.url, page: p, width: ViewerQuery.width(q, default: 800)) else { return notFound() }
            return reply(200, "image/jpeg", d, cache: ViewerRouter.pageCache)
        case .write(let i):
            guard method == "POST" else { return bad("Nur POST.") }
            guard let it = item(i) else { return json(["ok": false, "message": "Diese Datei gibt es nicht."]) }
            return json(write(it, q, body ?? Data()))
        case .act(let name):
            guard Self.actions.contains(name) else { return json(["ok": false, "message": "Das kennt Monet nicht."], status: 404) }
            if name == "widen" { return json(["ok": false]) }
            let i = q["i"].flatMap { Int($0) }
            if name != "ready", name != "close", let i, i != -1, item(i) == nil { return json(["ok": false, "message": "Diese Datei gibt es nicht."]) }
            if ["rename", "duplicate", "trash", "imagesave"].contains(name) {
                guard let i, let it = item(i) else { return json(["ok": false, "message": "Diese Datei gibt es nicht."]) }
                return json(fileAct(name, it, q))
            }
            return json(await services.act(name: name, i: i, params: q))
        case .notFound:
            return notFound()
        }
    }

    // MARK: editing

    /// Applies `change` to the row and answers with the index of `target` in it.
    private func finish(_ change: ViewerRow.Change, target: URL?, extra: (ViewerItem) -> [String: Any] = { _ in [:] }) -> [String: Any] {
        guard let new = row.applying(change) else {
            let empty = ViewerRow(items: [], start: 0, folder: row.folder)
            setRow(empty); onChange?()
            return ["ok": true]
        }
        setRow(new); onChange?()
        guard let target, let at = new.index(of: target) else { return ["ok": true, "i": new.start] }
        var out: [String: Any] = ["ok": true, "i": at]
        for (k, v) in extra(new.items[at]) { out[k] = v }
        return out
    }

    private func failure(_ error: Error) -> [String: Any] {
        if let f = error as? ViewerEdit.Failure {
            var o: [String: Any] = ["ok": false, "message": f.message]
            if f.conflict { o["conflict"] = true }
            return o
        }
        return ["ok": false, "message": ViewerEdit.generic]
    }

    private func write(_ it: ViewerItem, _ q: [String: String], _ body: Data) -> [String: Any] {
        guard let size = q["size"].flatMap({ Int($0) }), let mtime = q["mtime"].flatMap({ Int64($0) }) else {
            return ["ok": false, "message": "size und mtime sind Zahlen."]
        }
        editLock.lock(); defer { editLock.unlock() }
        do {
            let copy = q["copy"]
            if q["open"] == "1" {
                guard let copy, ViewerEdit.validName(copy) else { throw ViewerEdit.Failure(message: "Diesen Namen gibt es nicht.") }
                let file = try ViewerSelection.place(body, name: copy)
                ViewerEdit.keepQuarantine(from: it.url, to: file)
                onOpen?(file)
                return ["ok": true, "name": copy]
            }
            let out = try ViewerEdit.write(url: it.url, size: size, mtime: mtime, body: body, copy: copy, folder: ViewerSelection.saveFolder(for: it.url))
            return finish(copy == nil ? .refreshed(out) : .added(out, after: it.url), target: out) {
                ["name": $0.name, "size": $0.size, "mtime": $0.mtimeMs]
            }
        } catch { return failure(error) }
    }

    private func fileAct(_ name: String, _ it: ViewerItem, _ q: [String: String]) -> [String: Any] {
        editLock.lock(); defer { editLock.unlock() }
        do {
            switch name {
            case "rename":
                let new = try ViewerEdit.rename(url: it.url, to: q["name"] ?? "")
                return finish(.renamed(from: it.url, to: new), target: new)
            case "duplicate":
                let copy = try ViewerEdit.duplicate(url: it.url)
                return finish(.added(copy, after: it.url), target: copy)
            case "trash":
                try ViewerEdit.trash(url: it.url)
                var r = finish(.removed(it.url), target: nil)
                r["i"] = nil
                return r
            default:
                guard let p = ViewerImageSave.Params.parse(q) else { return ["ok": false, "message": "Diese Werte gehen nicht."] }
                let out = try ViewerImageSave.run(url: it.url, params: p, folder: ViewerSelection.saveFolder(for: it.url))
                let same = ViewerRow.path(out) == ViewerRow.path(it.url)
                return finish(same ? .refreshed(out) : .added(out, after: it.url), target: out)
            }
        } catch { return failure(error) }
    }

    private func readFile(_ it: ViewerItem, _ q: [String: String]) -> ViewerResponse {
        let type = "application/octet-stream"
        if q["o"] == nil && q["l"] == nil {
            guard let d = try? Data(contentsOf: it.url, options: .mappedIfSafe) else { return notFound("Diese Datei lässt sich nicht lesen.") }
            return reply(200, type, d)
        }
        let o = q["o"].map { Int($0) }, l = q["l"].map { Int($0) }
        if o == .some(nil) || l == .some(nil) { return bad("o und l sind Zahlen.") }
        guard let h = try? FileHandle(forReadingFrom: it.url) else { return notFound("Diese Datei lässt sich nicht lesen.") }
        defer { try? h.close() }
        let size = Int((try? h.seekToEnd()) ?? 0)
        let r = ViewerSlice.range(size: size, offset: o ?? nil, length: l ?? nil)
        guard r.count > 0 else { return reply(200, type, Data()) }
        do {
            try h.seek(toOffset: UInt64(r.offset))
            return reply(200, type, try h.read(upToCount: r.count) ?? Data())
        } catch { return notFound("Diese Datei lässt sich nicht lesen.") }
    }
}
