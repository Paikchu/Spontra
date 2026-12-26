import CryptoKit
import Observation
import UIKit
import UserNotifications

struct MacroPushReceipt: Decodable, Sendable {
    let ok: Bool
    let configured: Bool
    let accountTag: String
}

struct MacroPushRoute: Sendable {
    let accountTag: String
    let threadItemId: String
    let briefingId: String

    init?(_ payload: [AnyHashable: Any]) {
        guard payload["kind"] as? String == "macro_signal",
              let tag = payload["accountTag"] as? String, !tag.isEmpty,
              let thread = payload["threadItemId"] as? String, !thread.isEmpty,
              let briefing = payload["briefingId"] as? String, !briefing.isEmpty else { return nil }
        accountTag = tag
        threadItemId = thread
        briefingId = briefing
    }
}

@MainActor @Observable
final class MacroPushSettings {
    private struct Subscription: Codable {
        let owner: String
        var accountTag: String?
        var configured: Bool?
    }

    private static let preferenceKey = "spontra.macroPush.subscription"
    private static let installationKey = "spontra.macroPush.installationId"
    private var subscription: Subscription? {
        didSet {
            let value = subscription.flatMap { try? JSONEncoder().encode($0) }
            UserDefaults.standard.set(value, forKey: Self.preferenceKey)
        }
    }
    private var installationId: String {
        if let saved = UserDefaults.standard.string(forKey: Self.installationKey) { return saved }
        let id = UUID().uuidString.lowercased()
        UserDefaults.standard.set(id, forKey: Self.installationKey)
        return id
    }
    private var revision = 0
    private var update: Task<Void, Never>?
    private var lastRegistration: Date?
    private(set) var isRequesting = false
    private(set) var denied = false
    private(set) var error: String?

    var enabled: Bool { subscription != nil }
    var status: String {
        if let error { return error }
        if denied { return "系统通知已关闭。允许通知后，请在这里重新开启。" }
        guard let subscription else { return "重大宏观变化和个人宏观红线触发时提醒。锁屏不显示持仓详情。" }
        switch subscription.configured {
        case true: return "已注册此设备。点按通知即可查看对应分析。"
        case false: return "设备已登记，服务端推送尚未配置。仍可在首页查看简报。"
        case nil: return "正在向 Apple 注册此设备…"
        }
    }

    init() {
        if let data = UserDefaults.standard.data(forKey: Self.preferenceKey) {
            subscription = try? JSONDecoder().decode(Subscription.self, from: data)
        }
    }

    private func owner(_ account: SpontraAccount) -> String? {
        guard account.isSignedIn, let email = account.profile?.email.lowercased(), !email.isEmpty else { return nil }
        return Data(SHA256.hash(data: Data(email.utf8))).base64EncodedString()
    }

    func accepts(_ route: MacroPushRoute, account: SpontraAccount) -> Bool {
        guard let subscription, subscription.owner == owner(account) else { return false }
        return subscription.accountTag == route.accountTag
    }

    func enable(account: SpontraAccount) async {
        guard !isRequesting, let identity = owner(account) else { return }
        let request = revision
        isRequesting = true
        error = nil
        defer { isRequesting = false }
        do {
            let allowed = try await UNUserNotificationCenter.current().requestAuthorization(options: [.alert, .sound])
            guard request == revision, identity == owner(account) else { return }
            denied = !allowed
            guard allowed else { return }
            subscription = Subscription(owner: identity)
            UIApplication.shared.registerForRemoteNotifications()
        } catch {
            if request == revision { self.error = error.localizedDescription }
        }
    }

    func refresh(account: SpontraAccount) async {
        guard let identity = owner(account), !isRequesting else { return }
        let request = revision
        let settings = await UNUserNotificationCenter.current().notificationSettings()
        guard request == revision, identity == owner(account) else { return }
        denied = settings.authorizationStatus == .denied
        guard let subscription else { return }
        guard !denied, settings.authorizationStatus != .notDetermined, identity == subscription.owner else {
            account.disableMacroPush()
            return
        }
        if let lastRegistration, Date().timeIntervalSince(lastRegistration) < 3600 { return }
        UIApplication.shared.registerForRemoteNotifications()
    }

    func register(deviceToken: Data, account: SpontraAccount) {
        guard let subscription, subscription.owner == owner(account), !deviceToken.isEmpty else { return }
        let token = deviceToken.map { String(format: "%02x", $0) }.joined()
        let request = revision
        let prior = update
        update = Task {
            await prior?.value
            guard request == revision, subscription.owner == owner(account) else { return }
            do {
                let receipt = try await account.registerMacroPush(token: token, installationId: installationId)
                guard request == revision, subscription.owner == owner(account) else { return }
                guard receipt.ok, !receipt.accountTag.isEmpty else { throw ProfileLoginError.invalidResponse }
                self.subscription = Subscription(owner: subscription.owner, accountTag: receipt.accountTag, configured: receipt.configured)
                lastRegistration = Date()
                error = nil
            } catch {
                if request == revision { registrationFailed() }
            }
        }
    }

    func registrationFailed() {
        guard enabled else { return }
        lastRegistration = nil
        error = "推送注册失败，请检查网络后重试。首页简报仍可使用。"
    }

    func disable(client: SpontraProfileClient, session: ProfileSession?) {
        revision += 1
        error = nil
        lastRegistration = nil
        guard enabled else { return }
        subscription = nil
        UIApplication.shared.unregisterForRemoteNotifications()
        UNUserNotificationCenter.current().removeAllDeliveredNotifications()
        guard let session else { return }
        // Serialize a late registration and revocation even if the login changes mid-request.
        let prior = update
        let installation = installationId
        update = Task {
            await prior?.value
            _ = try? await client.updateMacroPush(session: session, installationId: installation, deviceToken: nil)
        }
    }
}
