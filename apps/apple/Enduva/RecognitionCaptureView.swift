import EnduvaKit
import PhotosUI
import SwiftUI
import UIKit

/// Opens AI recognition from the diary: a new meal (`request` nil) or a request already queued or sent.
struct RecognitionLaunch: Identifiable {
    let id = UUID()
    let request: RecognitionRequest?
}

/// Where a recognition's confirmed items go.
enum RecognitionDestination {
    /// Logged to a meal of the day.
    case diary
    /// Added to the ingredients of a recipe or dish being edited (#649), which has `room` for that many more.
    case ingredients(room: Int, add: ([DishIngredient]) -> Void)

    var isDiary: Bool {
        if case .diary = self { true } else { false }
    }
}

/// The recognition sheet: the capture form for a new meal, then the request's flow (waiting, questions, review).
struct RecognitionSheet: View {
    let center: RecognitionCenter
    let date: String
    @State var request: RecognitionRequest?
    var destination: RecognitionDestination = .diary
    /// The ingredient session this sheet holds while open (#649): its requests never reach the diary's queue and are
    /// deleted when it closes, also one whose start is still under way.
    @State private var ingredientSession: UUID?

    var body: some View {
        NavigationStack {
            if let request {
                RecognitionFlowView(center: center, request: request, destination: destination)
            } else {
                RecognitionCaptureView(
                    center: center, date: date, showsMeal: destination.isDiary, ingredientSession: ingredientSession
                ) { request = $0 }
            }
        }
        .fjordDefaults()
        .onAppear {
            if !destination.isDiary, ingredientSession == nil { ingredientSession = center.beginIngredients() }
        }
        .onDisappear {
            guard let ingredientSession else { return }
            Task { await center.endIngredients(ingredientSession) }
        }
    }

    /// The meal a new recognition goes to by default, from the time of day.
    static func defaultMeal(at date: Date = .now) -> DiaryMeal {
        switch Calendar.current.component(.hour, from: date) {
        case 4..<11: .breakfast
        case 11..<15: .lunch
        case 17..<22: .dinner
        default: .snack
        }
    }
}

/// A photo from the camera or the library and/or a description of the meal. The request is stored on the device
/// before it is sent, so it is recognised later when the device is offline now.
struct RecognitionCaptureView: View {
    let center: RecognitionCenter
    let date: String
    /// The meal picker; not for ingredients, which go to no meal.
    var showsMeal = true
    /// For ingredients (#649): the sheet's session, which the request belongs to.
    var ingredientSession: UUID?
    let started: (RecognitionRequest) -> Void

    @Environment(\.dismiss) private var dismiss
    @State private var text = ""
    @State private var meal = RecognitionSheet.defaultMeal()
    @State private var image: UIImage?
    @State private var libraryItem: PhotosPickerItem?
    @State private var takingPhoto = false
    @State private var busy = false
    @State private var failed = false
    @State private var consentMissing = false

    private static let maxText = 500

    var body: some View {
        Form {
            Section {
                if let image {
                    Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: 220)
                        .clipShape(.rect(cornerRadius: 12)).accessibilityIdentifier("recognition.photo")
                    Button("recognition.photo.remove", role: .destructive) { self.image = nil }
                }
                if UIImagePickerController.isSourceTypeAvailable(.camera) {
                    Button {
                        takingPhoto = true
                    } label: {
                        Label("recognition.photo.camera", systemImage: "camera")
                    }
                    .accessibilityIdentifier("recognition.camera")
                }
                PhotosPicker(selection: $libraryItem, matching: .images) {
                    Label("recognition.photo.library", systemImage: "photo.on.rectangle")
                }
                .accessibilityIdentifier("recognition.library")
            } footer: {
                Text("recognition.photo.footer")
            }
            .fjordCard()
            Section {
                TextField("recognition.text", text: $text, axis: .vertical).lineLimit(2...5)
                    .accessibilityIdentifier("recognition.text")
                if showsMeal {
                    Picker("nutrition.meal", selection: $meal) {
                        ForEach(NutritionFormat.meals, id: \.self) { Text(NutritionFormat.meal($0)).tag($0) }
                    }
                }
            }
            .fjordCard()
            if failed { Text("nutrition.failed").font(.footnote).foregroundStyle(Palette.danger) }
            if consentMissing {
                Text("recognition.problem.consents").font(.footnote).foregroundStyle(Palette.danger)
                    .accessibilityIdentifier("recognition.consents")
            }
            Section {
                Button {
                    Task { await start() }
                } label: {
                    if busy { ProgressView() } else { Label("recognition.start", systemImage: "sparkles") }
                }
                .disabled(!canStart).accessibilityIdentifier("recognition.start")
            }
            .fjordCard()
        }
        .fjordList()
        .navigationTitle(Text("recognition.title"))
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .cancellationAction) { Button("nutrition.cancel") { dismiss() } }
        }
        .fullScreenCover(isPresented: $takingPhoto) {
            CameraPicker { image = $0 }.ignoresSafeArea()
        }
        .task(id: libraryItem) {
            guard let libraryItem, let data = try? await libraryItem.loadTransferable(type: Data.self) else { return }
            image = UIImage(data: data)
        }
    }

    private var trimmed: String { text.trimmingCharacters(in: .whitespacesAndNewlines) }

    private var canStart: Bool { !busy && (image != nil || !trimmed.isEmpty) && trimmed.count <= Self.maxText }

    private func start() async {
        busy = true
        defer { busy = false }
        let photo = image.flatMap(Self.jpeg)
        if image != nil, photo == nil {
            failed = true
            return
        }
        switch await center.start(
            text: trimmed.isEmpty ? nil : trimmed, photo: photo, meal: meal, date: date,
            ingredients: ingredientSession)
        {
        case .started(let request): started(request)
        case .consentRequired: consentMissing = true
        case .failed: failed = true
        }
    }

    /// An upright JPEG of at most 2048 px on the long side: the server strips the orientation tag with the rest of the
    /// metadata, and a smaller photo uploads faster and stays well under its 8 MiB limit.
    static func jpeg(_ image: UIImage) -> Data? {
        let longSide = max(image.size.width, image.size.height)
        guard longSide > 0 else { return nil }
        let scale = min(1, 2048 / longSide)
        let size = CGSize(width: image.size.width * scale, height: image.size.height * scale)
        let format = UIGraphicsImageRendererFormat()
        format.scale = 1
        let upright = UIGraphicsImageRenderer(size: size, format: format).image { _ in
            image.draw(in: CGRect(origin: .zero, size: size))
        }
        return upright.jpegData(compressionQuality: 0.8)
    }
}

/// The system camera, for one photo.
struct CameraPicker: UIViewControllerRepresentable {
    let picked: (UIImage) -> Void
    @Environment(\.dismiss) private var dismiss

    func makeUIViewController(context: Context) -> UIImagePickerController {
        let picker = UIImagePickerController()
        picker.sourceType = .camera
        picker.delegate = context.coordinator
        return picker
    }

    func updateUIViewController(_: UIImagePickerController, context _: Context) {}

    func makeCoordinator() -> Coordinator { Coordinator(self) }

    final class Coordinator: NSObject, UIImagePickerControllerDelegate, UINavigationControllerDelegate {
        let parent: CameraPicker

        init(_ parent: CameraPicker) { self.parent = parent }

        func imagePickerController(
            _: UIImagePickerController, didFinishPickingMediaWithInfo info: [UIImagePickerController.InfoKey: Any]
        ) {
            if let image = info[.originalImage] as? UIImage { parent.picked(image) }
            parent.dismiss()
        }

        func imagePickerControllerDidCancel(_: UIImagePickerController) { parent.dismiss() }
    }
}
