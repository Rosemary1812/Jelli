// Decode fresh captures before publishing them. Transparent/solid captures can be valid PNGs.
import Foundation
import ImageIO
import CoreGraphics

func hasContent(_ path: String) -> Bool {
    guard let source = CGImageSourceCreateWithURL(URL(fileURLWithPath: path) as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil), image.width > 1, image.height > 1 else { return false }
    let size = 100
    var bytes = [UInt8](repeating: 255, count: size * size * 4)
    return bytes.withUnsafeMutableBytes { buffer in
        guard let ctx = CGContext(data: buffer.baseAddress, width: size, height: size, bitsPerComponent: 8,
            bytesPerRow: size * 4, space: CGColorSpaceCreateDeviceRGB(), bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue) else { return false }
        ctx.interpolationQuality = .high
        ctx.draw(image, in: CGRect(x: 0, y: 0, width: size, height: size))
        let pixels = buffer.bindMemory(to: UInt8.self)
        return stride(from: 0, to: pixels.count, by: 4).filter { i in
            (0..<3).contains { abs(Int(pixels[i + $0]) - Int(pixels[$0])) > 15 }
        }.count >= 100
    }
}
for path in CommandLine.arguments.dropFirst() where !hasContent(path) {
    FileHandle.standardError.write(Data("截图缺失、无法解码或画面空白：\(path)；不能作为视觉验收证据。\n".utf8))
    exit(1)
}
