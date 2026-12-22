import AppKit

struct ViewArgs: Equatable {
    var snapshot: String?
    var size = CGSize(width: 1280, height: 800)
    var keys: [String] = []
    var style: String?
    var files: [String] = []

    /// `[--snapshot out.png] [--size WxH] [--keys k1,k2] [--style s] <files...>`; nil when it does not parse.
    static func parse(_ a: [String]) -> ViewArgs? {
        var r = ViewArgs(); var i = 0
        while i < a.count {
            switch a[i] {
            case "--snapshot", "--size", "--keys", "--style":
                guard i + 1 < a.count else { return nil }
                let v = a[i + 1]
                if a[i] == "--snapshot" { r.snapshot = v }
                else if a[i] == "--style" { r.style = v }
                else if a[i] == "--keys" { r.keys = v.split(separator: ",").map(String.init) }
                else {
                    let p = v.lowercased().split(separator: "x").compactMap { Double($0) }
                    guard p.count == 2, p[0] >= 100, p[1] >= 100 else { return nil }
                    r.size = CGSize(width: p[0], height: p[1])
                }
                i += 2
            default:
                if a[i].hasPrefix("--") { return nil }
                r.files.append(a[i]); i += 1
            }
        }
        return r.files.isEmpty ? nil : r
    }
}

/// `monet view`: a viewer without the backup engine. Never returns while windows are open; exits itself.
func runViewCLI(_ args: [String]) -> Int32 {
    guard let a = ViewArgs.parse(args) else {
        FileHandle.standardError.write(Data("usage: monet view [--snapshot out.png] [--size WxH] [--keys k1,k2,...] [--style s] <files...|->\n".utf8))
        return 2
    }
    let urls = a.files.map { URL(fileURLWithPath: $0).standardizedFileURL }
    let snapshot = a.snapshot != nil
    return MainActor.assumeIsolated {
        let app = NSApplication.shared
        app.setActivationPolicy(snapshot ? .accessory : .regular)
        let cfg = Config.load(from: Paths.home.appendingPathComponent("config.json"))
        let style = a.style ?? Styles.of(cfg.theme).key
        // A snapshot never uploads; otherwise a token that exists is used.
        let api: Api? = {
            guard !snapshot, let token = KeychainTokenStore().load(), let base = ServerURL.normalize(cfg.serverURL) else { return nil }
            return Api(base: base, token: token)
        }()
        let host = ViewerHost(env: .init(style: { style }, api: { api }))
        host.managesApp = !snapshot
        host.onAllClosed = { exit(0) }
        var o = ViewerWindow.Options(); o.style = style; o.size = a.size; o.offscreen = snapshot; o.logActions = snapshot
        // `pbpaste | monet view -`: the text itself, shown as what it is
        let piped = a.files == ["-"]
        let text = piped ? String(decoding: FileHandle.standardInput.readDataToEndOfFile(), as: UTF8.self) : ""
        guard let w = piped ? host.open(selection: text, options: o) : host.open(urls: urls, options: o) else {
            FileHandle.standardError.write(Data("error: no viewable file\n".utf8)); return 1
        }
        if let out = a.snapshot {
            Task { @MainActor in
                var waited = 0
                while !w.isReady && waited < 150 { try? await Task.sleep(nanoseconds: 100_000_000); waited += 1 }
                guard w.isReady else { FileHandle.standardError.write(Data("error: the page did not report ready in 15 s\n".utf8)); exit(1) }
                for k in a.keys { w.sendKey(k); try? await Task.sleep(nanoseconds: 400_000_000) }
                try? await Task.sleep(nanoseconds: 300_000_000)
                let img: NSImage? = await withCheckedContinuation { c in w.webView.takeSnapshot(with: nil) { i, _ in c.resume(returning: i) } }
                guard let tiff = img?.tiffRepresentation, let png = NSBitmapImageRep(data: tiff)?.representation(using: .png, properties: [:]) else {
                    FileHandle.standardError.write(Data("error: no snapshot\n".utf8)); exit(1)
                }
                do { try png.write(to: URL(fileURLWithPath: out)) } catch { FileHandle.standardError.write(Data("error: \(error)\n".utf8)); exit(1) }
                let t = try? await w.webView.evaluateJavaScript("JSON.stringify(window.monetViewer && monetViewer.timings || null)")
                print((t as? String) ?? "null")
                exit(0)
            }
        }
        app.run()
        return 0
    }
}
