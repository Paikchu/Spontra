import Foundation
import UIKit

/// Two-tier (L1 memory + L2 disk) cache for Ticker logo PNGs.
/// Eliminates AsyncImage flicker and avoids re-downloading logos across views and app launches.
final class TickerIconCache: @unchecked Sendable {
    static let shared = TickerIconCache()

    private let memoryCache = NSCache<NSString, UIImage>()
    private let loader: TickerIconLoader

    private init() {
        memoryCache.countLimit = 200
        memoryCache.totalCostLimit = 20 * 1024 * 1024 // 20 MB
        self.loader = TickerIconLoader(memoryCache: memoryCache)
    }

    /// Synchronous L0 bundled / L1 memory lookup for zero-flicker initial render in SwiftUI views.
    func cachedImage(for ticker: String) -> UIImage? {
        let key = Self.normalizedKey(ticker)
        if let bundled = UIImage(named: key) {
            return bundled
        }
        return memoryCache.object(forKey: key as NSString)
    }

    /// Async lookup: L0 bundled -> L1 memory -> L2 disk -> deduplicated network fetch.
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

    /// Warms up memory and disk caches for non-bundled tickers in the background.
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
    private let diskTTL: TimeInterval = 30 * 24 * 3600 // 30 days
    private let failureCooldown: TimeInterval = 10 * 60 // 10 minutes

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

        // Check L2 disk cache before hitting the network
        let fileURL = diskFileURL(for: ticker)
        if let diskImage = readValidDiskImage(at: fileURL) {
            storeInMemory(diskImage, for: ticker)
            return diskImage
        }

        // Avoid hammering 404/unreachable URLs within cooldown window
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
                // Fall back to stale disk image if present, otherwise record failure cooldown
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
