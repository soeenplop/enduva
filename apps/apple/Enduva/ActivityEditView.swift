import EnduvaKit
import SwiftUI

/// The activity's metadata editor, a sheet with the web's fields: title, sport, RPE, description and private note.
/// Saving stores the change on this device and syncs it; one that can't be sent yet waits, and the sheet says so.
struct ActivityEditView: View {
    let activity: ActivityData
    let save: (ActivityData) async -> ActivityChange

    @State private var edit: ActivityEdit
    @State private var saving = false
    @State private var failed = false
    @State private var savedOnDevice = false
    @Environment(\.dismiss) private var dismiss

    init(activity: ActivityData, save: @escaping (ActivityData) async -> ActivityChange) {
        self.activity = activity
        self.save = save
        _edit = State(initialValue: ActivityEdit(activity))
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("activity.edit.title", text: $edit.title)
                        .accessibilityIdentifier("activity.edit.title")
                    Picker("activity.edit.sport", selection: $edit.sport) {
                        ForEach(ActivitySport.allCases, id: \.self) { $0.label.tag($0) }
                    }
                    Picker("activity.edit.rpe", selection: $edit.rpe) {
                        Text("activity.edit.rpe.none").tag(Int?.none)
                        ForEach(ActivityEdit.rpeValues, id: \.self) { Text(verbatim: "\($0)").tag(Int?.some($0)) }
                    }
                } footer: {
                    tooLong(.titleTooLong, limit: ActivityEdit.titleLimit)
                }
                textSection("activity.edit.description", text: $edit.description, problem: .descriptionTooLong)
                textSection("activity.edit.privateNotes", text: $edit.privateNotes, problem: .privateNotesTooLong)
                if failed {
                    Text("activity.edit.failed").foregroundStyle(Palette.danger)
                        .accessibilityIdentifier("activity.edit.failed")
                }
            }
            .navigationTitle("activity.edit.heading")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button("activity.edit.cancel") { dismiss() }.disabled(saving)
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button("activity.edit.save") { Task { await submit() } }
                        .disabled(saving || !edit.problems.isEmpty)
                        .accessibilityIdentifier("activity.edit.save")
                }
            }
            .interactiveDismissDisabled(saving)
            .alert("activity.edit.savedOnDevice.title", isPresented: $savedOnDevice) {
                Button("activity.edit.ok") { dismiss() }
            } message: {
                Text("activity.edit.savedOnDevice.text")
            }
        }
    }

    private func textSection(_ title: LocalizedStringKey, text: Binding<String>, problem: ActivityEdit.Problem)
        -> some View
    {
        Section {
            TextField(title, text: text, axis: .vertical).lineLimit(3...8)
        } header: {
            Text(title)
        } footer: {
            tooLong(problem, limit: ActivityEdit.textLimit)
        }
    }

    @ViewBuilder
    private func tooLong(_ problem: ActivityEdit.Problem, limit: Int) -> some View {
        if edit.problems.contains(problem) {
            Text("activity.edit.tooLong \(limit)").foregroundStyle(Palette.danger)
        }
    }

    /// An unchanged form just closes, as on the web.
    private func submit() async {
        let changed = edit.applied(to: activity)
        guard changed != activity else { return dismiss() }
        saving = true
        failed = false
        let result = await save(changed)
        saving = false
        switch result {
        case .synced: dismiss()
        case .savedOnDevice: savedOnDevice = true
        case .failed: failed = true
        }
    }
}

#if DEBUG
    #Preview {
        ActivityEditView(activity: ActivityFixtures.items[0].payload) { _ in .savedOnDevice }
    }
#endif
