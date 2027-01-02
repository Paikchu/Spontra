import Foundation

enum SpontraAuthProvider: String, CaseIterable, Identifiable, Sendable {
    case google

    var id: String { rawValue }

    var displayName: String {
        switch self {
        case .google: "Google"
        }
    }

    var buttonTitle: String {
        switch self {
        case .google: "使用 Google 登录"
        }
    }

    var loadingTitle: String {
        switch self {
        case .google: "正在登录…"
        }
    }

    var accessibilityLabel: String {
        switch self {
        case .google: "使用 Google 账号登录"
        }
    }

    var accessibilityHint: String {
        switch self {
        case .google: "打开系统安全浏览器完成 Google 账号授权"
        }
    }

    var accessibilityIdentifier: String {
        "login-provider-\(rawValue)"
    }

    var iconAssetName: String? {
        switch self {
        case .google: "GoogleBrandMark"
        }
    }

    var systemSymbolName: String? {
        switch self {
        case .google: nil
        }
    }

    var isPrimaryAction: Bool {
        switch self {
        case .google: true
        }
    }
}
