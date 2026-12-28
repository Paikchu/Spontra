import Foundation
import Network
import Observation

@Observable
@MainActor
final class NetworkMonitor {
    private(set) var isConnected: Bool = true
    private(set) var isConstrained: Bool = false

    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private let queue = DispatchQueue(label: "com.spontra.ios.network-monitor", qos: .utility)
    @ObservationIgnored private var started = false
    @ObservationIgnored private var onReconnect: (@MainActor () -> Void)?

    func start(onReconnect: (@MainActor () -> Void)? = nil) {
        self.onReconnect = onReconnect
        guard !started else { return }
        started = true
        monitor.pathUpdateHandler = { [weak self] path in
            let connected = path.status == .satisfied
            let constrained = path.isConstrained
            Task { @MainActor [weak self] in
                guard let self else { return }
                let wasOffline = !self.isConnected
                self.isConnected = connected
                self.isConstrained = constrained
                if wasOffline && connected {
                    self.onReconnect?()
                }
            }
        }
        monitor.start(queue: queue)
    }

    deinit {
        monitor.cancel()
    }
}
