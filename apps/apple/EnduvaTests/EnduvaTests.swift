import EnduvaKit
import Foundation
import SwiftUI
import Testing

@testable import Enduva

/// The String Catalogs compile into one table per language, and the Watch app is embedded in the iPhone app. The
/// Watch app's own bundle is checked here, inside the embedded copy, because a hosted test on the watchOS simulator
/// can't launch reliably in CI (see scripts/test.sh).
struct EnduvaTests {
    @Test(arguments: [
        ("en", "Endurance, strength and nutrition in one app"), ("de", "Ausdauer, Kraft und Ernährung in einer App"),
    ])
    func theTaglineIsTranslated(language: String, expected: String) throws {
        #expect(try localized("shell.tagline", in: .main, language: language) == expected)
    }

    @Test func theDebugBuildSignsInAgainstTheLocalStack() throws {
        let config = try #require(AppConfig(info: Bundle.main.infoDictionary ?? [:]))
        #expect(config.supabaseURL.absoluteString == "http://127.0.0.1:54321")
        #expect(config.api.baseURL.absoluteString == "http://127.0.0.1:3000")
        #expect(config.oauthCallbackURL.absoluteString == "de.enduva.app://auth-callback")
    }

    /// Lets App Store Connect skip the export-compliance question for each TestFlight build.
    @Test func theAppDeclaresNoNonExemptEncryption() {
        #expect(Bundle.main.object(forInfoDictionaryKey: "ITSAppUsesNonExemptEncryption") as? Bool == false)
    }

    @Test(arguments: [
        (AuthError.invalidCredentials, "signIn.error.invalidCredentials"),
        (.emailNotConfirmed, "signIn.error.invalidCredentials"), (.captchaFailed, "signIn.error.captcha"),
        (.rateLimited, "signIn.error.rateLimited"), (.unavailable, "signIn.error.unavailable"),
    ])
    func everySignInErrorHasATranslatedMessage(error: AuthError, key: String) throws {
        #expect(SignInView.message(for: error) == LocalizedStringKey(key))
        for language in ["en", "de"] {
            #expect(try localized(key, in: .main, language: language) != key)
        }
    }

    @Test(arguments: [("en", "In development"), ("de", "In Entwicklung")])
    func theWatchStatusIsTranslated(language: String, expected: String) throws {
        #expect(try localized("shell.status", in: watchApp(), language: language) == expected)
    }

    @Test func theWatchAppIsEmbeddedAndRunsWithoutTheiPhone() throws {
        let watch = try watchApp()
        let app = try #require(Bundle.main.bundleIdentifier)
        #expect(watch.bundleIdentifier == "\(app).watchkitapp")
        #expect(watch.object(forInfoDictionaryKey: "WKCompanionAppBundleIdentifier") as? String == app)
        #expect(watch.object(forInfoDictionaryKey: "WKRunsIndependentlyOfCompanionApp") as? Bool == true)
        // The Watch-only strength workout's session keeps running with the screen off.
        #expect(watch.object(forInfoDictionaryKey: "WKBackgroundModes") as? [String] == ["workout-processing"])
    }

    @Test(arguments: [
        ("Alex Example", "a@example.com", "AE"), ("anna maria lee", "a@example.com", "AM"),
        (nil, "kim@example.com", "K"), ("  ", "", "?"),
    ])
    func theAvatarShowsInitials(name: String?, email: String, expected: String) {
        #expect(InitialsAvatar.initials(name: name, email: email) == expected)
    }

    /// The header's "KW" is the ISO week: 2026-01-01 (a Thursday) is in week 1, 2026-11-30 in week 49.
    @Test func theTodayHeaderShowsTheISOWeek() throws {
        let calendar = Calendar(identifier: .gregorian)
        let newYear = try #require(calendar.date(from: DateComponents(year: 2026, month: 1, day: 1, hour: 12)))
        let monday = try #require(calendar.date(from: DateComponents(year: 2026, month: 11, day: 30, hour: 12)))
        #expect(HomeView.week(of: newYear) == 1 && HomeView.week(of: monday) == 49)
    }

    /// G1.2 and 5.5: the app links the website's data sources, legal and help pages in its language, English otherwise.
    @Test(arguments: [
        (AboutLinks.SitePage.dataSources, "de" as String?, "https://enduva.de/de/data-sources/"),
        (.dataSources, "en", "https://enduva.de/en/data-sources/"),
        (.dataSources, nil, "https://enduva.de/en/data-sources/"),
        (.privacy, "de", "https://enduva.de/de/privacy/"), (.imprint, "fr", "https://enduva.de/en/imprint/"),
        (.terms, "en", "https://enduva.de/en/terms/"), (.disclaimer, "de", "https://enduva.de/de/disclaimer/"),
        (.help, "de", "https://enduva.de/de/help/"), (.help, "en", "https://enduva.de/en/help/"),
    ])
    func theAboutLinksOpenTheSiteInTheAppLanguage(page: AboutLinks.SitePage, language: String?, expected: String) {
        #expect(AboutLinks.site(page, language: language).absoluteString == expected)
    }

    /// G1.2: About shows the marketing version and the build number.
    @Test(arguments: [
        (["CFBundleShortVersionString": "0.1.0", "CFBundleVersion": "12"] as [String: String]?, "0.1.0 (12)"),
        (["CFBundleShortVersionString": "0.1.0"], "0.1.0"), (nil, "?"),
    ])
    func theAboutVersionShowsVersionAndBuild(info: [String: String]?, expected: String) {
        #expect(AboutLinks.version(info: info) == expected)
    }

    /// #497: the height is shown in cm as entered, not converted to the locale's metres and rounded ("1,8 m").
    @Test(arguments: [("de_DE", 182.0, "182 cm"), ("en_US", 182, "182 cm"), ("de_DE", 175.5, "175,5 cm")])
    func theHeightIsShownInCentimetres(locale: String, cm: Double, expected: String) {
        #expect(BodyFormat.height(cm: cm, locale: Locale(identifier: locale)) == expected)
    }

    /// #497: the weight is shown in kg with up to one decimal, also where the locale prefers pounds.
    @Test(arguments: [("de_DE", 72.5, "72,5 kg"), ("en_US", 72.5, "72.5 kg"), ("en_GB", 80, "80 kg")])
    func theWeightIsShownInKilograms(locale: String, kg: Double, expected: String) {
        #expect(BodyFormat.weight(kg: kg, locale: Locale(identifier: locale)) == expected)
    }

    /// The day of a weight is the day in the time zone it was measured in, not the device's.
    @Test func theWeightDayIsTheDayWhereItWasMeasured() throws {
        let measured = try #require(ISO8601DateFormatter().date(from: "2026-12-07T23:30:00Z"))
        let metric = BodyMetricData(
            kind: .weight, value: 72.5, measuredAt: measured, timeZone: "Europe/Berlin", source: .manual)
        #expect(BodyFormat.measuredOn(metric, locale: Locale(identifier: "en_US")) == "Dec 8, 2026")
    }

    @Test(arguments: [
        ("en", "profile.weight.source.manual", "Logged manually"),
        ("de", "profile.weight.source.healthkit", "Apple Health"),
    ])
    func theWeightSourceIsTranslated(language: String, key: String, expected: String) throws {
        #expect(try localized(key, in: .main, language: language) == expected)
    }

    private func watchApp() throws -> Bundle {
        try #require(Bundle(url: Bundle.main.bundleURL.appending(path: "Watch/EnduvaWatch.app")))
    }

    private func localized(_ key: String, in bundle: Bundle, language: String) throws -> String {
        let path = try #require(bundle.path(forResource: language, ofType: "lproj"))
        return try #require(Bundle(path: path)).localizedString(forKey: key, value: nil, table: nil)
    }
}
