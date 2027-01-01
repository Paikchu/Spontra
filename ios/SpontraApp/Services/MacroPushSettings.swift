import CryptoKit
import Observation
import UIKit
import UserNotifications

enum PushTopic: String, Codable, CaseIterable, Sendable {
    case macroSignal = "macro_signal"
    case portfolioNews = "portfolio_news"
    case companionAlerts = "companion_alerts"
}

struct MacroPushReceipt: Decodable, Sendable {
    let ok: Bool
    let configured: Bool
    let accountTag: String
    let topics: [PushTopic]?
}

struct MacroPushRoute: Sendable {
    let topic: PushTopic
    var isPortfolioNews: Bool { topic == .portfolioNews }
    let accountTag: String
    let threadItemId: String
    let briefingId: String

    init?(_ payload: [AnyHashable: Any]) {
        guard let kind = payload["kind"] as? String, let topic = PushTopic(rawValue: kind),
              let tag = payload["accountTag"] as? String, !tag.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty,
              let thread = payload["threadItemId"] as? String, thread.wholeMatch(of: /[a-zA-Z0-9_-]{1,96}/) != nil,
              let briefing = payload["briefingId"] as? String, briefing.wholeMatch(of: /[a-zA-Z0-9_-]{1,64}/) != nil else { return nil }
        switch topic {
        case .portfolioNews:
            guard thread.hasPrefix("news_"), thread != "news_" else { return nil }
        case .companionAlerts:
            guard thread.hasPrefix("cmp_"), thread != "cmp_" else { return nil }
        case .macroSignal:
            guard !thread.hasPrefix("news_"), !thread.hasPrefix("cmp_") else { return nil }
        }
        self.topic = topic
        accountTag = tag
        threadItemId = thread
        briefingId = briefing
    }
}

@MainActor
protocol PushAccount: AnyObject {
    var pushEmail: String? { get }
    func registerMacroPush(token: String, installationId: String, topics: [PushTopic]) async throws -> MacroPushReceipt
    func disableMacroPush()
    func revokePush(installationId: String) async throws
}

@MainActor
struct PushDevice {
    var authorize: @MainActor () async throws -> Bool = {
        try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
    }
    var authorization: @MainActor () async -> UNAuthorizationStatus = {
        await UNUserNotificationCenter.current().notificationSettings().authorizationStatus
    }
    var register: () -> Void = { UIApplication.shared.registerForRemoteNotifications() }
    var unregister: () -> Void = { UIApplication.shared.unregisterForRemoteNotifications() }
    var clear: (String, Set<PushTopic>) -> Void = { tag, topics in
        Task {
            let center = UNUserNotificationCenter.current()
            let delivered = await center.deliveredNotifications()
            let ids = delivered.compactMap { notification -> String? in
                let request = notification.request
                guard let route = MacroPushRoute(request.content.userInfo),
                      route.accountTag == tag, topics.contains(route.topic) else { return nil }
                return request.identifier
            }
            if !ids.isEmpty { center.removeDeliveredNotifications(withIdentifiers: ids) }
        }
    }
}

@MainActor @Observable
final class MacroPushSettings {
    private struct Subscription: Codable {
        let owner: String
        var accountTag: String?
        var configured: Bool?
        // Legacy subscriptions only registered macro alerts. New topics must be acknowledged separately.
        var topics: Set<PushTopic>?
        var confirmed: Set<PushTopic>?
        var selected: Set<PushTopic> { topics ?? [.macroSignal] }
        var active: Set<PushTopic> { confirmed ?? [.macroSignal] }
    }

    private static let pendingRevocationKey = "spontra.macroPush.pendingRevocation"
    private static let preferenceKey = "spontra.macroPush.subscription"
    private static let installationKey = "spontra.macroPush.installationId"
    private let defaults: UserDefaults
    private let device: PushDevice
    private var subscription: Subscription? {
        didSet {
            let value = subscription.flatMap { try? JSONEncoder().encode($0) }
            defaults.set(value, forKey: Self.preferenceKey)
        }
    }
    private var installationId: String {
        if let saved = defaults.string(forKey: Self.installationKey) { return saved }
        let id = UUID().uuidString.lowercased()
        defaults.set(id, forKey: Self.installationKey)
        return id
    }
    private var revision = 0
    private var update: Task<Void, Never>?
    private var lastRegistration: Date?
    private var currentToken: Data?
    private var retryTopic: PushTopic?
    private(set) var isRequesting = false
    private(set) var denied = false
    private(set) var error: String?

    var enabled: Bool { subscription?.selected.isEmpty == false }
    func isEnabled(_ topic: PushTopic) -> Bool { subscription?.selected.contains(topic) == true }

    var status: String? {
        if let error { return error }
        if denied { return "系统通知已关闭。允许通知后，请在这里重新开启。" }
        guard let subscription else { return nil }
        switch subscription.configured {
        case true: return nil
        case false: return "设备已登记，服务端推送尚未配置。仍可在首页对话中查看提醒。"
        case nil: return "正在更新此设备的通知设置…"
        }
    }

    init(defaults: UserDefaults = .standard, device: PushDevice = PushDevice()) {
        self.defaults = defaults
        self.device = device
        if let data = defaults.data(forKey: Self.preferenceKey) {
            subscription = try? JSONDecoder().decode(Subscription.self, from: data)
        }
    }

    private func owner(_ account: any PushAccount) -> String? {
        guard let email = account.pushEmail?.lowercased(), !email.isEmpty else { return nil }
        return Data(SHA256.hash(data: Data(email.utf8))).base64EncodedString()
    }

    func accepts(_ route: MacroPushRoute, account: any PushAccount) -> Bool {
        guard let subscription, subscription.owner == owner(account), !denied,
              subscription.selected.contains(route.topic), subscription.active.contains(route.topic) else { return false }
        return subscription.accountTag == route.accountTag
    }

    func set(_ topic: PushTopic, enabled: Bool, account: any PushAccount) async {
        guard !isRequesting, let identity = owner(account) else { return }
        if let subscription, identity != subscription.owner { account.disableMacroPush() }
        guard enabled != isEnabled(topic) else { return }
        var selected = subscription?.selected ?? []
        if enabled { selected.insert(topic) } else { selected.remove(topic) }
        guard !selected.isEmpty else {
            account.disableMacroPush()
            return
        }
        revision += 1
        let request = revision
        error = nil
        if subscription == nil {
            isRequesting = true
            defer { isRequesting = false }
            do {
                let allowed = try await device.authorize()
                guard request == revision, identity == owner(account) else { return }
                denied = !allowed
                guard allowed else { return }
            } catch {
                if request == revision {
                    retryTopic = topic
                    self.error = error.localizedDescription
                }
                return
            }
        }
        retryTopic = nil
        lastRegistration = nil
        if !enabled, let tag = subscription?.accountTag { device.clear(tag, [topic]) }
        subscription = Subscription(
            owner: identity, accountTag: subscription?.accountTag, topics: selected,
            confirmed: subscription?.active.intersection(selected) ?? []
        )
        await sync(account: account)
    }

    func retry(account: any PushAccount) async {
        if let retryTopic {
            await set(retryTopic, enabled: true, account: account)
        } else if !enabled {
            await retryRevocation(account: account)
        } else if enabled {
            error = nil
            await sync(account: account)
        }
    }

    private func sync(account: any PushAccount) async {
        if let currentToken {
            await register(deviceToken: currentToken, account: account)?.value
        } else {
            device.register()
        }
    }

    func refresh(account: any PushAccount) async {
        guard let identity = owner(account), !isRequesting else { return }
        if !enabled {
            await retryRevocation(account: account)
            return
        }
        let request = revision
        let authorization = await device.authorization()
        guard request == revision, identity == owner(account) else { return }
        denied = authorization == .denied
        guard let subscription else { return }
        guard !denied, authorization != .notDetermined, identity == subscription.owner else {
            account.disableMacroPush()
            return
        }
        if let lastRegistration, Date().timeIntervalSince(lastRegistration) < 3600 { return }
        device.register()
    }

    @discardableResult
    func register(deviceToken: Data, account: any PushAccount) -> Task<Void, Never>? {
        guard let subscription, subscription.owner == owner(account), !deviceToken.isEmpty, !denied else { return nil }
        currentToken = deviceToken
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        let topics = PushTopic.allCases.filter(subscription.selected.contains)
        let request = revision
        let prior = update
        update = Task {
            await prior?.value
            guard request == revision, subscription.owner == owner(account), deviceToken == currentToken else { return }
            do {
                let receipt = try await account.registerMacroPush(token: token, installationId: installationId, topics: topics)
                guard request == revision, subscription.owner == owner(account), deviceToken == currentToken else { return }
                guard receipt.ok, !receipt.accountTag.isEmpty else { throw ProfileLoginError.invalidResponse }
                let accepted = Set(receipt.topics ?? [.macroSignal])
                guard accepted == subscription.selected else {
                    if receipt.topics == nil {
                        if topics.contains(.macroSignal) {
                            self.subscription = Subscription(owner: subscription.owner, accountTag: receipt.accountTag,
                                                             configured: receipt.configured, topics: accepted, confirmed: accepted)
                        } else {
                            account.disableMacroPush()
                        }
                        retryTopic = topics.contains(.companionAlerts) ? .companionAlerts : .portfolioNews
                        error = topics.contains(.companionAlerts)
                            ? "服务端尚未确认伴投主动提醒推送，请稍后重试。"
                            : "服务端尚未确认持仓新闻推送，未开启此项。"
                        return
                    }
                    throw ProfileLoginError.invalidResponse
                }
                self.subscription = Subscription(owner: subscription.owner, accountTag: receipt.accountTag,
                                                 configured: receipt.configured, topics: accepted, confirmed: accepted)
                defaults.removeObject(forKey: Self.pendingRevocationKey)
                lastRegistration = Date()
                error = nil
            } catch {
                if request == revision, deviceToken == currentToken { registrationFailed() }
            }
        }
        return update
    }

    func registrationFailed() {
        guard enabled else { return }
        lastRegistration = nil
        error = "通知设置尚未同步，请检查网络后重试。仍可在首页对话中查看提醒。"
    }

    private func retryRevocation(account: any PushAccount) async {
        guard let id = owner(account), !enabled,
              defaults.string(forKey: Self.pendingRevocationKey) == id else { return }
        let request = revision
        let prior = update
        update = Task { @MainActor in
            await prior?.value
            guard request == revision, owner(account) == id, !enabled,
                  defaults.string(forKey: Self.pendingRevocationKey) == id else { return }
            await performRevocation(ownerID: id, request: request) { installation in
                try await account.revokePush(installationId: installation)
            }
        }
        await update?.value
    }

    private func performRevocation(ownerID: String, request: Int,
                                   revoke: @MainActor (String) async throws -> Void) async {
        do {
            try await revoke(installationId)
            guard revision == request, defaults.string(forKey: Self.pendingRevocationKey) == ownerID else { return }
            defaults.removeObject(forKey: Self.pendingRevocationKey)
            error = nil
        } catch {
            if revision == request {
                self.error = "本机通知已关闭，服务端尚未确认。联网后可重试。"
            }
        }
    }

    func disable(revoke: @escaping @MainActor (String) async throws -> Void) {
        revision += 1
        error = nil
        retryTopic = nil
        currentToken = nil
        lastRegistration = nil
        guard let subscription else { return }
        self.subscription = nil
        device.unregister()
        if let tag = subscription.accountTag { device.clear(tag, Set(PushTopic.allCases)) }
        // Serialize a late registration and revocation even if the login changes mid-request.
        let prior = update
        let request = revision
        defaults.set(subscription.owner, forKey: Self.pendingRevocationKey)
        update = Task {
            await prior?.value
            await performRevocation(ownerID: subscription.owner, request: request, revoke: revoke)
        }
    }
}
