#if DEBUG && SPONTRA_LOCAL_REPLAY
import XCTest

/// Supplemental simulator runs against ios/local-replay.mjs. Never use real credentials.
@MainActor
final class LocalReplayTests: XCTestCase {
    let app = XCUIApplication()
    let origin = "http://127.0.0.1:18789"

    func scenario(_ mode: String) async throws {
        let (_, response) = try await URLSession.shared.data(from: URL(string: origin + "/scenario/" + mode)!)
        XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 204)
    }

    func start(_ mode: String = "allowed", signedIn: Bool = true, entry: String? = nil) async throws {
        continueAfterFailure = false
        try await scenario(mode)
        app.launchEnvironment["SPONTRA_API_ORIGIN"] = origin + "/session-" + UUID().uuidString
        app.launchEnvironment["SPONTRA_PROFILE_ORIGIN"] = origin
        if signedIn { app.launchEnvironment["SPONTRA_DEBUG_BEARER"] = "local-simulator-only" }
        app.launch()
        let button = entry ?? (signedIn ? "workspace.sidebar" : "login-provider-google")
        XCTAssertTrue(app.buttons[button].waitForExistence(timeout: 10))
    }

    func shot(_ name: String) {
        let shot = XCTAttachment(screenshot: XCUIScreen.main.screenshot())
        shot.name = name
        shot.lifetime = .keepAlways
        add(shot)
    }

    func containing(_ text: String, in query: XCUIElementQuery? = nil) -> XCUIElement {
        (query ?? app.staticTexts).matching(NSPredicate(format: "label CONTAINS %@", text)).firstMatch
    }

    func tap(_ name: String) {
        let button = app.buttons[name].firstMatch
        XCTAssertTrue(button.waitForExistence(timeout: 6), name)
        button.tap()
    }

    func navigate(_ id: String) {
        tap("workspace.sidebar")
        tap("sidebar." + id)
    }

    func refresh() {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.26))
            .press(forDuration: 0.1, thenDragTo: app.coordinate(withNormalizedOffset: CGVector(dx: 0.6, dy: 0.90)))
    }

    func test01Access() async throws {
        try await start()
        navigate("portfolio")
        refresh()
        XCTAssertTrue(containing("35,000").waitForExistence(timeout: 6))
        try await scenario("error")
        refresh()
        XCTAssertTrue(containing("503").waitForExistence(timeout: 5))
        XCTAssertTrue(containing("35,000").exists)
        shot("01-transient")
        try await scenario("denied")
        refresh()
        XCTAssertTrue(containing("当前账号无权").waitForExistence(timeout: 6))
        XCTAssertFalse(containing("35,000").exists)
        shot("01-denied")
        tap("workspace.sidebar")
        tap("持仓")
        XCTAssertFalse(containing("INTC", in: app.buttons).exists)
        shot("01-sidebar")
        try await scenario("offline")
        app.terminate()
        app.launch()
        navigate("portfolio")
        XCTAssertTrue(containing("当前账号无权").waitForExistence(timeout: 6))
        XCTAssertFalse(containing("35,000").exists)
        shot("01-restart")
        try await scenario("restored")
        tap("重新检查权限")
        XCTAssertTrue(containing("40,000").waitForExistence(timeout: 6))
        shot("01-restored")
    }

    func test02News() async throws {
        try await start()
        XCTAssertTrue(containing("持仓新闻").waitForExistence(timeout: 8))
        tap("附加金融上下文")
        tap("附加当前持仓快照")
        let field = app.textFields.firstMatch
        field.tap()
        field.typeText("1234")
        try await scenario("denied")
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(containing("持仓新闻").waitForNonExistence(timeout: 8))
        XCTAssertTrue(containing("普通消息").exists)
        XCTAssertFalse(app.buttons["移除 当前持仓快照"].exists)
        XCTAssertTrue((field.value as? String)?.contains("1234") == true)
        shot("02-draft")
        try await scenario("offline")
        app.terminate()
        app.launch()
        XCTAssertTrue(containing("普通消息").waitForExistence(timeout: 6))
        XCTAssertFalse(containing("持仓新闻").exists)
        shot("02-restart")
        try await scenario("restored")
        XCUIDevice.shared.press(.home)
        app.activate()
        XCTAssertTrue(containing("持仓新闻").waitForExistence(timeout: 8))
        shot("02-restored")
    }

    func test03Liquidity() async throws {
        try await start()
        navigate("portfolio")
        refresh()
        XCTAssertTrue(containing("负债 14%").waitForExistence(timeout: 6))
        XCTAssertTrue(containing("现金 $9.0K").exists)
        shot("03-debt")
    }

    func test04Pnl() async throws {
        try await start()
        navigate("portfolio")
        refresh()
        let stock = containing("TSLA,", in: app.buttons)
        XCTAssertTrue(stock.waitForExistence(timeout: 6))
        stock.tap()
        XCTAssertTrue(containing("+US$70.00").waitForExistence(timeout: 6))
        XCTAssertTrue(containing("+CA$100.00").exists)
        shot("04-pnl")
    }

    func test05Proposal() async throws {
        try await start("proposal")
        tap("确认启用红线")
        XCTAssertTrue(containing("已生效", in: app.descendants(matching: .any)).waitForExistence(timeout: 6))
        try await scenario("proposalAgain")
        app.terminate()
        app.launch()
        XCTAssertTrue(containing("已生效", in: app.descendants(matching: .any)).waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["确认启用红线"].exists)
        shot("05-accepted")
    }

    func test06Stop() async throws {
        try await start("stop")
        let header = app.buttons["home.scheduledTasks"]
        let messages = app.scrollViews["chat.timeline"].staticTexts
        let original = header.frame
        let field = app.textFields.firstMatch
        field.tap()
        field.typeText("123")
        tap("发送消息")
        let checking = app.buttons.matching(NSPredicate(format: "value == %@", "正在核对 SEC 申报原文"))["home.scheduledTasks"]
        XCTAssertTrue(checking.waitForExistence(timeout: 6))
        shot("06-tool")
        XCTAssertGreaterThan(header.frame.width, header.frame.height)
        XCTAssertLessThan(header.frame.maxX, app.buttons["account-profile"].frame.minX)
        XCTAssertGreaterThan(header.frame.minX, app.buttons["workspace.sidebar"].frame.maxX)
        XCTAssertEqual(header.frame.height, original.height, accuracy: 1)
        XCTAssertFalse(containing("核对 SEC 申报原文", in: messages).exists)
        let replying = app.buttons.matching(NSPredicate(format: "value == %@", "正在回复"))["home.scheduledTasks"]
        XCTAssertTrue(replying.waitForExistence(timeout: 8))
        XCTAssertFalse(containing("正在整理测试资料", in: messages).exists)
        XCTAssertTrue(containing("测试回复正文", in: messages).waitForExistence(timeout: 6))
        XCTAssertFalse(containing("正在整理测试资料", in: messages).exists)
        shot("06-confirmed")
        tap("停止生成")
        let stopping = app.buttons.matching(NSPredicate(format: "value == %@", "正在停止生成"))["home.scheduledTasks"]
        XCTAssertTrue(stopping.waitForExistence(timeout: 2))
        XCTAssertFalse(containing("正在停止生成", in: messages).exists)
        shot("06-stopping")
        XCTAssertTrue(containing("停止未确认").waitForExistence(timeout: 8))
        XCTAssertTrue((header.value as? String ?? "").isEmpty)
        XCTAssertTrue(header.wait(for: \.frame, toEqual: original, timeout: 2))
        shot("06-unconfirmed")
        try await scenario("stopRetry")
        tap("重试停止")
        XCTAssertTrue(app.buttons["重试停止"].waitForNonExistence(timeout: 6))
        shot("06-resolved")
    }

    func openCatalog() {
        tap("workspace.sidebar")
        tap("自选")
        tap("sidebar-add-stock")
        XCTAssertTrue(app.navigationBars["添加自选股"].waitForExistence(timeout: 6))
        XCTAssertTrue(app.textFields["company-search-field"].exists)
    }

    func catalogRow(_ symbol: String) -> XCUIElement {
        app.buttons.matching(NSPredicate(format: "label BEGINSWITH %@", symbol + ",")).firstMatch
    }

    func openRecoveredCatalogCompany() {
        // MSFT 也在模拟账号的自选中。先等仅由目录返回的 NVDA，避免点到自选占位行。
        XCTAssertTrue(app.buttons["retry-catalog"].waitForNonExistence(timeout: 6))
        XCTAssertTrue(catalogRow("NVDA").waitForExistence(timeout: 6))
        catalogRow("MSFT").tap()
    }

    func openCompany(_ symbol: String) {
        let row = containing(symbol, in: app.buttons)
        XCTAssertTrue(row.waitForExistence(timeout: 6))
        row.tap()
    }

    func test07CatalogRecovery() async throws {
        try await start("missing")
        openCatalog()
        openRecoveredCatalogCompany()
        XCTAssertTrue(containing("季度财报样例", in: app.descendants(matching: .any)).waitForExistence(timeout: 8))
        XCTAssertTrue(containing("管理层公告样例", in: app.descendants(matching: .any)).waitForExistence(timeout: 8))
        shot("07-recovered")
    }

    func test08Reconnect() async throws {
        try await start("noCatalog")
        openCatalog()
        XCTAssertTrue(app.buttons["retry-catalog"].waitForExistence(timeout: 5))
        shot("08-error")
        try await scenario("allowed")
        XCUIDevice.shared.press(.home)
        app.activate()
        openRecoveredCatalogCompany()
        XCTAssertTrue(app.tabBars.buttons["业务"].waitForExistence(timeout: 5))
        XCTAssertTrue(app.tabBars.buttons["估值"].exists)
        shot("08-online")
    }

    func test09IconFailure() async throws {
        try await start("logos")
        openCatalog()
        // 图标缺失时，首字母占位会显示在股票代码前面。
        let sample = containing("EXAM, 图标样例", in: app.buttons)
        XCTAssertTrue(sample.waitForExistence(timeout: 5))
        shot("09-fallback")
        try await scenario("iconOk")
        app.terminate()
        app.launch()
        openCatalog()
        XCTAssertTrue(sample.waitForExistence(timeout: 5))
        try await Task.sleep(for: .milliseconds(700))
        shot("09-loaded")
        sample.tap()
        XCTAssertTrue(app.tabBars.buttons["业务"].waitForExistence(timeout: 5))
    }

    func test10Push() async throws {
        try await start("push")
        tap("account-profile")
        let toggle = app.switches["macro-push-toggle"]
        XCTAssertTrue(toggle.waitForExistence(timeout: 6))
        let spring = XCUIApplication(bundleIdentifier: "com.apple.springboard")
        if toggle.value as? String == "0" {
            toggle.coordinate(withNormalizedOffset: .init(dx: 0.9, dy: 0.5)).tap()
            if spring.alerts.firstMatch.waitForExistence(timeout: 3) {
                let allow = spring.alerts.buttons["允许"]
                if allow.exists { allow.tap() } else { spring.alerts.buttons["Allow"].tap() }
            }
        }
        try await Task.sleep(for: .seconds(1))
        XCTAssertEqual(toggle.value as? String, "1")
        try await scenario("pushFail")
        toggle.coordinate(withNormalizedOffset: .init(dx: 0.9, dy: 0.5)).tap()
        XCTAssertTrue(containing("服务端尚未确认").waitForExistence(timeout: 6))
        shot("10-pending")
        try await scenario("push")
        app.terminate()
        app.launch()
        tap("account-profile")
        XCTAssertTrue(toggle.waitForExistence(timeout: 6))
        XCTAssertEqual(toggle.value as? String, "0")
        XCTAssertFalse(containing("服务端尚未确认").exists)
        shot("10-off")
    }

    func test11Order() async throws {
        for (i, owner) in ["ownerA","ownerB","ownerA","ownerB"].enumerated() {
            try await start(owner)
            tap("workspace.sidebar")
            tap("自选")
            let a = app.buttons["sidebar-watchlist-AAPL"]
            let m = app.buttons["sidebar-watchlist-MSFT"]
            let b = owner == "ownerB"
            XCTAssertTrue(a.waitForExistence(timeout: 5))
            XCTAssertTrue(app.buttons[b ? "sidebar-watchlist-INTC" : "sidebar-watchlist-NVDA"].exists)
            XCTAssertFalse(app.buttons[b ? "sidebar-watchlist-NVDA" : "sidebar-watchlist-INTC"].exists)
            if i < 2 {
                if (m.frame.midY < a.frame.midY) == b {
                    a.press(forDuration: 0.65, thenDragTo: m)
                }
                m.press(forDuration: 0.65, thenDragTo: a)
            }
            XCTAssertEqual(m.frame.midY < a.frame.midY, b)
            if i >= 2 { shot("11-" + owner) }
            app.terminate()
        }
    }

    private func switcher(_ name: String) async throws {
        app.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.999))
            .press(forDuration: 0.05, thenDragTo: app.coordinate(withNormalizedOffset: .init(dx: 0.5, dy: 0.60)),
                   withVelocity: .slow, thenHoldForDuration: 1.6)
        try await Task.sleep(for: .milliseconds(650))
        shot("12-" + name)
        app.activate()
    }

    func test12Privacy() async throws {
        try await start("research")
        XCTAssertTrue(app.buttons["查看完整分析报告"].waitForExistence(timeout: 6))
        try await switcher("chat")
        tap("查看完整分析报告")
        XCTAssertTrue(containing("模拟研究摘要").waitForExistence(timeout: 6))
        try await switcher("report")
        XCTAssertTrue(containing("模拟研究摘要").waitForExistence(timeout: 6))
        tap("关闭")
        tap("account-profile")
        try await switcher("account")
        tap("关闭")
        navigate("portfolio")
        XCTAssertTrue(containing("35,000").waitForExistence(timeout: 6))
        try await switcher("portfolio")
        XCTAssertTrue(containing("35,000").waitForExistence(timeout: 6))
        shot("12-return")
    }

    func test13History() async throws {
        let startTime = Date()
        try await start("history100")
        let history = app.descendants(matching: .any)
        XCTAssertTrue(containing("历史记录 100", in: history).waitForExistence(timeout: 10))
        print("Cold start including launch and XCTest polling", Date().timeIntervalSince(startTime))
        try await Task.sleep(for: .seconds(1))
        shot("13-100")
        try await scenario("history600")
        XCUIDevice.shared.press(.home)
        app.activate()
        let end = app.buttons["回到底部最新消息"]
        if end.waitForExistence(timeout: 4) { end.tap() }
        XCTAssertTrue(containing("历史记录 600", in: history).waitForExistence(timeout: 15))
        try await Task.sleep(for: .seconds(1))
        shot("13-600")
        app.swipeDown()
        app.swipeUp()
        XCTAssertTrue(app.textFields.firstMatch.exists)
        app.terminate()
        app.launch()
        XCTAssertTrue(containing("历史记录 600", in: history).waitForExistence(timeout: 12))
        shot("13-relaunch")
    }

    func test14Coverage() async throws {
        try await start()
        navigate("portfolio")
        openCompany("TSLA,")
        let status = app.staticTexts["research.notCovered"]
        XCTAssertTrue(status.waitForExistence(timeout: 6))
        XCTAssertEqual(status.label, "深度研究未覆盖")
        shot("14-uncovered")
        tap("workspace.sidebar")
        tap("自选")
        tap("sidebar-watchlist-MSFT")
        XCTAssertTrue(app.tabBars.buttons["业务"].waitForExistence(timeout: 6))
        XCTAssertFalse(status.exists)
        shot("14-covered")
        navigate("portfolio")
        openCompany("INTC,")
        XCTAssertTrue(status.waitForExistence(timeout: 5))
    }

    func test15Menu() async throws {
        try await start()
        navigate("portfolio")
        for (index, x) in [0.05, 0.25, 0.85].enumerated() {
            let row = containing("INTC,", in: app.buttons)
            XCTAssertTrue(row.waitForExistence(timeout: 6))
            row.coordinate(withNormalizedOffset: CGVector(dx: x, dy: 0.5)).press(forDuration: 0.85)
            XCTAssertFalse(app.buttons["模拟 INTC 调仓"].exists)
            XCTAssertFalse(app.buttons["穿透诊断 INTC 潜在风险"].exists)
            XCTAssertFalse(app.buttons["查看 INTC 研究与技术面"].exists)
            XCTAssertFalse(app.buttons["发送消息"].exists)
            XCTAssertTrue(row.exists)
            if index == 0 { shot("15-after-hold") }
        }
        refresh()
        openCompany("INTC,")
        XCTAssertTrue(app.staticTexts["你的持仓"].waitForExistence(timeout: 5))
        shot("15-tap")
    }

    func test16Picker() async throws {
        try await start("longList")
        let field = app.textFields.firstMatch
        XCTAssertTrue(field.waitForExistence(timeout: 6))
        tap("附加金融上下文")
        tap("附加持仓 / 自选个股")
        shot("16-closed-keyboard")
        tap("关闭附件菜单")
        field.tap()
        field.typeText("1234")
        let keyboard = app.keyboards.firstMatch
        XCTAssertTrue(keyboard.waitForExistence(timeout: 8))
        for _ in 0..<40 {
            if field.frame.maxY <= keyboard.frame.minY + 1 { break }
            try await Task.sleep(for: .milliseconds(100))
        }
        XCTAssertLessThanOrEqual(field.frame.maxY, keyboard.frame.minY + 1)
        shot("16-before")
        let before = field.frame
        tap("附加金融上下文")
        tap("附加持仓 / 自选个股")
        let list = app.scrollViews["attachment.options"]
        XCTAssertTrue(list.waitForExistence(timeout: 5))
        shot("16-keyboard")
        XCTAssertLessThan(list.frame.maxY, field.frame.minY)
        XCTAssertEqual(field.frame.midY, before.midY, accuracy: 2)
        list.swipeUp()
        let stock = app.buttons.matching(NSPredicate(format: "label CONTAINS ' · '")).allElementsBoundByIndex.first(where: { $0.isHittable })
        let selected = try XCTUnwrap(stock)
        let symbol = String(selected.label.prefix(while: { $0 != " " }))
        selected.tap()
        XCTAssertTrue(app.buttons["移除 " + symbol].waitForExistence(timeout: 6))
        XCTAssertEqual(field.value as? String, "1234")
        XCTAssertEqual(field.frame.midY, before.midY, accuracy: 2)
        shot("16-attachment")
        field.typeText("5")
        XCTAssertEqual(field.value as? String, "12345")
        shot("16-chip")
        tap("附加金融上下文")
        tap("附加持仓 / 自选个股")
        XCTAssertLessThan(list.frame.maxY, field.frame.minY)
        tap("关闭附件菜单")
        XCTAssertEqual(field.value as? String, "12345")
    }

    func test17NoShortcuts() async throws {
        try await start("research")
        tap("查看完整分析报告")
        XCTAssertTrue(containing("模拟研究摘要").waitForExistence(timeout: 6))
        app.swipeUp()
        XCTAssertFalse(containing("继续追问 Spontra", in: app.buttons).exists)
        shot("17-private")
        tap("关闭")
        navigate("portfolio")
        openCompany("TSLA,")
        XCTAssertTrue(app.buttons["查看完整持仓与风控"].waitForExistence(timeout: 5))
        XCTAssertFalse(app.buttons["让 Spontra 分析 TSLA"].exists)
        if app.buttons["查看完整持仓与风控"].frame.maxY > app.frame.height - 90 {
            app.swipeUp()
        }
        shot("17-overview")
        if !app.tabBars.buttons["技术面"].exists { app.tabBars.buttons["概览"].tap() }
        app.tabBars.buttons["技术面"].tap()
        for _ in 0..<4 where !app.buttons["数据来源与计算方法"].isHittable { app.swipeUp() }
        XCTAssertTrue(containing("数据来源与计算方法", in: app.descendants(matching: .any)).waitForExistence(timeout: 5))
        XCTAssertFalse(containing("结合基本面解读", in: app.buttons).exists)
        shot("17-technical")
        tap("workspace.sidebar")
        tap("自选")
        tap("sidebar-watchlist-MSFT")
        if !app.tabBars.buttons["估值"].exists && app.tabBars.buttons["技术面"].exists {
            app.tabBars.buttons["技术面"].tap()
        }
        XCTAssertTrue(app.tabBars.buttons["估值"].waitForExistence(timeout: 4))
        app.tabBars.buttons["估值"].tap()
        for _ in 0..<5 where !app.buttons["业务研究"].isHittable { app.swipeUp() }
        XCTAssertTrue(app.buttons["业务研究"].waitForExistence(timeout: 6))
        XCTAssertFalse(app.buttons["让 Spontra 讨论这份估值"].exists)
        shot("17-valuation")
    }

    func test18ChartRetry() async throws {
        app.launchArguments.append("-failFirstChartRender")
        try await start("history100")
        let retry = app.buttons["a2ui.retry"].firstMatch
        XCTAssertTrue(retry.waitForExistence(timeout: 12))
        XCTAssertTrue(retry.isHittable)
        XCTAssertEqual(app.staticTexts["a2ui.fallback"].firstMatch.label, "图表暂不可用")
        let first = app.staticTexts["a2ui.plot.0.row.0"].firstMatch
        let last = app.staticTexts["a2ui.plot.0.row.3"].firstMatch
        XCTAssertEqual(first.label, "2025 Q1，甲 11%")
        XCTAssertEqual(last.label, "2025 Q4，甲 26%")
        let composer = app.textFields.firstMatch
        XCTAssertTrue(last.wait(for: \.isHittable, toEqual: true, timeout: 4))
        XCTAssertLessThan(last.frame.maxY, composer.frame.minY)
        shot("18-readings")
        retry.tap()
        let chart = app.descendants(matching: .any)["a2ui.readonly"].firstMatch
        XCTAssertTrue(chart.waitForExistence(timeout: 10))
        XCTAssertFalse(retry.exists)
        XCTAssertEqual(first.label, "2025 Q1，甲 11%")
        XCTAssertEqual(last.label, "2025 Q4，甲 26%")
        XCTAssertTrue(composer.exists)
        XCTAssertLessThan(chart.frame.maxY, composer.frame.minY)
        shot("18-recovered")
    }

    func test19PortfolioRequiresLogin() async throws {
        app.launchArguments = ["-tab", "portfolio", "-openMenu"]
        try await start(signedIn: false, entry: "前往登录")
        app.assertNoWorkspaceNavigation()
        XCTAssertTrue(app.staticTexts["登录后同步只读风控快照"].exists)
        shot("19-guest-portfolio")
        tap("前往登录")
        XCTAssertTrue(app.buttons["login-provider-google"].waitForExistence(timeout: 5))
        tap("login-close")
        XCTAssertTrue(app.buttons["前往登录"].waitForExistence(timeout: 5))
        tap("返回登录页")
        XCTAssertTrue(app.buttons["login-provider-google"].waitForExistence(timeout: 5))
        app.assertNoWorkspaceNavigation()
    }

    func test20BackendProgressStaysInHeader() async throws {
        try await start("progress")
        let header = app.buttons["home.scheduledTasks"]
        let original = header.frame
        let timeline = app.scrollViews["chat.timeline"].staticTexts
        let field = app.textFields.firstMatch
        field.tap()
        field.typeText("DEMO")
        tap("发送消息")
        for (stage, title) in [("query", "正在查询 DEMO 毛利率"), ("analyze", "正在对比毛利率")] {
            let button = app.buttons.matching(NSPredicate(format: "value == %@", title))["home.scheduledTasks"]
            XCTAssertTrue(button.waitForExistence(timeout: 7))
            shot("20-" + stage)
            XCTAssertFalse(containing(title, in: timeline).exists)
            XCTAssertEqual(header.frame.height, original.height, accuracy: 1)
            XCTAssertGreaterThan(header.frame.minX, app.buttons["workspace.sidebar"].frame.maxX)
            XCTAssertLessThan(header.frame.maxX, app.buttons["account-profile"].frame.minX)
        }
        XCTAssertTrue(containing("测试回复正文", in: timeline).waitForExistence(timeout: 8))
        XCTAssertTrue(header.wait(for: \.frame, toEqual: original, timeout: 3))
        XCTAssertTrue((header.value as? String ?? "").isEmpty)
        shot("20-complete")
    }

    func test21SignOutReturnsToWelcome() async throws {
        try await start()
        XCTAssertTrue(containing("普通消息").waitForExistence(timeout: 8))
        XCTAssertTrue(app.buttons["home.scheduledTasks"].exists)
        XCTAssertFalse(app.buttons["login-provider-google"].exists)
        tap("account-profile")
        let signOut = app.buttons["退出登录"].firstMatch
        for _ in 0..<4 where !signOut.isHittable { app.swipeUp() }
        tap("退出登录")
        XCTAssertTrue(containing("退出后将清除本机缓存").waitForExistence(timeout: 5))
        // 设置行与确认按钮同名，只有弹窗中的确认操作可以点击。
        let confirm = try XCTUnwrap(app.buttons.matching(identifier: "退出登录")
            .allElementsBoundByIndex.first(where: \.isHittable))
        confirm.tap()
        XCTAssertTrue(app.buttons["login-provider-google"].waitForExistence(timeout: 8))
        XCTAssertFalse(app.buttons["浏览公开公司研究"].exists)
        XCTAssertFalse(app.navigationBars["设置"].exists)
        XCTAssertFalse(app.buttons["home.scheduledTasks"].exists)
        XCTAssertFalse(app.scrollViews["chat.timeline"].exists)
        XCTAssertFalse(containing("普通消息").exists)
        app.dragFromLeftEdge()
        app.assertNoWorkspaceNavigation()
        shot("21-signed-out")
        app.terminate()
        app.launchEnvironment.removeValue(forKey: "SPONTRA_DEBUG_BEARER")
        app.launch()
        XCTAssertTrue(app.buttons["login-provider-google"].waitForExistence(timeout: 10))
        XCTAssertFalse(app.buttons["浏览公开公司研究"].exists)
        XCTAssertFalse(app.scrollViews["chat.timeline"].exists)
        app.assertNoWorkspaceNavigation()
    }
}
#endif
