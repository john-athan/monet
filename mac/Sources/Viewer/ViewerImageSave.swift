import Foundation
import CoreGraphics
import ImageIO
import UniformTypeIdentifiers

/// `/act/imagesave` (app/docs/viewer.md, "Editing"): turn, straighten, crop and shrink a picture with ImageIO,
/// and write it back in its own format with its metadata (orientation 1), or as a copy.
enum ViewerImageSave {
    struct Params: Equatable {
        var rot = 0                       // 0, 90, 180, 270, clockwise, after the EXIF orientation
        var angle = 0.0                   // degrees, -45...45, clockwise
        var crop: [Double] = [0, 0, 1, 1] // x, y, w, h as fractions of the turned and straightened picture
        var max = 0                       // longest side at most this, 0: as it is
        var copy = false

        /// nil when a value is out of its range.
        static func parse(_ q: [String: String]) -> Params? {
            var p = Params()
            if let r = q["rot"] {
                guard let v = Int(r), v % 90 == 0 else { return nil }
                p.rot = ((v % 360) + 360) % 360
            }
            if let a = q["angle"], !a.isEmpty {
                guard let v = Double(a), v.isFinite, abs(v) <= 45 else { return nil }
                p.angle = v
            }
            if let c = q["crop"], !c.isEmpty {
                let v = c.split(separator: ",", omittingEmptySubsequences: false).compactMap { Double($0) }
                guard v.count == 4, v.allSatisfy({ $0.isFinite }), v[0] >= 0, v[1] >= 0, v[2] > 0, v[3] > 0,
                      v[0] + v[2] <= 1.0001, v[1] + v[3] <= 1.0001 else { return nil }
                p.crop = v
            }
            if let m = q["max"], !m.isEmpty { guard let v = Int(m), v >= 0 else { return nil }; p.max = v }
            p.copy = q["copy"] == "1"
            return p
        }
    }

    /// The size of the largest axis-aligned rectangle with the picture's own proportions that fits inside the picture
    /// turned by `angle` degrees, so no empty corner shows: s = min(w / (w cos + h sin), h / (w sin + h cos)).
    static func straightened(w: Double, h: Double, angle: Double) -> (w: Double, h: Double) {
        let a = abs(angle) * .pi / 180
        let c = cos(a), s = sin(a)
        let k = min(w / (w * c + h * s), h / (w * s + h * c))
        return (w * k, h * k)
    }

    /// Every size of one save, in pixels.
    struct Plan: Equatable {
        var turned: (w: Int, h: Int)      // after rot
        var straight: (w: Int, h: Int)    // after straightening
        var crop: (x: Int, y: Int, w: Int, h: Int)
        var scale: Double                 // max
        var out: (w: Int, h: Int)

        static func == (a: Plan, b: Plan) -> Bool {
            a.turned == b.turned && a.straight == b.straight && a.crop == b.crop && a.scale == b.scale && a.out == b.out
        }

        /// `w` x `h` is the picture as ImageIO decodes it (EXIF orientation applied).
        init(w: Int, h: Int, params p: Params) {
            turned = p.rot % 180 == 0 ? (w, h) : (h, w)
            let s = ViewerImageSave.straightened(w: Double(turned.w), h: Double(turned.h), angle: p.angle)
            straight = p.angle == 0 ? turned : (Swift.max(1, Int(s.w.rounded(.down))), Swift.max(1, Int(s.h.rounded(.down))))
            let cx = Swift.min(Int((p.crop[0] * Double(straight.w)).rounded()), straight.w - 1)
            let cy = Swift.min(Int((p.crop[1] * Double(straight.h)).rounded()), straight.h - 1)
            let cw = Swift.max(1, Swift.min(Int((p.crop[2] * Double(straight.w)).rounded()), straight.w - cx))
            let ch = Swift.max(1, Swift.min(Int((p.crop[3] * Double(straight.h)).rounded()), straight.h - cy))
            crop = (cx, cy, cw, ch)
            let longest = Swift.max(cw, ch)
            scale = p.max > 0 && longest > p.max ? Double(p.max) / Double(longest) : 1
            out = scale == 1 ? (cw, ch) : (Swift.max(1, Int((Double(cw) * scale).rounded())), Swift.max(1, Int((Double(ch) * scale).rounded())))
        }
    }

    static var systemWritableTypes: Set<String> {
        Set((CGImageDestinationCopyTypeIdentifiers() as? [String]) ?? [])
    }

    /// Decodes with the EXIF orientation applied, at full size.
    static func decode(_ src: CGImageSource) -> CGImage? {
        var longest = 16384
        if let p = CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any],
           let pw = p[kCGImagePropertyPixelWidth] as? Int, let ph = p[kCGImagePropertyPixelHeight] as? Int { longest = Swift.max(pw, ph) }
        let opts: [CFString: Any] = [kCGImageSourceCreateThumbnailFromImageAlways: true,
                                     kCGImageSourceThumbnailMaxPixelSize: longest,
                                     kCGImageSourceCreateThumbnailWithTransform: true,
                                     kCGImageSourceShouldCacheImmediately: true]
        return CGImageSourceCreateThumbnailAtIndex(src, 0, opts as CFDictionary)
    }

    static func hasAlpha(_ cg: CGImage) -> Bool {
        ![CGImageAlphaInfo.none, .noneSkipFirst, .noneSkipLast].contains(cg.alphaInfo)
    }

    /// Draws `cg` turned, straightened, cropped and shrunk, in one pass.
    static func render(_ cg: CGImage, plan: Plan, params p: Params) -> CGImage? {
        let alpha = hasAlpha(cg)
        let space: CGColorSpace = {
            if let s = cg.colorSpace, s.model == .rgb { return s }
            return CGColorSpace(name: CGColorSpace.sRGB)!
        }()
        let info = alpha ? CGImageAlphaInfo.premultipliedLast.rawValue : CGImageAlphaInfo.noneSkipLast.rawValue
        guard let ctx = CGContext(data: nil, width: plan.out.w, height: plan.out.h, bitsPerComponent: 8, bytesPerRow: 0, space: space, bitmapInfo: info) else { return nil }
        ctx.interpolationQuality = .high
        // y runs down from here on, like the page's coordinates, so a positive turn is clockwise.
        ctx.translateBy(x: 0, y: CGFloat(plan.out.h)); ctx.scaleBy(x: 1, y: -1)
        ctx.scaleBy(x: CGFloat(plan.scale), y: CGFloat(plan.scale))
        ctx.translateBy(x: CGFloat(plan.straight.w) / 2 - CGFloat(plan.crop.x), y: CGFloat(plan.straight.h) / 2 - CGFloat(plan.crop.y))
        ctx.rotate(by: CGFloat((Double(p.rot) + p.angle) * .pi / 180))
        ctx.translateBy(x: -CGFloat(cg.width) / 2, y: -CGFloat(cg.height) / 2)
        ctx.translateBy(x: 0, y: CGFloat(cg.height)); ctx.scaleBy(x: 1, y: -1)   // CGContext draws an image y up
        ctx.draw(cg, in: CGRect(x: 0, y: 0, width: cg.width, height: cg.height))
        return ctx.makeImage()
    }

    /// The source's metadata for the new file: Exif, TIFF, GPS, IPTC, orientation 1, the new pixel size.
    static func metadata(_ src: CGImageSource, width: Int, height: Int) -> [CFString: Any] {
        let old = (CGImageSourceCopyPropertiesAtIndex(src, 0, nil) as? [CFString: Any]) ?? [:]
        var out: [CFString: Any] = [:]
        for k in [kCGImagePropertyExifDictionary, kCGImagePropertyTIFFDictionary, kCGImagePropertyGPSDictionary, kCGImagePropertyIPTCDictionary] {
            if let d = old[k] as? [CFString: Any] { out[k] = d }
        }
        for k in [kCGImagePropertyDPIWidth, kCGImagePropertyDPIHeight] { if let v = old[k] { out[k] = v } }
        var exif = (out[kCGImagePropertyExifDictionary] as? [CFString: Any]) ?? [:]
        exif[kCGImagePropertyExifPixelXDimension] = width; exif[kCGImagePropertyExifPixelYDimension] = height
        out[kCGImagePropertyExifDictionary] = exif
        var tiff = (out[kCGImagePropertyTIFFDictionary] as? [CFString: Any]) ?? [:]
        tiff[kCGImagePropertyTIFFOrientation] = 1
        out[kCGImagePropertyTIFFDictionary] = tiff
        out[kCGImagePropertyOrientation] = 1
        return out
    }

    /// Does the whole save. Returns the file that was written: the original, or the copy.
    @discardableResult
    static func run(url: URL, params p: Params, folder: URL? = nil, writable: Set<String> = systemWritableTypes) throws -> URL {
        let fail = ViewerEdit.Failure(message: "Das Bild lässt sich nicht sichern.")
        guard let src = CGImageSourceCreateWithURL(url as CFURL, nil), CGImageSourceGetCount(src) > 0,
              let cg = decode(src) else { throw ViewerEdit.Failure(message: "Das System kann dieses Bild nicht lesen.") }
        let plan = Plan(w: cg.width, h: cg.height, params: p)
        guard let img = render(cg, plan: plan, params: p) else { throw fail }
        let sourceType = (CGImageSourceGetType(src) as String?) ?? ""
        let sameFormat = writable.contains(sourceType)
        let alpha = hasAlpha(img)
        let type: String = sameFormat ? sourceType : (alpha ? UTType.png : UTType.jpeg).identifier
        let dir = folder ?? url.deletingLastPathComponent()
        let fm = FileManager.default
        guard fm.isWritableFile(atPath: dir.path) else { throw ViewerEdit.Failure(message: "In diesen Ordner lässt sich nichts schreiben.") }
        let replaceOriginal = sameFormat && !p.copy && folder == nil
        if replaceOriginal, !fm.isWritableFile(atPath: url.path) { throw ViewerEdit.Failure(message: "Diese Datei lässt sich nicht überschreiben.") }

        let temp = dir.appendingPathComponent(".monet-\(UUID().uuidString).tmp")
        defer { try? fm.removeItem(at: temp) }
        guard let dst = CGImageDestinationCreateWithURL(temp as CFURL, type as CFString, 1, nil) else { throw fail }
        var props = metadata(src, width: img.width, height: img.height)
        if type == UTType.jpeg.identifier || type == UTType.heic.identifier { props[kCGImageDestinationLossyCompressionQuality] = 0.92 }
        CGImageDestinationAddImage(dst, img, props as CFDictionary)
        guard CGImageDestinationFinalize(dst) else { throw fail }
        do {
            if replaceOriginal { try ViewerEdit.replace(url, with: temp); return url }
            let name: String
            if sameFormat, folder != nil { name = url.lastPathComponent }
            else if sameFormat { name = ViewerEdit.duplicateName(url.lastPathComponent, exists: { fm.fileExists(atPath: dir.appendingPathComponent($0).path) }) }
            else { name = "\(ViewerEdit.split(url.lastPathComponent).stem).\(alpha ? "png" : "jpg")" }
            return try ViewerEdit.place(temp: temp, name: name, in: dir)
        } catch let f as ViewerEdit.Failure { throw f } catch { throw fail }
    }
}
