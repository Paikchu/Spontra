import CryptoKit
import Foundation
import UIKit

enum TickerIconPresentation: Sendable, Equatable {
    case fullBleed
    case lightSurface
    case darkSurface
}

final class TickerIconAsset: NSObject, @unchecked Sendable {
    let image: UIImage
    let presentation: TickerIconPresentation
    let isBundled: Bool
    let memoryCost: Int

    init(image: UIImage, presentation: TickerIconPresentation, isBundled: Bool) {
        self.image = image
        self.presentation = presentation
        self.isBundled = isBundled
        let cost = Int(image.size.width * image.size.height * image.scale * image.scale * 4)
        self.memoryCost = max(cost, 1)
    }
}

final class TickerIconCache: @unchecked Sendable {
    static let shared = TickerIconCache()

    static let knownPlaceholderSHA256: Set<String> = [
        // Generic US flag returned by FMP for newly listed / unmapped symbols.
        "413521d6b4e0f713ac6854faac7aacbed648e578c48bb5e9a0d435cabbee22d0",
        // Default 16x16 globe returned by Google S2 favicons when a domain has no icon.
        "59bfe9bc385ad69f50793ce4a53397316d7a875a7148a63c16df9b674c6cda64"
    ]

    nonisolated static var apiOrigin: String {
        #if DEBUG
        if let override = ProcessInfo.processInfo.environment["SPONTRA_API_ORIGIN"]?
            .trimmingCharacters(in: .whitespacesAndNewlines),
           !override.isEmpty {
            return override.hasSuffix("/") ? String(override.dropLast()) : override
        }
        #endif
        return "https://businessview.info"
    }

    private let memoryCache = NSCache<NSString, TickerIconAsset>()
    private let loader: TickerIconLoader

    private init() {
        memoryCache.countLimit = 240
        memoryCache.totalCostLimit = 24 * 1024 * 1024
        self.loader = TickerIconLoader(memoryCache: memoryCache)
    }

    func cachedAsset(for ticker: String) -> TickerIconAsset? {
        let key = Self.normalizedKey(ticker)
        guard !key.isEmpty else { return nil }
        if let bundled = Self.bundledAsset(for: key) {
            return bundled
        }
        return memoryCache.object(forKey: key as NSString)
    }

    func cachedImage(for ticker: String) -> UIImage? {
        cachedAsset(for: ticker)?.image
    }

    func asset(for ticker: String) async -> TickerIconAsset? {
        let key = Self.normalizedKey(ticker)
        guard !key.isEmpty else { return nil }
        if let bundled = Self.bundledAsset(for: key) {
            return bundled
        }
        if let hit = memoryCache.object(forKey: key as NSString) {
            return hit
        }
        return await loader.load(ticker: key)
    }

    func image(for ticker: String) async -> UIImage? {
        await asset(for: ticker)?.image
    }

    func prefetch(tickers: [String]) {
        let normalized = Array(Set(tickers.map(Self.normalizedKey)))
            .filter { !$0.isEmpty && Self.bundledAsset(for: $0) == nil }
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
        var key = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !key.isEmpty else { return "" }
        if key.hasSuffix(":US") || key.hasSuffix(".US") {
            let trimmed = String(key.dropLast(3))
            if !trimmed.isEmpty {
                key = trimmed
            }
        }
        if key.range(of: #"^[A-Z0-9]{1,5}[/ ][A-Z]$"#, options: .regularExpression) != nil {
            key = key.replacingOccurrences(of: "/", with: ".")
                .replacingOccurrences(of: " ", with: ".")
        }
        return key
    }

    nonisolated static func symbolVariants(for ticker: String) -> [String] {
        let key = normalizedKey(ticker)
        guard !key.isEmpty else { return [] }
        var variants: [String] = [key]
        if key.range(of: #"^[A-Z0-9]{1,5}\.[A-Z]$"#, options: .regularExpression) != nil {
            variants.append(key.replacingOccurrences(of: ".", with: "-"))
        } else if key.range(of: #"^[A-Z0-9]{1,5}-[A-Z]$"#, options: .regularExpression) != nil {
            variants.append(key.replacingOccurrences(of: "-", with: "."))
        }
        return variants
    }

    nonisolated static func candidateURLs(for ticker: String) -> [URL] {
        let variants = symbolVariants(for: ticker)
        guard !variants.isEmpty else { return [] }

        var urls: [URL] = []
        var seen: Set<String> = []
        func appendURL(_ string: String) {
            guard !seen.contains(string), let url = URL(string: string) else { return }
            seen.insert(string)
            urls.append(url)
        }

        // Primary: First-party edge-cached Worker logo resolver (multi-source + placeholder filtered)
        if let primary = variants.first,
           let encoded = primary.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) {
            appendURL("\(apiOrigin)/api/business/v1/companies/\(encoded)/logo")
        }

        // Direct Fallback 1: FMP (exact symbol first, then share-class punctuation variant)
        for variant in variants {
            if let encoded = variant.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) {
                appendURL("https://images.financialmodelingprep.com/symbol/\(encoded).png")
            }
        }

        // Direct Fallback 2: Parqet 256px (indexes US class shares with hyphens such as BRK-B, CWEN-A)
        let parqetVariants = variants.sorted { lhs, rhs in
            let lHyphen = lhs.contains("-")
            let rHyphen = rhs.contains("-")
            if lHyphen != rHyphen { return lHyphen }
            return false
        }
        for variant in parqetVariants {
            if let encoded = variant.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) {
                appendURL("https://assets.parqet.com/logos/symbol/\(encoded)?format=png&size=256")
            }
        }

        return urls
    }

    nonisolated static func sha256Hex(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    nonisolated static func validatedAsset(from data: Data, isBundled: Bool = false) -> TickerIconAsset? {
        guard data.count >= 64 else { return nil }
        guard !knownPlaceholderSHA256.contains(sha256Hex(data)) else { return nil }
        guard let image = UIImage(data: data),
              let presentation = classifyPresentation(for: image) else {
            return nil
        }
        return TickerIconAsset(image: image, presentation: presentation, isBundled: isBundled)
    }

    nonisolated static func classifyPresentation(for image: UIImage) -> TickerIconPresentation? {
        guard let cgImage = image.cgImage else { return nil }
        let pixelWidth = cgImage.width
        let pixelHeight = cgImage.height
        guard pixelWidth >= 16, pixelHeight >= 16 else { return nil }

        let sampleSize = 32
        let bytesPerRow = sampleSize * 4
        var buffer = [UInt8](repeating: 0, count: sampleSize * bytesPerRow)
        guard let colorSpace = CGColorSpace(name: CGColorSpace.sRGB),
              let context = CGContext(
                  data: &buffer,
                  width: sampleSize,
                  height: sampleSize,
                  bitsPerComponent: 8,
                  bytesPerRow: bytesPerRow,
                  space: colorSpace,
                  bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue
              ) else {
            return .lightSurface
        }

        context.interpolationQuality = .low
        context.clear(CGRect(x: 0, y: 0, width: sampleSize, height: sampleSize))
        context.draw(cgImage, in: CGRect(x: 0, y: 0, width: sampleSize, height: sampleSize))

        let totalPixels = sampleSize * sampleSize
        var opaquePixels = 0
        var borderPixels = 0
        var borderOpaquePixels = 0
        var visibleAlphaSum: Double = 0
        var weightedLumSum: Double = 0
        var brightAlphaSum: Double = 0

        for y in 0..<sampleSize {
            let isBorderY = (y == 0 || y == sampleSize - 1)
            for x in 0..<sampleSize {
                let offset = (y * sampleSize + x) * 4
                let rPremul = Double(buffer[offset])
                let gPremul = Double(buffer[offset + 1])
                let bPremul = Double(buffer[offset + 2])
                let a = Int(buffer[offset + 3])

                if a >= 200 {
                    opaquePixels += 1
                }
                if isBorderY || x == 0 || x == sampleSize - 1 {
                    borderPixels += 1
                    if a >= 200 {
                        borderOpaquePixels += 1
                    }
                }
                if a > 20 {
                    let alphaWeight = Double(a)
                    let premulLum = 0.299 * rPremul + 0.587 * gPremul + 0.114 * bPremul
                    visibleAlphaSum += alphaWeight
                    weightedLumSum += premulLum
                    if premulLum > 0.85 * alphaWeight {
                        brightAlphaSum += alphaWeight
                    }
                }
            }
        }

        guard visibleAlphaSum > 0 else { return nil }

        let aspect = Double(pixelWidth) / Double(max(pixelHeight, 1))
        let allOpaqueRatio = Double(opaquePixels) / Double(totalPixels)
        let borderOpaqueRatio = Double(borderOpaquePixels) / Double(max(borderPixels, 1))

        if aspect >= 0.85 && aspect <= 1.18 && borderOpaqueRatio >= 0.92 && allOpaqueRatio >= 0.92 {
            return .fullBleed
        }

        let avgLum = weightedLumSum / visibleAlphaSum
        let brightRatio = brightAlphaSum / visibleAlphaSum
        if avgLum > 0.82 || (avgLum > 0.75 && brightRatio > 0.70) {
            return .darkSurface
        }
        return .lightSurface
    }

    private nonisolated static func bundledAsset(for normalizedTicker: String) -> TickerIconAsset? {
        for variant in symbolVariants(for: normalizedTicker) {
            if let bundled = UIImage(named: variant) {
                return TickerIconAsset(image: bundled, presentation: .fullBleed, isBundled: true)
            }
        }
        return nil
    }
}

private actor TickerIconLoader {
    private let memoryCache: NSCache<NSString, TickerIconAsset>
    private let diskDirectory: URL
    private let session: URLSession
    private let diskTTL: TimeInterval = 30 * 24 * 3600
    private let failureCooldown: TimeInterval = 30

    private var inFlight: [String: Task<TickerIconAsset?, Never>] = [:]
    private var failedAt: [String: Date] = [:]

    init(memoryCache: NSCache<NSString, TickerIconAsset>) {
        self.memoryCache = memoryCache

        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        let appCacheRoot = cachesBase.appendingPathComponent("com.spontra.ios", isDirectory: true)
        let legacyDir = appCacheRoot.appendingPathComponent("ticker-icons", isDirectory: true)
        if FileManager.default.fileExists(atPath: legacyDir.path) {
            try? FileManager.default.removeItem(at: legacyDir)
        }
        let dir = appCacheRoot.appendingPathComponent("ticker-icons-v2", isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        self.diskDirectory = dir

        let config = URLSessionConfiguration.default
        config.timeoutIntervalForRequest = 12
        config.timeoutIntervalForResource = 25
        config.requestCachePolicy = .reloadIgnoringLocalCacheData
        self.session = URLSession(configuration: config)
    }

    func load(ticker: String) async -> TickerIconAsset? {
        guard !ticker.isEmpty else { return nil }

        if let memHit = memoryCache.object(forKey: ticker as NSString) {
            return memHit
        }

        if let existingTask = inFlight[ticker] {
            return await existingTask.value
        }

        let fileURL = diskFileURL(for: ticker)
        if let diskAsset = readValidDiskAsset(at: fileURL) {
            storeInMemory(diskAsset, for: ticker)
            return diskAsset
        }

        if let lastFailure = failedAt[ticker], Date().timeIntervalSince(lastFailure) < failureCooldown {
            return nil
        }

        let task = Task<TickerIconAsset?, Never> {
            await self.fetchFromNetwork(ticker: ticker, fileURL: fileURL)
        }
        inFlight[ticker] = task
        let result = await task.value
        inFlight[ticker] = nil
        return result
    }

    private func fetchFromNetwork(ticker: String, fileURL: URL) async -> TickerIconAsset? {
        let candidates = TickerIconCache.candidateURLs(for: ticker)
        for url in candidates {
            var request = URLRequest(url: url)
            request.setValue("SpontraIOS/1.0", forHTTPHeaderField: "User-Agent")
            request.setValue("image/png,image/*;q=0.9,*/*;q=0.1", forHTTPHeaderField: "Accept")

            do {
                let (data, response) = try await session.data(for: request)
                guard let http = response as? HTTPURLResponse,
                      (200...299).contains(http.statusCode),
                      let asset = TickerIconCache.validatedAsset(from: data) else {
                    continue
                }

                try? data.write(to: fileURL, options: .atomic)
                failedAt[ticker] = nil
                storeInMemory(asset, for: ticker)
                return asset
            } catch {
                continue
            }
        }

        if let stale = readRawDiskAsset(at: fileURL) {
            storeInMemory(stale, for: ticker)
            return stale
        }
        failedAt[ticker] = Date()
        return nil
    }

    private func diskFileURL(for ticker: String) -> URL {
        let safe = ticker.map { ($0.isLetter || $0.isNumber || $0 == "-" || $0 == ".") ? $0 : "_" }
        return diskDirectory.appendingPathComponent("\(String(safe)).png")
    }

    private func readValidDiskAsset(at url: URL) -> TickerIconAsset? {
        let fm = FileManager.default
        guard fm.fileExists(atPath: url.path) else { return nil }
        if let attrs = try? fm.attributesOfItem(atPath: url.path),
           let modDate = attrs[.modificationDate] as? Date,
           Date().timeIntervalSince(modDate) > diskTTL {
            return nil
        }
        guard let asset = readRawDiskAsset(at: url) else {
            try? fm.removeItem(at: url)
            return nil
        }
        return asset
    }

    private func readRawDiskAsset(at url: URL) -> TickerIconAsset? {
        guard let data = try? Data(contentsOf: url) else { return nil }
        return TickerIconCache.validatedAsset(from: data)
    }

    private func storeInMemory(_ asset: TickerIconAsset, for ticker: String) {
        memoryCache.setObject(asset, forKey: ticker as NSString, cost: asset.memoryCost)
    }
}
