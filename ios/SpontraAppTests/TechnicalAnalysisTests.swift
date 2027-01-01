import Foundation
import Testing
@testable import Spontra

struct TechnicalAnalysisTests {
    private func bars(_ prices: [Double], volume: Double? = 100) throws -> [DailyPriceBarDTO] {
        try prices.enumerated().map { i, close in
            let date = try #require(TradingDay.offset("2024-01-01", .day, by: i))
            return DailyPriceBarDTO(time: date, open: close, high: close + 1, low: close - 1,
                                    close: close, volume: volume)
        }
    }

    private func market(_ bars: [DailyPriceBarDTO], partial: Bool = false) -> LiveMarketDailyDTO {
        LiveMarketDailyDTO(schemaVersion: "market-daily.v1", ticker: "EX.A", currency: "USD",
                           livePrice: bars.last?.close, liveDate: bars.last?.time,
                           marketState: partial ? "regular" : "closed", lastBarIsPartial: partial,
                           previousClose: bars.dropLast().last?.close, fiftyTwoWeekLow: nil,
                           fiftyTwoWeekHigh: nil, bars: bars)
    }

    @Test func warmUpPrecedesVisibleYearAndRangeSwitchDoesNotRecomputeAverages() throws {
        let data = try bars((1...600).map { Double($0 + 100) })
        let snapshot = try #require(TechnicalAnalysis(market(data)))
        #expect(snapshot.points.count == 364)
        #expect(snapshot.fullYear)
        #expect(snapshot.points[0].averages[200] == 237.5)
        #expect(snapshot.points[0].mfi == 100)
        #expect(snapshot.latest.averages[20] == 690.5)
        #expect(snapshot.latest.averages[50] == 675.5)
        #expect(snapshot.latest.averages[200] == 600.5)
        #expect(snapshot.chartPoints(months: 1).last?.averages[200] == 600.5)
        #expect(snapshot.chartPoints(months: 3).count < snapshot.chartPoints(months: 6).count)
        #expect(snapshot.window.low == 336)
        #expect(snapshot.window.high == 701)
        #expect(snapshot.twenty?.low == 680)
        #expect(snapshot.sixty?.low == 640)
        #expect(TechnicalFormat.price(snapshot.close, currency: "USD") == "$700.00")
        #expect(snapshot.latest.averages[20] == 690.5 && snapshot.latest.averages[50] == 675.5)
        #expect(snapshot.latest.displayedMFI == 100 && snapshot.latest.displayedRSI == 100)
        #expect(snapshot.alignment == "50 日线高于 200 日线")
        #expect(snapshot.rsi == 100)
    }

    @Test func partialDayCannotMoveTheCloseOrEnterAnyIndicator() throws {
        var data = try bars(Array(repeating: 200.0, count: 25))
        data.append(DailyPriceBarDTO(time: "2024-01-26", open: 200, high: 999, low: 1, close: 900, volume: 100_000))
        let snapshot = try #require(TechnicalAnalysis(market(data, partial: true)))
        #expect(snapshot.points.count == 25)
        #expect(snapshot.intraday?.close == 900)
        #expect(snapshot.close == 200)
        #expect(snapshot.previousClose == 200)
        #expect(snapshot.window.high == 201)
        #expect(snapshot.window.low == 199)
        #expect(snapshot.latest.averages[20] == 200)
        #expect(snapshot.volumeDays == 25)
        #expect(snapshot.rsi == 50)
        #expect(snapshot.mfi == nil)
        #expect(snapshot.latest.id == "2024-01-25")
        #expect(TechnicalFormat.price(snapshot.close, currency: "USD") == "$200.00")
        #expect(snapshot.latest.displayedRSI == 50)
        #expect(snapshot.latest.displayedMFI == nil)
        #expect(TechnicalAnalysis(market([data[0]], partial: true)) == nil)
        #expect(TechnicalAnalysis(market([])) == nil)
    }

    @Test func shortHistoryAndMissingVolumeDoNotProduceLongAveragesOrInventPeaks() throws {
        let data = try bars((1...199).map { Double($0 + 1) }, volume: nil)
        let ipo = try #require(TechnicalAnalysis(market(Array(data.prefix(25)))))
        #expect(!ipo.fullYear)
        #expect(ipo.periods == [5, 10, 20])
        #expect(ipo.latest.averages == [5: 24, 10: 21.5, 20: 16.5])
        #expect(ipo.sixty == nil)
        #expect(ipo.twenty?.low == 6)
        #expect(ipo.bands.isEmpty)
        #expect(ipo.levels[1].price == nil)
        let halfYear = try #require(TechnicalAnalysis(market(data)))
        #expect(halfYear.latest.averages[50] != nil)
        #expect(halfYear.latest.averages[200] == nil)
        #expect(halfYear.alignment == nil)
        #expect(halfYear.rankedBands.isEmpty)
    }

    @Test func rsiUsesLatestFourteenChangesAndSheetBoundaries() throws {
        let data = try bars([999, 100, 102, 99, 101, 98, 100, 97, 99, 96, 98, 95, 97, 94, 96, 93])
        #expect(TechnicalAnalysis(market(data))?.rsi == 40)
        #expect(TechnicalAnalysis(market(Array(data.prefix(14))))?.rsi == nil)
        #expect(TechnicalAnalysis(market(try bars((2...16).reversed().map(Double.init))))?.rsi == 0)
        let labels = [29.9, 30, 45, 55, 70, 70.1].map(TechnicalAnalysis.strengthLabel)
        #expect(labels == ["超卖", "偏弱", "中性", "偏强", "偏强", "超买"])
    }

    @Test func mfiWeightsTypicalPricesByVolumeAndRollsOverFourteenChanges() throws {
        var data = try bars(Array(repeating: 10.0, count: 17))
        // The close falls, but the typical price rises to 12, then returns to 10.
        data[1] = DailyPriceBarDTO(time: data[1].time, open: 10, high: 19, low: 8, close: 9, volume: 250)
        let snapshot = try #require(TechnicalAnalysis(market(data)))
        #expect(snapshot.points[13].moneyFlow == .insufficientHistory)
        #expect(snapshot.points[14].mfi == 75) // 12 × 250 positive, 10 × 100 negative.
        #expect(snapshot.points[15].mfi == 0)
        #expect(snapshot.latest.moneyFlow == .noDirectionalFlow) // Only unchanged prices remain.
    }

    @Test func mfiRequiresValidVolumeOnlyForTheFourteenFlowDays() throws {
        let prices = (2...17).map(Double.init)
        var data = try bars(prices)
        for volume in [nil, -1, Double.nan, Double.infinity] as [Double?] {
            data[1] = DailyPriceBarDTO(time: data[1].time, open: 3, high: 4, low: 2, close: 3, volume: volume)
            let snapshot = try #require(TechnicalAnalysis(market(data)))
            #expect(snapshot.points[14].moneyFlow == .missingVolume)
            #expect(snapshot.mfi == 100) // The first bar now supplies only the baseline price.
        }
        #expect(TechnicalAnalysis(market(try bars(prices, volume: 0)))?.mfi == nil)
    }

    @Test func mfiUsesItsOwnOverboughtAndOversoldBoundaries() throws {
        let labels = [10, 10.1, 19.9, 20, 80, 80.1, 89.9, 90].map(TechnicalAnalysis.moneyFlowLabel)
        #expect(labels == ["极端超卖", "超卖", "超卖", "中性", "中性", "超买", "超买", "极端超买"])
        let bar = try #require(try bars([10]).first)
        let point = TechnicalAnalysis.Point(bar: bar, averages: [:], rsi: 70.01, moneyFlow: .value(80.02))
        #expect(point.displayedMFI == 80)
        #expect(point.displayedRSI == 70)
    }

    @Test func mfiTracksHistoricalClosesAndRespondsToVolumeIndependentlyOfRsi() throws {
        let rising = (100...119).map(Double.init)
        var data = try bars(rising + [118, 120])
        let regular = try #require(TechnicalAnalysis(market(data)))
        #expect(regular.points[19].mfi == 100)
        #expect(regular.latest.displayedMFI == 92.6)

        // One high-volume down day reverses the balance of flow without moving RSI.
        data[20] = DailyPriceBarDTO(time: data[20].time, open: 118, high: 119, low: 117, close: 118, volume: 10_000)
        let heavy = try #require(TechnicalAnalysis(market(data)))
        #expect(heavy.rsi == regular.rsi)
        #expect(heavy.latest.displayedMFI == 11.2)
        let partial = try #require(TechnicalAnalysis(market(data, partial: true)))
        #expect(partial.latest.displayedMFI == 11.1)
        #expect(partial.mfi == heavy.points[20].mfi)

        let falling = Array(rising.reversed())
        var bearData = try bars(falling + [101, 99])
        bearData[20] = DailyPriceBarDTO(time: bearData[20].time, open: 101, high: 102, low: 100, close: 101, volume: 10_000)
        let bounce = try #require(TechnicalAnalysis(market(bearData)))
        #expect(bounce.points[19].mfi == 0)
        #expect(bounce.latest.displayedMFI == 88.1)
    }

    @Test func mfiRecoversAsSoonAsMissingVolumeLeavesTheWindow() throws {
        let rising = (100...119).map(Double.init)
        var data = try bars(rising + [118, 120])
        let complete = try #require(TechnicalAnalysis(market(data)))
        data[6] = DailyPriceBarDTO(time: data[6].time, open: 106, high: 107, low: 105, close: 106, volume: nil)
        let snapshot = try #require(TechnicalAnalysis(market(data)))
        #expect(snapshot.points[19].moneyFlow == .missingVolume)
        #expect(snapshot.points[20].mfi == complete.points[20].mfi)
        #expect(snapshot.mfi == complete.mfi)
    }

    @Test func volumeBinsUseClosingPriceIncludeTopEdgeAndBreakTiesFromLowToHigh() throws {
        let closes = [100.0, 101, 102, 103, 105, 106, 112]
        let volumes: [Double?] = [10, 20, 20, 20, nil, 0, 30]
        let data = try closes.enumerated().map { i, close in
            DailyPriceBarDTO(time: try #require(TradingDay.offset("2024-02-25", .day, by: i)),
                             open: 100, high: 112, low: 100, close: close, volume: volumes[i])
        }
        let result = try #require(TechnicalAnalysis(market(data)))
        #expect(result.volumeDays == 6)
        #expect(result.bands.count == 12)
        #expect(result.rankedBands.prefix(4).map(\.id) == [11, 1, 2, 3])
        #expect(result.bands[11].share == 0.3)
        #expect(result.bands[1].midpoint == 101.5)
        #expect(result.bands[0].share == 0.1)
        // The last close equals the top of the final bucket, above its 111.5 midpoint.
        #expect(result.levels[1].price == 111.5)
        #expect(result.bands[5].share == 0)
    }

    @Test func resistanceAndSupportKeepSourceLabelsAndPriceDenominatorsSeparate() throws {
        let prices = Array(repeating: 150.0, count: 150) + Array(repeating: 120.0, count: 30)
            + Array(repeating: 100.0, count: 20)
        let snapshot = try #require(TechnicalAnalysis(market(try bars(prices))))
        #expect(snapshot.levels.map(\.id) == ["S1", "S2", "S3", "R1", "R2"])
        #expect(snapshot.levels[0].price == 99)
        #expect(snapshot.levels[3].price == 112)
        #expect(snapshot.levels[4].price == 140.5)
        #expect(snapshot.levels[4].basis == "200 日均线")
        #expect(TechnicalFormat.difference(100, from: 125) == "-20.00%")
        #expect(TechnicalFormat.difference(125, from: 100) == "+25.00%")
        #expect(TechnicalFormat.price(143.325, currency: "USD") == "$143.33")
    }

    @Test func movingAverageAlignmentOnlyReportsAnActualCrossover() throws {
        let level = Array(repeating: 50.0, count: 200)
        let crossUp = try #require(TechnicalAnalysis(market(try bars(level + [60]))))
        let nextDay = try #require(TechnicalAnalysis(market(try bars(level + [60, 60]))))
        let crossDown = try #require(TechnicalAnalysis(market(try bars(level + [40]))))
        #expect(crossUp.alignment?.contains("金叉") == true)
        #expect(nextDay.alignment == "50 日线高于 200 日线")
        #expect(crossDown.alignment?.contains("死叉") == true)
        #expect(crossDown.close == 40)
        #expect(crossDown.latest.averages[20] == 49.5 && crossDown.latest.averages[50] == 49.8)
        #expect(crossDown.latest.averages[200] == 49.95)
        #expect(crossDown.latest.displayedRSI == 0 && crossDown.latest.displayedMFI == 0)
    }

    @Test func oldResponseDecodesWithoutVolumeAndInvalidSeriesAreRejected() throws {
        let payload = #"{"schemaVersion":"market-daily.v1","bars":[{"time":"2024-02-29","open":4,"high":6,"low":4,"close":5}]}"#
        let old = try JSONDecoder().decode(LiveMarketDailyDTO.self, from: Data(payload.utf8))
        #expect(old.isValid(for: "EX.A"))
        #expect(old.bars.first?.volume == nil)
        let bars = try bars([9, 10])
        #expect(market(bars).isValid(for: "ex-a"))
        #expect(!market(bars).isValid(for: "OTHER"))
        #expect(!market([bars[1], bars[0]]).isValid(for: "EX.A"))
        #expect(!market([bars[0], bars[0]]).isValid(for: "EX.A"))
        #expect(TradingDay.offset("2024-03-31", .month, by: -1) == "2024-02-29")
    }
}
