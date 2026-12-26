# Third-party material

This file records findings of the provenance gate that were looked into. Dependencies are pinned in `app/bun.lock`; the
Android app has none beside the Kotlin standard library, which comes with the compiler pinned in `android/tools/apk.pin`.

## Reviewed and cleared

### `mac/Sources/Viewer/ViewerImageSave.swift` and Anmol-Sharma21/Zivlet (reviewed 2026-12-22)

The gate flagged the signature `static func run(url: URL, params p: Params, folder: URL? = nil, writable: Set<String> = systemWritableTypes) throws -> URL`
against `Anmol-Sharma21/Zivlet` `Packages/ZivletKit/Sources/EngineImage/ImageEngine.swift` and
`Packages/ZivletKit/Tests/EngineImageTests/ImageEngineTests.swift` (GPL-3.0). ImageEngine.swift was compared line by
line: the only lines both files have are `import CoreGraphics`, `import Foundation` and `import ImageIO`. What matched is
the name `systemWritableTypes`, in both the set of types ImageIO can write: there a public function of a conversion
engine, here a constant. Monet's function dates from 2026-12-03 and got its `folder` parameter in this repository on
2026-12-22. Convergent naming, not a copy.

### `writeOpen` in `android/.../viewer/Editor.kt` and desarrollo032/openclaw-android (reviewed 2026-12-22)

The gate flagged `@JavascriptInterface fun writeOpen(token: String): String = editor.open(token)` against
`desarrollo032/openclaw-android` `AndroidBridge.kt` and `SystemBridge.kt` (no licence stated). AndroidBridge.kt has no
such method; the only line in common is the import of `JavascriptInterface`. The shape, an annotated one-line method
that delegates, is how Android's WebView bridge is written everywhere.
