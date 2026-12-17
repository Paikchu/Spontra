import SwiftUI

@main
struct SpontraApp: App {
    @State private var store = SpontraStore()

    var body: some Scene {
        WindowGroup {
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
