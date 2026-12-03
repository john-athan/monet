import Foundation
import ImageIO
import UniformTypeIdentifiers

/// A router service that answers from memory, so routing is tested without a window.
final class FakeViewerServices: ViewerServices, @unchecked Sendable {
    var acts: [String] = []
    func image(url: URL, width: Int) async -> (mime: String, data: Data)? { url.pathExtension == "bad" ? nil : ("image/jpeg", Data("img\(width)".utf8)) }
    func thumb(url: URL, width: Int) async -> (mime: String, data: Data)? { ("image/png", Data("th\(width)".utf8)) }
    func pdfPages(url: URL) async -> [[Double]]? { url.pathExtension == "pdf" ? [[595, 842]] : nil }
    func pdfPage(url: URL, page: Int, width: Int) async -> Data? { page == 0 ? Data("p\(width)".utf8) : nil }
    func act(name: String, i: Int?, params: [String: String]) async -> [String: Any] { acts.append("\(name):\(i ?? -9)"); return ["ok": true] }
}

final class FakeDefaults: DefaultAppsBackend {
    var apps: [String: String] = [:]
    var failing: Set<String> = []
    func current(_ uti: String) -> String? { apps[uti] }
    func set(_ uti: String, appPath: String) throws {
        if failing.contains(uti) { throw CocoaError(.userCancelled) }
        apps[uti] = appPath
    }
}

private func syncRun<T>(_ body: @escaping @Sendable () async -> T) -> T {
    let sem = DispatchSemaphore(value: 0)
    nonisolated(unsafe) var out: T!
    Task.detached { out = await body(); sem.signal() }
    sem.wait()
    return out
}

func runViewerTests() {
    Check.suite("viewer routes and queries") {
        Check.equal(ViewerRoute.parse(path: "/viewer.html"), .page, "page")
        Check.equal(ViewerRoute.parse(path: "/row"), .row, "row")
        Check.equal(ViewerRoute.parse(path: "/f/3"), .file(3), "file")
        Check.equal(ViewerRoute.parse(path: "/f/3/image"), .image(3), "image")
        Check.equal(ViewerRoute.parse(path: "/f/0/thumb"), .thumb(0), "thumb")
        Check.equal(ViewerRoute.parse(path: "/f/2/pdf"), .pdfInfo(2), "pdf info")
        Check.equal(ViewerRoute.parse(path: "/f/2/pdf/5"), .pdfPage(2, 5), "pdf page")
        Check.equal(ViewerRoute.parse(path: "/act/upload"), .act("upload"), "act")
        for bad in ["/", "/f", "/f/x", "/f/-1", "/f/1/nope", "/f/1/pdf/x", "/other", "/f/1/image/2"] {
            Check.equal(ViewerRoute.parse(path: bad), .notFound, "unknown: \(bad)")
        }
        let q = ViewerQuery.parse("o=10&l=20&name=a%20b")
        Check.equal(q["o"], "10", "o"); Check.equal(q["name"], "a b", "decoded")
        Check.equal(ViewerQuery.parse(nil), [:], "no query")
        Check.equal(ViewerQuery.width(["w": "4000"]), 4000, "width"); Check.equal(ViewerQuery.width([:]), 1024, "default width")
        Check.equal(ViewerQuery.width(["w": "99999"]), 8192, "capped"); Check.equal(ViewerQuery.width(["w": "x"], default: 5), 5, "not a number")
    }
    Check.suite("viewer slice math") {
        Check.equal(ViewerSlice.range(size: 100, offset: 10, length: 20).count, 20, "inside")
        Check.equal(ViewerSlice.range(size: 100, offset: 90, length: 50).count, 10, "cut at the end")
        let past = ViewerSlice.range(size: 100, offset: 500, length: 5)
        Check.equal(past.offset, 100, "offset past the end is the end"); Check.equal(past.count, 0, "nothing past the end")
        Check.equal(ViewerSlice.range(size: 100 << 20, offset: 0, length: 100 << 20).count, 16 << 20, "length capped at 16 MiB")
        Check.equal(ViewerSlice.range(size: 100 << 20, offset: 5, length: nil).count, 16 << 20, "no length: the cap")
        let all = ViewerSlice.range(size: 50, offset: nil, length: nil)
        Check.that(all.offset == 0 && all.count == 50, "no o, no l")
        Check.equal(ViewerSlice.range(size: 50, offset: -4, length: -1).count, 0, "negative values are clamped")
    }

    let dir = FileManager.default.temporaryDirectory.appendingPathComponent("monet-viewer-\(UUID().uuidString)")
    let fm = FileManager.default
    try! fm.createDirectory(at: dir, withIntermediateDirectories: true)
    defer { try? fm.removeItem(at: dir) }
    for n in ["Bild 10.jpg", "Bild 2.jpg", "Ärger.txt", "Zebra.txt", "apfel.txt", ".DS_Store", ".hidden.jpg"] {
        try! Data("x\(n)".utf8).write(to: dir.appendingPathComponent(n))
    }
    try! fm.createDirectory(at: dir.appendingPathComponent("Unterordner"), withIntermediateDirectories: true)

    Check.suite("viewer row") {
        let row = ViewerRow.make(urls: [dir.appendingPathComponent("Bild 2.jpg")])!
        let names = row.items.map(\.name)
        Check.equal(names, ["apfel.txt", "Ärger.txt", "Bild 2.jpg", "Bild 10.jpg", "Zebra.txt"], "Finder order: umlaut with its letter, 2 before 10")
        Check.equal(row.start, 2, "starts at the opened file"); Check.equal(row.folder, dir.lastPathComponent, "folder name")
        Check.that(!names.contains(".DS_Store") && !names.contains(".hidden.jpg") && !names.contains("Unterordner"), "hidden files and folders left out")
        let many = ViewerRow.make(urls: [dir.appendingPathComponent("Zebra.txt"), dir.appendingPathComponent("apfel.txt")])!
        Check.equal(many.items.map(\.name), ["Zebra.txt", "apfel.txt"], "several: given order")
        Check.equal(many.start, 0, "start 0"); Check.isNil(many.folder, "no folder")
        Check.equal(many.items[0].size, "xZebra.txt".utf8.count, "size")
        Check.isNil(ViewerRow.make(urls: [dir.appendingPathComponent("Unterordner")]), "a folder is not a row")
        Check.isNil(ViewerRow.make(urls: [dir.appendingPathComponent("gibt-es-nicht")]), "a missing file is not a row")
        let hidden = ViewerRow.make(urls: [dir.appendingPathComponent(".hidden.jpg")])!
        Check.that(hidden.items.contains { $0.name == ".hidden.jpg" } && hidden.items[hidden.start].name == ".hidden.jpg", "an explicitly opened hidden file is still shown")
    }

    Check.suite("viewer router") {
        let row = ViewerRow.make(urls: [dir.appendingPathComponent("Bild 2.jpg")])!
        let fake = FakeViewerServices()
        let router = ViewerRouter(row: row, services: fake) { Data("<html>".utf8) }
        func get(_ p: String, _ q: String? = nil) -> ViewerResponse { syncRun { await router.respond(path: p, query: q) } }
        let page = get("/viewer.html", "style=ernst&platform=mac")
        Check.equal(page.status, 200, "page"); Check.equal(page.headers["Content-Type"], "text/html; charset=utf-8", "page type")
        Check.equal(page.headers["Cache-Control"], "no-store", "no-store")
        let rowJSON = try! JSONSerialization.jsonObject(with: get("/row").body) as! [String: Any]
        Check.equal(rowJSON["start"] as? Int, 2, "row start"); Check.equal((rowJSON["items"] as! [[String: Any]]).count, 5, "row items")
        Check.equal(rowJSON["canWiden"] as? Bool, false, "mac never widens"); Check.that(rowJSON["folder"] is String, "folder name")
        let first = (rowJSON["items"] as! [[String: Any]])[0]
        Check.that(first["i"] as? Int == 0 && first["name"] as? String == "apfel.txt" && first["size"] != nil && first["mtime"] != nil, "item keys")
        let whole = get("/f/2")
        Check.equal(whole.body, Data("xBild 2.jpg".utf8), "whole file"); Check.equal(whole.headers["Content-Type"], "application/octet-stream", "octet-stream")
        Check.equal(get("/f/2", "o=1&l=4").body, Data("Bild".utf8), "slice")
        Check.equal(get("/f/2", "o=8&l=1000").body, Data("jpg".utf8), "slice cut at the end")
        let past = get("/f/2", "o=999&l=3")
        Check.that(past.status == 200 && past.body.isEmpty, "slice past the end is empty")
        Check.equal(get("/f/2", "o=abc").status, 400, "bad number")
        Check.equal(get("/f/99").status, 404, "no such file"); Check.equal(get("/nope").status, 404, "no such route")
        let img = get("/f/2/image", "w=640")
        Check.that(img.status == 200 && img.body == Data("img640".utf8) && img.headers["Cache-Control"] != "no-store", "image is cacheable")
        Check.equal(get("/f/2/thumb", "w=96").body, Data("th96".utf8), "thumb")
        Check.equal(get("/f/2/pdf").status, 404, "pdf info of a non pdf")
        Check.equal(get("/f/0/pdf").status, 404, "apfel.txt is no pdf")
        Check.equal(get("/f/2/pdf/0", "w=300").headers["Content-Type"], "image/jpeg", "pdf page is jpeg")
        Check.equal(get("/act/widen", "i=2").body, Data("{\"ok\":false}".utf8), "widen answers ok false")
        Check.equal(get("/act/ready", "i=2").status, 200, "ready"); Check.equal(get("/act/preview", "i=-1").status, 200, "preview -1 hides")
        Check.equal(get("/act/upload", "i=77").status, 200, "upload of a missing index is answered");
        Check.equal(get("/act/shown", "i=3").status, 200, "shown")
        Check.equal(fake.acts, ["ready:2", "preview:-1", "shown:3"], "only valid actions reach the window")
        Check.equal(get("/act/format-c").status, 404, "unknown action")
        let noPage = syncRun { await ViewerRouter(row: row, services: fake) { nil }.respond(path: "/viewer.html", query: nil) }
        Check.equal(noPage.status, 404, "page missing from the bundle")
    }

    Check.suite("viewer images and pdf (system)") {
        // a real PNG with alpha and a real JPEG, made with ImageIO
        func make(_ type: UTType, alpha: Bool, to url: URL) {
            let info = alpha ? CGImageAlphaInfo.premultipliedLast.rawValue : CGImageAlphaInfo.noneSkipLast.rawValue
            let ctx = CGContext(data: nil, width: 300, height: 200, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: info)!
            ctx.setFillColor(CGColor(red: 1, green: 0.5, blue: 0, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
            let d = CGImageDestinationCreateWithURL(url as CFURL, type.identifier as CFString, 1, nil)!
            CGImageDestinationAddImage(d, ctx.makeImage()!, nil); CGImageDestinationFinalize(d)
        }
        let png = dir.appendingPathComponent("a.png"), jpg = dir.appendingPathComponent("b.jpg")
        make(.png, alpha: true, to: png); make(.jpeg, alpha: false, to: jpg)
        let s = SystemViewerServices()
        let a = syncRun { await s.image(url: png, width: 100) }, b = syncRun { await s.image(url: jpg, width: 100) }
        Check.equal(a?.mime, "image/png", "alpha gives PNG"); Check.equal(b?.mime, "image/jpeg", "opaque gives JPEG")
        let size = { (d: Data) -> (Int, Int) in
            let src = CGImageSourceCreateWithData(d as CFData, nil)!
            let p = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]
            return (p[kCGImagePropertyPixelWidth] as! Int, p[kCGImagePropertyPixelHeight] as! Int)
        }
        Check.equal(size(b!.data).0, 100, "longest side is w"); Check.equal(size(b!.data).1, 67, "aspect kept")
        let big = syncRun { await s.image(url: jpg, width: 5000) }
        Check.equal(size(big!.data).0, 300, "never enlarged")
        Check.isNil(syncRun { await s.image(url: dir.appendingPathComponent("Zebra.txt"), width: 100) }, "undecodable is nil (404)")
        // a one page PDF
        let pdf = dir.appendingPathComponent("p.pdf")
        var box = CGRect(x: 0, y: 0, width: 200, height: 400)
        let pc = CGContext(pdf as CFURL, mediaBox: &box, nil)!
        pc.beginPDFPage(nil); pc.setFillColor(CGColor(red: 0, green: 0, blue: 1, alpha: 1)); pc.fill(CGRect(x: 0, y: 0, width: 100, height: 100)); pc.endPDFPage(); pc.closePDF()
        Check.equal(syncRun { await s.pdfPages(url: pdf) }, [[200, 400]], "page sizes in points")
        let pg = syncRun { await s.pdfPage(url: pdf, page: 0, width: 100) }
        Check.that(pg != nil && size(pg!) == (100, 200), "page is w wide")
        Check.isNil(syncRun { await s.pdfPage(url: pdf, page: 3, width: 100) }, "no such page")
        Check.isNil(syncRun { await s.pdfPages(url: png) }, "not a pdf")
    }

    Check.suite("viewer upload target and doc answers") {
        let base = URL(string: "https://monet.kaleve.dev")!
        Check.equal(ViewerUpload.target(base: base, id: 7, isDoc: false).absoluteString, "https://monet.kaleve.dev/foto/7", "photo")
        Check.equal(ViewerUpload.target(base: base, id: 7, isDoc: true).absoluteString, "https://monet.kaleve.dev/datei/7", "doc")
        Check.equal(ViewerUpload.target(base: base, id: nil, isDoc: true), base, "no id: the library")
        Check.equal(try! Api.parsePut(status: 200, body: Data(#"{"doc":{"id":9},"duplicate":false}"#.utf8)), .complete(itemId: 9, duplicate: false, isDoc: true), "doc answer")
        Check.equal(try! Api.parsePut(status: 200, body: Data(#"{"item":{"id":9}}"#.utf8)), .complete(itemId: 9, duplicate: false, isDoc: false), "item answer")
    }

    Check.suite("viewer title bar strip") {
        Check.that(ViewerWebView.inStrip(y: 800 - 10, height: 800, flipped: false), "10 px below the top is in the strip")
        Check.that(!ViewerWebView.inStrip(y: 800 - 45, height: 800, flipped: false), "45 px below is not")
        Check.that(ViewerWebView.inStrip(y: 44, height: 800, flipped: true), "flipped: 44 is in"); Check.that(!ViewerWebView.inStrip(y: 45, height: 800, flipped: true), "flipped: 45 is out")
        Check.that(ViewerRouter.actions.contains("shown") && ViewerRouter.actions.contains("original"), "shown and original are actions")
    }

    Check.suite("viewer arguments") {
        let a = ViewArgs.parse(["--snapshot", "o.png", "--size", "800x600", "--keys", "ArrowRight,g", "a.jpg", "b.pdf"])!
        Check.equal(a.snapshot, "o.png", "snapshot"); Check.equal(a.size, CGSize(width: 800, height: 600), "size")
        Check.equal(a.keys, ["ArrowRight", "g"], "keys"); Check.equal(a.files, ["a.jpg", "b.pdf"], "files")
        Check.isNil(ViewArgs.parse(["--snapshot", "o.png"]), "no files"); Check.isNil(ViewArgs.parse(["--size", "huge", "a"]), "bad size")
        Check.isNil(ViewArgs.parse(["--nope", "a"]), "unknown flag")
    }

    Check.suite("defaults groups, remember and restore") {
        Check.equal(DefaultsGroup.parse("all")?.count, 5, "all"); Check.equal(DefaultsGroup.parse("pdf"), [.pdf], "one group")
        Check.isNil(DefaultsGroup.parse("videos"), "unknown group")
        Check.that(DefaultsGroup.images.utis.first == "public.image" && DefaultsGroup.pdf.utis == ["com.adobe.pdf"], "table")
        // the concrete types too: Preview keeps public.jpeg when only public.image changes
        Check.that(DefaultsGroup.images.utis.contains("public.jpeg") && DefaultsGroup.images.utis.contains("public.heic")
                   && DefaultsGroup.sheets.utis.contains("org.openxmlformats.spreadsheetml.sheet.macroenabled"), "concrete types")
        Check.that(!DefaultsGroup.text.utis.contains("public.html"), "html stays the browser's")
        Check.that(DefaultsGroup.sheets.utis.contains("public.comma-separated-values-text") && DefaultsGroup.text.utis.contains("net.daringfireball.markdown"), "sheets and text")
        let all = DefaultsGroup.allCases.flatMap(\.utis)
        Check.equal(Set(all).count, all.count, "no type in two groups")
        let file = dir.appendingPathComponent("prev.json")
        let be = FakeDefaults()
        be.apps = ["public.image": "/System/Applications/Preview.app", "com.adobe.pdf": "/Applications/Acrobat.app"]
        let m = DefaultsManager(backend: be, memory: DefaultsMemory(url: file), ownPath: "/Apps/Monet.app")
        Check.equal(m.pendingSet([.pdf]), 1, "one type to change, one question")
        Check.isNil(DefaultsManager.warning(0), "no question, no warning")
        m.set([.images, .pdf])
        Check.equal(m.pendingSet([.pdf]), 0, "already Monet's: nothing to ask")
        Check.equal(m.pendingReset([.pdf]), 1, "reset asks once for the remembered app")
        Check.equal(be.apps["public.image"], "/Apps/Monet.app", "set")
        m.set([.images])
        Check.equal(DefaultsMemory(url: file).previous["public.image"], "/System/Applications/Preview.app", "a second set keeps the first previous app")
        let again = DefaultsManager(backend: be, memory: DefaultsMemory(url: file), ownPath: "/Apps/Monet.app")   // a later run
        again.reset([.images])
        Check.equal(be.apps["public.image"], "/System/Applications/Preview.app", "reset gives it back")
        Check.equal(be.apps["com.adobe.pdf"], "/Apps/Monet.app", "other groups untouched")
        Check.isNil(DefaultsMemory(url: file).previous["public.image"], "forgotten after reset")
        again.reset([.docs])
        Check.isNil(be.apps["org.openxmlformats.wordprocessingml.document"], "nothing remembered, nothing changed")
        be.failing = ["com.adobe.pdf"]
        again.reset([.pdf])
        Check.equal(be.apps["com.adobe.pdf"], "/Apps/Monet.app", "a failing restore changes nothing")
        Check.that(DefaultsMemory(url: file).previous["com.adobe.pdf"] != nil, "and stays remembered")
        Check.that(m.report([.images]).first?.hasPrefix("images\tpublic.image\t") == true, "report line")
    }
}
