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
        Check.equal(ViewerRoute.parse(path: "/w/4"), .write(4), "write"); Check.equal(ViewerRoute.parse(path: "/w/x"), .notFound, "write needs a number")
        Check.equal(ViewerRoute.parse(path: "/w"), .notFound, "write needs an index"); Check.equal(ViewerRoute.parse(path: "/w/1/2"), .notFound, "write has no sub path")
        for bad in ["/", "/f", "/f/x", "/f/-1", "/f/1/nope", "/f/1/pdf/x", "/other", "/f/1/image/2"] {
            Check.equal(ViewerRoute.parse(path: bad), .notFound, "unknown: \(bad)")
        }
        let q = ViewerQuery.parse("o=10&l=20&name=a%20b")
        Check.equal(q["o"], "10", "o"); Check.equal(q["name"], "a b", "decoded")
        Check.equal(ViewerQuery.parse(nil), [:], "no query")
        Check.equal(ViewerQuery.width(["w": "4000"]), 4000, "width"); Check.equal(ViewerQuery.width([:]), 1024, "default width")
        Check.equal(ViewerQuery.width(["w": "99999"]), 8192, "capped"); Check.equal(ViewerQuery.width(["w": "x"], default: 5), 5, "not a number")
    }
    Check.suite("text selected in another program") {
        let fm = FileManager.default
        let root = fm.temporaryDirectory.appendingPathComponent("monet-test-\(UUID().uuidString)")
        defer { try? fm.removeItem(at: root) }
        let row = try? ViewerSelection.row(for: "<p>Grüße</p>\r\nx", in: root)
        Check.equal(row?.items.map(\.name), ["Auswahl.txt"], "one file"); Check.equal(row?.folder, nil, "and no folder")
        let file = (row?.items[0].url)!
        Check.equal(try? String(contentsOf: file, encoding: .utf8), "<p>Grüße</p>\nx", "UTF-8, unix line ends")
        Check.equal(ViewerSelection.owns(file, root: root), true, "ours"); Check.equal(ViewerSelection.owns(root.appendingPathExtension("x"), root: root), false, "a neighbour is not")
        Check.equal((try? ViewerSelection.row(for: " \n", in: root)) == nil, true, "blanks are no selection")
        // an attachment: placed among the selections, opened, and nothing new in the row
        let router = ViewerRouter(row: row!, services: FakeViewerServices(), page: { nil })
        nonisolated(unsafe) var opened: [URL] = []
        router.onOpen = { opened.append($0) }
        let ans = syncRun { await router.respond(path: "/w/0", query: "size=0&mtime=0&copy=Plan.csv&open=1", method: "POST", body: Data("a;b".utf8)) }
        Check.that(String(decoding: ans.body, as: UTF8.self).contains("\"ok\":true"), "an attachment opens")
        Check.equal(opened.map(\.lastPathComponent), ["Plan.csv"], "as a file of its own"); Check.equal(router.row.items.count, 1, "not in the row")
        Check.equal(opened.first.map { ViewerSelection.owns($0) }, true, "in the temporary folder"); Check.equal(opened.first.flatMap { try? Data(contentsOf: $0) }, Data("a;b".utf8), "with its bytes")
        if let u = opened.first { try? fm.removeItem(at: u.deletingLastPathComponent()) }
        _ = syncRun { await router.respond(path: "/w/0", query: "size=0&mtime=0&copy=..%2Fx&open=1", method: "POST", body: Data()) }
        Check.equal(opened.count, 1, "a path is no name")
        // saved elsewhere, with the mark of a download on it
        let out = root.appendingPathComponent("out"); try? fm.createDirectory(at: out, withIntermediateDirectories: true)
        setxattr(file.path, "com.apple.quarantine", "0081;0;x;", 9, 0, 0)
        let saved = try? ViewerEdit.write(url: file, size: 0, mtime: 0, body: Data("a".utf8), copy: "Auswahl.html", folder: out)
        Check.equal(saved?.path, out.appendingPathComponent("Auswahl.html").path, "the copy goes to the folder named")
        Check.equal(getxattr(saved?.path ?? "", "com.apple.quarantine", nil, 0, 0, 0), 9, "quarantine goes along")
        _ = try? ViewerSelection.row(for: "neu", in: root, now: Date().addingTimeInterval(90_000))
        Check.equal(fm.fileExists(atPath: file.path), false, "yesterday's selection is gone")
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
        Check.equal(DefaultsGroup.parse("all")?.count, 6, "all"); Check.equal(DefaultsGroup.parse("pdf"), [.pdf], "one group")
        Check.isNil(DefaultsGroup.parse("videos"), "unknown group")
        Check.that(DefaultsGroup.images.utis.first == "public.image" && DefaultsGroup.pdf.utis == ["com.adobe.pdf"], "table")
        // the concrete types too: Preview keeps public.jpeg when only public.image changes
        Check.that(DefaultsGroup.images.utis.contains("public.jpeg") && DefaultsGroup.images.utis.contains("public.heic")
                   && DefaultsGroup.sheets.utis.contains("org.openxmlformats.spreadsheetml.sheet.macroenabled"), "concrete types")
        Check.that(DefaultsGroup.mail.utis.contains("com.apple.mail.email"), "mails")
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

    Check.suite("viewer edit names and straighten math") {
        func free(_ taken: [String]) -> (String) -> Bool { { taken.contains($0) } }
        Check.equal(ViewerEdit.numbered("a.txt", exists: free([])), "a.txt", "free name stays")
        Check.equal(ViewerEdit.numbered("a.txt", exists: free(["a.txt"])), "a 2.txt", "second")
        Check.equal(ViewerEdit.numbered("a.txt", exists: free(["a.txt", "a 2.txt"])), "a 3.txt", "third")
        Check.equal(ViewerEdit.numbered("Makefile", exists: free(["Makefile"])), "Makefile 2", "no extension")
        Check.equal(ViewerEdit.duplicateName("Bild.jpg", exists: free([])), "Bild Kopie.jpg", "duplicate")
        Check.equal(ViewerEdit.duplicateName("Bild.jpg", exists: free(["Bild Kopie.jpg"])), "Bild Kopie 2.jpg", "duplicate twice")
        Check.equal(ViewerEdit.duplicateName("a.tar.gz", exists: free([])), "a.tar Kopie.gz", "last extension only")
        Check.that(ViewerEdit.validName("a b.txt") && !ViewerEdit.validName("a/b") && !ViewerEdit.validName("") && !ViewerEdit.validName("..") && !ViewerEdit.validName(" a"), "valid names")

        let s0 = ViewerImageSave.straightened(w: 300, h: 200, angle: 0)
        Check.that(abs(s0.w - 300) < 1e-9 && abs(s0.h - 200) < 1e-9, "no angle, no loss")
        let s = ViewerImageSave.straightened(w: 300, h: 200, angle: 10)
        Check.that(abs(s.w / s.h - 1.5) < 1e-9, "proportions kept")
        let a = 10 * Double.pi / 180
        let fitsW = s.w * cos(a) + s.h * sin(a), fitsH = s.w * sin(a) + s.h * cos(a)
        Check.that(fitsW <= 300 + 1e-6 && fitsH <= 200 + 1e-6, "inside the turned picture")
        Check.that(abs(fitsW - 300) < 1e-6 || abs(fitsH - 200) < 1e-6, "and as large as it gets")
        Check.that(abs(ViewerImageSave.straightened(w: 300, h: 200, angle: -10).w - s.w) < 1e-9, "counter-clockwise is the same size")
        Check.that(ViewerImageSave.straightened(w: 300, h: 200, angle: 45).w < s.w, "more angle, more loss")

        let p = ViewerImageSave.Params.parse(["rot": "90", "angle": "-3.5", "crop": "0.1,0.2,0.5,0.5", "max": "100", "copy": "1"])!
        Check.that(p.rot == 90 && p.angle == -3.5 && p.crop == [0.1, 0.2, 0.5, 0.5] && p.max == 100 && p.copy, "params")
        Check.equal(ViewerImageSave.Params.parse(["rot": "-90"])?.rot, 270, "negative rot")
        Check.isNil(ViewerImageSave.Params.parse(["rot": "45"]), "rot in quarter turns")
        Check.isNil(ViewerImageSave.Params.parse(["angle": "60"]), "angle range")
        Check.isNil(ViewerImageSave.Params.parse(["crop": "0.5,0.5,0.7,0.2"]), "crop inside the picture")
        Check.isNil(ViewerImageSave.Params.parse(["crop": "1,2"]), "crop has four numbers")
        Check.that(ViewerImageSave.Params.parse([:]) == ViewerImageSave.Params(), "defaults")
        let plan = ViewerImageSave.Plan(w: 300, h: 200, params: .init(rot: 90, angle: 0, crop: [0, 0, 1, 0.5], max: 100))
        Check.that(plan.turned == (200, 300) && plan.crop.w == 200 && plan.crop.h == 150, "turn and crop")
        Check.that(plan.out == (100, 75) && plan.scale == 0.5, "shrink: \(plan.out)")
    }

    Check.suite("viewer row changes") {
        let fm = FileManager.default
        let d = dir.appendingPathComponent("rowchange"); try! fm.createDirectory(at: d, withIntermediateDirectories: true)
        for n in ["a.txt", "b.txt", "c.txt", "b Kopie.txt"] { try! Data(n.utf8).write(to: d.appendingPathComponent(n)) }
        func u(_ n: String) -> URL { d.appendingPathComponent(n) }
        try! fm.removeItem(at: u("b Kopie.txt"))
        let folder = ViewerRow.make(urls: [u("b.txt")])!
        try! Data("copy".utf8).write(to: u("b Kopie.txt"))
        let added = folder.applying(.added(u("b Kopie.txt"), after: u("b.txt")))!
        Check.equal(added.items.map(\.name), ["a.txt", "b Kopie.txt", "b.txt", "c.txt"], "a folder row is listed again, in Finder's order")
        Check.equal(added.items[added.start].name, "b.txt", "and keeps showing the same file"); Check.that(added.folder != nil, "still the folder")
        let gone = added.applying(.removed(u("b.txt")))!
        Check.equal(gone.items.map(\.name), ["a.txt", "b Kopie.txt", "b.txt", "c.txt"], "the folder row is read from disk (the file is still there)")
        Check.equal(gone.items[gone.start].name, "c.txt", "the next file is shown after a removal")
        let set = ViewerRow.make(urls: [u("c.txt"), u("a.txt")])!
        let withCopy = set.applying(.added(u("b Kopie.txt"), after: u("c.txt")))!
        Check.equal(withCopy.items.map(\.name), ["c.txt", "b Kopie.txt", "a.txt"], "a set gains the copy after the original")
        Check.equal(withCopy.items[withCopy.start].name, "c.txt", "start stays"); Check.isNil(withCopy.folder, "no folder")
        let fewer = withCopy.applying(.removed(u("c.txt")))!
        Check.equal(fewer.items.map(\.name), ["b Kopie.txt", "a.txt"], "removed from a set"); Check.equal(fewer.start, 0, "the next file is shown")
        Check.isNil(ViewerRow.make(urls: [u("a.txt"), u("c.txt")])!.applying(.removed(u("a.txt")))?.applying(.removed(u("c.txt"))), "nothing left, no row")
        Check.equal(ViewerRow.make(urls: [u("a.txt"), u("c.txt")])!.applying(.renamed(from: u("a.txt"), to: u("c.txt")))?.items.count, 2, "rename keeps the order")
    }

    Check.suite("viewer write, copy, rename, duplicate (files)") {
        let fm = FileManager.default
        let d = dir.appendingPathComponent("edit"); try! fm.createDirectory(at: d, withIntermediateDirectories: true)
        let f = d.appendingPathComponent("Tabelle.csv")
        try! Data("a,b\n".utf8).write(to: f)
        try! fm.setAttributes([.posixPermissions: 0o640], ofItemAtPath: f.path)
        let fake = FakeViewerServices()
        let router = ViewerRouter(row: ViewerRow.make(urls: [f])!, services: fake) { nil }
        func json(_ r: ViewerResponse) -> [String: Any] { try! JSONSerialization.jsonObject(with: r.body) as! [String: Any] }
        func post(_ i: Int, _ q: String, _ body: String) -> [String: Any] { json(syncRun { await router.respond(path: "/w/\(i)", query: q, method: "POST", body: Data(body.utf8)) }) }
        func rowItems() -> [[String: Any]] { (json(syncRun { await router.respond(path: "/row", query: nil) })["items"] as! [[String: Any]]) }

        let it = rowItems()[0]
        Check.equal(it["w"] as? Bool, true, "a file in a writable folder is writable")
        Check.equal(syncRun { await router.respond(path: "/w/0", query: "size=1&mtime=1") }.status, 400, "a GET on /w is refused")
        let size = it["size"] as! Int, mtime = it["mtime"] as! Int
        let ok = post(0, "size=\(size)&mtime=\(mtime)", "a,b\nc,d\n")
        Check.that(ok["ok"] as? Bool == true && ok["i"] as? Int == 0 && ok["name"] as? String == "Tabelle.csv" && ok["size"] as? Int == 8, "replace answers i, name, size, mtime: \(ok)")
        Check.equal(try! String(contentsOf: f, encoding: .utf8), "a,b\nc,d\n", "the file has the new bytes")
        Check.equal((try! fm.attributesOfItem(atPath: f.path))[.posixPermissions] as? Int, 0o640, "permissions kept")
        Check.equal(try! fm.contentsOfDirectory(atPath: d.path).sorted(), ["Tabelle.csv"], "no temporary file left behind")
        let stale = post(0, "size=\(size)&mtime=\(mtime)", "late")
        Check.that(stale["ok"] as? Bool == false && stale["conflict"] as? Bool == true && stale["message"] as? String == "Die Datei wurde inzwischen geändert.", "an old size and mtime is a conflict")
        Check.equal(try! String(contentsOf: f, encoding: .utf8), "a,b\nc,d\n", "a conflict writes nothing")
        Check.equal(post(0, "size=\(ok["size"] as! Int)&mtime=\(ok["mtime"] as! Int)", "x")["ok"] as? Bool, true, "the answer's size and mtime match the next write")
        // somebody else writes after that
        let mine = rowItems()[0]
        try! Data("outside!".utf8).write(to: f)
        Check.equal(post(0, "size=\(mine["size"] as! Int)&mtime=\(mine["mtime"] as! Int)", "mine")["conflict"] as? Bool, true, "somebody else wrote: conflict")

        // copies never overwrite, and need no matching size or mtime
        let c1 = post(0, "size=0&mtime=0&copy=Tabelle%20Kopie.csv", "one")
        Check.that(c1["ok"] as? Bool == true && c1["name"] as? String == "Tabelle Kopie.csv", "copy: \(c1)")
        let c2 = post(0, "size=0&mtime=0&copy=Tabelle%20Kopie.csv", "two")
        Check.equal(c2["name"] as? String, "Tabelle Kopie 2.csv", "an existing name gets 2")
        Check.equal(post(0, "size=0&mtime=0&copy=Tabelle%20Kopie.csv", "three")["name"] as? String, "Tabelle Kopie 3.csv", "and 3")
        Check.equal(try! String(contentsOf: d.appendingPathComponent("Tabelle Kopie.csv"), encoding: .utf8), "one", "the first copy is untouched")
        Check.equal(try! String(contentsOf: f, encoding: .utf8), "outside!", "the original is untouched by copies")
        Check.equal(post(0, "size=0&mtime=0&copy=a%2Fb", "x")["ok"] as? Bool, false, "a copy name with a slash is refused")
        Check.equal(rowItems().map { $0["name"] as! String }.sorted(), ["Tabelle Kopie 2.csv", "Tabelle Kopie 3.csv", "Tabelle Kopie.csv", "Tabelle.csv"], "the row lists the copies")
        let c4 = post(0, "size=0&mtime=0&copy=Tabelle%20Kopie.csv", "four")
        Check.equal(rowItems()[c4["i"] as! Int]["name"] as? String, "Tabelle Kopie 4.csv", "the answer's i is the copy's index")
        Check.equal(post(9, "size=0&mtime=0", "x")["ok"] as? Bool, false, "no such file")

        // duplicate, rename in a second folder
        let d2 = dir.appendingPathComponent("dup"); try! fm.createDirectory(at: d2, withIntermediateDirectories: true)
        let g = d2.appendingPathComponent("Foto.jpg"); try! Data("j".utf8).write(to: g)
        let r2 = ViewerRouter(row: ViewerRow.make(urls: [g])!, services: fake) { nil }
        func act(_ n: String, _ q: String) -> [String: Any] { json(syncRun { await r2.respond(path: "/act/\(n)", query: q) }) }
        func names() -> [String] { (json(syncRun { await r2.respond(path: "/row", query: nil) })["items"] as! [[String: Any]]).map { $0["name"] as! String } }
        let d1 = act("duplicate", "i=\(names().firstIndex(of: "Foto.jpg")!)")
        Check.equal(names()[d1["i"] as! Int], "Foto Kopie.jpg", "duplicate answers the copy's index")
        _ = act("duplicate", "i=\(names().firstIndex(of: "Foto.jpg")!)")
        Check.equal(try! fm.contentsOfDirectory(atPath: d2.path).sorted(), ["Foto Kopie 2.jpg", "Foto Kopie.jpg", "Foto.jpg"], "Kopie, then Kopie 2")
        Check.equal(try! String(contentsOf: d2.appendingPathComponent("Foto Kopie.jpg"), encoding: .utf8), "j", "a duplicate has the bytes")

        let rn = act("rename", "i=\(names().firstIndex(of: "Foto.jpg")!)&name=Zebra.jpg")
        Check.that(rn["ok"] as? Bool == true && !fm.fileExists(atPath: g.path) && fm.fileExists(atPath: d2.appendingPathComponent("Zebra.jpg").path), "rename: \(rn)")
        Check.equal(names()[rn["i"] as! Int], "Zebra.jpg", "rename answers the new index (the order changed)")
        let kopie = names().firstIndex(of: "Foto Kopie.jpg")!
        let clash = act("rename", "i=\(kopie)&name=Zebra.jpg")
        Check.that(clash["ok"] as? Bool == false && clash["message"] as? String == "Diesen Namen gibt es hier schon.", "an existing name is refused")
        Check.equal(act("rename", "i=\(kopie)&name=a%2Fb")["ok"] as? Bool, false, "a slash is refused")
        Check.equal(act("rename", "i=\(kopie)&name=")["ok"] as? Bool, false, "an empty name is refused")
        Check.equal(act("rename", "i=99&name=x")["ok"] as? Bool, false, "no such file")
        Check.equal(act("rename", "i=\(kopie)&name=Foto%20Kopie.jpg")["ok"] as? Bool, true, "the same name is no clash")

        // read only: no w
        let ro = d.appendingPathComponent("Nur lesen.txt"); try! Data("r".utf8).write(to: ro)
        try! fm.setAttributes([.posixPermissions: 0o444], ofItemAtPath: ro.path)
        let rr = ViewerRouter(row: ViewerRow.make(urls: [ro])!, services: fake) { nil }
        let items = json(syncRun { await rr.respond(path: "/row", query: nil) })["items"] as! [[String: Any]]
        Check.equal(items.first { $0["name"] as? String == "Nur lesen.txt" }!["w"] as? Bool, false, "a read only file is not writable")
        try? fm.setAttributes([.posixPermissions: 0o644], ofItemAtPath: ro.path)
    }

    Check.suite("viewer imagesave") {
        let fm = FileManager.default
        let d = dir.appendingPathComponent("img"); try! fm.createDirectory(at: d, withIntermediateDirectories: true)
        // 300x200, a red square top left on blue, with a user comment in the Exif metadata
        func make(_ name: String, orientation: Int = 1) -> URL {
            let ctx = CGContext(data: nil, width: 300, height: 200, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
            ctx.setFillColor(CGColor(red: 0, green: 0, blue: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: 300, height: 200))
            ctx.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 1)); ctx.fill(CGRect(x: 0, y: 100, width: 100, height: 100))   // y up: top left
            let u = d.appendingPathComponent(name)
            let dst = CGImageDestinationCreateWithURL(u as CFURL, UTType.jpeg.identifier as CFString, 1, nil)!
            let props: [CFString: Any] = [kCGImagePropertyOrientation: orientation, kCGImagePropertyExifDictionary: [kCGImagePropertyExifUserComment: "Hallo"],
                                          kCGImageDestinationLossyCompressionQuality: 0.95]
            CGImageDestinationAddImage(dst, ctx.makeImage()!, props as CFDictionary); CGImageDestinationFinalize(dst)
            return u
        }
        func info(_ u: URL) -> (w: Int, h: Int, orientation: Int?, comment: String?) {
            let src = CGImageSourceCreateWithURL(u as CFURL, nil)!
            let p = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as! [CFString: Any]
            let ex = p[kCGImagePropertyExifDictionary] as? [CFString: Any]
            return (p[kCGImagePropertyPixelWidth] as! Int, p[kCGImagePropertyPixelHeight] as! Int, p[kCGImagePropertyOrientation] as? Int, ex?[kCGImagePropertyExifUserComment] as? String)
        }
        /// the colour at (x, y) of the picture as it is drawn (orientation applied)
        func pixel(_ u: URL, _ x: Int, _ y: Int) -> (Int, Int, Int) {
            let cg = ViewerImageSave.decode(CGImageSourceCreateWithURL(u as CFURL, nil)!)!
            let ctx = CGContext(data: nil, width: cg.width, height: cg.height, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
            let px = ctx.data!.assumingMemoryBound(to: UInt8.self); let o = y * ctx.bytesPerRow + x * 4
            return (Int(px[o]), Int(px[o + 1]), Int(px[o + 2]))
        }
        func isRed(_ c: (Int, Int, Int)) -> Bool { c.0 > 200 && c.2 < 60 }
        func isBlue(_ c: (Int, Int, Int)) -> Bool { c.2 > 200 && c.0 < 60 }
        typealias P = ViewerImageSave.Params

        let a = make("a.jpg")
        Check.that(isRed(pixel(a, 10, 10)) && isBlue(pixel(a, 250, 150)), "the test picture: red top left")
        Check.that(try! ViewerImageSave.run(url: a, params: P(rot: 90)) == a, "a replace writes the original")
        let i1 = info(a)
        Check.that(i1.w == 200 && i1.h == 300, "rot 90 swaps the dimensions: \(i1)")
        Check.equal(i1.orientation ?? 1, 1, "orientation 1"); Check.equal(i1.comment, "Hallo", "the Exif metadata is kept")
        Check.that(isRed(pixel(a, 190, 10)) && isBlue(pixel(a, 10, 10)), "clockwise: the red corner went top right")
        Check.equal(try! fm.contentsOfDirectory(atPath: d.path).filter { $0.hasPrefix(".") }, [], "no temporary file left")

        let b = make("b.jpg", orientation: 6)      // stored 300x200, shown turned: 200x300
        _ = try! ViewerImageSave.run(url: b, params: P())
        Check.that(info(b).w == 200 && info(b).h == 300 && (info(b).orientation ?? 1) == 1, "the EXIF orientation is applied, then reset: \(info(b))")

        let c = make("c.jpg")
        _ = try! ViewerImageSave.run(url: c, params: P(max: 100))
        Check.that(info(c).w == 100 && info(c).h == 67, "max shrinks the longest side: \(info(c))")

        let e = make("e.jpg")
        _ = try! ViewerImageSave.run(url: e, params: P(crop: [0, 0, 0.5, 0.5]))
        Check.that(info(e).w == 150 && info(e).h == 100 && isRed(pixel(e, 10, 10)) && isRed(pixel(e, 90, 90)) && isBlue(pixel(e, 120, 90)), "crop by fractions: \(info(e))")

        let st = make("st.jpg")
        _ = try! ViewerImageSave.run(url: st, params: P(angle: 8))
        let ps = ViewerImageSave.Plan(w: 300, h: 200, params: P(angle: 8))
        Check.that(info(st).w == ps.out.w && info(st).h == ps.out.h && ps.out.w < 300 && ps.out.w > 240, "straightening crops the corners: \(info(st))")
        let sw = info(st).w, sh = info(st).h
        let corners = [(1, 1), (sw - 2, 1), (1, sh - 2), (sw - 2, sh - 2)].map { pixel(st, $0.0, $0.1) }
        Check.that(corners.allSatisfy { $0.0 + $0.1 + $0.2 > 150 }, "no empty (black) corner: \(corners)")

        let k = make("k.jpg")
        let kc = try! ViewerImageSave.run(url: k, params: P(copy: true))
        Check.equal(kc.lastPathComponent, "k Kopie.jpg", "copy=1 writes a copy"); Check.equal(info(k).w, 300, "and leaves the original")
        Check.equal(try! ViewerImageSave.run(url: k, params: P(rot: 90, copy: true)).lastPathComponent, "k Kopie 2.jpg", "a second copy is numbered")

        // a format ImageIO cannot write (simulated by an empty list of writable types): a copy as <stem>.jpg, .png with alpha
        let u = make("u.jpg")
        Check.equal(try! ViewerImageSave.run(url: u, params: P(), writable: []).lastPathComponent, "u 2.jpg", "its own name is taken, so the copy is numbered")
        let other = make("w.jpg"); let raw = d.appendingPathComponent("w.xyz"); try! fm.moveItem(at: other, to: raw)
        Check.equal(try! ViewerImageSave.run(url: raw, params: P(), writable: []).lastPathComponent, "w.jpg", "<stem>.jpg")
        Check.that(fm.fileExists(atPath: raw.path), "the original is kept")
        let png = d.appendingPathComponent("alpha.xyz")
        do {
            let ctx = CGContext(data: nil, width: 40, height: 30, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
            ctx.setFillColor(CGColor(red: 1, green: 0, blue: 0, alpha: 0.5)); ctx.fill(CGRect(x: 0, y: 0, width: 20, height: 30))
            let dst = CGImageDestinationCreateWithURL(png as CFURL, UTType.png.identifier as CFString, 1, nil)!
            CGImageDestinationAddImage(dst, ctx.makeImage()!, nil); CGImageDestinationFinalize(dst)
        }
        Check.equal(try! ViewerImageSave.run(url: png, params: P(), writable: []).lastPathComponent, "alpha.png", "alpha: a PNG")
        Check.isNil(try? ViewerImageSave.run(url: d.appendingPathComponent("nope.jpg"), params: P()), "a missing file fails")

        // through the router
        let router = ViewerRouter(row: ViewerRow.make(urls: [make("r.jpg")])!, services: FakeViewerServices()) { nil }
        func act(_ q: String) -> [String: Any] { try! JSONSerialization.jsonObject(with: syncRun { await router.respond(path: "/act/imagesave", query: q) }.body) as! [String: Any] }
        let at = router.row.items.firstIndex { $0.name == "r.jpg" }!
        Check.equal(act("i=\(at)&rot=90&crop=0,0,1,1&angle=0&max=0&copy=0")["ok"] as? Bool, true, "the act answers ok")
        Check.equal(info(d.appendingPathComponent("r.jpg")).w, 200, "and rotated the file")
        let cp = act("i=\(at)&rot=0&copy=1")
        Check.that(cp["ok"] as? Bool == true && router.row.items[cp["i"] as! Int].name == "r Kopie.jpg", "copy=1 answers the copy's index: \(cp)")
        Check.equal(act("i=\(at)&rot=33")["ok"] as? Bool, false, "bad values are refused")
    }
}
