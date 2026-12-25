import Foundation

enum Paths {
    /// A second Monet beside the real one, for a test: its own folder, and its token in a file there.
    static var isTest: Bool { !(ProcessInfo.processInfo.environment["MONET_HOME"] ?? "").isEmpty }
    /// Application Support/Monet, or $MONET_HOME (tests).
    static var home: URL {
        if let h = ProcessInfo.processInfo.environment["MONET_HOME"], !h.isEmpty { return URL(fileURLWithPath: h) }
        return FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
            .appendingPathComponent("Monet", isDirectory: true)
    }
}

struct FolderSource: Codable, Equatable, Identifiable {
    var path: String
    var enabled: Bool = true
    var id: String { path }
    var name: String { (path as NSString).lastPathComponent }
}

/// Plain settings. Nothing secret: the token is in the Keychain.
struct Config: Codable, Equatable {
    /// Empty until pairing names one: the app knows no server of its own (anyone can install it from the tap).
    var serverURL: String = ""
    var deviceId: String?
    var folders: [FolderSource] = []
    var photosEnabled = false
    var paused = false
    var archivePath: String?
    var archiveLast: Date?
    var mediaArchive: Bool?
    var privateSources: [PrivateSource]?
    /// The owner's style as the server last said it, so the panel wears it from the first frame.
    var theme: String?

    static func load(from url: URL) -> Config {
        guard let d = try? Data(contentsOf: url) else { return Config() }
        let dec = JSONDecoder(); dec.dateDecodingStrategy = .iso8601
        return (try? dec.decode(Config.self, from: d)) ?? Config()
    }

    /// Upload and download permissions belong to one account, even when the
    /// replacement server has the same URL or reuses its numeric device id.
    func disconnected() -> Config { Config(serverURL:serverURL, paused:paused) }

    @discardableResult
    func save(to url: URL) -> Bool {
        let enc = JSONEncoder(); enc.dateEncodingStrategy = .iso8601; enc.outputFormatting = [.prettyPrinted, .sortedKeys]
        do {
            let d = try enc.encode(self)
            try FileManager.default.createDirectory(at: url.deletingLastPathComponent(), withIntermediateDirectories: true)
            try d.write(to: url, options: .atomic)
            return true
        } catch { return false }
    }
}
