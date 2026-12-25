import Foundation

/// Headless commands for tests, so the sync pipeline can be driven without the menu bar UI:
///   monet sync    --home DIR --server URL [--code CODE] --folder PATH [--folder PATH]... [--ocr-seconds N]
///   monet archive --home DIR --server URL --dir PATH
/// They keep the token in DIR/token (never in the Keychain), print one JSON line and exit.
/// Returns nil when the arguments are not a CLI invocation (the normal menu bar start).
func runCLI(_ argv: [String]) -> Int32? {
    if argv.first == "view" { return runViewCLI(Array(argv.dropFirst())) }
    if argv.first == "defaults" { return runDefaultsCLI(Array(argv.dropFirst())) }
    let offline = ["snapshots","verify","restore","entries"]
    guard let cmd = argv.first, offline.contains(cmd) || ["sync","archive","inspect"].contains(cmd) else { return nil }
    var opts: [String: [String]] = [:]
    var i = 1
    while i + 1 < argv.count, argv[i].hasPrefix("--") { opts[argv[i], default: []].append(argv[i + 1]); i += 2 }
    if cmd == "inspect" {
        do {
            guard let path = opts["--private"]?.first else { throw CocoaError(.fileNoSuchFile) }
            let dir = opts["--dir"]?.first.map { URL(fileURLWithPath:$0) }
            let result = try PrivateSource(path:path).inspect(archive:dir,media:opts["--folder"] ?? [])
            print(String(decoding:try JSONEncoder().encode(result),as:UTF8.self))
            return 0
        } catch {
            FileHandle.standardError.write(Data("inspect --private PATH [--dir ARCHIVE] [--folder MEDIA]\n".utf8))
            return 1
        }
    }
    if offline.contains(cmd) {
        do {
            var allowed = ["--dir"]
            if cmd != "snapshots" { allowed.append("--point") }
            if cmd == "verify" || cmd == "restore" { allowed.append("--only") }
            if cmd == "restore" { allowed.append("--to") }
            guard i == argv.count, opts.allSatisfy({ allowed.contains($0.key) && $0.value.count == 1 }),
                  let dir = opts["--dir"]?.first, !dir.isEmpty else { throw CocoaError(.fileNoSuchFile) }
            let root = URL(fileURLWithPath: dir)
            let (points,unreadable) = try ReplicaVault.inventory(root)
            if unreadable > 0 {
                FileHandle.standardError.write(Data("Verzeichnisse nicht lesbar: \(unreadable)\n".utf8))
            }
            if cmd == "snapshots" {
                print(String(decoding: try JSONEncoder().encode(points), as: UTF8.self))
                return 0
            }
            guard let point = points.first(where: { $0.digest == opts["--point"]?.first }) else { throw CocoaError(.fileNoSuchFile) }
            let only = opts["--only"]?.first
            if cmd == "entries" {
                let rows = try ReplicaVault.contents(root:root,point:point)
                print(String(decoding:try JSONEncoder().encode(rows),as:UTF8.self))
            } else if cmd == "verify" {
                let result = try ReplicaVault.verify(root:root,point:point,only:only)
                print(String(decoding:try JSONEncoder().encode(result),as:UTF8.self))
                if result.failed > 0 { return 1 }
            } else {
                guard let path = opts["--to"]?.first, !path.isEmpty else { throw CocoaError(.fileNoSuchFile) }
                let n = try ReplicaVault.restore(root: root, point: point, destination: URL(fileURLWithPath: path), only:only)
                print("{\"restored\":\(n)}")
            }
            return 0
        } catch {
            let help = "snapshots --dir ARCHIVE | entries|verify|restore --dir ARCHIVE --point HASH [--only EXACT_PATH] [--to NEW_FOLDER]"
            FileHandle.standardError.write(Data("\(help)\n\(error.localizedDescription)\n".utf8))
            return 1
        }
    }
    guard let home = opts["--home"]?.first, let server = opts["--server"]?.first, let base = ServerURL.normalize(server) else {
        FileHandle.standardError.write(Data("usage: monet sync|archive --home DIR --server URL ...\n".utf8)); return 2
    }
    setenv("MONET_HOME", home, 1)
    let tokens = FileTokenStore(url: URL(fileURLWithPath: home).appendingPathComponent("token"))
    let sem = DispatchSemaphore(value: 0)
    var code: Int32 = 0
    Task.detached {
        defer { sem.signal() }
        do {
            if tokens.load() == nil {
                guard let c = opts["--code"]?.first, let norm = PairingCode.normalize(c) else { throw CocoaError(.userCancelled) }
                let r = try await Api(base: base, token: nil).claim(code: norm, name: "monet-test")
                _ = tokens.save(r.token)
            }
            let api = Api(base: base, token: tokens.load())
            let store = try StateStore(path: URL(fileURLWithPath: home).appendingPathComponent("state.sqlite").path)
            let gate = RunGate { nil }
            var out: [String: Any] = [:]
            if cmd == "sync" {
                let p = Pipeline(api: api, store: store, gate: gate) { _ in }
                var tot = Pipeline.Report()
                for f in opts["--folder"] ?? [] {
                    let r = await p.syncFolder(f)
                    tot.files += r.files; tot.hashed += r.hashed; tot.uploaded += r.uploaded; tot.alreadyThere += r.alreadyThere; tot.failed += r.failed
                }
                let worker = OcrWorker(api: api, store: store, gate: gate)
                var posted = 0
                let deadline = Date().addingTimeInterval(Double(opts["--ocr-seconds"]?.first ?? "60") ?? 60)
                var idle = 0
                while Date() < deadline && idle < 3 {
                    let n = await worker.runOnce()
                    posted += n
                    if n == 0 { idle += 1; try? await Task.sleep(nanoseconds: 1_000_000_000) } else { idle = 0 }
                }
                out = ["files": tot.files, "hashed": tot.hashed, "uploaded": tot.uploaded, "alreadyThere": tot.alreadyThere,
                       "failed": tot.failed, "ocrPosted": posted]
            } else {
                guard let dir = opts["--dir"]?.first else { throw CocoaError(.userCancelled) }
                var published = 0
                if let path = opts["--private"]?.first {
                    guard let key = opts["--id"]?.first else { throw CocoaError(.fileReadInvalidFileName) }
                    _ = try await PrivateSource(path: path, id: key).publish(api: api, archive: URL(fileURLWithPath:dir), gate: gate)
                    published = 1
                }
                let r = try await ArchiveCopier.run(api: api, store: store, root: URL(fileURLWithPath: dir), gate: gate,
                    adopt: opts["--adopt"]?.first == "yes", mediaArchive: opts["--photos"]?.first != "no")
                out = ["copied": r.copied, "skipped": r.skipped, "failed": r.failed, "snapshots": r.snapshots, "published": published]
            }
            let d = try JSONSerialization.data(withJSONObject: out, options: [.sortedKeys])
            print(String(data: d, encoding: .utf8)!)
        } catch {
            FileHandle.standardError.write(Data("error: \(error)\n".utf8)); code = 1
        }
    }
    sem.wait()
    return code
}
