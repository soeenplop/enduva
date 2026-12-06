#!/bin/sh
# `scripts/lint.sh [code|assets]`, both by default.
# code: swift-format (`swift format` from the selected toolchain) and SwiftLint. It needs no Apple SDK, so CI runs it
# on Linux (the apple-lint job). SWIFTLINT overrides the SwiftLint binary (CI passes the pinned one).
# assets: self-tests the String Catalog check (scripts/test.sh runs it after the build; it needs Xcode's
# xcstringstool) and checks that the app icon layers match the brand assets. CI runs it in the apple job.
set -eu
cd "$(dirname "$0")/.."

code() {
  swift format lint --strict --recursive Enduva EnduvaWatch EnduvaWidgets EnduvaTests EnduvaUITests EnduvaKit/Package.swift \
    EnduvaKit/Sources EnduvaKit/Tests EnduvaAPIClient/Package.swift EnduvaAPIClient/Tools/Package.swift \
    EnduvaAPIClient/Tests EnduvaAPIClient/Sources/EnduvaAPIClient/*.swift
  "${SWIFTLINT:-swiftlint}" lint --strict --quiet
}

assets() {
  scripts/check-strings.sh --self-test

  status=0
  for layer in bolt; do
    for pair in "Enduva ios/light" "EnduvaWatch watchos"; do
      set -- $pair
      if ! cmp -s "$1/AppIcon.icon/Assets/$layer.svg" "../../assets/brand/final/$2/$layer.svg"; then
        echo "error: $1/AppIcon.icon/Assets/$layer.svg differs from assets/brand/final/$2/$layer.svg" >&2
        status=1
      fi
    done
  done
  return $status
}

case "${1:-all}" in
  code) code ;;
  assets) assets ;;
  all)
    code
    assets
    ;;
  *) echo "usage: $0 [code|assets]" >&2; exit 64 ;;
esac
