import Foundation
import CryptoKit

struct DiskCacheMeta: Codable, Sendable {
    var savedAt: Date
    var etag: String?
    var revision: String?
    var config: String?
    var owner: String? = nil
}

final class LocalDiskCache: @unchecked Sendable {
    static let shared = LocalDiskCache(subdirectory: "api-cache", fileProtection: false)
    static let privateAccount = LocalDiskCache(subdirectory: "private-cache", fileProtection: true)

    private let directory: URL
    private let fileProtection: Bool
    private let encoder = JSONEncoder()
    private let decoder = JSONDecoder()
    private let queue = DispatchQueue(label: "com.spontra.ios.disk-cache", qos: .userInitiated)

    private init(subdirectory: String, fileProtection: Bool) {
        self.fileProtection = fileProtection
        #if DEBUG
        let origin = ProcessInfo.processInfo.environment["SPONTRA_API_ORIGIN"]
        let subdirectory = subdirectory + (origin.map { value in
            "-" + SHA256.hash(data: Data(value.utf8)).prefix(8).map { String(format: "%02x", $0) }.joined()
        } ?? "")
        #endif
        let cachesBase = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first
            ?? FileManager.default.temporaryDirectory
        var dir = cachesBase
            .appendingPathComponent("com.spontra.ios", isDirectory: true)
            .appendingPathComponent(subdirectory, isDirectory: true)
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        if fileProtection {
            var values = URLResourceValues()
            values.isExcludedFromBackup = true
            try? dir.setResourceValues(values)
        }
        self.directory = dir
    }

    private var writeOptions: Data.WritingOptions {
        fileProtection
            ? [.atomic, .completeFileProtectionUntilFirstUserAuthentication]
            : [.atomic]
    }

    func load<T: Decodable>(_ type: T.Type, forKey key: String) -> (value: T, meta: DiskCacheMeta)? {
        queue.sync {
            loadUnlocked(type, forKey: key)
        }
    }

    func loadAsync<T: Decodable & Sendable>(_ type: T.Type, forKey key: String) async -> (value: T, meta: DiskCacheMeta)? {
        await withCheckedContinuation { continuation in
            queue.async {
                continuation.resume(returning: self.loadUnlocked(type, forKey: key))
            }
        }
    }

    func latestBusinessReport(ticker: String) async -> ResearchPublicationDetailDTO? {
        await withCheckedContinuation { continuation in
            queue.async {
                let files = (try? FileManager.default.contentsOfDirectory(atPath: self.directory.path)) ?? []
                let prefix = "research_v2_pub_business_\(ticker)_"
                let reports = files.lazy.filter { $0.hasPrefix(prefix) && $0.hasSuffix(".json") && !$0.hasSuffix(".meta.json") }
                    .compactMap { self.loadUnlocked(ResearchPublicationDetailDTO.self, forKey: String($0.dropLast(5)))?.value }
                    .filter { ResearchKey.business(ticker).accepts($0) }
                continuation.resume(returning: reports.max { $0.versionNumber < $1.versionNumber })
            }
        }
    }

    func meta(forKey key: String) -> DiskCacheMeta? {
        queue.sync {
            metaUnlocked(forKey: key)
        }
    }

    func metaAsync(forKey key: String) async -> DiskCacheMeta? {
        await withCheckedContinuation { continuation in
            queue.async {
                continuation.resume(returning: self.metaUnlocked(forKey: key))
            }
        }
    }

    private func loadUnlocked<T: Decodable>(_ type: T.Type, forKey key: String) -> (value: T, meta: DiskCacheMeta)? {
        let (dataURL, metaURL) = fileURLs(forKey: key)
        guard let data = try? Data(contentsOf: dataURL),
              let decoded = try? decoder.decode(T.self, from: data) else {
            return nil
        }
        let meta = (try? Data(contentsOf: metaURL)).flatMap { try? decoder.decode(DiskCacheMeta.self, from: $0) }
            ?? DiskCacheMeta(savedAt: .distantPast, etag: nil, revision: nil, config: nil, owner: nil)
        return (decoded, meta)
    }

    private func metaUnlocked(forKey key: String) -> DiskCacheMeta? {
        let (_, metaURL) = fileURLs(forKey: key)
        guard let metaData = try? Data(contentsOf: metaURL) else { return nil }
        return try? decoder.decode(DiskCacheMeta.self, from: metaData)
    }

    func saveRaw(
        _ data: Data,
        forKey key: String,
        etag: String? = nil,
        revision: String? = nil,
        config: String? = nil,
        owner: String? = nil
    ) {
        let meta = DiskCacheMeta(
            savedAt: Date(),
            etag: etag,
            revision: revision,
            config: config,
            owner: owner
        )
        queue.async { self.write(data, key: key, meta: meta) }
    }

    private func write(_ data: Data, key: String, meta: DiskCacheMeta) {
        let (dataURL, metaURL) = fileURLs(forKey: key)
        do {
            let metaData = try encoder.encode(meta)
            // Never leave a new body paired with a previous owner's metadata.
            if FileManager.default.fileExists(atPath: metaURL.path) {
                try FileManager.default.removeItem(at: metaURL)
            }
            try data.write(to: dataURL, options: writeOptions)
            try metaData.write(to: metaURL, options: writeOptions)
        } catch {
            try? FileManager.default.removeItem(at: metaURL)
        }
    }

    func saveValue<T: Encodable & Sendable>(
        _ value: T,
        forKey key: String,
        etag: String? = nil,
        revision: String? = nil,
        config: String? = nil,
        owner: String? = nil
    ) {
        let meta = DiskCacheMeta(savedAt: Date(), etag: etag, revision: revision, config: config, owner: owner)
        // Encoding and writing share one queue. A later logout/remove must always win.
        queue.async {
            guard let data = try? self.encoder.encode(value) else { return }
            self.write(data, key: key, meta: meta)
        }
    }

    func touch(
        forKey key: String,
        etag: String? = nil,
        revision: String? = nil,
        config: String? = nil,
        owner: String? = nil
    ) {
        let options = writeOptions
        queue.async {
            let (_, metaURL) = self.fileURLs(forKey: key)
            var current: DiskCacheMeta
            if let metaData = try? Data(contentsOf: metaURL),
               let parsed = try? self.decoder.decode(DiskCacheMeta.self, from: metaData) {
                current = parsed
            } else {
                current = DiskCacheMeta(savedAt: Date(), etag: nil, revision: nil, config: nil, owner: nil)
            }
            current.savedAt = Date()
            if let etag { current.etag = etag }
            if let revision { current.revision = revision }
            if let config { current.config = config }
            if let owner { current.owner = owner }
            if let metaData = try? self.encoder.encode(current) {
                try? metaData.write(to: metaURL, options: options)
            }
        }
    }

    func remove(forKey key: String) {
        queue.async {
            let urls = self.fileURLs(forKey: key)
            try? FileManager.default.removeItem(at: urls.data)
            try? FileManager.default.removeItem(at: urls.meta)
        }
    }

    func clearAll() async {
        await withCheckedContinuation { continuation in
            queue.async {
                let fm = FileManager.default
                if let entries = try? fm.contentsOfDirectory(at: self.directory, includingPropertiesForKeys: nil) {
                    for url in entries {
                        try? fm.removeItem(at: url)
                    }
                }
                continuation.resume()
            }
        }
    }

    private func fileURLs(forKey key: String) -> (data: URL, meta: URL) {
        let safe = key.map { ($0.isLetter || $0.isNumber || $0 == "-" || $0 == "_" || $0 == ".") ? $0 : "_" }
        let base = String(safe)
        return (
            directory.appendingPathComponent("\(base).json"),
            directory.appendingPathComponent("\(base).meta.json")
        )
    }
}
