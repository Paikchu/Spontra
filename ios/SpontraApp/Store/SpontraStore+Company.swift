import Foundation
import SwiftUI

extension SpontraStore {
    func refreshCompany(ticker: String) {
        Task { await refreshCompanyAsync(ticker: ticker) }
    }

    func refreshCompanyAsync(ticker: String) async {
        guard !ticker.isEmpty, refreshingCompanyTickers.insert(ticker).inserted else { return }
        let refreshMarketDaily = companySubView == .valuation
        defer { refreshingCompanyTickers.remove(ticker) }
        await loadCompanyBundle(ticker: ticker, force: true)
        if refreshMarketDaily { await loadMarketDaily(ticker: ticker, force: true) }
    }

    func loadCompanyBundle(ticker: String, force: Bool) async {
        guard !ticker.isEmpty else { return }
        hydrateCompanyFromDisk(ticker: ticker)

        if !force,
           valuationsByTicker[ticker] != nil,
           filingsByTicker[ticker] != nil,
           eventsByTicker[ticker] != nil,
           let lastCheck = lastRevisionCheckByTicker[ticker],
           Date().timeIntervalSince(lastCheck) < revisionCheckCooldown {
            return
        }

        // 先请求轻量级 /revision（~200 字节），仅对版本号或配置发生变化的资源发起网络拉取
        let revResp = try? await api.fetchRevisions(ticker: ticker)
        if revResp != nil {
            lastRevisionCheckByTicker[ticker] = Date()
        }

        let remoteValRev = revResp?.revisions?["valuation"]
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

        let fetchVal = await shouldRefresh(hasLocal: valuationsByTicker[ticker] != nil, cacheKey: valuationCacheKey(ticker), remoteRev: remoteValRev)
        let fetchFilings = await shouldRefresh(hasLocal: filingsByTicker[ticker] != nil, cacheKey: filingsCacheKey(ticker), remoteRev: remoteFilingsRev)
        let fetchEvents = await shouldRefresh(hasLocal: eventsByTicker[ticker] != nil, cacheKey: eventsCacheKey(ticker), remoteRev: remoteEventsRev)

        async let valuation: Void = fetchVal
            ? loadFeed(.valuation, ticker: ticker, force: true, rev: remoteValRev, cfg: remoteCfg)
            : ()
        async let filings: Void = fetchFilings
            ? loadFeed(.filings, ticker: ticker, force: true, rev: remoteFilingsRev, cfg: remoteCfg)
            : ()
        async let events: Void = fetchEvents
            ? loadFeed(.events, ticker: ticker, force: true, rev: remoteEventsRev, cfg: remoteCfg)
            : ()
        _ = await (valuation, filings, events)
    }

    func phase(_ feed: CompanyFeed) -> FeedPhase? {
        phases[selectedTicker]?[feed]
    }

    func hasCachedData(_ feed: CompanyFeed) -> Bool {
        switch feed {
        case .valuation: currentValuation != nil
        case .filings: filingsByTicker[selectedTicker]?.isEmpty == false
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
            case .valuation:
                let key = valuationCacheKey(ticker)
                let etag = await diskCache.metaAsync(forKey: key)?.etag
                switch try await api.fetchValuation(ticker: ticker, rev: rev, cfg: cfg, ifNoneMatch: etag) {
                case .modified(let result, let data, let newETag):
                    valuationsByTicker[ticker] = result
                    diskCache.saveRaw(data, forKey: key, etag: newETag, revision: rev, config: cfg)
                case .notModified(let newETag):
                    diskCache.touch(forKey: key, etag: newETag, revision: rev, config: cfg)
                }
            case .filings:
                let key = filingsCacheKey(ticker)
                let etag = await diskCache.metaAsync(forKey: key)?.etag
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
                let etag = await diskCache.metaAsync(forKey: key)?.etag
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
            if feed != .valuation {
                streamBlocksByTicker[ticker] = Self.buildStreamBlocks(
                    filings: filingsByTicker[ticker] ?? [],
                    events: eventsByTicker[ticker] ?? [],
                    companyName: streamCompanyName(for: ticker)
                )
            }
            phases[ticker, default: [:]][feed] = .ready
        } catch {
            if error is CancellationError || (error as? URLError)?.code == .cancelled {
                if phases[ticker]?[feed] == .loading {
                    let cached: Bool = switch feed {
                    case .valuation: valuationsByTicker[ticker] != nil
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

        let cacheKey = marketDailyCacheKey(key)
        if marketDailyByTicker[key] == nil,
           let cached = await diskCache.loadAsync(LiveMarketDailyDTO.self, forKey: cacheKey),
           cached.value.schemaVersion == "market-daily.v1",
           !cached.value.bars.isEmpty,
           marketDailyByTicker[key] == nil {
            marketDailyByTicker[key] = cached.value
            marketDailyStatusByTicker[key] = "ready"
        }

        let cachedMeta = await diskCache.metaAsync(forKey: cacheKey)
        if !force,
           marketDailyByTicker[key] != nil,
           let cachedMeta,
           Date().timeIntervalSince(cachedMeta.savedAt) < marketDailyTTL {
            return
        }

        if marketDailyByTicker[key] == nil {
            marketDailyStatusByTicker[key] = "loading"
        }
        do {
            let (body, data) = try await api.fetchMarketDaily(ticker: key)
            if body.schemaVersion == "market-daily.v1", !body.bars.isEmpty {
                marketDailyByTicker[key] = body
                marketDailyStatusByTicker[key] = "ready"
                diskCache.saveRaw(data, forKey: cacheKey)
            } else if marketDailyByTicker[key] == nil {
                marketDailyStatusByTicker[key] = "unavailable"
            }
        } catch {
            if marketDailyByTicker[key] == nil {
                marketDailyStatusByTicker[key] = "unavailable"
            }
        }
    }

    // MARK: 消费后端已合并的 /filings 与 /events，仅做时间倒序与同日内部人买入折叠（不在客户端做财报合并）

    func streamCompanyName(for ticker: String) -> String {
        companies.first(where: { $0.ticker == ticker })?.displayName ?? ticker
    }

    static func buildStreamBlocks(
        filings: [PublicFilingDigestDTO],
        events: [CompanyEventDTO],
        companyName: String
    ) -> [CompanyStreamBlock] {
        let earningsFilings = filings.filter {
            $0.isEarningsReport == true || ($0.periodEnd != nil && !($0.periodEnd?.isEmpty ?? true))
        }
        var standaloneFilingsByAcc: [String: PublicFilingDigestDTO] = [:]
        for f in filings where f.isEarningsReport != true && (f.periodEnd == nil || f.periodEnd?.isEmpty == true) {
            standaloneFilingsByAcc[f.accessionNumber] = f
        }

        var entries: [CompanyStreamItem] = []
        var seenAccessions = Set<String>()

        let shared = Dictionary(grouping: earningsFilings.filter { $0.sharedReport == true && $0.topicId != nil }) {
            $0.topicId ?? ""
        }
        // Each filing keeps its own route. Only the first entry repeats all
        // highlights from a shared historical analysis.
        var displayedTopics = Set<String>()
        for f in earningsFilings {
            guard seenAccessions.insert(f.accessionNumber).inserted else { continue }
            guard f.hasReport == true || f.headline.trimmedNonEmpty != nil || !(f.highlights ?? []).isEmpty else { continue }
            let dateStr = f.earningsDay
            let dateLabel = dateStr.isEmpty ? "" : FinanceFormat.dotDate(dateStr)
            let quarter = f.periodLabel.trimmedNonEmpty ?? f.periodEnd.trimmedNonEmpty.map { "截至 " + FinanceFormat.dotDate($0) } ?? ""
            let base = [companyName, quarter].filter { !$0.isEmpty }.joined(separator: " ")
            let title = f.sourceForm == nil ? (f.reportTitle.trimmedNonEmpty ?? base) : base
            let siblings = f.topicId.flatMap { shared[$0] } ?? []
            let peer = siblings.first(where: { $0.accessionNumber != f.accessionNumber && $0.sourceForm != nil })
            let sharedLabel = peer?.sourceForm.map { "与 \($0) 共用研读" } ?? (f.sharedReport == true ? "同季共用研读" : "")
            let repeatArticle = f.sharedReport == true && f.topicId.map { !displayedTopics.insert($0).inserted } == true
            let metaLine = [dateLabel, f.disclosureLabel, sharedLabel].filter { !$0.isEmpty }.joined(separator: " · ")
            let detailBody = buildFilingDetailBody(f)

            entries.append(CompanyStreamItem(
                id: "filing-\(f.accessionNumber)",
                kind: .earningsReport,
                accessionNumber: f.accessionNumber,
                category: .reports,
                iconName: "doc.on.doc.fill",
                isNegativeSignal: false,
                title: title,
                metaLine: metaLine,
                sortDate: dateStr,
                quarterHeading: quarter,
                detailBody: detailBody,
                sourceLabel: dateLabel,
                edgarUrl: f.edgarUrl,
                expectsLongReport: true,
                overallSignal: repeatArticle ? nil : f.overallSignal,
                highlights: repeatArticle ? [] : (f.highlights ?? []),
                fallbackHeadline: f.headline.trimmedNonEmpty,
                filingForm: f.sourceForm,
                filingTopic: f.topicId
            ))
        }

        // 2. 非财报事件（重大公告 / 高管变动 / Form 4 内部人交易；业绩 8-K 已在后端吸收）
        for e in events.prefix(120) {
            if let insider = e.insider {
                let soldShares = insider.sold?.shares ?? 0
                let boughtShares = insider.bought?.shares ?? 0
                // 过滤掉无买卖方向的纯授股/行权噪音，聚焦真实卖出或买入
                guard soldShares > 0 || boughtShares > 0 else { continue }

                let isSell = soldShares >= boughtShares
                let actionWord = isSell ? "卖出" : "买入"
                let md = FinanceFormat.shortMonthDay(e.filedAt)
                let roleText = insider.title ?? (insider.isDirector == true ? "董事" : "内部人")
                let metaLine = "\(md) · 内部人交易 · \(roleText) · Form \(e.form)"
                let quarter = inferQuarterHeading(from: e.eventDate ?? e.filedAt)

                var detailParts: [String] = ["申报人：\(insider.ownerName)（\(roleText)）"]
                if isSell {
                    var line = "公开市场卖出：\(Int(soldShares).formatted()) 股"
                    if let avg = insider.sold?.averagePrice {
                        line += "，均价 \(FinanceFormat.price(avg))"
                    }
                    if let proceeds = insider.sold?.proceeds {
                        line += "，金额约 \(FinanceFormat.compactMoney(proceeds))"
                    }
                    detailParts.append(line)
                } else {
                    var line = "公开市场买入：\(Int(boughtShares).formatted()) 股"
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

                entries.append(CompanyStreamItem(
                    id: "event-\(e.id)",
                    kind: soldShares == 0 ? .insiderPurchase : .other,
                    accessionNumber: nil,
                    category: .management,
                    iconName: isSell ? "arrow.down.right.circle" : "arrow.up.right.circle",
                    isNegativeSignal: isSell,
                    title: "\(insider.ownerName) \(actionWord)",
                    metaLine: metaLine,
                    sortDate: e.filedAt,
                    quarterHeading: quarter,
                    detailBody: detailParts.joined(separator: "\n\n"),
                    sourceLabel: "SEC Form \(e.form) · 披露日 \(e.filedAt)",
                    edgarUrl: e.edgarUrl
                ))
            } else if !seenAccessions.contains(e.id) {
                let matchingFiling = standaloneFilingsByAcc[e.id]
                let headline = e.summary?.headline.trimmedNonEmpty ?? matchingFiling?.headline.trimmedNonEmpty
                guard let headline else { continue }

                seenAccessions.insert(e.id)
                let md = FinanceFormat.shortMonthDay(e.filedAt)
                let isMgmt = e.eventClass == "executive"
                let classWord = eventClassLabel(e.eventClass)
                let quarter = inferQuarterHeading(from: e.eventDate ?? e.filedAt)

                let detailBody: String
                if let view = e.summary?.analystView.trimmedNonEmpty {
                    detailBody = view
                } else if let matchingFiling {
                    detailBody = buildFilingDetailBody(matchingFiling)
                } else {
                    detailBody = headline
                }

                entries.append(CompanyStreamItem(
                    id: "event-\(e.id)",
                    accessionNumber: e.id,
                    category: isMgmt ? .management : .reports,
                    iconName: isMgmt ? "person.badge.clock" : "doc.text",
                    isNegativeSignal: false,
                    title: headline,
                    metaLine: "\(md) · \(classWord) · \(e.form)",
                    sortDate: e.filedAt,
                    quarterHeading: quarter,
                    detailBody: detailBody,
                    sourceLabel: "SEC \(e.form) · 披露日 \(e.filedAt)",
                    edgarUrl: e.edgarUrl ?? matchingFiling?.edgarUrl,
                    expectsLongReport: (matchingFiling?.expectsLongReport ?? false) || detailBody.count >= FilingDetailAPIResponse.longReportCharThreshold
                ))
            }
        }

        // 3. 兜底：若 /filings 中有带标题的非财报独立公告未出现在 /events 中，也纳入时间线
        for f in filings where !seenAccessions.contains(f.accessionNumber) {
            guard let headline = f.headline.trimmedNonEmpty else { continue }
            seenAccessions.insert(f.accessionNumber)
            let dateStr = f.date ?? f.filingDate
            let md = FinanceFormat.shortMonthDay(dateStr)
            let detailBody = buildFilingDetailBody(f)
            entries.append(CompanyStreamItem(
                id: "filing-\(f.accessionNumber)",
                accessionNumber: f.accessionNumber,
                category: .reports,
                iconName: "doc.text",
                isNegativeSignal: false,
                title: headline,
                metaLine: "\(md) · 公告 · \(f.form)",
                sortDate: dateStr,
                quarterHeading: inferQuarterHeading(from: dateStr),
                detailBody: detailBody,
                sourceLabel: "SEC \(f.form) · 披露日 \(dateStr)",
                edgarUrl: f.edgarUrl,
                expectsLongReport: f.expectsLongReport || detailBody.count >= FilingDetailAPIResponse.longReportCharThreshold
            ))
        }

        // 4. 按披露日期倒序排列（同日财报研读优先），同日多条内部人买入折叠为一组
        let sorted = entries.sorted { lhs, rhs in
            if lhs.sortDate != rhs.sortDate {
                return lhs.sortDate > rhs.sortDate
            }
            if (lhs.kind == .earningsReport) != (rhs.kind == .earningsReport) {
                return lhs.kind == .earningsReport
            }
            if lhs.kind == .earningsReport { return lhs.id > rhs.id }
            return lhs.id < rhs.id
        }

        var blocks: [CompanyStreamBlock] = []
        let purchasesByDay = Dictionary(grouping: sorted.filter { $0.kind == .insiderPurchase }) {
            String($0.sortDate.prefix(10))
        }
        for item in sorted {
            if item.kind == .insiderPurchase {
                let day = String(item.sortDate.prefix(10))
                if let trades = purchasesByDay[day], trades.count > 1 {
                    if trades.first?.id == item.id {
                        blocks.append(.insiderDay(day, trades))
                    }
                    continue
                }
            }
            blocks.append(.standalone(item))
        }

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
