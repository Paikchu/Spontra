import Foundation

/// Exchange dates are calendar labels, independent of the device time zone.
enum TradingDay {
    private static let format = Date.ISO8601FormatStyle().year().month().day()
    private static let calendar: Calendar = {
        var value = Calendar(identifier: .gregorian)
        value.timeZone = .gmt
        return value
    }()

    static func offset(_ day: String, _ component: Calendar.Component, by amount: Int) -> String? {
        guard let date = try? format.parse(day), format.format(date) == day,
              let result = calendar.date(byAdding: component, value: amount, to: date) else { return nil }
        return format.format(result)
    }
}

struct TechnicalAnalysis: Sendable {
    struct Point: Sendable, Identifiable {
        let bar: DailyPriceBarDTO
        let averages: [Int: Double]
        let rsi: Double?
        let moneyFlow: MoneyFlow
        var id: String { bar.time }
        var mfi: Double? {
            if case let .value(value) = moneyFlow { return value }
            return nil
        }

        // Labels should agree with the one-decimal readings on screen.
        var displayedRSI: Double? { rsi.map { ($0 * 10).rounded() / 10 } }
        var displayedMFI: Double? { mfi.map { ($0 * 10).rounded() / 10 } }
    }

    enum MoneyFlow: Sendable, Equatable {
        case value(Double)
        case insufficientHistory
        case missingVolume
        case noDirectionalFlow
    }

    struct Bounds: Sendable {
        let low: Double
        let high: Double

        init?(_ bars: ArraySlice<DailyPriceBarDTO>, sessions: Int? = nil) {
            let n = sessions ?? bars.count
            guard n > 0, bars.count >= n else { return nil }
            let sample = bars.suffix(n)
            guard let low = sample.lazy.map(\.low).min(), let high = sample.lazy.map(\.high).max() else { return nil }
            self.low = low
            self.high = high
        }
    }

    struct Band: Sendable, Identifiable {
        let id: Int
        let low: Double
        let high: Double
        let share: Double
        var midpoint: Double { (low + high) / 2 }
    }

    struct Level: Sendable, Identifiable {
        let id: String
        let price: Double?
        let basis: String
    }

    let points: [Point]
    let latest: Point
    let previousClose: Double?
    let intraday: DailyPriceBarDTO?
    let periods: [Int]
    let window: Bounds
    let fullYear: Bool
    let twenty: Bounds?
    let sixty: Bounds?
    let bands: [Band]
    let rankedBands: [Band]
    let volumeDays: Int

    var close: Double { latest.bar.close }
    var rsi: Double? { latest.rsi }
    var mfi: Double? { latest.mfi }
    var windowLabel: String { fullYear ? "52 周" : "\(points.count) 个交易日" }

    init?(_ market: LiveMarketDailyDTO) {
        // A live quote is useful to show, but is not a close for the moving averages or volume bins.
        let partial = market.lastBarIsPartial ?? (market.marketState == "regular")
        let history = market.bars.dropLast(partial ? 1 : 0)
        guard let last = history.last,
              let cutoff = TradingDay.offset(last.time, .day, by: -363),
              let oneWeekLater = TradingDay.offset(cutoff, .day, by: 6) else { return nil }
        let visible = history.suffix(from: history.firstIndex { $0.time >= cutoff } ?? history.endIndex)
        guard let first = visible.first, let bounds = Bounds(visible) else { return nil }
        let periods = history.count < 50 ? [5, 10, 20] : [20, 50, 200]
        // Accumulate before cropping the chart, so the first point can have a full SMA200.
        var totals = Array(repeating: 0.0, count: periods.count)
        var series: [Point] = []
        series.reserveCapacity(visible.count)
        for i in history.indices {
            var averages: [Int: Double] = [:]
            for (index, days) in periods.enumerated() {
                totals[index] += history[i].close
                if i >= days { totals[index] -= history[i - days].close }
                if i >= visible.startIndex, i + 1 >= days {
                    averages[days] = totals[index] / Double(days)
                }
            }
            if i >= visible.startIndex {
                let throughToday = history[...i]
                series.append(Point(bar: history[i], averages: averages,
                                    rsi: Self.relativeStrength(throughToday),
                                    moneyFlow: Self.moneyFlowIndex(throughToday)))
            }
        }
        guard let latest = series.last else { return nil }
        self.points = series
        self.periods = periods
        self.latest = latest
        self.intraday = partial ? market.bars.last : nil
        self.previousClose = history.dropLast().last?.close
        self.fullYear = first.time <= oneWeekLater
        self.window = bounds
        self.twenty = Bounds(history, sessions: 20)
        self.sixty = Bounds(history, sessions: 60)
        self.volumeDays = visible.count { ($0.volume ?? -1) >= 0 }
        self.bands = Self.volumeProfile(visible, bounds: bounds)
        self.rankedBands = bands.filter { $0.share > 0 }.sorted {
            $0.share == $1.share ? $0.id < $1.id : $0.share > $1.share
        }
    }

    func chartPoints(months: Int) -> ArraySlice<Point> {
        guard months > 0, let start = TradingDay.offset(latest.id, .month, by: -months) else { return points[...] }
        return points.drop { $0.id < start }
    }

    /// The sheet uses fourteen simple close-to-close differences, not Wilder smoothing.
    private static func relativeStrength(_ history: ArraySlice<DailyPriceBarDTO>) -> Double? {
        guard history.count >= 15 else { return nil }
        let sample = history.suffix(15)
        var gains = 0.0, losses = 0.0
        for (previous, current) in zip(sample, sample.dropFirst()) {
            let difference = current.close - previous.close
            gains += max(0, difference)
            losses += max(0, -difference)
        }
        return gains + losses == 0 ? 50 : 100 * gains / (gains + losses)
    }

    static func strengthLabel(_ value: Double) -> String {
        if value > 70 { return "超买" }
        if value >= 55 { return "偏强" }
        if value >= 45 { return "中性" }
        if value >= 30 { return "偏弱" }
        return "超卖"
    }

    private static func moneyFlowIndex(_ history: ArraySlice<DailyPriceBarDTO>) -> MoneyFlow {
        func typicalPrice(_ bar: DailyPriceBarDTO) -> Double {
            (bar.high + bar.low + bar.close) / 3
        }

        // The first bar only establishes direction for the first of 14 flow days.
        let sample = history.suffix(15)
        guard sample.count == 15, let first = sample.first else { return .insufficientHistory }
        var previous = typicalPrice(first)
        var positive = 0.0, negative = 0.0
        for bar in sample.dropFirst() {
            guard let volume = bar.volume, volume.isFinite, volume >= 0 else { return .missingVolume }
            let price = typicalPrice(bar)
            if price > previous { positive += price * volume }
            if price < previous { negative += price * volume }
            previous = price
        }
        let total = positive + negative
        guard total.isFinite, total > 0 else { return .noDirectionalFlow }
        return .value(positive / total * 100)
    }

    static func moneyFlowLabel(_ value: Double) -> String {
        if value >= 90 { return "极端超买" }
        if value > 80 { return "超买" }
        if value <= 10 { return "极端超卖" }
        if value < 20 { return "超卖" }
        return "中性"
    }

    // Assign a day's entire volume to its closing-price interval. The uppermost edge is inclusive.
    private static func volumeProfile(_ bars: ArraySlice<DailyPriceBarDTO>, bounds: Bounds) -> [Band] {
        let count = 12
        let width = (bounds.high - bounds.low) / Double(count)
        guard width > 0 else { return [] }
        var volumes = Array(repeating: 0.0, count: count)
        for bar in bars {
            guard let volume = bar.volume, volume.isFinite, volume > 0 else { continue }
            // Compare to the actual edges, avoiding fractional indices rounding below a boundary.
            let index = (1..<count).first { bar.close < bounds.low + width * Double($0) } ?? count
            volumes[index - 1] += volume
        }
        let total = volumes.reduce(0, +)
        guard total > 0 else { return [] }
        return volumes.indices.map { i in
            Band(id: i, low: bounds.low + width * Double(i), high: bounds.low + width * Double(i + 1),
                 share: volumes[i] / total)
        }
    }

    var alignment: String? {
        guard let mid = latest.averages[50], let long = latest.averages[200] else { return nil }
        if abs(mid - long) < max(mid, long) * 1e-10 { return "50 日线与 200 日线重合" }
        if let previous = points.dropLast().last?.averages, let m = previous[50], let l = previous[200] {
            if m <= l && mid > long { return "50 日线上穿 200 日线 · 金叉" }
            if m >= l && mid < long { return "50 日线下穿 200 日线 · 死叉" }
        }
        return mid > long ? "50 日线高于 200 日线" : "50 日线低于 200 日线"
    }

    /// Reference levels are identified by their source, not sorted by distance.
    var levels: [Level] {
        let below = rankedBands.prefix(6).map(\.midpoint).filter { $0 < close }.max()
        let high20 = twenty?.high
        let high50 = latest.averages[50]
        let first = high20.map { max($0, high50 ?? $0) }
        let use50 = (high50 ?? 0) > (high20 ?? 0)
        let resistance: Level
        if let long = latest.averages[200], long > (first ?? close) {
            resistance = Level(id: "R2", price: long, basis: "200 日均线")
        } else if let high = sixty?.high, high > (first ?? close) {
            resistance = Level(id: "R2", price: high, basis: "60 日高点")
        } else {
            resistance = Level(id: "R2", price: window.high > (first ?? close) ? window.high : nil,
                               basis: fullYear ? "52 周高点" : "样本高点")
        }
        return [
            Level(id: "S1", price: twenty?.low, basis: "20 日低点"),
            Level(id: "S2", price: below, basis: "下方最近密集区中枢"),
            Level(id: "S3", price: window.low, basis: fullYear ? "52 周低点" : "样本低点"),
            Level(id: "R1", price: first, basis: use50 ? "50 日均线" : "20 日高点"),
            resistance
        ]
    }
}
