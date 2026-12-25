// Local fixtures for the archive, OCR and server tests. No Photos or network access.
import Foundation
import CoreGraphics
import CoreText
import ImageIO
import UniformTypeIdentifiers

guard CommandLine.arguments.count == 2 else {
    FileHandle.standardError.write(Data("usage: swift tools/sample-gallery.swift NEW_DIRECTORY\n".utf8))
    exit(2)
}
let target = URL(fileURLWithPath: CommandLine.arguments[1], isDirectory: true)
try FileManager.default.createDirectory(at: target, withIntermediateDirectories: false)
let font = CTFontCreateWithName("Helvetica" as CFString, 30, nil)

for i in 1...8 {
    // Separate dates for the German day and month grouping checks.
    let stamp = String(format: "2025:%02d:17 10:30:00", i)
    let context = CGContext(data: nil, width: 640, height: 480, bitsPerComponent: 8, bytesPerRow: 0,
                            space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue)!
    context.setFillColor(red: 1, green: 1, blue: 1, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 640, height: 480))
    context.setFillColor(red: CGFloat(i) / 10, green: 0.16, blue: 0.28, alpha: 1)
    context.fill(CGRect(x: 0, y: 0, width: 640, height: 180))
    let label = NSAttributedString(string: "München Hauptbahnhof · Gleis \(i)",
                                   attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])
    context.textPosition = CGPoint(x: 30, y: 300)
    CTLineDraw(CTLineCreateWithAttributedString(label), context)

    let kind: UTType = i == 1 ? .heic : .jpeg
    let path = target.appendingPathComponent(String(format: "Probe-2025-%02d", i))
        .appendingPathExtension(kind.preferredFilenameExtension!)
    let dest = CGImageDestinationCreateWithURL(path as CFURL, kind.identifier as CFString, 1, nil)!
    let exif: [CFString: Any] = [kCGImagePropertyExifDateTimeOriginal: stamp, kCGImagePropertyExifDateTimeDigitized: stamp]
    let gps: [CFString: Any] = [kCGImagePropertyGPSLatitude: 48.1371, kCGImagePropertyGPSLongitude: 11.5754,
                                kCGImagePropertyGPSLatitudeRef: "N", kCGImagePropertyGPSLongitudeRef: "E"]
    let props: [CFString: Any] = [kCGImagePropertyExifDictionary: exif, kCGImagePropertyGPSDictionary: gps,
                                  kCGImagePropertyTIFFDictionary: [kCGImagePropertyTIFFDateTime: stamp]]
    CGImageDestinationAddImage(dest, context.makeImage()!, props as CFDictionary)
    precondition(CGImageDestinationFinalize(dest))
}
