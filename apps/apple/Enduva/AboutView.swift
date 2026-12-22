import EnduvaKit
import SwiftUI

/// The public site's pages and the version the in-app "About" (G1.2) shows. The legal texts (G1.1) and the help
/// (task 5.5) live on the site; the app only links them, in the app's language: German, else English.
enum AboutLinks {
    enum SitePage: String, CaseIterable {
        case privacy, terms, disclaimer, imprint, help
        case dataSources = "data-sources"
    }

    static let sourceCode = URL(string: "https://github.com/soeenplop/enduva")!

    static func site(_ page: SitePage, language: String?) -> URL {
        URL(string: "https://enduva.de/\(language == "de" ? "de" : "en")/\(page.rawValue)/")!
    }

    /// "0.1.0 (12)" from the bundle's `CFBundleShortVersionString` and `CFBundleVersion`.
    static func version(info: [String: Any]?) -> String {
        let short = info?["CFBundleShortVersionString"] as? String ?? "?"
        guard let build = info?["CFBundleVersion"] as? String, !build.isEmpty else { return short }
        return "\(short) (\(build))"
    }
}

/// Profile → About Enduva: the version, the legal pages, the attributions the datasets' licences ask for (all of
/// them with their licences on the site's data-sources page) and the open-source licences.
struct AboutView: View {
    private let language = Bundle.main.preferredLocalizations.first

    var body: some View {
        List {
            Section {
                LabeledContent("about.version") {
                    Text(verbatim: AboutLinks.version(info: Bundle.main.infoDictionary))
                }
            }
            .fjordCard()
            Section("about.legal") {
                link("about.privacy", .privacy)
                link("about.terms", .terms)
                link("about.disclaimer", .disclaimer)
                link("about.imprint", .imprint)
            }
            .fjordCard()
            Section {
                Text(verbatim: "Bundeslebensmittelschlüssel (BLS) 4.0, Max Rubner-Institut · CC BY 4.0")
                Text(verbatim: "© Open Food Facts contributors · ODbL 1.0")
                Text("about.integrations").foregroundStyle(Palette.muted)
                link("about.dataSources", .dataSources)
            } header: {
                Text("about.sources")
            } footer: {
                Text("about.sources.footer")
            }
            .font(.subheadline)
            .fjordCard()
            Section("about.software") {
                NavigationLink("licenses.title") { LicensesView() }
                Link(destination: AboutLinks.sourceCode) {
                    Label("about.sourceCode", systemImage: "arrow.up.right.square")
                }
            }
            .fjordCard()
        }
        .fjordList()
        .navigationTitle(Text("settings.about.title"))
    }

    private func link(_ title: LocalizedStringKey, _ page: AboutLinks.SitePage) -> some View {
        Link(destination: AboutLinks.site(page, language: language)) {
            Label(title, systemImage: "arrow.up.right.square")
        }
    }
}

#Preview {
    NavigationStack { AboutView() }
}
