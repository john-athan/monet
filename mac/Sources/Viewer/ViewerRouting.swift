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
    case notFound

    /// `path` is the URL path of a `monet-file://viewer/...` request.
    static func parse(path: String) -> ViewerRoute {
        let parts = path.split(separator: "/", omittingEmptySubsequences: true).map(String.init)
        func num(_ s: String) -> Int? { Int(s).flatMap { $0 >= 0 ? $0 : nil } }
        switch parts.count {
        case 1 where parts[0] == "viewer.html": return .page
        case 1 where parts[0] == "row": return .row
        case 2 where parts[0] == "act": return .act(parts[1])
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
    static let actions: Set<String> = ["ready", "close", "upload", "preview", "edit", "reveal", "widen", "original", "shown"]
    let row: ViewerRow
    let services: ViewerServices
    let page: () -> Data?

    init(row: ViewerRow, services: ViewerServices, page: @escaping () -> Data?) {
        self.row = row; self.services = services; self.page = page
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
        ["items": row.items.enumerated().map { ["i": $0.offset, "name": $0.element.name, "size": $0.element.size, "mtime": $0.element.mtimeMs] as [String: Any] },
         "start": row.start, "folder": row.folder.map { $0 as Any } ?? NSNull(), "canWiden": false]
    }

    func respond(path: String, query: String?) async -> ViewerResponse {
        let q = ViewerQuery.parse(query)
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
        case .act(let name):
            guard Self.actions.contains(name) else { return json(["ok": false, "message": "Das kennt Monet nicht."], status: 404) }
            if name == "widen" { return json(["ok": false]) }
            let i = q["i"].flatMap { Int($0) }
            if name != "ready", name != "close", let i, i != -1, item(i) == nil { return json(["ok": false, "message": "Diese Datei gibt es nicht."]) }
            return json(await services.act(name: name, i: i, params: q))
        case .notFound:
            return notFound()
        }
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
