import EnduvaKit
import SwiftUI

/// Searches the exercise catalog (offline: the exercises this device knows) and adds the picked one.
struct ExercisePickerView: View {
    let catalog: ExerciseCatalog
    let pick: (ExerciseInfo) async -> Void

    @State private var query = ""
    @State private var results: [ExerciseInfo] = []
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            List(results) { exercise in
                Button {
                    Task {
                        await pick(exercise)
                        dismiss()
                    }
                } label: {
                    Text(verbatim: exercise.name).frame(maxWidth: .infinity, minHeight: 44, alignment: .leading)
                }
                .accessibilityIdentifier("exercisePicker.row")
            }
            .overlay {
                if results.isEmpty { ContentUnavailableView.search(text: query) }
            }
            .searchable(text: $query, placement: .navigationBarDrawer(displayMode: .always))
            .task(id: query) {
                try? await Task.sleep(for: .milliseconds(250))
                guard !Task.isCancelled else { return }
                let found = await catalog.search(query)
                // A newer query cancelled this search while it ran: its results are stale.
                guard !Task.isCancelled else { return }
                results = found
            }
            .navigationTitle(Text("exercisePicker.title"))
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("exercisePicker.cancel") { dismiss() } }
            }
        }
    }
}
