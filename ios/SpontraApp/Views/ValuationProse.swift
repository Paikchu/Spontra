import Foundation
import SwiftUI

// MARK: - 对齐 shared/analysis-runtime/locale.ts (zh-CN) 的估值数字格式化

enum ValuationFormat {
    static let minus = "−"

    private static let zhCurrency: [String: String] = [
        "USD": "美元", "EUR": "欧元", "GBP": "英镑", "JPY": "日元",
        "CNY": "人民币", "HKD": "港元", "TWD": "新台币", "CAD": "加元",
        "AUD": "澳元", "CHF": "瑞士法郎", "KRW": "韩元", "INR": "印度卢比",
        "SEK": "瑞典克朗", "DKK": "丹麦克朗", "NOK": "挪威克朗",
        "BRL": "巴西雷亚尔", "MXN": "墨西哥比索", "SGD": "新加坡元",
        "ILS": "以色列新谢克尔"
    ]

    static func currencyName(_ code: String?) -> String {
        let c = (code?.isEmpty == false ? code! : "USD")
        return zhCurrency[c] ?? c
    }

    static func perShare(_ value: Double?, currency: String? = "USD") -> String {
        guard let value, value.isFinite else { return "—" }
        let code = (currency?.isEmpty == false ? currency! : "USD")
        let sign = value < 0 ? minus : ""
        let text = String(format: "%.2f", abs(value))
        let unit = zhCurrency[code] ?? " \(code)"
        return "\(sign)\(text)\(unit)"
    }

    /// 对齐 locale.ts range(): 中文共用单位只写一次，例如 "218.43–346.82美元"
    static func range(_ low: String, _ high: String) -> String {
        let lowUnit = trailingUnit(of: low)
        let highUnit = trailingUnit(of: high)
        if !lowUnit.isEmpty, lowUnit == highUnit {
            let prefix = String(low.dropLast(lowUnit.count))
            if let last = prefix.last, last.isNumber {
                return "\(prefix)–\(high)"
            }
        }
        return "\(low)–\(high)"
    }

    private static func trailingUnit(of text: String) -> String {
        var idx = text.endIndex
        while idx > text.startIndex {
            let prev = text.index(before: idx)
            let ch = text[prev]
            if ch.isNumber || ch == "." { break }
            idx = prev
        }
        return String(text[idx...])
    }

    /// 对齐 locale.ts compactNumber (zh-CN: 万 / 亿 / 万亿，保留三位有效数字)
    static func compactNumber(_ absVal: Double) -> String {
        let tiers: [(Double, String)] = [(1, ""), (1e4, "万"), (1e8, "亿"), (1e12, "万亿")]
        let step = 1e4
        func digitsFor(_ n: Double, _ suffix: String) -> Int {
            if suffix.isEmpty || n >= 100 { return 0 }
            return n >= 10 ? 1 : 2
        }
        var tier = tiers.count - 1
        while tier > 0 && absVal < tiers[tier].0 { tier -= 1 }
        let (divisor, suffix) = tiers[tier]
        let n = absVal / divisor
        let d = digitsFor(n, suffix)
        let factor = pow(10.0, Double(d))
        let rounded = (n * factor).rounded() / factor
        if rounded >= step && tier < tiers.count - 1 {
            return "1.00\(tiers[tier + 1].1)"
        }
        let d2 = digitsFor(rounded, suffix)
        return String(format: "%.\(d2)f%@", rounded, suffix)
    }

    static func compactMoney(_ value: Double?, currency: String? = "USD") -> String {
        guard let value, value.isFinite else { return "—" }
        let text = compactNumber(abs(value))
        let hasNonZero = text.contains { $0 >= "1" && $0 <= "9" }
        let sign = (hasNonZero && value < 0) ? minus : ""
        let code = (currency?.isEmpty == false ? currency! : "USD")
        let unit = zhCurrency[code] ?? " \(code)"
        return "\(sign)\(text)\(unit)"
    }

    static func axisNumber(_ value: Double) -> String {
        guard value.isFinite, value != 0 else { return "0" }
        let text = compactNumber(abs(value))
        let hasNonZero = text.contains { $0 >= "1" && $0 <= "9" }
        let sign = (hasNonZero && value < 0) ? minus : ""
        return "\(sign)\(text)"
    }

    static func axisUnit(currency: String?) -> String {
        "单位：\(currencyName(currency))"
    }

    static func pct(_ v: Double?, digits: Int = 1) -> String {
        guard let v, v.isFinite else { return "—" }
        let sign = v < 0 ? minus : ""
        return "\(sign)\(String(format: "%.\(digits)f", abs(v) * 100))%"
    }

    static func signedPct(_ v: Double?) -> String {
        guard let v, v.isFinite else { return "—" }
        let sign = v > 0 ? "+" : (v < 0 ? minus : "")
        return "\(sign)\(String(format: "%.1f", abs(v) * 100))%"
    }

    static func day(_ iso: String) -> String {
        String(iso.prefix(10))
    }

    static func methodLabel(_ key: String) -> String {
        switch key {
        case "dcf": "现金流折现"
        case "ev_ebitda_forward": "远期 EV/EBITDA"
        case "pe_forward": "远期 P/E"
        default: key
        }
    }

    static func confidenceLabel(_ level: String?) -> String {
        switch level {
        case "high": "高"
        case "low": "低"
        default: "中"
        }
    }

    static func guideReason(_ reason: String?) -> String {
        switch reason {
        case "no_range": "尚无有证据支持的合理价值区间。"
        case "non_positive_range": "模型尚不能支持正的股权价值区间。"
        case "no_quote": "暂无参考报价。"
        case "unusable_quote": "参考报价暂不适用于本次比较。"
        case "stale_quote": "参考报价已过期。"
        case "currency_mismatch": "报价与估值的币种不一致。"
        case "incomplete_research": "研究材料尚不足以判断合理价值。"
        case "unresolved_evidence": "关键估值假设仍缺少支持证据。"
        case "report_updating": "当前估值需要重新评估。"
        default: ""
        }
    }
}

// MARK: - 对齐 valuation-prose.ts & ValuationPanel.tsx 的文本清洗与引用解析

enum ValuationProse {
    static let citeRegex = try! NSRegularExpression(pattern: #"[\[\(]?\b(e[0-9a-f]{10})\b[\]\)]?"#)
    static let evidenceIdRegex = try! NSRegularExpression(pattern: #"^e[0-9a-f]{10}$"#)
    static let factKeyRegex = try! NSRegularExpression(pattern: #"^[a-z][a-z0-9]*(?:_[a-z0-9]+)+$"#)
    static let bracketListRegex = try! NSRegularExpression(pattern: #"\s*\[([^\]]+)\]"#)
    static let parenListRegex = try! NSRegularExpression(pattern: #"\s*\(([^)]+)\)"#)
    static let cashRunwayRegex = try! NSRegularExpression(pattern: #"\bcashRunway(?:Years|Months)?\b"#)
    static let debtDueRegex = try! NSRegularExpression(pattern: #"\bdebtDueCoverage\b"#)
    static let incompleteZhRegex = try! NSRegularExpression(pattern: #"研究阶段在该维度记录之前结束[。.]?"#)

    enum Part {
        case text(String)
        case cites([String])
    }

    static func isEvidenceId(_ token: String) -> Bool {
        let range = NSRange(token.startIndex..., in: token)
        return evidenceIdRegex.firstMatch(in: token, range: range) != nil
    }

    private static func isFactKey(_ token: String) -> Bool {
        let range = NSRange(token.startIndex..., in: token)
        return factKeyRegex.firstMatch(in: token, range: range) != nil
    }

    static func pathLeaf(_ path: String?) -> String? {
        guard let path, !path.isEmpty else { return nil }
        let parts = path.split(separator: "›").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
        guard var leaf = parts.last else { return nil }
        if leaf.hasSuffix(":") { leaf.removeLast() }
        return leaf.isEmpty ? nil : leaf
    }

    static func sourceName(_ e: ValuationEvidenceDTO) -> String {
        if let leaf = pathLeaf(e.path), leaf != e.title {
            return "\(e.title) · \(leaf)"
        }
        return e.title
    }

    static func citationOrder(texts: [String], evidenceIds: [String]) -> [String: Int] {
        var order: [String: Int] = [:]
        func add(_ id: String) {
            if order[id] == nil {
                order[id] = order.count + 1
            }
        }
        for text in texts {
            let ns = text as NSString
            let matches = citeRegex.matches(in: text, range: NSRange(location: 0, length: ns.length))
            for m in matches where m.numberOfRanges > 1 {
                add(ns.substring(with: m.range(at: 1)))
            }
        }
        for id in evidenceIds { add(id) }
        return order
    }

    static func stripFactKeyLists(_ text: String) -> String {
        func clean(_ input: String, regex: NSRegularExpression, open: String, close: String) -> String {
            let ns = input as NSString
            let matches = regex.matches(in: input, range: NSRange(location: 0, length: ns.length))
            guard !matches.isEmpty else { return input }
            var result = input
            for m in matches.reversed() {
                let full = ns.substring(with: m.range)
                let inner = ns.substring(with: m.range(at: 1))
                let items = inner.split(separator: ",").map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }.filter { !$0.isEmpty }
                guard !items.isEmpty,
                      items.contains(where: isFactKey),
                      items.allSatisfy({ isEvidenceId($0) || isFactKey($0) }) else {
                    continue
                }
                let kept = items.filter(isEvidenceId)
                let replacement: String
                if kept.isEmpty {
                    replacement = ""
                } else {
                    let leadEnd = full.range(of: open)?.lowerBound ?? full.startIndex
                    let lead = String(full[..<leadEnd])
                    replacement = "\(lead)\(open)\(kept.joined(separator: ", "))\(close)"
                }
                if let swiftRange = Range(m.range, in: result) {
                    result.replaceSubrange(swiftRange, with: replacement)
                }
            }
            return result
        }
        var out = clean(text, regex: bracketListRegex, open: "[", close: "]")
        out = clean(out, regex: parenListRegex, open: "(", close: ")")
        return out
    }

    static func readerText(_ text: String) -> String {
        let zh = text.unicodeScalars.contains { (0x3400...0x9FFF).contains($0.value) }
        var out = stripFactKeyLists(text)
        out = debtDueRegex.stringByReplacingMatches(
            in: out,
            range: NSRange(out.startIndex..., in: out),
            withTemplate: zh ? "短期到期债务覆盖倍数" : "short-term debt coverage"
        )
        let ns = out as NSString
        let runwayMatches = cashRunwayRegex.matches(in: out, range: NSRange(location: 0, length: ns.length))
        for m in runwayMatches.reversed() {
            let key = ns.substring(with: m.range)
            let repl: String
            if zh {
                let suffix = key.hasSuffix("Years") ? "（年）" : (key.hasSuffix("Months") ? "（月）" : "")
                repl = "现金可支撑时长\(suffix)"
            } else {
                let suffix = key.hasSuffix("Years") ? " (years)" : (key.hasSuffix("Months") ? " (months)" : "")
                repl = "cash runway\(suffix)"
            }
            if let r = Range(m.range, in: out) {
                out.replaceSubrange(r, with: repl)
            }
        }
        out = out.replacingOccurrences(of: "事实集中", with: "现有财务资料中")
        out = out.replacingOccurrences(of: "验证集中", with: "已核实资料中")
        out = incompleteZhRegex.stringByReplacingMatches(
            in: out,
            range: NSRange(out.startIndex..., in: out),
            withTemplate: "该项评估尚未完成。"
        )
        out = out.replacingOccurrences(
            of: "Not assessed: the research phase ended before this dimension was recorded.",
            with: "This part of the assessment is not yet complete."
        )
        return out
    }

    static func proseParts(_ text: String) -> [Part] {
        let ns = text as NSString
        let matches = citeRegex.matches(in: text, range: NSRange(location: 0, length: ns.length))
        var parts: [Part] = []
        var last = 0
        for m in matches {
            let at = m.range.location
            let between = ns.substring(with: NSRange(location: last, length: at - last))
            let id = ns.substring(with: m.range(at: 1))
            if case .cites(var prevIds) = parts.last,
               between.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                prevIds.append(id)
                parts[parts.count - 1] = .cites(prevIds)
            } else {
                if !between.isEmpty {
                    parts.append(.text(between))
                }
                parts.append(.cites([id]))
            }
            last = at + m.range.length
        }
        if last < ns.length {
            parts.append(.text(ns.substring(from: last)))
        }
        return parts
    }
}

// MARK: - 带可点击行内角标 [1,2] 的富文本视图

struct ValuationCitationText: View {
    let text: String
    var trailingEvidenceIds: [String] = []
    let citationOrder: [String: Int]
    var font: Font = .subheadline
    var color: Color = DesignTokens.Colors.textPrimary
    let onCite: (String) -> Void

    var body: some View {
        Text(buildAttributed())
            .font(font)
            .lineSpacing(5)
            .fixedSize(horizontal: false, vertical: true)
            .environment(\.openURL, OpenURLAction { url in
                if url.scheme == "spontra-cite", let id = url.host, !id.isEmpty {
                    onCite(id)
                    return .handled
                }
                return .systemAction
            })
    }

    private func buildAttributed() -> AttributedString {
        let cleaned = ValuationProse.readerText(text)
        let parts = ValuationProse.proseParts(cleaned)
        var result = AttributedString()

        func appendCites(_ ids: [String]) {
            guard !ids.isEmpty else { return }
            var open = AttributedString(" [")
            open.foregroundColor = DesignTokens.Colors.chart2
            open.font = .caption2.weight(.semibold).monospacedDigit()
            result.append(open)

            for (idx, id) in ids.enumerated() {
                if idx > 0 {
                    var comma = AttributedString(",")
                    comma.foregroundColor = DesignTokens.Colors.chart2
                    comma.font = .caption2.weight(.semibold).monospacedDigit()
                    result.append(comma)
                }
                let num = citationOrder[id].map(String.init) ?? "?"
                var token = AttributedString(num)
                token.foregroundColor = DesignTokens.Colors.chart2
                token.font = .caption2.weight(.semibold).monospacedDigit()
                if let url = URL(string: "spontra-cite://\(id)") {
                    token.link = url
                }
                result.append(token)
            }

            var close = AttributedString("]")
            close.foregroundColor = DesignTokens.Colors.chart2
            close.font = .caption2.weight(.semibold).monospacedDigit()
            result.append(close)
        }

        for part in parts {
            switch part {
            case .text(let chunk):
                var attr = AttributedString(chunk)
                attr.foregroundColor = color
                result.append(attr)
            case .cites(let ids):
                appendCites(ids)
            }
        }

        let extra = trailingEvidenceIds.filter(ValuationProse.isEvidenceId)
        if !extra.isEmpty {
            appendCites(extra)
        }

        return result
    }
}
