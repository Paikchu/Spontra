import SwiftUI

@main
struct SpontraApp: App {
    @UIApplicationDelegateAdaptor(SpontraAppDelegate.self) private var delegate

    var body: some Scene {
        WindowGroup {
            let store = delegate.store
            RootWorkspaceView()
                .environment(store)
                .preferredColorScheme(store.colorSchemePreference.colorScheme)
                .onAppear {
                    store.applyInterfaceStyle()
                }
                .onChange(of: store.colorSchemePreference) { _, _ in
                    store.applyInterfaceStyle()
                }
        }
    }
}
