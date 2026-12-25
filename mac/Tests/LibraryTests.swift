import Foundation

func runLibraryTests() {
    let base = URL(string: "https://monet.example.org")!
    func t(_ s: String) -> LibraryLink.Target { LibraryLink.target(URL(string: s)!, base: base) }
    Check.equal(t("https://monet.example.org/foto/3"), .here, "a page of the server stays in the window")
    Check.equal(t("https://MONET.example.org:443/"), .here, "case and the default port do not matter")
    Check.equal(t("https://monet.example.org.evil.test/"), .outside, "a longer host is another site")
    Check.equal(t("http://monet.example.org/"), .outside, "plain http is another origin")
    Check.equal(t("mailto:a@example.org"), .outside, "mail goes to the mail app")
    Check.equal(t("file:///etc/passwd"), .nowhere, "no local files")
    Check.equal(t("x-apple.systempreferences:"), .nowhere, "no other program is started")
    func mic(_ s: String, _ h: String, _ p: Int) -> Bool { LibraryLink.isServer(scheme: s, host: h, port: p, base) }
    Check.equal(mic("https", "monet.example.org", 0), true, "the library may ask for the microphone")
    Check.equal(mic("https", "monet.example.org", 443), true, "also when its port is named")
    Check.equal(mic("http", "monet.example.org", 0) || mic("https", "evil.test", 0) || mic("https", "monet.example.org", 8443) || mic("", "", 0) || mic("a b", "monet.example.org", 0), false, "nobody else may")
    Check.equal(LibraryLink.signedOut(URL(string: "https://monet.example.org/login")), true, "the login page means the session is over")
    Check.equal(LibraryLink.signedOut(base), false, "the library does not")

    func parse(_ s: String) -> WindowRequest? { WindowRequest.parse(Data(s.utf8), base: base) }
    Check.equal(parse(#"{"token":"abc","link":"https://monet.example.org/fenster#abc","expiresAt":1000}"#)?.link.fragment, "abc", "the link keeps its fragment")
    Check.equal(parse(#"{"token":"abc","link":"https://evil.test/fenster#abc","expiresAt":1000}"#), nil, "a link to another site is refused")
    Check.equal(parse(#"{"token":"","link":"https://monet.example.org/","expiresAt":1000}"#), nil, "an empty token is no request")

    let dir = URL(fileURLWithPath: "/d")
    func name(_ s: String, _ taken: Set<String> = []) -> String { LibraryLink.freeName(s, in: dir, exists: { taken.contains($0.lastPathComponent) }).path }
    Check.equal(name("a.jpg"), "/d/a.jpg", "a free name is kept")
    Check.equal(name("a.jpg", ["a.jpg", "a 2.jpg"]), "/d/a 3.jpg", "a taken name gets a number")
    Check.equal(name("../../.ssh/x"), "/d/-..-.ssh-x", "a name never leaves the folder")
    Check.equal(name(".zshrc"), "/d/zshrc", "no hidden files")
    Check.equal(LibraryLink.storeID(home: dir), LibraryLink.storeID(home: URL(fileURLWithPath: "/d/")), "the store is the same at every start")
    Check.equal(LibraryLink.storeID(home: dir) == LibraryLink.storeID(home: URL(fileURLWithPath: "/e")), false, "another home has another store")
}
