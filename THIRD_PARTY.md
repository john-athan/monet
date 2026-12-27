# Third-party material

| What | Where | Source | License |
| --- | --- | --- | --- |
| Svelte | `app/`, pinned in `app/bun.lock`, compiled into the page | <https://svelte.dev> | MIT, Copyright (c) 2016-2026 Svelte Contributors |
| clsx, esm-env | `app/tools/build-app.ts` | <https://github.com/lukeed/clsx>, <https://github.com/benmccann/esm-env> | MIT, Copyright (c) Luke Edwards, (c) Benjamin McCann |
| onnxruntime-web | `app/vendor/ort/` | see `app/vendor/README.md` | MIT, Copyright (c) Microsoft Corporation |
| Kotlin standard library | the Android app, with the compiler pinned in `android/tools/apk.pin` | <https://kotlinlang.org> | Apache-2.0 |

The paintings in `app/client/art/` and `mac/Resources/` are original images made for Monet with an image generator, none
is a reproduction: `app/docs/artwork.md` tells how. The marks next to them are drawn by this repository.

Below are findings of the provenance gate that were looked into.

## Reviewed and cleared

### `Screens.kt` and `WebApp.kt` in `android/` and three GPL-3.0 projects (reviewed 2026-12-26)

The gate looks for two tokens of a line anywhere in a file. All three files were read; none has a line in common with
Monet's.

- `intArrayOf(0, 0x3B000000, 0xB8000000.toInt())`, the dark gradient over the painting on the pairing page, against
  `FengQiuFQ/MapleSU` `UltraKernelShellcode.kt`, where `0x3b000000` is a mask for ARM load and store instructions, and
  `xodiosx/XoDos-Ark` `ShellScreen.kt`, where it is the background colour of a terminal.
- `pm.resolveService(Intent(CustomTabs.ACTION_SERVICE)...)`, which asks whether the default browser offers Custom Tabs,
  against `ChinmayyK/Link-All` `LinkAllService.kt`, whose `resolveService` is that of `NsdManager`, the search for
  devices in the network, and whose `ACTION_SERVICE_NOTIFICATION_DISMISSED` is the name of a broadcast.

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
