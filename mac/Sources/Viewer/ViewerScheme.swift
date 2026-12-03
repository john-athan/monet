import AppKit
import WebKit
import ImageIO
import PDFKit
import QuickLookThumbnailing
import UniformTypeIdentifiers

/// `monet-file://viewer/...`: the page's origin. Every request goes to the ViewerRouter in a task that
/// `stop` cancels; nothing is answered to a task WebKit has stopped.
@MainActor
final class ViewerSchemeHandler: NSObject, WKURLSchemeHandler {
    static let scheme = "monet-file"
    private let router: ViewerRouter
    private var running: [ObjectIdentifier: Task<Void, Never>] = [:]

    init(router: ViewerRouter) { self.router = router }

    func webView(_ webView: WKWebView, start task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        let req = task.request
        let url = req.url
        let router = self.router
        let work = Task { [weak self] in
            let resp: ViewerResponse
            if let url, let c = URLComponents(url: url, resolvingAgainstBaseURL: false) {
                let method = req.httpMethod ?? "GET"
                // The body of a fetch() POST arrives as httpBody (checked up to 40 MB) or, for streams, as httpBodyStream.
                let body: Data? = method == "POST" ? await Task.detached { ViewerSchemeHandler.body(of: req) }.value : nil
                resp = await router.respond(path: c.percentEncodedPath.removingPercentEncoding ?? c.path, query: c.percentEncodedQuery,
                                            method: method, body: body)
            } else {
                resp = ViewerResponse(status: 400, headers: ["Content-Type": "text/plain"], body: Data())
            }
            guard !Task.isCancelled, let self, self.running[id] != nil else { return }
            self.running[id] = nil
            let h = HTTPURLResponse(url: url ?? URL(string: "monet-file://viewer/")!, statusCode: resp.status, httpVersion: "HTTP/1.1", headerFields: resp.headers)!
            task.didReceive(h)
            task.didReceive(resp.body)
            task.didFinish()
        }
        running[id] = work
    }

    nonisolated static func body(of req: URLRequest) -> Data {
        if let d = req.httpBody { return d }
        guard let s = req.httpBodyStream else { return Data() }
        s.open(); defer { s.close() }
        var out = Data(); var buf = [UInt8](repeating: 0, count: 1 << 18)
        while true {
            let n = s.read(&buf, maxLength: buf.count)
            if n <= 0 { break }
            out.append(buf, count: n)
        }
        return out
    }

    func webView(_ webView: WKWebView, stop task: any WKURLSchemeTask) {
        let id = ObjectIdentifier(task)
        running[id]?.cancel()
        running[id] = nil
    }

    func cancelAll() {
        for t in running.values { t.cancel() }
        running = [:]
    }
}

/// The window side of the actions, called on the main actor.
@MainActor
protocol ViewerActionHandler: AnyObject {
    func handleAction(name: String, i: Int?, params: [String: String]) async -> [String: Any]
}

/// ImageIO, Quick Look thumbnails and PDFKit. One instance per window; its PDF documents stay open.
final class SystemViewerServices: ViewerServices, @unchecked Sendable {
    private let handlerBox = HandlerBox()
    var handler: ViewerActionHandler? { get { handlerBox.value } set { handlerBox.value = newValue } }

    private final class HandlerBox: @unchecked Sendable {
        private let lock = NSLock()
        private weak var v: ViewerActionHandler?
        var value: ViewerActionHandler? { get { lock.lock(); defer { lock.unlock() }; return v } set { lock.lock(); v = newValue; lock.unlock() } }
    }

    // MARK: images

    func image(url: URL, width: Int) async -> (mime: String, data: Data)? {
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), CGImageSourceGetCount(src) > 0 else { return nil }
        var longest = width
        if let p = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
           let pw = p[kCGImagePropertyPixelWidth] as? Int, let ph = p[kCGImagePropertyPixelHeight] as? Int {
            longest = min(width, max(pw, ph))     // never larger than the file itself
        }
        let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                     kCGImageSourceThumbnailMaxPixelSize: longest,
                                     kCGImageSourceCreateThumbnailWithTransform: true,
                                     kCGImageSourceShouldCacheImmediately: true]
        guard let cg = CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary) else { return nil }
        return Self.encode(cg)
    }

    /// JPEG at 0.85, PNG when the picture has alpha.
    static func encode(_ cg: CGImage) -> (mime: String, data: Data)? {
        let alpha = ![CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(cg.alphaInfo)
        let out = NSMutableData()
        let type = alpha ? UTType.png : UTType.jpeg
        guard let dst = CGImageDestinationCreateWithData(out, type.identifier as CFString, 1, nil) else { return nil }
        let props: [CFString: Any] = alpha ? [:] : [kCGImageDestinationLossyCompressionQuality: 0.85]
        CGImageDestinationAddImage(dst, cg, props as CFDictionary)
        guard CGImageDestinationFinalize(dst) else { return nil }
        return (alpha ? "image/png" : "image/jpeg", out as Data)
    }

    // MARK: thumbnails

    private let thumbCache = NSCache<NSString, NSData>()
    private let thumbMime = NSCache<NSString, NSString>()

    func thumb(url: URL, width: Int) async -> (mime: String, data: Data)? {
        let mtime = ((try? url.resourceValues(forKeys: [.contentModificationDateKey]).contentModificationDate) ?? .distantPast).timeIntervalSince1970
        let key = "\(url.path)|\(mtime)|\(width)" as NSString
        if let d = thumbCache.object(forKey: key), let m = thumbMime.object(forKey: key) { return (m as String, d as Data) }
        let req = QLThumbnailGenerator.Request(fileAt: url, size: CGSize(width: width, height: width), scale: 1, representationTypes: .thumbnail)
        let cg: CGImage? = await withCheckedContinuation { cont in
            QLThumbnailGenerator.shared.generateBestRepresentation(for: req) { rep, _ in cont.resume(returning: rep?.cgImage) }
        }
        guard let cg, let r = Self.encode(cg) else { return nil }
        thumbCache.setObject(r.data as NSData, forKey: key)
        thumbMime.setObject(r.mime as NSString, forKey: key)
        return r
    }

    // MARK: PDF

    private let pdfQueue = DispatchQueue(label: "dev.kaleve.monet.viewer.pdf")
    private var docs: [String: PDFDocument] = [:]      // only touched on pdfQueue

    private func document(_ url: URL) -> PDFDocument? {      // on pdfQueue
        if let d = docs[url.path] { return d }
        guard let d = PDFDocument(url: url), !d.isLocked, d.pageCount > 0 else { return nil }
        if docs.count >= 6, let k = docs.keys.first { docs[k] = nil }
        docs[url.path] = d
        return d
    }

    private func onPdf<T>(_ body: @escaping () -> T) async -> T {
        await withCheckedContinuation { c in pdfQueue.async { c.resume(returning: body()) } }
    }

    func pdfPages(url: URL) async -> [[Double]]? {
        await onPdf { [self] in
            guard let d = document(url) else { return nil }
            return (0..<d.pageCount).map { i in
                guard let p = d.page(at: i) else { return [612, 792] }
                let b = p.bounds(for: .cropBox)
                return p.rotation % 180 == 0 ? [Double(b.width), Double(b.height)] : [Double(b.height), Double(b.width)]
            }
        }
    }

    func pdfPage(url: URL, page: Int, width: Int) async -> Data? {
        await onPdf { [self] in
            guard let d = document(url), page >= 0, page < d.pageCount, let p = d.page(at: page) else { return nil }
            let b = p.bounds(for: .cropBox)
            let rotated = p.rotation % 180 != 0
            let pw = rotated ? b.height : b.width, ph = rotated ? b.width : b.height
            guard pw > 0, ph > 0 else { return nil }
            let h = max(1, Int((CGFloat(width) * ph / pw).rounded()))
            guard let ctx = CGContext(data: nil, width: width, height: h, bitsPerComponent: 8, bytesPerRow: 0,
                                      space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return nil }
            ctx.setFillColor(CGColor(gray: 1, alpha: 1))
            ctx.fill(CGRect(x: 0, y: 0, width: width, height: h))
            // Drawn straight into the bitmap and sent as JPEG: the NSImage detour and a PNG of a 3000 px page cost ~700 ms.
            let scale = CGFloat(width) / pw
            ctx.scaleBy(x: scale, y: scale)
            p.draw(with: .cropBox, to: ctx)
            guard let out = ctx.makeImage() else { return nil }
            let data = NSMutableData()
            guard let dst = CGImageDestinationCreateWithData(data, UTType.jpeg.identifier as CFString, 1, nil) else { return nil }
            CGImageDestinationAddImage(dst, out, [kCGImageDestinationLossyCompressionQuality: 0.9] as CFDictionary)
            return CGImageDestinationFinalize(dst) ? data as Data : nil
        }
    }

    // MARK: actions

    func act(name: String, i: Int?, params: [String: String]) async -> [String: Any] {
        guard let h = handler else { return ["ok": false] }
        return await h.handleAction(name: name, i: i, params: params)
    }
}
