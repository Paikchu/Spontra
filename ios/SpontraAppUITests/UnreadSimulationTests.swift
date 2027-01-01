#if DEBUG
import XCTest

/// Isolated UI coverage only. This does not verify delivery or server receipts.
@MainActor
final class UnreadSimulationTests: XCTestCase {
    private func launchHistory() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-agentPreview", "-unreadHistory"]
        app.launch()
        let unread = app.buttons["跳到未读消息"]
        XCTAssertTrue(unread.waitForExistence(timeout: 10))
        XCTAssertEqual(unread.label, "跳到未读消息")
        XCTAssertTrue((unread.value as? String ?? "").isEmpty)
        return app
    }

    private func record(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testScheduledTasksReturnToLastMessage() {
        let app = launchHistory()
        let schedule = app.buttons["home.scheduledTasks"]
        XCTAssertTrue(schedule.isHittable)
        XCTAssertEqual(schedule.label, "Spontra 金融智能体")
        schedule.tap()
        XCTAssertTrue(app.navigationBars["定时任务"].waitForExistence(timeout: 5))
        record("UA01 定时任务")
        app.buttons["关闭"].tap()
        XCTAssertTrue(app.navigationBars["定时任务"].waitForNonExistence(timeout: 5))
        let last = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "历史消息第24条")).firstMatch
        XCTAssertTrue(last.waitForExistence(timeout: 5))
        XCTAssertTrue(last.isHittable)
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.isHittable)
        XCTAssertLessThan(field.frame.minY - last.frame.maxY, 90)
        record("UA02 对话末尾")
    }

    private func quoteVisibleMessage(_ app: XCUIApplication) -> String {
        let scroll = app.scrollViews["chat.timeline"]
        scroll.swipeDown(velocity: .slow)
        let text = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "历史消息第")).allElementsBoundByIndex
        guard let target = text.first(where: {
            $0.isHittable && $0.frame.midY > app.frame.height * 0.32 && $0.frame.midY < app.frame.height * 0.70
        }) else {
            XCTFail("找不到可见消息")
            return ""
        }
        let source = target.label
        target.press(forDuration: 0.9)
        record("UA04 右侧引用按钮")
        let quote = app.buttons["引用回复"].firstMatch
        XCTAssertTrue(quote.waitForExistence(timeout: 4))
        XCTAssertFalse(app.buttons["复制回复全文"].firstMatch.exists)
        XCTAssertGreaterThan(quote.frame.midX, target.frame.midX)
        quote.tap()
        let cancel = app.buttons["取消引用"]
        XCTAssertTrue(cancel.waitForExistence(timeout: 5))
        record("UA05 引用")
        return source
    }

    func testSingleLongPressAndCancelQuote() {
        let app = launchHistory()
        _ = quoteVisibleMessage(app)
        let cancel = app.buttons["取消引用"]
        cancel.tap()
        XCTAssertTrue(cancel.waitForNonExistence(timeout: 3))
        XCTAssertFalse(app.buttons["发送消息"].exists)
    }

    func testSentQuoteJumpsToOriginal() {
        let app = launchHistory()
        let original = quoteVisibleMessage(app)
        let field = app.textFields.firstMatch
        field.tap()
        field.typeText("why")
        app.buttons["发送消息"].tap()
        XCTAssertTrue(app.buttons["停止生成"].waitForExistence(timeout: 3))
        XCTAssertTrue(app.buttons["停止生成"].waitForNonExistence(timeout: 15))
        let quote = app.buttons["查看引用原文"].firstMatch
        for _ in 0..<5 where !quote.isHittable {
            app.scrollViews["chat.timeline"].swipeDown(velocity: .slow)
        }
        XCTAssertTrue(quote.isHittable)
        record("UA06 已发送的引用")
        quote.tap()
        let source = app.staticTexts[original].firstMatch
        XCTAssertTrue(source.waitForExistence(timeout: 6))
        XCTAssertTrue(source.wait(for: \.isHittable, toEqual: true, timeout: 4))
        record("UA07 返回原文")
    }

    func testNaturalReadAndReturnToBottom() {
        let app = launchHistory()
        let unread = app.buttons["跳到未读消息"]
        record("U01 两条未读")
        let scroll = app.scrollViews["chat.timeline"]
        let middle = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "市场提醒第14条")).firstMatch
        // A partially exposed line can be hittable without being readable. Bring it into the reading area.
        let height = app.frame.height
        let readingArea = (height * 0.32)...(height * 0.68)
        for _ in 0..<8 {
            guard middle.exists, !middle.frame.isEmpty else {
                scroll.swipeDown(velocity: .slow)
                continue
            }
            let y = middle.frame.midY
            if readingArea.contains(y), middle.isHittable { break }
            let shift = min(0.38, max(-0.38, 0.5 - y / height))
            let start = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5 - shift / 2))
            let end = app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5 + shift / 2))
            start.press(forDuration: 0.08, thenDragTo: end, withVelocity: .slow, thenHoldForDuration: 0.25)
        }
        XCTAssertTrue(middle.isHittable)
        // Keep the message visible for the natural reading interval.
        Thread.sleep(forTimeInterval: 1.4)
        XCTAssertTrue(unread.isHittable)
        record("U02 自然阅读一条")
        let bottom = app.buttons["回到底部最新消息"]
        XCTAssertTrue(bottom.waitForExistence(timeout: 5))
        XCTAssertEqual(bottom.frame.midX, app.frame.midX, accuracy: 1)
        XCTAssertLessThanOrEqual(bottom.frame.maxY, app.textFields.firstMatch.frame.minY)
        bottom.tap()
        XCTAssertTrue(bottom.waitForNonExistence(timeout: 5))
        XCTAssertTrue(unread.exists)
        unread.tap()
        XCTAssertTrue(unread.waitForNonExistence(timeout: 8))
        record("U03 已读")
    }

    func testFastSwipePastMiddleDoesNotReadIt() {
        let app = launchHistory()
        let first = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "市场提醒第1条")).firstMatch
        for _ in 0..<4 where !first.isHittable {
            app.scrollViews["chat.timeline"].swipeDown(velocity: XCUIGestureVelocity(rawValue: 6000))
        }
        XCTAssertTrue(first.waitForExistence(timeout: 6))
        XCTAssertTrue(first.isHittable)
        Thread.sleep(forTimeInterval: 1.4)
        record("U06 快速划过中间消息")
        app.buttons["跳到未读消息"].tap()
        XCTAssertTrue(app.buttons["跳到未读消息"].waitForNonExistence(timeout: 8))
        let middle = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "市场提醒第14条")).firstMatch
        XCTAssertTrue(middle.isHittable)
    }

    func testSendArrowFollowsText() {
        let app = launchHistory()
        let send = app.buttons["发送消息"]
        let field = app.textFields.firstMatch
        XCTAssertFalse(send.exists)
        record("空输入框")
        field.tap()
        field.typeText(" ")
        XCTAssertFalse(send.exists)
        field.typeText("a")
        XCTAssertTrue(send.waitForExistence(timeout: 3))
        XCTAssertTrue(send.isEnabled && send.isHittable)
        record("输入文字")
        field.typeText(XCUIKeyboardKey.delete.rawValue)
        XCTAssertTrue(send.waitForNonExistence(timeout: 3))
        record("删除文字")
    }

    func testReadingHistoryDuringSimulatedReply() {
        let app = launchHistory()
        let field = app.textFields.firstMatch
        field.tap()
        field.typeText("review")
        app.buttons["发送消息"].tap()
        let stop = app.buttons["停止生成"]
        XCTAssertTrue(stop.waitForExistence(timeout: 3))
        XCTAssertFalse(app.buttons["发送消息"].exists)
        app.scrollViews["chat.timeline"].swipeDown(velocity: .slow)
        let bottom = app.buttons["回到底部最新消息"]
        XCTAssertTrue(bottom.waitForExistence(timeout: 5))
        XCTAssertTrue(stop.waitForNonExistence(timeout: 15))
        XCTAssertTrue(bottom.isHittable)
        record("U07 回复结束仍在历史位置")
        bottom.tap()
        XCTAssertTrue(bottom.waitForNonExistence(timeout: 5))
        let last = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "低相关资产")).firstMatch
        XCTAssertTrue(last.waitForExistence(timeout: 6))
        record("U08 返回最新回复")
    }

    func testJumpDoesNotDismissOtherUnreadMessages() {
        let app = launchHistory()
        let unread = app.buttons["跳到未读消息"]
        unread.tap()
        let first = app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", "市场提醒第1条")).firstMatch
        XCTAssertTrue(first.waitForExistence(timeout: 6))
        XCTAssertTrue(first.wait(for: \.isHittable, toEqual: true, timeout: 4))
        XCTAssertTrue(unread.wait(for: \.isEnabled, toEqual: true, timeout: 4))
        record("U04 首条跳转")
        unread.tap()
        XCTAssertTrue(unread.waitForNonExistence(timeout: 8))
        record("U05 第二条跳转")
    }
}

@MainActor
final class WatchlistSimulationTests: XCTestCase {
    private func openWatchlist(failure: Bool = false, long: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-agentPreview"] + (failure ? ["-watchlistSaveFailure"] : []) + (long ? ["-longWatchlist"] : [])
        app.launch()
        XCTAssertTrue(app.buttons["打开侧边栏"].waitForExistence(timeout: 10))
        app.buttons["打开侧边栏"].tap()
        let watchlist = app.buttons["自选"]
        XCTAssertTrue(watchlist.waitForExistence(timeout: 5))
        if !watchlist.isSelected { watchlist.tap() }
        XCTAssertTrue(app.buttons["sidebar-watchlist-AAPL"].waitForExistence(timeout: 5))
        return app
    }

    func testScrollWithoutEditingAndTap() {
        let app = openWatchlist(long: true)
        let row = app.buttons["sidebar-watchlist-AAPL"]
        XCTAssertTrue(row.isHittable)
        row.swipeUp()
        let last = app.buttons["sidebar-watchlist-INTC"]
        for _ in 0..<4 where !last.isHittable { app.swipeUp() }
        XCTAssertTrue(last.isHittable)
        XCTAssertFalse(app.buttons["sidebar-remove-AAPL"].exists)
        last.tap()
        let header = app.descendants(matching: .any)["当前公司：INTC"]
        XCTAssertTrue(header.waitForExistence(timeout: 6))
        header.tap()
        XCTAssertFalse(app.textFields["company-search-field"].waitForExistence(timeout: 1))
        let shot = XCTAttachment(screenshot: header.screenshot())
        shot.name = "轻点后的公司标题"
        shot.lifetime = .keepAlways
        add(shot)
        header.press(forDuration: 0.8)
        XCTAssertTrue(app.descendants(matching: .any)["让 Spontra 解读 INTC"].waitForExistence(timeout: 3))
    }

    func testSwitchDeleteTargetThenRemove() {
        let app = openWatchlist()
        let first = app.buttons["sidebar-watchlist-AAPL"]
        let second = app.buttons["sidebar-watchlist-MSFT"]
        let y = second.frame.midY
        first.press(forDuration: 0.6)
        XCTAssertTrue(app.buttons["sidebar-remove-AAPL"].waitForExistence(timeout: 2))
        second.press(forDuration: 0.6)
        let remove = app.buttons["sidebar-remove-MSFT"]
        XCTAssertTrue(remove.waitForExistence(timeout: 2))
        XCTAssertFalse(app.buttons["sidebar-remove-AAPL"].exists)
        XCTAssertEqual(second.frame.midY, y, accuracy: 1)
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = "切换删除目标"
        shot.lifetime = .keepAlways
        add(shot)
        remove.tap()
        XCTAssertTrue(second.waitForNonExistence(timeout: 0.45))
        XCTAssertTrue(first.isHittable)
        Thread.sleep(forTimeInterval: 1)
        XCTAssertFalse(second.exists)
    }

    func testRollbackAfterFailure() {
        let app = openWatchlist(failure: true)
        let row = app.buttons["sidebar-watchlist-AAPL"]
        let y = row.frame.midY
        row.press(forDuration: 0.6)
        app.buttons["sidebar-remove-AAPL"].tap()
        XCTAssertTrue(row.waitForNonExistence(timeout: 0.45))
        XCTAssertTrue(row.waitForExistence(timeout: 3))
        XCTAssertEqual(row.frame.midY, y, accuracy: 1)
    }

    func testReorderDoesNotRemove() {
        let app = openWatchlist()
        let source = app.buttons["sidebar-watchlist-NVDA"]
        let target = app.buttons["sidebar-watchlist-MSFT"]
        let from = source.frame.midY
        let to = target.frame.midY
        source.press(forDuration: 0.6, thenDragTo: target)
        for _ in 0..<10 where abs(source.frame.midY - to) > 2 {
            Thread.sleep(forTimeInterval: 0.05)
        }
        XCTAssertEqual(source.frame.midY, to, accuracy: 2)
        XCTAssertNotEqual(target.frame.midY, to)
        XCTAssertNotEqual(source.frame.midY, from)
        XCTAssertFalse(app.buttons["sidebar-remove-NVDA"].exists)
    }
}
#endif
