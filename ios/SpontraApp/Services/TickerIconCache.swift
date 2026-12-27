import Foundation
import UIKit

final class TickerIconCache: @unchecked Sendable {
    static let shared = TickerIconCache()

    private let memoryCache = NSCache<NSString, UIImage>()
    private let darkPlateCache = NSCache<NSString, NSNumber>()
    private let loader: TickerIconLoader

    private init() {
        memoryCache.countLimit = 200
        memoryCache.totalCostLimit = 20 * 1024 * 1024
        darkPlateCache.countLimit = 200
        self.loader = TickerIconLoader(memoryCache: memoryCache)
    }

    /// Detects remote transparent PNGs whose visible strokes are predominantly white/very bright
    /// (e.g., white ETF wordmarks) so callers can place them on a dark plate instead of vanishing on white.
    func prefersDarkPlate(for image: UIImage, ticker: String) -> Bool {
        let key = Self.normalizedKey(ticker) as NSString
        if let cached = darkPlateCache.object(forKey: key) {
            return cached.boolValue
        }
        let result = Self.computePrefersDarkPlate(image)
        darkPlateCache.setObject(NSNumber(value: result), forKey: key)
        return result
    }

    private static func computePrefersDarkPlate(_ image: UIImage) -> Bool {
        guard let cgImage = image.cgImage else { return false }
        let sampleSize = 16
        var pixels = [UInt8](repeating: 0, count: sampleSize * sampleSize * 4)
        let colorSpace = CGColorSpaceCreateDeviceRGB()
        guard let ctx = CGContext(
            data: &pixels,
            width: sampleSize,
            height: sampleSize,
            bitsPerComponent: 8,
            bytesPerRow: sampleSize * 4,
            space: colorSpace,
            bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
        ) else { return false }
        ctx.draw(cgImage, in: CGRect(x: 0, y: 0, width: sampleSize, height: sampleSize))

        var visiblePixels = 0
        var transparentPixels = 0
        var weightedLuminance: Double = 0

        for idx in stride(from: 0, to: pixels.count, by: 4) {
            let alpha = Double(pixels[idx + 3]) / 255.0
            if alpha < 0.08 {
                transparentPixels += 1
                continue
            }
            // Un-premultiply RGB before computing perceived luminance.
            let r = min(1.0, (Double(pixels[idx]) / 255.0) / alpha)
            let g = min(1.0, (Double(pixels[idx + 1]) / 255.0) / alpha)
            let b = min(1.0, (Double(pixels[idx + 2]) / 255.0) / alpha)
            let lum = 0.2126 * r + 0.7152 * g + 0.0722 * b
            weightedLuminance += lum
            visiblePixels += 1
        }

        guard visiblePixels > 0 else { return false }
        let avgLum = weightedLuminance / Double(visiblePixels)
        // Either a transparent logo with near-white glyph, or an almost solid white square.
        return avgLum > 0.84 && (transparentPixels > 8 || avgLum > 0.94)
    }

    func cachedImage(for ticker: String) -> UIImage? {
        let key = Self.normalizedKey(ticker)
        if let bundled = UIImage(named: key) {
            return bundled
        }
        return memoryCache.object(forKey: key as NSString)
    }

    func image(for ticker: String) async -> UIImage? {
        let key = Self.normalizedKey(ticker)
        if let bundled = UIImage(named: key) {
            return bundled
        }
        if let hit = memoryCache.object(forKey: key as NSString) {
            return hit
        }
        return await loader.load(ticker: key)
    }

    func prefetch(tickers: [String]) {
        let normalized = Array(Set(tickers.map(Self.normalizedKey)))
            .filter { !$0.isEmpty && UIImage(named: $0) == nil }
        guard !normalized.isEmpty else { return }
        Task.detached(priority: .utility) { [loader] in
            await withTaskGroup(of: Void.self) { group in
                for ticker in normalized {
                    group.addTask {
                        _ = await loader.load(ticker: ticker)
                    }
                }
            }
        }
    }

    nonisolated static func normalizedKey(_ ticker: String) -> String {
        ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
    }
}

private actor TickerIconLoader {
    private let memoryCache: NSCache<NSString, UIImage>
    private let diskDirectory: URL
    private let session: URLSession
    private let diskTTL: TimeInterval = 30 * 24 * 3600
    private let failureCooldown: TimeInterval = 10 * 60

    private var inFlight: [String: Task<UIImage?, Never>] = [:]
    private var failedAt: [String: Date] = [:]

    init(memoryCache: NSCache<NSString, UIImage>) {
        self.memoryCache = memoryCache

        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let dir = cachesBase
            .appendingPathComponent("com.spontra.ios", isDirectory: true)
            .appendingPathComponent("ticker-icons", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.diskDirectory = dir

        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 15
        config.timeoutIntervalForResource = 20
        config.requestCachePolicy = .returnCacheDataElseLoad
        self.session = URLSession(configuration: config)
    }

    func load(ticker: String) async -> UIImage? {
        guard !ticker.isEmpty else { return nil }

        if let memHit = memoryCache.object(forKey: ticker as NSString) {
            return memHit
        }

        if let existingTask = inFlight[ticker] {
            return await existingTask.value
        }

        let fileURL = diskFileURL(for: ticker)
        if let diskImage = readValidDiskImage(at: fileURL) {
            storeInMemory(diskImage, for: ticker)
            return diskImage
        }

        if let lastFailure = failedAt[ticker], Date().timeIntervalSince(lastFailure) < failureCooldown {
            return nil
        }

        let task = Task<UIImage?, Never> {
            await self.fetchFromNetwork(ticker: ticker, fileURL: fileURL)
        }
        inFlight[ticker] = task
        let result = await task.value
        inFlight[ticker] = nil
        return result
    }

    private func fetchFromNetwork(ticker: String, fileURL: URL) async -> UIImage? {
        guard let encoded = ticker.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed),
              let url = URL(string: "https://images.financialmodelingprep.com/symbol/\(encoded).png") else {
            return nil
        }

        var request = URLRequest(url: url)
        request.setValue("SpontraIOS/1.0", forHTTPHeaderField: "User-Agent")

        do {
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse,
                  (200...299).contains(http.statusCode),
                  let image = UIImage(data: data) else {
                if let stale = readRawDiskImage(at: fileURL) {
                    storeInMemory(stale, for: ticker)
                    return stale
                }
                failedAt[ticker] = Date()
                return nil
            }

            try? data.write(to: fileURL, options: .atomic)
            failedAt[ticker] = nil
            storeInMemory(image, for: ticker)
            return image
        } catch {
            if let stale = readRawDiskImage(at: fileURL) {
                storeInMemory(stale, for: ticker)
                return stale
            }
            failedAt[ticker] = Date()
            return nil
        }
    }

    private func diskFileURL(for ticker: String) -> URL {
        let safe = ticker.map { ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".") ? $0 : "_" }
        return diskDirectory.appendingPathComponent("\(String(safe)).png")
    }

    private func readValidDiskImage(at url: URL) -> UIImage? {
        let fm = FileManager.default
        guard fm.fileExists(atPath: url.path) else { return nil }
        if let attrs = try? fm.attributesOfItem(atPath: url.path),
           let modDate = attrs[.modificationDate] as? Date,
           Date().timeIntervalSince(modDate) > diskTTL {
            return nil
        }
        return readRawDiskImage(at: url)
    }

    private func readRawDiskImage(at url: URL) -> UIImage? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return UIImage(data: data)
    }

    private func storeInMemory(_ image: UIImage, for ticker: String) {
        let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
        memoryCache.setObject(image, forKey: ticker as NSString, cost: max(cost, 1))
    }
}
