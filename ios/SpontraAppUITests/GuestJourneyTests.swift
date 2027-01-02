import XCTest

@MainActor
final class GuestJourneyTests: XCTestCase {
    private func launchGuest() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let login = app.buttons["login-provider-google"]
        XCTAssertTrue(app.staticTexts["欢迎使用 Spontra"].waitForExistence(timeout: 12))
        for _ in 0..<5 where !login.isHittable { app.swipeUp() }
        visible(login)
        assertGuestWelcome(app)
        return app
    }

    private func assertGuestWelcome(_ app: XCUIApplication) {
        app.assertNoWorkspaceNavigation()
        XCTAssertTrue(app.buttons["login-provider-google"].isHittable)
        XCTAssertFalse(app.buttons["home.scheduledTasks"].exists)
        XCTAssertFalse(app.scrollViews["chat.timeline"].exists)
        XCTAssertFalse(app.textFields["给 Spontra 发消息"].exists)
        XCTAssertFalse(app.buttons["登录账号"].exists)
        XCTAssertFalse(app.buttons["浏览公开公司研究"].exists)
        XCTAssertFalse(app.textFields["company-search-field"].exists)
        XCTAssertFalse(app.buttons["login-close"].exists)
    }

    func testGuestLoginAndReturn() {
        let app = launchGuest()
        visible(app.staticTexts["欢迎使用 Spontra"])
        visible(app.descendants(matching: .any)["login-privacy-link"])
        capture("G01 登录引导")
        app.terminate()
        app.launch()
        visible(app.buttons["login-provider-google"])
        assertGuestWelcome(app)
        capture("G01 重开后仍显示登录引导")
    }

    func testGuestEdgeSwipeStaysOnWelcome() {
        let app = launchGuest()
        app.dragFromLeftEdge()
        assertGuestWelcome(app)
        XCTAssertFalse(app.navigationBars["定时任务"].exists)
        capture("G03 登录页右滑后")
    }

    func testGuestWelcomeAfterBackgrounding() {
        let app = launchGuest()
        XCUIDevice.shared.press(.home)
        app.activate()
        visible(app.buttons["login-provider-google"])
        assertGuestWelcome(app)
    }

    func testGuestCannotOpenCompanySearch() {
        let app = launchGuest()
        app.typeKey("k", modifierFlags: .command)
        XCTAssertFalse(app.textFields["company-search-field"].waitForExistence(timeout: 2))
        assertGuestWelcome(app)
        capture("G02 访客搜索快捷键")
    }

    func testWelcomeInLandscape() {
        let app = launchGuest()
        defer { XCUIDevice.shared.orientation = .portrait }
        XCUIDevice.shared.orientation = .landscapeLeft
        let login = app.buttons["login-provider-google"]
        for _ in 0..<4 where !login.isHittable { app.swipeUp() }
        visible(login)
        XCTAssertGreaterThan(app.frame.width, app.frame.height)
        assertGuestWelcome(app)
        capture("G10 横屏登录引导")
    }

    func testLargeTextWelcome() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        XCTAssertTrue(app.staticTexts["欢迎使用 Spontra"].waitForExistence(timeout: 12))
        let login = app.buttons["login-provider-google"]
        for _ in 0..<5 where !login.isHittable { app.swipeUp() }
        visible(login)
        assertGuestWelcome(app)
        let privacy = app.descendants(matching: .any)["login-privacy-link"]
        for _ in 0..<5 where !privacy.isHittable { app.swipeUp() }
        visible(privacy)
        capture("G11 大字号登录引导")
    }
}

@MainActor
private extension XCTestCase {
    func visible(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element)", file: file, line: line)
        XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 5),
                      "\(element)", file: file, line: line)
    }

    func capture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }
}

#if DEBUG
@MainActor
final class AuthenticatedResearchTests: XCTestCase {
    private func launchResearch(largeText: Bool = false) -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-agentPreview", "-portfolioPreview", "syncing"]
        if largeText {
            app.launchArguments += ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        }
        app.launch()
        visible(app.buttons["home.scheduledTasks"])
        return app
    }

    private func openSearch(_ app: XCUIApplication) {
        app.typeKey("k", modifierFlags: .command)
        visible(app.textFields["company-search-field"])
    }

    func testPublicSearchAndClear() {
        let app = launchResearch()
        openSearch(app)
        let field = app.textFields["company-search-field"]
        visible(field)
        field.tap()
        field.typeText("NVDA")
        XCTAssertEqual(field.value as? String, "NVDA")
        capture("G02 输入")
        let clear = app.buttons["company-search-clear"]
        visible(clear)
        clear.tap()
        XCTAssertTrue(clear.waitForNonExistence(timeout: 5))
        XCTAssertEqual(field.value as? String, "输入 Ticker 或公司名")
        capture("G02 清空")
        app.buttons["company-search-close"].tap()
        visible(app.buttons["home.scheduledTasks"])
    }

    func testEdgeSwipeAfterCompanySearch() {
        let app = launchResearch()
        openSearch(app)
        app.buttons["company-search-close"].tap()
        visible(app.buttons["home.scheduledTasks"])
        app.dragFromLeftEdge()
        visible(app.buttons["sidebar.chat"])
        app.buttons["sidebar.chat"].tap()
        visible(app.buttons["home.scheduledTasks"])
        openSearch(app)
        visible(app.buttons["company-search-close"])
    }

    func testAccessibleSearchList() {
        let app = launchResearch(largeText: true)
        openSearch(app)
        let stock = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "AMZN,")).firstMatch
        visible(stock)
        capture("S05 辅助字号")
    }

    func testBusinessReportReentry() {
        func openBusiness(_ app: XCUIApplication) {
            openSearch(app)
            let field = app.textFields["company-search-field"]
            field.tap()
            field.typeText("MSFT")
            let hit = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "MSFT,")).firstMatch
            visible(hit)
            hit.tap()
            let business = app.buttons["业务"].firstMatch
            visible(business)
            business.tap()
        }
        let app = launchResearch()
        openBusiness(app)
        let title = app.staticTexts["report.title"]
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        let initial = title.label
        capture("C01 首次业务报告")
        app.buttons["动态"].firstMatch.tap()
        app.buttons["业务"].firstMatch.tap()
        XCTAssertTrue(title.isHittable)
        XCTAssertEqual(title.label, initial)
        XCTAssertFalse(app.activityIndicators.firstMatch.exists)
        capture("C02 切回业务")
        app.swipeDown()
        XCTAssertTrue(title.exists)
        capture("C03 下拉刷新")
        app.terminate()
        app.launch()
        visible(app.buttons["home.scheduledTasks"])
        openBusiness(app)
        XCTAssertTrue(title.waitForExistence(timeout: 3))
        XCTAssertEqual(title.label, initial)
        XCTAssertFalse(app.activityIndicators.firstMatch.exists)
        capture("C04 重启后业务")
        app.buttons["估值"].firstMatch.tap()
        let history = app.buttons["估值更新时间与历史"]
        XCTAssertTrue(history.waitForExistence(timeout: 20))
        capture("C05 估值")
        let expectations = app.buttons["valuation.tab.expectations"]
        let valuation = app.buttons["valuation.tab.valuation"]
        expectations.tap()
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        XCTAssertEqual(app.staticTexts["report.category"].label, "市场预期")
        capture("C06 市场预期")
        for _ in 0..<3 {
            valuation.tap()
            XCTAssertTrue(valuation.isSelected)
            XCTAssertTrue(history.isHittable)
            XCTAssertFalse(app.activityIndicators.firstMatch.exists)
            expectations.tap()
            XCTAssertTrue(expectations.isSelected)
            XCTAssertTrue(title.isHittable)
            XCTAssertFalse(app.activityIndicators.firstMatch.exists)
        }
        capture("C07 切回市场预期")
    }

    func testBusinessReportHeader() {
        let app = launchResearch()
        openSearch(app)
        let field = app.textFields["company-search-field"]
        field.tap()
        field.typeText("MSFT")
        let hit = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "MSFT,")).firstMatch
        visible(hit)
        hit.tap()
        let business = app.buttons["业务"].firstMatch
        visible(business)
        business.tap()
        let title = app.staticTexts["report.title"]
        let category = app.staticTexts["report.category"]
        let date = app.staticTexts["report.date"]
        XCTAssertTrue(title.waitForExistence(timeout: 20))
        visible(category)
        XCTAssertEqual(category.label, "公司业务分析")
        XCTAssertTrue(date.label.contains("数据截至"))
        XCTAssertGreaterThanOrEqual(category.frame.minY, title.frame.maxY)
        XCTAssertGreaterThanOrEqual(date.frame.minY, title.frame.maxY)
        for label in ["目录", "问 Spontra", "复制", "分享"] {
            XCTAssertFalse(app.buttons[label].exists)
        }
        XCTAssertFalse(app.buttons.matching(NSPredicate(format: "label MATCHES %@", "v[0-9]+")).firstMatch.exists)
        XCTAssertFalse(app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "未经独立人工核查")).firstMatch.exists)
        capture("S06 MSFT 业务报告")
        app.swipeUp()
        XCTAssertFalse(title.isHittable)
    }

    func testTechnicalMoneyFlow() {
        let app = launchResearch()
        openSearch(app)
        let field = app.textFields["company-search-field"]
        field.tap()
        field.typeText("NVDA")
        let hit = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "NVDA,")).firstMatch
        visible(hit)
        hit.tap()
        let tab = app.buttons["技术面"].firstMatch
        visible(tab)
        tab.tap()
        let elements = app.descendants(matching: .any)
        visible(elements["当前公司：NVDA"])
        let chart = elements["日线走势，轻点或横向滑动查看历史"]
        XCTAssertTrue(chart.waitForExistence(timeout: 20))
        chart.tap()
        let historical = app.staticTexts["technical.history.momentum"]
        visible(historical)
        XCTAssertTrue(historical.label.contains("RSI"))
        XCTAssertTrue(historical.label.contains("MFI"))
        capture("技术面 · 历史量价对照")
        app.buttons["返回最新收盘"].tap()
        XCTAssertTrue(historical.waitForNonExistence(timeout: 5))

        let mfi = elements["technical.mfi"]
        for _ in 0..<3 where !mfi.isHittable { app.swipeUp(velocity: .slow) }
        visible(mfi)
        XCTAssertTrue(app.staticTexts["均线与动能"].exists)
        for verdict in ["趋势偏多", "趋势偏弱", "中期震荡", "中期承压", "弱势反弹", "短期偏强"] {
            XCTAssertFalse(app.staticTexts[verdict].exists)
        }
        XCTAssertTrue(mfi.label.contains("14 日 MFI"))
        XCTAssertTrue(mfi.label.contains("低于 20 超卖，高于 80 超买"))
        XCTAssertGreaterThan(mfi.frame.minY, elements["technical.rsi"].frame.minY)
        capture("技术面 · 最新收盘动能")
    }

    func testNoResultsAndRecovery() {
        let app = launchResearch()
        openSearch(app)
        capture("S01 默认列表")
        let field = app.textFields["company-search-field"]
        field.tap()
        field.typeText("ZZZZZZQQQ")
        let empty = app.staticTexts["未找到匹配的公司"]
        visible(empty)
        capture("S02 无匹配")
        app.buttons["company-search-clear"].tap()
        XCTAssertTrue(empty.waitForNonExistence(timeout: 4))
        field.tap()
        field.typeText("NVDA")
        let hit = app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", "NVDA,")).firstMatch
        visible(hit)
        hit.tap()
        let companyHeader = app.descendants(matching: .any)["当前公司：NVDA"]
        visible(companyHeader)
        let management = app.buttons["管理层动态"]
        visible(management)
        app.buttons["财报"].tap()
        app.buttons["公告"].tap()
        XCTAssertTrue(management.isSelected)
        let form = app.descendants(matching: .any).matching(NSPredicate(format: "label CONTAINS %@", "Form 4")).firstMatch
        XCTAssertTrue(form.waitForExistence(timeout: 12))
        let generic = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH %@", "4 申报"))
        XCTAssertEqual(generic.count, 0)
        capture("S03 持股变动")
        for tab in ["业务", "估值", "技术面", "动态"] {
            let button = app.buttons[tab].firstMatch
            visible(button)
            button.tap()
            XCTAssertTrue(button.wait(for: \.isSelected, toEqual: true, timeout: 5))
            visible(companyHeader)
            capture("S04 " + tab)
        }
    }
}
#endif

extension GuestJourneyTests {
    func testSECReplay() async throws {
        let origin = "http://127.0.0.1:18742"
        let endpoint = try XCTUnwrap(URL(string: origin + "/api/business/v1/companies/MSFT/events"))
        guard let (data, _) = try? await URLSession.shared.data(from: endpoint),
              String(decoding: data, as: UTF8.self).contains("0001193125-26-492053") else {
            throw XCTSkip("Run the isolated SEC replay server to exercise the frozen issuer sample.")
        }
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-tab","stream","-ticker","MSFT"]
        app.launchEnvironment = ["SPONTRA_API_ORIGIN": origin, "SPONTRA_PROFILE_ORIGIN": origin]
        app.launch()
        func row(_ part: String) -> XCUIElement {
            app.buttons.matching(NSPredicate(format: "label CONTAINS %@", part)).firstMatch
        }
        func filters() {
            visible(app.buttons["动态筛选"])
            app.buttons["动态筛选"].tap()
            visible(app.buttons["完成"])
        }
        filters()
        app.buttons["重置"].tap()
        app.buttons["完成"].tap()
        visible(row("159.109"))
        visible(row("10 名董事"))
        visible(row("22,117"))
        visible(row("股东大会"))
        XCTAssertFalse(row("4 申报").exists)
        capture("01-MSFT")
        filters()
        capture("02-Filter")
        row("隐藏日常事项").tap()
        app.buttons["完成"].tap()
        visible(row("22,117"))
        XCTAssertFalse(row("10 名董事").exists)
        XCTAssertFalse(row("股东大会").exists)
        capture("03-Filtered")
        app.terminate()
        app.launch()
        visible(row("22,117"))
        XCTAssertFalse(row("159.109").exists)
        filters()
        row("仅看重大动态").tap()
        app.buttons["完成"].tap()
        visible(app.buttons["显示全部"])
        capture("04-Empty")
        app.buttons["显示全部"].tap()
        visible(row("159.109"))
        row("159.109").tap()
        visible(row("123.166"))
        visible(row("35.943"))
        capture("05-Expanded")
        row("123.166").tap()
        visible(app.links["在 SEC EDGAR 查看原始文件"])
        capture("06-Detail")
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.13)).tap()
        visible(row("10 名董事"))
        row("10 名董事").tap()
        visible(row("3.387"))
        capture("07-Dividend")
        row("3.387").tap()
        let source = app.links["在 SEC EDGAR 查看原始文件"]
        XCTAssertTrue(source.waitForExistence(timeout: 5))
        if !source.isHittable { app.swipeUp() }
        source.tap()
        XCTAssertTrue(app.wait(for: .runningBackground, timeout: 8) || app.state == .runningBackgroundSuspended)
    }
}

extension XCUIApplication {
    func dragFromLeftEdge() {
        let start = coordinate(withNormalizedOffset: CGVector(dx: 0.02, dy: 0.42))
        let end = coordinate(withNormalizedOffset: CGVector(dx: 0.8, dy: 0.42))
        start.press(forDuration: 0.08, thenDragTo: end)
    }

    func assertNoWorkspaceNavigation(file: StaticString = #filePath, line: UInt = #line) {
        for id in ["打开侧边栏", "收起侧边栏", "workspace.sidebar", "account-profile", "sidebar.chat", "sidebar.portfolio"] {
            XCTAssertFalse(buttons[id].exists, id, file: file, line: line)
        }
        XCTAssertFalse(staticTexts["sidebar.brand"].exists, file: file, line: line)
    }
}
