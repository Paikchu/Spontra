import XCTest

@MainActor
final class GuestJourneyTests: XCTestCase {
    private func launchGuest() -> XCUIApplication {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launch()
        let login = app.buttons["登录账号"]
        XCTAssertTrue(app.buttons["打开侧边栏"].waitForExistence(timeout: 12))
        for _ in 0..<5 where !login.isHittable { app.swipeUp() }
        visible(login)
        return app
    }

    private func visible(_ element: XCUIElement, file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(element.waitForExistence(timeout: 10), "\(element)", file: file, line: line)
        XCTAssertTrue(element.wait(for: \.isHittable, toEqual: true, timeout: 5),
                      "\(element)", file: file, line: line)
    }

    private func capture(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func testGuestLoginAndReturn() {
        let app = launchGuest()
        capture("G01 首页")
        app.buttons["登录账号"].tap()
        visible(app.buttons["login-provider-google"])
        capture("G01 登录入口")
        app.buttons["login-close"].tap()
        visible(app.buttons["登录账号"])
    }

    func testGuestScheduledTasksRequiresLogin() {
        let app = launchGuest()
        let header = app.buttons["home.scheduledTasks"]
        visible(header)
        XCTAssertEqual(header.label, "Spontra 金融智能体")
        header.tap()
        visible(app.buttons["login-provider-google"])
        XCTAssertFalse(app.navigationBars["定时任务"].exists)
        capture("访客打开定时任务入口")
        app.buttons["login-close"].tap()
        visible(header)
        visible(app.buttons["登录账号"])
    }

    func testPublicSearchAndClear() {
        let app = launchGuest()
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
        visible(app.buttons["登录账号"])
    }

    func testSidebarStockTabsAndAdd() {
        let app = launchGuest()
        app.buttons["打开侧边栏"].tap()
        let chat = app.buttons["sidebar.chat"]
        let portfolio = app.buttons["sidebar.portfolio"]
        let add = app.buttons["sidebar-add-stock"]
        let holdings = app.buttons["持仓"]
        let watchlist = app.buttons["自选"]
        visible(chat)
        visible(portfolio)
        visible(add)
        XCTAssertEqual(chat.frame.height, portfolio.frame.height, accuracy: 1)
        XCTAssertEqual(add.frame.midY, holdings.frame.midY, accuracy: 2)
        XCTAssertGreaterThan(add.frame.minX, watchlist.frame.maxX)
        holdings.tap()
        XCTAssertTrue(holdings.wait(for: \.isSelected, toEqual: true, timeout: 5))
        XCTAssertTrue(add.waitForNonExistence(timeout: 3))
        watchlist.tap()
        XCTAssertTrue(watchlist.wait(for: \.isSelected, toEqual: true, timeout: 5))
        visible(add)
        add.tap()
        XCTAssertTrue(app.navigationBars["添加自选股"].waitForExistence(timeout: 6))
        app.buttons["company-search-close"].tap()
        visible(add)
        XCTAssertTrue(watchlist.isSelected)
        capture("侧栏分组")
    }

    func testDrawerGestureAndDismissal() {
        let app = launchGuest()
        let open = app.buttons["打开侧边栏"]
        let chat = app.buttons["sidebar.chat"]
        let edge = app.coordinate(withNormalizedOffset: CGVector(dx: 0.025, dy: 0.47))
        let short = app.coordinate(withNormalizedOffset: CGVector(dx: 0.12, dy: 0.47))
        let full = app.coordinate(withNormalizedOffset: CGVector(dx: 0.82, dy: 0.47))

        edge.press(forDuration: 0.1, thenDragTo: short, withVelocity: .slow, thenHoldForDuration: 0.35)
        capture("侧栏短拖取消")
        visible(open)
        visible(app.buttons["登录账号"])
        XCTAssertFalse(chat.exists && chat.isHittable)
        edge.press(forDuration: 0.1, thenDragTo: full)
        visible(chat)
        capture("侧栏手势展开")
        app.swipeLeft()
        visible(open)
        open.tap()
        visible(chat)
        chat.tap()
        visible(app.buttons["登录账号"])
    }

    func testPortfolioRequiresLogin() {
        let app = launchGuest()
        app.buttons["打开侧边栏"].tap()
        visible(app.buttons["sidebar.portfolio"])
        let chat = app.buttons["sidebar.chat"]
        visible(chat)
        let brand = app.staticTexts["sidebar.brand"]
        XCTAssertTrue(brand.waitForExistence(timeout: 4))
        XCTAssertEqual(brand.label, "Spontra")
        XCTAssertEqual(chat.label, "对话")
        XCTAssertLessThanOrEqual(brand.frame.maxY, chat.frame.minY)
        XCTAssertFalse(app.buttons["sidebar.brand"].exists)
        XCTAssertLessThan(chat.frame.maxY, app.buttons["sidebar.portfolio"].frame.midY)
        capture("G03 侧边栏")
        app.buttons["sidebar.portfolio"].tap()
        visible(app.staticTexts["登录后同步只读风控快照"])
        capture("G03 访客持仓")
        app.buttons["前往登录"].tap()
        visible(app.buttons["login-provider-google"])
        app.buttons["login-close"].tap()
        visible(app.buttons["前往登录"])
        app.buttons["打开侧边栏"].tap()
        visible(chat)
        chat.tap()
        visible(app.buttons["登录账号"])
    }

    func testCancelCacheCleanup() {
        let app = launchGuest()
        let avatar = app.buttons["account-profile"]
        visible(avatar)
        XCTAssertGreaterThan(avatar.frame.minX, app.buttons["home.scheduledTasks"].frame.maxX)
        XCTAssertEqual(avatar.frame.midY, app.buttons["打开侧边栏"].frame.midY, accuracy: 1)
        capture("G04 首页头像")
        avatar.tap()
        let cleanup = app.buttons["清理本地研究缓存"]
        visible(cleanup)
        cleanup.tap()
        let confirm = app.buttons["确认清理"]
        visible(confirm)
        capture("G04 二次确认")
        let cancel = app.buttons["取消"]
        if cancel.exists && cancel.isHittable {
            cancel.tap()
        } else {
            // Compact popovers can use an outside tap instead of a cancel row.
            app.navigationBars["设置"].coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.5)).tap()
        }
        XCTAssertTrue(confirm.waitForNonExistence(timeout: 5))
        visible(cleanup)
    }

    func testAppearancePersistsAfterRelaunch() {
        let app = launchGuest()
        app.buttons["account-profile"].tap()
        let picker = app.buttons["外观模式"]
        visible(picker)
        picker.tap()
        app.buttons["深色"].tap()
        visible(picker.staticTexts["深色"])
        app.terminate()
        app.launch()
        app.buttons["account-profile"].tap()
        visible(picker)
        visible(picker.staticTexts["深色"])
        capture("G05 重启后深色模式")
        picker.tap()
        app.buttons["跟随系统"].tap()
        visible(picker.staticTexts["跟随系统"])
    }

    private func openSearch(_ app: XCUIApplication) {
        let browse = app.buttons["浏览公开公司研究"]
        for _ in 0..<5 where !browse.isHittable { app.swipeUp() }
        visible(browse)
        browse.tap()
        visible(app.textFields["company-search-field"])
    }

    func testAccessibleSearchList() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-UIPreferredContentSizeCategoryName", "UICTContentSizeCategoryAccessibilityXXXL"]
        app.launch()
        XCTAssertTrue(app.buttons["打开侧边栏"].waitForExistence(timeout: 12))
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
        let app = launchGuest()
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
        _ = launchGuest()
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
        let app = launchGuest()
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
        let app = launchGuest()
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
        let app = launchGuest()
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
