import UIKit
import UserNotifications

@MainActor
final class SpontraAppDelegate: NSObject, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    let store = SpontraStore()

    func application(
        _ application: UIApplication,
        didFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
    ) -> Bool {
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
            if store.account.profile == nil { await store.account.reload() }
            guard store.account.macroPush.accepts(route, account: store.account) else { return }
            store.companyLookupSheet = nil
            store.activeResearchPublicationId = nil
            store.isMenuOpen = false
            store.openBriefingTarget(.threadItem(threadItemId: route.threadItemId))
            await store.refreshAgentIfSignedIn()
        }
    }
}
