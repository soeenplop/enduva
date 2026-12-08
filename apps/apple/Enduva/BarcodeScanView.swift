import EnduvaKit
import SwiftUI
import VisionKit

/// Scans a food's barcode with the camera (VisionKit's `DataScannerViewController`) and hands over the first valid
/// GTIN. A sheet with its own `NavigationStack`.
struct BarcodeScannerSheet: View {
    let onScan: (String) -> Void

    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            scanner
                .navigationTitle(Text("nutrition.barcode.scan"))
                .navigationBarTitleDisplayMode(.inline)
                .toolbar {
                    ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
                }
        }
        .fjordDefaults()
    }

    @ViewBuilder private var scanner: some View {
        #if DEBUG
            if ProcessInfo.processInfo.arguments.contains(NutritionFixtures.launchArgument) {
                // The simulator has no camera: the UI tests "scan" one of the fixture's codes.
                List {
                    ForEach(NutritionFixtures.barcodes, id: \.self) { code in
                        Button {
                            onScan(code)
                        } label: {
                            Text(verbatim: code)
                        }
                        .accessibilityIdentifier("fixture.scan.\(code)")
                    }
                }
            } else {
                camera
            }
        #else
            camera
        #endif
    }

    @ViewBuilder private var camera: some View {
        if DataScannerViewController.isSupported && DataScannerViewController.isAvailable {
            DataScanner(onScan: onScan)
                .ignoresSafeArea(edges: .bottom)
                .overlay(alignment: .bottom) {
                    Text("nutrition.barcode.hint")
                        .font(.callout).padding(12)
                        .background(.regularMaterial, in: .capsule)
                        .padding(24)
                }
        } else {
            ContentUnavailableView {
                Label("nutrition.barcode.scan", systemImage: "barcode.viewfinder")
            } description: {
                Text("nutrition.barcode.unsupported")
            }
        }
    }
}

/// `DataScannerViewController` for EAN-8 and EAN-13 (UPC-A is read as EAN-13); reports the first valid GTIN once.
private struct DataScanner: UIViewControllerRepresentable {
    let onScan: (String) -> Void

    func makeUIViewController(context: Context) -> DataScannerViewController {
        let scanner = DataScannerViewController(
            recognizedDataTypes: [.barcode(symbologies: [.ean13, .ean8])], qualityLevel: .balanced,
            recognizesMultipleItems: false, isHighFrameRateTrackingEnabled: false, isHighlightingEnabled: true)
        scanner.delegate = context.coordinator
        return scanner
    }

    func updateUIViewController(_ scanner: DataScannerViewController, context _: Context) {
        if !scanner.isScanning { try? scanner.startScanning() }
    }

    static func dismantleUIViewController(_ scanner: DataScannerViewController, coordinator _: Coordinator) {
        scanner.stopScanning()
    }

    func makeCoordinator() -> Coordinator { Coordinator(onScan: onScan) }

    @MainActor final class Coordinator: NSObject, DataScannerViewControllerDelegate {
        private let onScan: (String) -> Void
        private var done = false

        init(onScan: @escaping (String) -> Void) { self.onScan = onScan }

        func dataScanner(
            _ scanner: DataScannerViewController, didAdd added: [RecognizedItem], allItems _: [RecognizedItem]
        ) {
            for item in added {
                guard !done, case .barcode(let barcode) = item,
                    let code = barcode.payloadStringValue.flatMap(Barcode.gtin)
                else { continue }
                done = true
                scanner.stopScanning()
                onScan(code)
            }
        }
    }
}

/// A scanned barcode: its food to log, or, if the catalog doesn't know it, a custom food to create.
struct BarcodeFoodView: View {
    let model: NutritionModel
    let meal: DiaryMeal
    let barcode: String
    let done: () -> Void

    @State private var lookup: NutritionModel.BarcodeLookup?
    @State private var creating = false

    var body: some View {
        Group {
            switch lookup {
            case .found(let food):
                AmountView(
                    model: model, meal: meal, source: food.source, ref: food.ref, local: food, via: .barcode, done: done
                )
            case .notFound:
                message("nutrition.barcode.notFound \(barcode)") {
                    Button("nutrition.barcode.create") { creating = true }
                        .buttonStyle(.borderedProminent).accessibilityIdentifier("nutrition.barcode.create")
                }
            case .unavailable:
                message("nutrition.barcode.offline") {
                    Button("nutrition.barcode.retry") { Task { await look() } }.buttonStyle(.bordered)
                }
            case nil:
                ProgressView()
            }
        }
        .task { if lookup == nil { await look() } }
        .sheet(isPresented: $creating) { CustomFoodForm(model: model, existing: nil, barcode: barcode) }
    }

    private func look() async {
        lookup = nil
        lookup = await model.lookUp(barcode: barcode)
    }

    private func message(_ text: LocalizedStringKey, @ViewBuilder action: () -> some View) -> some View {
        VStack(spacing: 16) {
            Text(text).multilineTextAlignment(.center).foregroundStyle(Palette.muted)
                .accessibilityIdentifier("nutrition.barcode.message")
            action()
        }
        .padding(24)
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .background(Palette.background)
    }
}
