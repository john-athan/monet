import AppKit

func runRecoveryPickerTests() {
    Check.suite("recovery picker") {
        MainActor.assumeIsolated {
            _ = NSApplication.shared
            let picker = RecoveryPicker(label:"Reise", entries:[
                .init(path:"Fotos",kind:"folder",bytes:0),
                .init(path:"Fotos/München.jpg",kind:"item",bytes:12345),
                .init(path:"Fotos/Venedig.jpg",kind:"item",bytes:1024)
            ])
            let view = picker.alert.accessoryView
            Check.that(view != nil && view!.subviews.allSatisfy { view!.bounds.contains($0.frame) }, "all controls fit")
            Check.equal(picker.choice,.all,"whole archive at first")
            Check.equal(picker.table.numberOfRows,4,"three rows and one full restore")
            picker.search.stringValue = "münCH"
            picker.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
            Check.equal(picker.table.numberOfRows,1,"case insensitive search")
            Check.equal(picker.choice,.none,"a search alone cannot select everything")
            Check.that(!picker.alert.buttons[0].isEnabled && !picker.alert.buttons[1].isEnabled, "no implicit recovery after filtering")
            picker.table.selectRowIndexes(IndexSet(integer:0), byExtendingSelection:false)
            Check.equal(picker.choice,.only("Fotos/München.jpg"),"exact selected name")
            Check.that(picker.alert.buttons[0].isEnabled && picker.alert.buttons[1].isEnabled,"verify and restore available")
            picker.search.stringValue = ""
            picker.controlTextDidChange(Notification(name: NSControl.textDidChangeNotification))
            picker.table.selectRowIndexes(IndexSet(integer:1), byExtendingSelection:false)
            Check.equal(picker.choice,.only("Fotos"),"folder can be picked")
        }
    }
}
