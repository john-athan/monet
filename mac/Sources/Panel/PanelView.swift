import SwiftUI

/// The menu stays 360 x 600 pt. A long list of sources scrolls between the fixed controls.
struct PanelView: View {
    let model: PanelModel
    let style: Style
    let light: Light
    var actions = PanelActions()
    private var palette: Palette { style.palette(light) }

    var body: some View {
        VStack(spacing: 13) {
            PaintedHeader(style: style, title: style.brand, palette: palette, status: model.header.text, symbol: headerSymbol)
            card.fixedSize(horizontal: false, vertical: true)
            sources
            archive.fixedSize(horizontal: false, vertical: true)
            Spacer(minLength: 0)
            footer
        }
        .padding(14)
        .frame(width: 360, height: 600)
        .background(palette.ground)
        .foregroundStyle(palette.ink)
        .font(Fonts.body())
        .clipShape(boxShape(style, radius: 14))
        .overlay(boxShape(style, radius: 14).strokeBorder(palette.rule, lineWidth: 1))
    }

    // MARK: Header

    private var headerSymbol: String {
        switch model.header.kind {
        case .ok: return "checkmark.circle.fill"
        case .busy: return "icloud.and.arrow.up"
        case .paused: return "pause.fill"
        case .offline: return "wifi.slash"
        case .unpaired: return "link"
        }
    }

    // MARK: Card

    private var card: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(model.card.title).display(21, style).lineLimit(1).minimumScaleFactor(0.8).titleUnderline(style, palette).padding(.bottom, 4)
            if !model.card.thumbs.isEmpty {
                HStack(spacing: 9) { ForEach(model.card.thumbs) { thumb($0) } }
            }
            if model.card.label != nil || model.card.progress != nil {
                VStack(alignment: .leading, spacing: 4) {
                    let progress = min(1, max(0, model.card.progress ?? 0))
                    HStack {
                        Text(model.card.label ?? "").foregroundStyle(palette.muted).truncationMode(.middle)
                        Spacer(minLength: 4)
                        if model.card.progress != nil { Text(progress, format: .percent.precision(.fractionLength(0))).fontWeight(.semibold) }
                    }
                    .font(.system(size: 12)).monospacedDigit().lineLimit(1)
                    if model.card.progress != nil {
                        GeometryReader { g in
                            ZStack(alignment: .leading) {
                                Capsule().fill(palette.surface2)
                                Capsule().fill(palette.sun).frame(width: g.size.width * progress)
                            }
                        }
                        .frame(height: 5)
                    }
                }
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .padding(12)
        .box(style, palette, fill: palette.surface)
    }

    private func thumb(_ t: PanelModel.Thumb) -> some View {
        ZStack(alignment: .bottomTrailing) {
            Group {
                if let img = t.image { Image(nsImage: img).resizable().scaledToFill() }
                else { palette.surface2 }
            }
            .frame(width: 94, height: 68)
            .clipShape(boxShape(style, radius: 8))
            .overlay { thumbLine }
            if t.done {
                Circle().fill(palette.water).frame(width: 18, height: 18)
                    .overlay(Image(systemName: "checkmark").font(.system(size: 8, weight: .heavy)).foregroundStyle(palette.onInk))
                    .padding(4)
            }
        }
        .frame(width: 94, height: 68)
        .background {
            if t.current {
                ZStack {
                    boxShape(style, radius: 12).fill(palette.sun)
                    boxShape(style, radius: 10).fill(palette.ground).padding(2)
                }
                .padding(-4)
            }
        }
    }

    /// The frame line of a photo: none on pebble, a hairline on engraving, the ink border on frame.
    @ViewBuilder private var thumbLine: some View {
        switch style.card {
        case .pebble: EmptyView()
        case .engraving: Rectangle().strokeBorder(palette.paperLine, lineWidth: 1)
        case .frame: Rectangle().strokeBorder(palette.ink, lineWidth: 1)
        }
    }

    // MARK: Quellen

    private var sources: some View {
        VStack(alignment: .leading, spacing: 6) {
            HStack {
                Text("Quellen").display(20, style)
                Spacer()
                Button(action: actions.addFolder) {
                    Label("Ordner hinzufügen", systemImage: "plus")
                        .foregroundStyle(palette.water).font(.system(size: 12, weight: .semibold))
                        .padding(.vertical, 4).contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
            .padding(.horizontal, 2)
            if model.sources.count > 2 {
                ScrollView { sourceRows }.box(style, palette, fill: palette.surface)
            } else if !model.sources.isEmpty {
                sourceRows.box(style, palette, fill: palette.surface)
            }
        }
    }

    private var sourceRows: some View {
        VStack(spacing: 0) {
            ForEach(Array(model.sources.enumerated()), id: \.element.id) { i, s in
                if i > 0 { palette.rule.frame(height: 1).padding(.leading, 44) }
                sourceRow(s)
            }
        }
    }

    private func sourceRow(_ s: PanelModel.Source) -> some View {
        HStack(spacing: 10) {
            Image(systemName: s.removable ? "folder" : "photo.on.rectangle.angled")
                .font(.system(size: 16)).frame(width: 22).foregroundStyle(palette.water)
            VStack(alignment: .leading, spacing: 2) {
                Text(s.title).fontWeight(.medium).lineLimit(1).truncationMode(.middle)
                Text(s.subtitle).font(.system(size: 12)).foregroundStyle(palette.muted)
                    .monospacedDigit().lineLimit(1).minimumScaleFactor(0.85)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Switch(on: s.on, palette: palette) { actions.toggleSource(s.id) }
                .accessibilityLabel(s.title)
        }
        .padding(.horizontal, 12).padding(.vertical, 6).frame(minHeight: 50)
        .contentShape(Rectangle())
        .contextMenu { if s.removable { Button("Ordner entfernen") { actions.removeSource(s.id) } } }
    }

    // MARK: Zweite Kopie

    private var archive: some View {
        HStack(spacing: 10) {
            Image(systemName: "externaldrive").font(.system(size: 16)).frame(width: 22).foregroundStyle(palette.water)
            VStack(alignment: .leading, spacing: 2) {
                if model.archive.configured {
                    Text(archiveTitle).lineLimit(1).truncationMode(.middle)
                } else {
                    Text("Zweite Kopie")
                }
                Text(model.archive.subtitle).font(.system(size: 12)).foregroundStyle(palette.muted).monospacedDigit().lineLimit(1)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            Button(action: model.archive.configured ? actions.copyNow : actions.chooseArchive) {
                symbol(model.archive.configured ? (model.archive.busy ? "arrow.triangle.2.circlepath" : "doc.on.doc") : "folder", archiveAction)
                    .box(style, palette, pill: true)
            }.buttonStyle(.plain).help(archiveAction).disabled(model.archive.busy)
        }
        .padding(.horizontal, 12).padding(.vertical, 10)
        .box(style, palette, fill: palette.surface)
        .contextMenu { Button("Anderen Ordner wählen") { actions.chooseArchive() } }
    }

    private var archiveAction: String {
        model.archive.configured ? (model.archive.busy ? "Kopiert" : "Jetzt kopieren") : "Ordner wählen"
    }

    /// A button's face as a symbol; the name is for VoiceOver, and the button's `.help` shows it on hover.
    private func symbol(_ name: String, _ label: String, side: CGFloat = 30) -> some View {
        Image(systemName: name).font(.system(size: 13, weight: .semibold))
            .frame(width: side, height: side).contentShape(Rectangle())
            .accessibilityLabel(label)
    }

    private var archiveTitle: AttributedString {
        var a = AttributedString("Zweite Kopie auf ")
        var b = AttributedString("„\(model.archive.name)“")
        b.inlinePresentationIntent = .stronglyEmphasized
        a.append(b)
        return a
    }

    // MARK: Footer

    private var footer: some View {
        HStack(spacing: 8) {
            Button(action: actions.openMonet) {
                Label("Monet öffnen", systemImage: "photo.on.rectangle").fontWeight(.semibold)
                    .foregroundStyle(palette.onInk)
                    .frame(maxWidth: .infinity).frame(height: 38)
                    .box(style, palette, fill: palette.ink, pill: true, inner: false)
            }.buttonStyle(.plain)
            Button(action: actions.togglePause) {
                symbol(model.paused ? "play.fill" : "pause.fill", model.paused ? "Fortsetzen" : "Pausieren", side: 38)
                    .box(style, palette, pill: true)
            }.buttonStyle(.plain).help(model.paused ? "Fortsetzen" : "Pausieren")
        }
    }
}

/// 34 x 20 switch, drawn by hand so it looks the same in the popover and in a rendered PNG.
struct Switch: View {
    let on: Bool
    let palette: Palette
    let action: () -> Void
    var body: some View {
        Button(action: action) {
            ZStack(alignment: on ? .trailing : .leading) {
                Capsule().fill(on ? palette.water : palette.surface3)
                Circle().fill(on ? palette.onInk : palette.ink).frame(width: 16, height: 16).padding(2)
            }
            .frame(width: 34, height: 20)
        }
        .buttonStyle(.plain)
        .accessibilityAddTraits(.isToggle)
        .accessibilityValue(on ? "Ein" : "Aus")
    }
}
