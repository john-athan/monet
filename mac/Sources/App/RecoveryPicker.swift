import AppKit

/// Searches only the unlocked local index. Avoid thousands of menu items and keep the typed search off disk.
@MainActor
final class RecoveryPicker: NSObject, NSSearchFieldDelegate, NSTableViewDataSource, NSTableViewDelegate {
    enum Choice: Equatable { case all, only(String), none }
    let alert = NSAlert()
    let table = NSTableView(frame:NSRect(x:0,y:0,width:440,height:220))
    let search = NSSearchField(frame:NSRect(x:0,y:238,width:460,height:24))
    private let entries: [ReplicaVault.Listed]
    private var rows: [ReplicaVault.Listed]
    private var full = true

    init(label:String, entries:[ReplicaVault.Listed]) {
        self.entries = entries
        self.rows = entries
        super.init()
        alert.messageText = label
        alert.informativeText = "Wähle alles oder einen Eintrag. Einzelne Dateien und Ordner werden ohne das vollständige Verzeichnis kopiert."
        alert.addButton(withTitle:"Ziel wählen …")
        alert.addButton(withTitle:"Nur prüfen")
        alert.addButton(withTitle:"Abbrechen")
        let view = NSView(frame:NSRect(x:0,y:0,width:460,height:264))
        search.placeholderString = "Datei oder Ordner suchen"
        search.maximumRecents = 0
        search.delegate = self
        view.addSubview(search)
        let scroll = NSScrollView(frame:NSRect(x:0,y:0,width:460,height:226))
        scroll.hasVerticalScroller = true
        scroll.borderType = .bezelBorder
        let paths = NSTableColumn(identifier:NSUserInterfaceItemIdentifier("paths"))
        paths.width = 434
        table.addTableColumn(paths)
        table.columnAutoresizingStyle = .lastColumnOnlyAutoresizingStyle
        table.headerView = nil
        table.rowHeight = 24
        table.usesAlternatingRowBackgroundColors = true
        table.allowsMultipleSelection = false
        table.delegate = self
        table.dataSource = self
        table.setAccessibilityLabel("Inhalt der Sicherung")
        scroll.documentView = table
        view.addSubview(scroll)
        alert.accessoryView = view
        table.reloadData()
        table.selectRowIndexes(IndexSet(integer:0), byExtendingSelection:false)
        updateButtons()
    }

    var choice: Choice {
        let row = table.selectedRow
        if row == 0 && full { return .all }
        let i = row - (full ? 1 : 0)
        return rows.indices.contains(i) ? .only(rows[i].path) : .none
    }

    private func updateButtons() {
        for button in alert.buttons.prefix(2) { button.isEnabled = choice != .none }
    }
    func tableViewSelectionDidChange(_ notification: Notification) { updateButtons() }
    func controlTextDidChange(_ notification: Notification) {
        table.deselectAll(nil)
        let q = search.stringValue.trimmingCharacters(in:.whitespacesAndNewlines)
        full = q.isEmpty
        rows = full ? entries : entries.filter { $0.path.localizedCaseInsensitiveContains(q) }
        table.reloadData()
        updateButtons()
    }
    func numberOfRows(in tableView: NSTableView) -> Int { rows.count + (full ? 1 : 0) }
    func tableView(_ tableView: NSTableView, viewFor column: NSTableColumn?, row: Int) -> NSView? {
        let cell = NSTextField(labelWithString:"")
        cell.lineBreakMode = .byTruncatingMiddle
        if row == 0 && full {
            cell.stringValue = "Alles mit Verzeichnis"
            cell.font = .boldSystemFont(ofSize:NSFont.systemFontSize)
        } else {
            let item = rows[row - (full ? 1 : 0)]
            let suffix = item.kind == "folder" ? "Ordner" : ByteCountFormatter.string(fromByteCount:item.bytes,countStyle:.file)
            cell.stringValue = item.path + " · " + suffix
            cell.toolTip = item.path
        }
        return cell
    }
}
