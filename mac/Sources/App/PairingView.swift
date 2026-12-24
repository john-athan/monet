import SwiftUI

/// The small first-launch window: server address and the 8-character code from the Geräte page.
struct PairingView: View {
    @ObservedObject var engine: Engine
    var onDone: () -> Void = {}
    // A model object, not @State: since the macOS 27 SDK @State is a macro, and its plugin ships only with Xcode,
    // so a build with the Command Line Tools alone (Homebrew's) fails on it. @StateObject is a plain property wrapper.
    @StateObject private var form = PairingForm()

    var body: some View {
        let p = engine.style.palette(engine.light)
        let canPair = !form.busy && !form.server.isEmpty && PairingCode.normalize(form.code) != nil
        VStack(alignment: .leading, spacing: 14) {
            PaintedHeader(style: engine.style, title: "Monet verbinden", palette: p)
            Text("Öffne in Monet die Seite „Geräte“ und erzeuge dort einen Code. Er gilt zehn Minuten.")
                .foregroundStyle(p.muted).fixedSize(horizontal: false, vertical: true)
            VStack(alignment: .leading, spacing: 4) {
                Text("Server").foregroundStyle(p.muted)
                field($form.server, prompt: "https://monet.example.org", mono: false).accessibilityLabel("Server")
            }
            VStack(alignment: .leading, spacing: 4) {
                Text("Code").foregroundStyle(p.muted)
                field($form.code, prompt: "ABCD2345", mono: true).accessibilityLabel("Code")
                    .onChange(of: form.code) { _, v in
                        let c = String(v.uppercased().filter { $0.isLetter || $0.isNumber }.prefix(8))
                        if c != v { form.code = c }
                    }
            }
            if let e = engine.pairingError { Text(e).foregroundStyle(p.ink).fontWeight(.medium).fixedSize(horizontal: false, vertical: true) }
            Spacer(minLength: 0)
            HStack {
                Button {
                    form.busy = true
                    Task { if await engine.pair(server: form.server, code: form.code) { onDone() }; form.busy = false }
                } label: {
                    Text(form.busy ? "Verbindet" : "Verbinden").fontWeight(.semibold).foregroundStyle(p.onInk)
                        .frame(maxWidth: .infinity).frame(height: 40)
                        .box(engine.style, p, fill: p.ink, pill: true, inner: false)
                }
                .buttonStyle(.plain).disabled(!canPair)
                .opacity(canPair ? 1 : 0.6)
                .keyboardShortcut(.defaultAction)
            }
        }
        .font(Fonts.body())
        .foregroundStyle(p.ink)
        .padding(20)
        .frame(width: 392).frame(minHeight: 402)
        .background(p.ground)
        .onAppear { form.server = engine.config.serverURL }
    }

    private func field(_ text: Binding<String>, prompt: String, mono: Bool) -> some View {
        let p = engine.style.palette(engine.light)
        return TextField(prompt, text: text)
            .textFieldStyle(.plain)
            .font(mono ? .system(size: 15, design: .monospaced) : Fonts.body())
            .padding(.horizontal, 10).frame(height: 34)
            .background(p.surface, in: boxShape(engine.style, radius: 8))
            .overlay(boxShape(engine.style, radius: 8).strokeBorder(p.rule, lineWidth: 1))
            .autocorrectionDisabled()
    }
}

@MainActor
final class PairingForm: ObservableObject {
    @Published var server = ""
    @Published var code = ""
    @Published var busy = false
}

struct PanelHost: View {
    @ObservedObject var engine: Engine
    var actions: PanelActions
    var body: some View {
        PanelView(model: engine.model, style: engine.style, light: engine.light, actions: actions)
    }
}
