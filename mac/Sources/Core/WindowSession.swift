import CryptoKit
import Foundation

/// The library window's own session (app/docs/accounts.md, "A device's own window"). macOS lets a web view use passkeys
/// only in apps signed by the domain's owner, so the window asks the server with the device token, a person approves
/// that one request with their passkey in a browser, and the window gets a browser session as a cookie.
struct WindowRequest: Equatable {
    let token: String
    let link: URL
    let expiresAt: Date

    /// The link is opened in the browser, so it has to be a page of the paired server and nothing else.
    static func parse(_ d: Data, base: URL) -> WindowRequest? {
        guard let o = (try? JSONSerialization.jsonObject(with: d)) as? [String: Any],
              let t = o["token"] as? String, !t.isEmpty,
              let s = o["link"] as? String, let u = URL(string: s), LibraryLink.sameOrigin(u, base),
              let ms = (o["expiresAt"] as? NSNumber)?.doubleValue else { return nil }
        return WindowRequest(token: t, link: u, expiresAt: Date(timeIntervalSince1970: ms / 1000))
    }
}

/// Where a link of the library page goes.
enum LibraryLink {
    enum Target: Equatable { case here, outside, nowhere }

    static func sameOrigin(_ a: URL, _ b: URL) -> Bool {
        func port(_ u: URL) -> Int { u.port ?? (u.scheme == "http" ? 80 : 443) }
        return a.scheme?.lowercased() == b.scheme?.lowercased() && a.host?.lowercased() == b.host?.lowercased() && port(a) == port(b)
    }

    /// Whether an origin as WebKit names it (port 0: the scheme's own) is the paired server.
    static func isServer(scheme: String, host: String, port: Int, _ base: URL) -> Bool {
        // compared part by part: URLComponents stops the program when a scheme is not one
        func own(_ scheme: String?) -> Int { scheme?.lowercased() == "http" ? 80 : 443 }
        return !host.isEmpty && scheme.lowercased() == base.scheme?.lowercased() && host.lowercased() == base.host?.lowercased()
            && (port > 0 ? port : own(scheme)) == (base.port ?? own(base.scheme))
    }

    /// The window shows the paired server and nothing else. Web and mail links go to their own apps; any other scheme
    /// is dropped, so a page cannot start programs.
    static func target(_ u: URL, base: URL) -> Target {
        switch u.scheme?.lowercased() {
        case "http", "https": return sameOrigin(u, base) ? .here : .outside
        case "about", "blob": return .here
        case "mailto", "tel": return .outside
        default: return .nowhere
        }
    }

    /// The page the web app shows when its session is over (client/App.svelte).
    static func signedOut(_ u: URL?) -> Bool { u?.path == "/login" }

    /// One web view store per settings folder, the same at every start: a test's MONET_HOME never sees the real session.
    static func storeID(home: URL) -> UUID {
        let h = Array(SHA256.hash(data: Data(home.standardizedFileURL.path.utf8)))
        return UUID(uuid: (h[0], h[1], h[2], h[3], h[4], h[5], h[6], h[7], h[8], h[9], h[10], h[11], h[12], h[13], h[14], h[15]))
    }

    /// "Bild.jpg", then "Bild 2.jpg": a download never replaces a file.
    static func freeName(_ name: String, in dir: URL, exists: (URL) -> Bool = { FileManager.default.fileExists(atPath: $0.path) }) -> URL {
        // the name comes from the server's answer: only its last component, never a hidden file
        var clean = (name.replacingOccurrences(of: "/", with: "-") as NSString).lastPathComponent
        while clean.hasPrefix(".") { clean.removeFirst() }
        if clean.isEmpty { clean = "Datei" }
        let ext = (clean as NSString).pathExtension, stem = (clean as NSString).deletingPathExtension
        var u = dir.appendingPathComponent(clean), n = 2
        while exists(u) { u = dir.appendingPathComponent(ext.isEmpty ? "\(stem) \(n)" : "\(stem) \(n).\(ext)"); n += 1 }
        return u
    }
}

extension Api {
    /// POST /api/devices/window: asks for a window; the answer names the page that approves it.
    func askWindow() async throws -> WindowRequest {
        let (d, h) = try await send(request("POST", "/api/devices/window"))
        try check(d, h)
        guard let w = WindowRequest.parse(d, base: base) else { throw ApiError(status: h.statusCode, message: "no window request in answer") }
        return w
    }

    /// The session's cookie once somebody approved the request, nil while it waits.
    func claimWindow(_ w: WindowRequest) async throws -> HTTPCookie? {
        let (d, h) = try await send(request("POST", "/api/devices/window/claim", json: ["token": w.token]))
        try check(d, h)
        return h.statusCode == 202 ? nil : try cookie(from: h)
    }

    /// Ends the window's session on the server; the cookie is all it needs.
    func endWindow(_ c: HTTPCookie) async {
        var r = URLRequest(url: base.appendingPathComponent("api/auth/logout"))
        r.httpMethod = "POST"
        r.setValue("\(c.name)=\(c.value)", forHTTPHeaderField: "Cookie")
        var o = "\(base.scheme ?? "https")://\(base.host ?? "")"
        if let p = base.port { o += ":\(p)" }
        r.setValue(o, forHTTPHeaderField: "Origin")
        r.timeoutInterval = 10
        _ = try? await send(r)
    }
}
