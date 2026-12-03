#if DEBUG
    import EnduvaKit
    import Observation
    import SwiftUI

    /// The UI tests' consent-screen launch (`-ui-test-consent-setup`): onboarding's consent screen on a store that
    /// grants at once, without sign-in, a server or HealthKit.
    enum ConsentSetupFixture {
        static let launchArgument = "-ui-test-consent-setup"

        @MainActor @Observable
        final class Store: ConsentStore {
            var granted: Set<ConsentPurpose> = []
            func isGranted(_ purpose: ConsentPurpose) -> Bool { granted.contains(purpose) }
            func isKnown(_ purpose: ConsentPurpose) -> Bool { true }
            let activeSession: UUID? = UUID()
            func set(_ purpose: ConsentPurpose, granted: Bool) async {
                if granted { self.granted.insert(purpose) } else { self.granted.remove(purpose) }
            }
        }

        struct SetupView: View {
            @State private var setup = ConsentSetupModel(store: Store(), connectHealth: {})
            @State private var done = false

            var body: some View {
                ScrollView {
                    VStack(alignment: .leading, spacing: 16) {
                        ConsentSetupList(setup: setup)
                        ConsentSetupButtons(
                            allowAll: { Task { done = await setup.allowAll() } },
                            continueWithSelection: { Task { done = await setup.continueWithSelection() } })
                        if done { Text(verbatim: "Saved").accessibilityIdentifier("consent.setup.done") }
                    }
                    .padding(16)
                }
                .background(Palette.background)
            }
        }
    }
#endif
