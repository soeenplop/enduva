import SwiftUI
import Testing

@testable import EnduvaKit

@Test func productionTalksToTheProductionAPIOverHTTPS() {
    #expect(APIEnvironment.production.baseURL.absoluteString == "https://api.enduva.de")
}

@Test(arguments: Palette.names)
func everyPaletteColorExistsInLightAndDark(name: String) {
    let (light, dark) = (resolve(Color(name, bundle: .module), .light), resolve(Color(name, bundle: .module), .dark))
    // A name missing from the catalog resolves to clear.
    #expect(light.opacity == 1 && dark.opacity == 1)
    // The amber `accent` and `onAccent` stay the same in both appearances; every other token changes.
    #expect((light == dark) == ["accent", "onAccent"].contains(name))
}

@Test func aMissingColorIsDetected() {
    #expect(resolve(Color("missing", bundle: .module), .light).opacity == 0)
}

private func resolve(_ color: Color, _ scheme: ColorScheme) -> Color.Resolved {
    var environment = EnvironmentValues()
    environment.colorScheme = scheme
    return color.resolve(in: environment)
}

@Test func theBoltStaysInsideTheTile() {
    let tile = CGRect(x: 0, y: 0, width: 32, height: 32)
    let bounds = BrandMark.bolt.boundingRect
    #expect(tile.insetBy(dx: 4, dy: 4).contains(bounds))
    #expect(abs(bounds.midX - 16) < 1)
}

@Test func manropeIsBundledAndRegistered() {
    Typography.registerFonts()
    for name in ["Manrope-Bold", "Manrope-ExtraBold"] {
        #expect(CTFontCopyPostScriptName(CTFontCreateWithName(name as CFString, 17, nil)) as String == name)
    }
}

@Test func theLicenceTextsShipInThePackage() {
    for name in LicensesList.files {
        #expect(!LicensesList.text(name).isEmpty)
    }
}
