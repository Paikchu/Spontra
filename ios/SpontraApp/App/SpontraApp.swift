import SwiftUI

@main
struct SpontraApp: App {
    @State private var store = SpontraStore()

    var body: some Scene {
        WindowGroup {
            RootWorkspaceView()
                .environment(store)
                .preferredColorScheme(store.colorSchemePreference.colorScheme)
        }
    }
}
