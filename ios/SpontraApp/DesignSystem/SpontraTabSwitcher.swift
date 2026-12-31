import SwiftUI

enum SpontraTabSwitcherStyle {
    case underline(
        indicatorColor: Color = DesignTokens.Colors.financialUp,
        indicatorHeight: CGFloat = 2.5,
        spacing: CGFloat = 22,
        alignment: Alignment = .center,
        topPadding: CGFloat = 0,
        bottomPadding: CGFloat = 0
    )
    case pill(
        fillColor: Color = DesignTokens.Colors.elevated,
        spacing: CGFloat = 4
    )
}

struct SpontraTabSwitcher<Item: Hashable, LabelContent: View, TrailingContent: View>: View {
    @Environment(\.accessibilityReduceMotion) private var reduceMotion
    @Namespace private var indicatorNamespace

    let items: [Item]
    let selection: Item
    let style: SpontraTabSwitcherStyle
    let accessibilityIdentifier: ((Item) -> String?)?
    let accessibilityLabel: ((Item) -> String?)?
    let accessibilityValue: ((Item) -> String?)?
    let onSelect: (Item) -> Void
    @ViewBuilder let label: (Item, Bool) -> LabelContent
    @ViewBuilder let trailing: () -> TrailingContent

    init(
        items: [Item],
        selection: Item,
        style: SpontraTabSwitcherStyle = .underline(),
        accessibilityIdentifier: ((Item) -> String?)? = nil,
        accessibilityLabel: ((Item) -> String?)? = nil,
        accessibilityValue: ((Item) -> String?)? = nil,
        onSelect: @escaping (Item) -> Void,
        @ViewBuilder label: @escaping (Item, Bool) -> LabelContent,
        @ViewBuilder trailing: @escaping () -> TrailingContent
    ) {
        self.items = items
        self.selection = selection
        self.style = style
        self.accessibilityIdentifier = accessibilityIdentifier
        self.accessibilityLabel = accessibilityLabel
        self.accessibilityValue = accessibilityValue
        self.onSelect = onSelect
        self.label = label
        self.trailing = trailing
    }

    var body: some View {
        switch style {
        case .underline(let indicatorColor, let indicatorHeight, let spacing, let alignment, let topPadding, let bottomPadding):
            HStack(spacing: spacing) {
                ForEach(items, id: \.self) { item in
                    let isSelected = item == selection
                    tabButton(for: item, isSelected: isSelected) {
                        label(item, isSelected)
                            .padding(.top, topPadding)
                            .padding(.bottom, bottomPadding)
                            .overlay(alignment: .bottom) {
                                if isSelected {
                                    Capsule()
                                        .fill(indicatorColor)
                                        .frame(height: indicatorHeight)
                                        .matchedGeometryEffect(id: "spontraTabUnderline", in: indicatorNamespace)
                                        .allowsHitTesting(false)
                                        .accessibilityHidden(true)
                                }
                            }
                            .frame(minWidth: 44, minHeight: 44, alignment: alignment)
                            .contentShape(Rectangle())
                    }
                }
                trailing()
            }
            .buttonStyle(.plain)
            .animation(
                DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion),
                value: selection
            )

        case .pill(let fillColor, let spacing):
            HStack(spacing: spacing) {
                ForEach(items, id: \.self) { item in
                    let isSelected = item == selection
                    tabButton(for: item, isSelected: isSelected) {
                        label(item, isSelected)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 6)
                            .background {
                                if isSelected {
                                    Capsule()
                                        .fill(fillColor)
                                        .matchedGeometryEffect(id: "spontraTabPill", in: indicatorNamespace)
                                }
                            }
                            .frame(minHeight: 44)
                            .contentShape(Rectangle())
                    }
                }
                trailing()
            }
            .buttonStyle(.plain)
            .animation(
                DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion),
                value: selection
            )
        }
    }

    @ViewBuilder
    private func tabButton<Content: View>(
        for item: Item,
        isSelected: Bool,
        @ViewBuilder content: () -> Content
    ) -> some View {
        let base = Button {
            guard !isSelected else { return }
            DesignTokens.selectionTick()
            withAnimation(DesignTokens.Motion.resolved(DesignTokens.Motion.snappySpring, reduceMotion: reduceMotion)) {
                onSelect(item)
            }
        } label: {
            content()
        }
        .accessibilityAddTraits(isSelected ? .isSelected : [])

        let withID = applyAccessibilityIdentifier(base, identifier: accessibilityIdentifier?(item))
        let withLabel = applyAccessibilityLabel(withID, text: accessibilityLabel?(item))
        applyAccessibilityValue(withLabel, text: accessibilityValue?(item))
    }

    @ViewBuilder
    private func applyAccessibilityIdentifier<V: View>(_ view: V, identifier: String?) -> some View {
        if let identifier {
            view.accessibilityIdentifier(identifier)
        } else {
            view
        }
    }

    @ViewBuilder
    private func applyAccessibilityLabel<V: View>(_ view: V, text: String?) -> some View {
        if let text {
            view.accessibilityLabel(text)
        } else {
            view
        }
    }

    @ViewBuilder
    private func applyAccessibilityValue<V: View>(_ view: V, text: String?) -> some View {
        if let text {
            view.accessibilityValue(text)
        } else {
            view
        }
    }
}

extension SpontraTabSwitcher where TrailingContent == EmptyView {
    init(
        items: [Item],
        selection: Item,
        style: SpontraTabSwitcherStyle = .underline(),
        accessibilityIdentifier: ((Item) -> String?)? = nil,
        accessibilityLabel: ((Item) -> String?)? = nil,
        accessibilityValue: ((Item) -> String?)? = nil,
        onSelect: @escaping (Item) -> Void,
        @ViewBuilder label: @escaping (Item, Bool) -> LabelContent
    ) {
        self.init(
            items: items,
            selection: selection,
            style: style,
            accessibilityIdentifier: accessibilityIdentifier,
            accessibilityLabel: accessibilityLabel,
            accessibilityValue: accessibilityValue,
            onSelect: onSelect,
            label: label,
            trailing: { EmptyView() }
        )
    }
}
