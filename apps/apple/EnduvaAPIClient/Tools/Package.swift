// swift-tools-version: 6.0
// Pins the swift-openapi-generator CLI that ../../scripts/generate-client.sh runs. It lives in its own package so that
// builds of the client and the apps don't resolve the generator's dependency tree (OpenAPIKit, Yams, ArgumentParser,
// ...). Exact pin plus the committed Package.resolved (ADR-0001).
import PackageDescription

let package = Package(
    name: "EnduvaAPIClientTools",
    dependencies: [.package(url: "https://github.com/apple/swift-openapi-generator", exact: "1.14.4")],
    targets: []
)
