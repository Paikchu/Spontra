import UIKit
import UserNotifications

@MainActor
final class SpontraAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let store = SpontraStore()
    private var privacyWindows: [ObjectIdentifier: UIWindow] = [:]

    @objc private func coverScene(_ notification: Notification) {
        guard let scene = notification.object as? UIWindowScene, store.account.isSignedIn,
              privacyWindows[ObjectIdentifier(scene)] == nil else { return }
        // A scene-level cover also hides modal sheets and iPad split-view content.
        let window = UIWindow(windowScene: scene)
        let controller = UIViewController()
        controller.view.backgroundColor = .systemBackground
        let title = UILabel()
        title.text = "Spontra"
        title.font = .preferredFont(forTextStyle: .title1)
        title.sizeToFit()
        title.center = controller.view.center
        title.autoresizingMask = [.flexibleLeftMargin, .flexibleRightMargin, .flexibleTopMargin, .flexibleBottomMargin]
        controller.view.addSubview(title)
        window.rootViewController = controller
        window.windowLevel = .alert + 1
        privacyWindows[ObjectIdentifier(scene)] = window
        window.isHidden = false
    }

    @objc private func uncoverScene(_ notification: Notification) {
        guard let scene = notification.object as? UIWindowScene else { return }
        privacyWindows.removeValue(forKey: ObjectIdentifier(scene))?.isHidden = true
    }

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
        let center = NotificationCenter.default
        center.addObserver(self, selector: #selector(coverScene), name: UIScene.willDeactivateNotification, object: nil)
        center.addObserver(self, selector: #selector(coverScene), name: UIScene.didEnterBackgroundNotification, object: nil)
        center.addObserver(self, selector: #selector(uncoverScene), name: UIScene.didActivateNotification, object: nil)
        center.addObserver(self, selector: #selector(uncoverScene), name: UIScene.didDisconnectNotification, object: nil)
        UNUserNotificationCenter.current().delegate = self
        return true
    }

    func application(_ application: UIApplication, didRegisterForRemoteNotificationsWithDeviceToken deviceToken: Data) {
        store.account.macroPush.register(deviceToken: deviceToken, account: store.account)
    }

    func application(_ application: UIApplication, didFailToRegisterForRemoteNotificationsWithError error: Error) {
        store.account.macroPush.registrationFailed()
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        willPresent notification: UNNotification,
        withCompletionHandler completionHandler: @escaping @Sendable (UNNotificationPresentationOptions) -> Void
    ) {
        let route = MacroPushRoute(notification.request.content.userInfo)
        Task { @MainActor in
            guard let route, store.account.macroPush.accepts(route, account: store.account) else {
                completionHandler([])
                return
            }
            completionHandler([.banner, .list, .sound])
            await store.refreshAgentIfSignedIn()
        }
    }

    nonisolated func userNotificationCenter(
        _ center: UNUserNotificationCenter,
        didReceive response: UNNotificationResponse,
        withCompletionHandler completionHandler: @escaping @Sendable () -> Void
    ) {
        let route = response.actionIdentifier == UNNotificationDefaultActionIdentifier
            ? MacroPushRoute(response.notification.request.content.userInfo) : nil
        Task { @MainActor in
            // UIKit's cold-launch state restoration must finish on the main thread.
            completionHandler()
            guard let route, store.account.isSignedIn else { return }
            let generation = store.account.sessionGeneration
            if store.account.profile == nil { await store.account.reload() }
            guard generation == store.account.sessionGeneration else { return }
            store.openNotification(route)
        }
    }
}
