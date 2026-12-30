import Foundation
import SwiftUI

extension SpontraStore {
    func refreshCompany(ticker: String) {
        Task { await refreshCompanyAsync(ticker: ticker) }
    }

    func refreshCompanyAsync(ticker: String) async {
        guard !ticker.isEmpty, refreshingCompanyTickers.insert(ticker).inserted else { return }
        if companySubView == .valuation, isCoveredCompany(ticker), selectedTicker == ticker {
            valuationRefreshID = UUID()
        }
        defer { refreshingCompanyTickers.remove(ticker) }
        await loadCompanyBundle(ticker: ticker, force: true)
    }

    func loadCompanyBundle(ticker: String, force: Bool) async {
        guard !ticker.isEmpty else { return }
        if let pending = companyBundleLoads[ticker] {
            await pending.value
            if !force { return }
        }
        hydrateCompanyFromDisk(ticker: ticker)
        guard force || needsCompanyCheck(ticker: ticker) else { return }

        // Selection, startup and tab appearance can request the same feed together.
        let task = Task {
            defer { companyBundleLoads[ticker] = nil }
            await updateCompanyBundle(ticker: ticker, force: force)
        }
        companyBundleLoads[ticker] = task
        await task.value
    }

    private func hasEarningsReport(for ticker: String) -> Bool {
        streamBlocksByTicker[ticker]?.contains { block in
            guard case .standalone(let item) = block else { return false }
            return item.kind == .earningsReport
        } == true
    }

    func needsCompanyCheck(ticker: String, now: Date = Date()) -> Bool {
        guard hasEarningsReport(for: ticker), eventsByTicker[ticker] != nil,
              phases[ticker]?[.filings] == .ready, phases[ticker]?[.events] == .ready,
              let lastCheck = lastRevisionCheckByTicker[ticker] else { return true }
        return now.timeIntervalSince(lastCheck) >= revisionCheckCooldown
    }

    private func updateCompanyBundle(ticker: String, force: Bool) async {
        let revResp = try? await api.fetchRevisions(ticker: ticker)
        if revResp != nil {
            lastRevisionCheckByTicker[ticker] = Date()
        }

        let remoteFilingsRev = revResp?.revisions?["filings"]
        let remoteEventsRev = revResp?.revisions?["events"]
        let remoteCfg = revResp?.config

        func shouldRefresh(hasLocal: Bool, cacheKey: String, remoteRev: String?) async -> Bool {
            if force || !hasLocal { return true }
            guard revResp != nil else { return false }
            let meta = await diskCache.metaAsync(forKey: cacheKey)
            if let remoteCfg, meta?.config != remoteCfg { return true }
            if let remoteRev, meta?.revision != remoteRev { return true }
            return false
        }

        // A complete list of SEC documents can predate its first published analysis.
        let fetchFilings = await shouldRefresh(
            hasLocal: hasEarningsReport(for: ticker) && phases[ticker]?[.filings] == .ready,
            cacheKey: filingsCacheKey(ticker), remoteRev: remoteFilingsRev
        )
        let fetchEvents = await shouldRefresh(
            hasLocal: eventsByTicker[ticker] != nil && phases[ticker]?[.events] == .ready,
            cacheKey: eventsCacheKey(ticker), remoteRev: remoteEventsRev
        )

        async let filings: Void = fetchFilings
            ? loadFeed(.filings, ticker: ticker, force: true, rev: remoteFilingsRev, cfg: remoteCfg)
            : ()
        async let events: Void = fetchEvents
            ? loadFeed(.events, ticker: ticker, force: true, rev: remoteEventsRev, cfg: remoteCfg)
            : ()
        _ = await (filings, events)
    }

    func phase(_ feed: CompanyFeed) -> FeedPhase? {
        phases[selectedTicker]?[feed]
    }

    func hasCachedData(_ feed: CompanyFeed) -> Bool {
        switch feed {
        case .filings: hasEarningsReport(for: selectedTicker)
        case .events: eventsByTicker[selectedTicker]?.isEmpty == false
        }
    }

    func loadFeed(
        _ feed: CompanyFeed,
        ticker: String,
        force: Bool = true,
        rev: String? = nil,
        cfg: String? = nil
    ) async {
        let phase = phases[ticker]?[feed]
        guard phase != .loading, force || phase != .ready else { return }
        phases[ticker, default: [:]][feed] = .loading
        do {
            switch feed {
            case .filings:
                let key = filingsCacheKey(ticker)
                let etag = filingsByTicker[ticker] == nil ? nil : await diskCache.metaAsync(forKey: key)?.etag
                switch try await api.fetchFilings(ticker: ticker, rev: rev, cfg: cfg, ifNoneMatch: etag) {
                case .modified(let result, let data, let newETag):
                    guard result.status == "ready", let payload = result.filings else {
                        throw URLError(.badServerResponse)
                    }
                    filingDetailsByKey = filingDetailsByKey.filter { !$0.key.hasPrefix("\(ticker):") }
                    filingsByTicker[ticker] = payload.filings
                    diskCache.saveRaw(data, forKey: key, etag: newETag, revision: rev, config: cfg)
                case .notModified(let newETag):
                    diskCache.touch(forKey: key, etag: newETag, revision: rev, config: cfg)
                }
            case .events:
                let key = eventsCacheKey(ticker)
                let etag = eventsByTicker[ticker] == nil ? nil : await diskCache.metaAsync(forKey: key)?.etag
                switch try await api.fetchEvents(ticker: ticker, rev: rev, cfg: cfg, ifNoneMatch: etag) {
                case .modified(let result, let data, let newETag):
                    guard result.status == "ready", let payload = result.events else {
                        throw URLError(.badServerResponse)
                    }
                    eventsByTicker[ticker] = payload.events
                    diskCache.saveRaw(data, forKey: key, etag: newETag, revision: rev, config: cfg)
                case .notModified(let newETag):
                    diskCache.touch(forKey: key, etag: newETag, revision: rev, config: cfg)
                }
            }
            streamBlocksByTicker[ticker] = Self.buildStreamBlocks(
                filings: filingsByTicker[ticker] ?? [],
                events: eventsByTicker[ticker] ?? [],
                companyName: streamCompanyName(for: ticker)
            )
            phases[ticker, default: [:]][feed] = .ready
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled {
                if phases[ticker]?[feed] == .loading {
                    let cached: Bool = switch feed {
                    case .filings: filingsByTicker[ticker]?.isEmpty == false
                    case .events: eventsByTicker[ticker]?.isEmpty == false
                    }
                    phases[ticker, default: [:]][feed] = cached ? .ready : nil
                }
                return
            }
            phases[ticker, default: [:]][feed] = .failed
        }
    }

    func cachedFilingDetail(ticker: String, accession: String) -> FilingDetailAPIResponse? {
        let memKey = "\(ticker):\(accession)"
        if let cached = filingDetailsByKey[memKey] {
            return cached
        }
        guard let entry = diskCache.load(FilingDetailAPIResponse.self, forKey: filingDetailCacheKey(ticker, accession)) else { return nil }
        let feed = diskCache.meta(forKey: filingsCacheKey(ticker))
        guard (feed?.revision == nil || entry.meta.revision == feed?.revision),
              (feed?.config == nil || entry.meta.config == feed?.config) else { return nil }
        return entry.value
    }

    func loadFilingDetail(ticker: String, accession: String) async -> FilingDetailAPIResponse? {
        let memKey = "\(ticker):\(accession)"
        if let cached = filingDetailsByKey[memKey] {
            return cached
        }

        let cacheKey = filingDetailCacheKey(ticker, accession)
        let currentFilingsMeta = await diskCache.metaAsync(forKey: filingsCacheKey(ticker))
        let currentFilingsRev = currentFilingsMeta?.revision
        let currentCfg = currentFilingsMeta?.config

        let diskEntry = await diskCache.loadAsync(FilingDetailAPIResponse.self, forKey: cacheKey)
        if let diskEntry {
            let revMatches = currentFilingsRev == nil || diskEntry.meta.revision == currentFilingsRev
            let cfgMatches = currentCfg == nil || diskEntry.meta.config == currentCfg
            if revMatches && cfgMatches {
                filingDetailsByKey[memKey] = diskEntry.value
                return diskEntry.value
            }
        }

        if let result = try? await api.fetchFilingDetail(
            ticker: ticker,
            accession: accession,
            rev: currentFilingsRev,
            cfg: currentCfg,
            ifNoneMatch: diskEntry?.meta.etag
        ) {
            switch result {
            case .modified(let detail, let data, let etag):
                filingDetailsByKey[memKey] = detail
                diskCache.saveRaw(data, forKey: cacheKey, etag: etag, revision: currentFilingsRev, config: currentCfg)
                return detail
            case .notModified(let etag):
                if let diskEntry {
                    diskCache.touch(forKey: cacheKey, etag: etag, revision: currentFilingsRev, config: currentCfg)
                    filingDetailsByKey[memKey] = diskEntry.value
                    return diskEntry.value
                }
            }
        }

        if let diskEntry {
            filingDetailsByKey[memKey] = diskEntry.value
            return diskEntry.value
        }
        return nil
    }

    func loadMarketDaily(ticker: String, force: Bool = false) async {
        let key = ticker.trimmingCharacters(in: .whitespacesAndNewlines).uppercased()
        guard !key.isEmpty else { return }

        if let current = marketDailyTasks[key] {
            await current.value
            return
        }
        let task = Task { await refreshDailyBars(key, force: force) }
        marketDailyTasks[key] = task
        await task.value
        marketDailyTasks[key] = nil
    }

    private func refreshDailyBars(_ key: String, force: Bool) async {
        let cacheKey = marketDailyCacheKey(key)
        if marketDailyByTicker[key] == nil,
           let cached = await diskCache.loadAsync(LiveMarketDailyDTO.self, forKey: cacheKey),
           cached.value.isValid(for: key) {
            marketDailyByTicker[key] = cached.value
            marketDailyStatusByTicker[key] = .ready
        }
        if !force, marketDailyByTicker[key] != nil,
           marketDailyStatusByTicker[key] == .ready,
           let meta = await diskCache.metaAsync(forKey: cacheKey),
           Date().timeIntervalSince(meta.savedAt) < marketDailyTTL {
            return
        }

        marketDailyStatusByTicker[key] = .loading
        do {
            let (body, data) = try await api.fetchMarketDaily(ticker: key)
            guard body.isValid(for: key) else {
                marketDailyStatusByTicker[key] = .failed
                return
            }
            marketDailyByTicker[key] = body
            marketDailyStatusByTicker[key] = .ready
            diskCache.saveRaw(data, forKey: cacheKey)
        } catch {
            // Keep the last known series visible, but never label a failed refresh as up to date.
            marketDailyStatusByTicker[key] = .failed
        }
    }

    func streamCompanyName(for ticker: String) -> String {
        companies.first(where: { $0.ticker == ticker })?.displayName ?? ticker
    }

    static func buildStreamBlocks(
        filings: [PublicFilingDigestDTO],
        events: [CompanyEventDTO],
        companyName: String
    ) -> [CompanyStreamBlock] {
        func readable(_ value: String?) -> String? {
            guard let title = value.trimmedNonEmpty,
                  title.range(of: #"[一-龥]"#, options: .regularExpression) != nil,
                  title.range(of: #"^(?:Form )?[A-Za-z0-9 /-]+(?:申报|公告|文件)$|^(?:公司)?(?:发布|提交)?(?:了一份)?(?:公告|申报|文件)$"#, options: .regularExpression) == nil else { return nil }
            return title
        }
        let earningsFilings = filings.filter {
            $0.isEarningsReport == true || ($0.periodEnd != nil && !($0.periodEnd?.isEmpty ?? true))
        }
        let filingsByAccession = Dictionary(filings.map { ($0.accessionNumber, $0) }, uniquingKeysWith: { first, _ in first })

        var entries: [CompanyStreamItem] = []
        var seenAccessions = Set<String>()

        let shared = Dictionary(grouping: earningsFilings.filter { $0.sharedReport == true && $0.topicId != nil }) {
            $0.topicId ?? ""
        }
        var displayedTopics = Set<String>()
        for f in earningsFilings {
            // An index-only entry must not hide a separately summarized SEC event.
            guard f.publicationId != nil || f.hasReport == true || f.headline.trimmedNonEmpty != nil || !(f.highlights ?? []).isEmpty else { continue }
            guard seenAccessions.insert(f.accessionNumber).inserted else { continue }
            let dateStr = f.earningsDay
            let quarter = f.periodLabel.trimmedNonEmpty ?? f.periodEnd.trimmedNonEmpty.map { "截至 " + FinanceFormat.dotDate($0) } ?? ""
            let base = [companyName, quarter].filter { !$0.isEmpty }.joined(separator: " ")
            let title = readable(f.publicationTitle) ?? readable(f.headline) ?? readable(f.reportTitle) ?? base + " 财报业绩解读"
            let siblings = f.topicId.flatMap { shared[$0] } ?? []
            let peer = siblings.first(where: { $0.accessionNumber != f.accessionNumber && $0.sourceForm != nil })
            let sharedLabel = peer?.sourceForm.map { "与 \($0) 共用研读" } ?? (f.sharedReport == true ? "同季共用研读" : "")
            let repeatArticle = f.sharedReport == true && f.topicId.map { !displayedTopics.insert($0).inserted } == true
            let detailBody = f.publicationSummary.trimmedNonEmpty ?? buildFilingDetailBody(f)

            entries.append(CompanyStreamItem(
                id: "filing-\(f.accessionNumber)",
                kind: .earningsReport,
                accessionNumber: f.accessionNumber,
                category: .reports,
                title: title,
                disclosure: StreamDisclosure(
                    filedAt: dateStr, acceptedAt: f.acceptedAt, accession: f.accessionNumber,
                    category: f.disclosureLabel, form: f.form, details: [f.reportVersion, sharedLabel]
                ),
                quarterHeading: quarter,
                detailBody: detailBody,
                edgarUrl: f.edgarUrl,
                expectsLongReport: true,
                publicationId: f.publicationId,
                overallSignal: !repeatArticle && f.overallSignal?.isValid == true ? f.overallSignal : nil,
                highlights: repeatArticle ? [] : (f.highlights ?? []),
                fallbackHeadline: readable(f.headline),
                filingForm: f.sourceForm,
                filingTopic: f.topicId
            ))
        }

        // SEC sequence numbers can repeat across owners. Only expand the ID for ambiguous rows.
        func ownershipKey(_ event: CompanyEventDTO) -> String {
            let owner = event.insider?.ownerName.trimmedNonEmpty ?? ""
            return "\(event.filedAt.prefix(10))|\(owner)|\(event.id.suffix(6))"
        }
        let form4Numbers = Dictionary(
            grouping: events.filter { $0.form == "4" || $0.form == "4/A" }, by: ownershipKey
        )
        for e in events where !seenAccessions.contains(e.id) {
            if e.reviewStatus == nil, let insider = e.insider,
               ((insider.sold?.shares ?? 0) > 0) != ((insider.bought?.shares ?? 0) > 0) {
                let soldShares = insider.sold?.shares ?? 0
                let boughtShares = insider.bought?.shares ?? 0

                let isSell = soldShares >= boughtShares
                let actionWord = isSell ? "卖出" : "买入"
                seenAccessions.insert(e.id)
                let roleText = insider.title.trimmedNonEmpty ?? (insider.isDirector == true ? "董事" : "内部人")
                let quarter = inferQuarterHeading(from: e.eventDate ?? e.filedAt)

                var detailParts: [String] = ["申报人：\(insider.ownerName)（\(roleText)）"]
                if isSell {
                    var line = "卖出：\(soldShares.formatted()) 股"
                    if let avg = insider.sold?.averagePrice {
                        line += "，均价 \(FinanceFormat.price(avg))"
                    }
                    if let proceeds = insider.sold?.proceeds {
                        line += "，金额约 \(FinanceFormat.compactMoney(proceeds))"
                    }
                    detailParts.append(line)
                } else {
                    var line = "买入：\(boughtShares.formatted()) 股"
                    if let avg = insider.bought?.averagePrice {
                        line += "，均价 \(FinanceFormat.price(avg))"
                    }
                    if let cost = insider.bought?.cost {
                        line += "，金额约 \(FinanceFormat.compactMoney(cost))"
                    }
                    detailParts.append(line)
                }
                if insider.rule10b51 == true {
                    detailParts.append("交易计划：依据 Rule 10b5-1 预设交易计划执行。")
                }

                if let analysis = e.summary?.analystView.trimmedNonEmpty {
                    detailParts.append(analysis)
                }
                entries.append(CompanyStreamItem(
                    id: "event-\(e.id)",
                    kind: isSell ? .insiderSale : .insiderPurchase,
                    accessionNumber: e.id,
                    category: .management,
                    title: readable(e.summary?.headline) ?? "\(insider.ownerName) \(actionWord) \(max(soldShares,boughtShares).formatted()) 股",
                    disclosure: StreamDisclosure(
                        filedAt: e.filedAt, acceptedAt: e.acceptedAt, accession: e.id,
                        category: "内部人交易", form: e.form, details: [roleText]
                    ),
                    quarterHeading: quarter,
                    detailBody: detailParts.joined(separator: "\n\n"),
                    edgarUrl: e.documentUrl ?? e.edgarUrl, embeddedNotice: true, importance: e.importance
                ))
            } else {
                let matchingFiling = filingsByAccession[e.id]
                let security = e.items?.contains("1.05") == true
                let isOwnership = e.form == "4" || e.form == "4/A"
                let name = readable(e.summary?.headline) ?? readable(matchingFiling?.headline)
                    ?? readable(e.title) ?? (security ? "重大网络安全事件" : nil)
                let status = name != nil && e.analysisStatus == "pending" ? " · 分析中" : ""
                let headline: String
                if isOwnership && name == nil {
                    let number = form4Numbers[ownershipKey(e)]?.count == 1 ? String(e.id.suffix(6)) : e.id
                    let owner = e.insider?.ownerName.trimmedNonEmpty ?? "内部人持股变动"
                    headline = "\(owner) · #\(number)"
                } else {
                    headline = (name ?? (e.analysisStatus == "unavailable" ? "原文暂不可用" : "正在核实原文")) + status
                }
                let reviewLabel: String? = switch e.reviewStatus {
                case "pending": "等待深度分析"
                case "running": "深度分析中"
                case "failed": "深度分析暂不可用"
                case "verify": "待复核"
                default: nil
                }

                seenAccessions.insert(e.id)
                let isMgmt = isOwnership || e.eventClass == "executive" || e.eventClass == "insider"
                let classWord = security ? "网络安全" : (isOwnership ? "持股变动" : eventClassLabel(e.eventClass))
                let trade = e.subtype == "trade"
                let kind: CompanyStreamItem.Kind = trade ? ((e.insider?.bought?.shares ?? 0) > 0 ? .insiderPurchase : .insiderSale) : (isMgmt ? .executive : .other)
                let quarter = inferQuarterHeading(from: e.eventDate ?? e.filedAt)

                let detailBody: String
                if let view = e.summary?.analystView.trimmedNonEmpty {
                    detailBody = view
                } else if let view = matchingFiling?.analystView.trimmedNonEmpty {
                    detailBody = view
                } else {
                    detailBody = e.analysisStatus == "pending" ? "已收到这份申报，解读完成后会在这里更新。" : "已收录这份申报，暂时没有可用的中文解读。"
                }

                entries.append(CompanyStreamItem(
                    id: "event-\(e.id)",
                    kind: kind,
                    accessionNumber: e.id,
                    category: isMgmt ? .management : (e.financial ?? (e.eventClass == "earnings") ? .reports : .notices),
                    title: headline,
                    disclosure: StreamDisclosure(
                        filedAt: e.filedAt, acceptedAt: e.acceptedAt ?? matchingFiling?.acceptedAt, accession: e.id,
                        category: classWord, form: e.form, details: [reviewLabel]
                    ),
                    quarterHeading: quarter,
                    detailBody: detailBody,
                    edgarUrl: e.documentUrl ?? e.edgarUrl ?? matchingFiling?.edgarUrl,
                    expectsLongReport: (matchingFiling?.expectsLongReport ?? false) || detailBody.count >= FilingDetailAPIResponse.longReportCharThreshold,
                    embeddedNotice: true,
                    importance: security || e.financial == true ? "key" : e.importance,
                    subtype: e.subtype,
                    group: e.group,
                    needsVerification: name == nil || e.importance == nil && !security && e.analysisStatus == "unavailable"
                ))
            }
        }

        for f in filings where !seenAccessions.contains(f.accessionNumber) {
            guard let headline = readable(f.headline) else { continue }
            seenAccessions.insert(f.accessionNumber)
            let dateStr = f.earningsDay
            let detailBody = buildFilingDetailBody(f)
            entries.append(CompanyStreamItem(
                id: "filing-\(f.accessionNumber)",
                accessionNumber: f.accessionNumber,
                category: .reports,
                title: headline,
                disclosure: StreamDisclosure(
                    filedAt: dateStr, acceptedAt: f.acceptedAt, accession: f.accessionNumber,
                    category: "公告", form: f.form
                ),
                quarterHeading: inferQuarterHeading(from: dateStr),
                detailBody: detailBody,
                edgarUrl: f.edgarUrl,
                expectsLongReport: f.expectsLongReport || detailBody.count >= FilingDetailAPIResponse.longReportCharThreshold
            ))
        }

        let sorted = entries.sorted { $0.disclosure.isNewer(than: $1.disclosure) }
        var blocks: [CompanyStreamBlock] = []
        var purchases: [CompanyStreamItem] = []
        func finishPurchases() {
            guard let first = purchases.first else { return }
            blocks.append(purchases.count > 1 ? .insiderDay(first.disclosure.day, purchases) : .standalone(first))
            purchases.removeAll(keepingCapacity: true)
        }
        // Group only consecutive buys. An intervening filing or sale keeps its exact place.
        for item in sorted {
            if item.kind == .insiderPurchase, !item.disclosure.day.isEmpty {
                if purchases.first?.disclosure.day != item.disclosure.day { finishPurchases() }
                purchases.append(item)
            } else {
                finishPurchases()
                blocks.append(.standalone(item))
            }
        }
        finishPurchases()
        return blocks
    }

    private static func buildFilingDetailBody(_ f: PublicFilingDigestDTO) -> String {
        var detailLines: [String] = []
        if let view = f.analystView.trimmedNonEmpty { detailLines.append(view) }
        if detailLines.isEmpty {
            detailLines.append("该份财报研读已收录，点击可查看完整分析与底层数据源。")
        }
        return detailLines.joined(separator: "\n\n")
    }

    private static func eventClassLabel(_ raw: String?) -> String {
        switch raw {
        case "earnings": "业绩"
        case "guidance": "指引"
        case "executive": "高管变动"
        case "financing": "融资"
        case "deal": "交易合作"
        case "capital_return": "资本回报"
        case "legal": "法律事项"
        default: "公告"
        }
    }

    private static func inferQuarterHeading(from iso: String) -> String {
        guard iso.count >= 7,
              let year = Int(iso.prefix(4)),
              let month = Int(iso.dropFirst(5).prefix(2)) else {
            return "近期动态"
        }
        let q = ((month - 1) / 3) + 1
        return "\(year) 财年 Q\(q)"
    }
}
