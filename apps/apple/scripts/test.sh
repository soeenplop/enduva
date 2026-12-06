#!/bin/sh
# `scripts/test.sh [ios|watchos]`, ios and watchos by default. ios builds the iPhone app, which embeds and so also
# builds the Watch app and the widget extension, runs EnduvaTests and EnduvaKitTests on the simulator and checks the
# String Catalogs of both apps and the extension against the keys the compiler extracted (scripts/check-strings.sh).
# IOS_SIMULATOR overrides the device name, the newest installed runtime is used. watchos only builds the Watch app on its own (CI doesn't: ios covers it); starting
# the test runner on CI's watchOS simulator alone took ~20 minutes (README.md, "Watch tests").
set -euo pipefail
cd "$(dirname "$0")/.."

derived=.build/DerivedData

# Prints the UDID of the available simulator named $2 on the newest $1 runtime (e.g. watchOS-27-2).
simulator() {
  xcrun simctl list devices available -j | jq -r --arg platform "$1" --arg name "$2" '
    [.devices | to_entries[] | select(.key | test("SimRuntime\\." + $platform + "-[0-9]+-[0-9]+$"))
      | (.key | capture("-(?<major>[0-9]+)-(?<minor>[0-9]+)$") | [(.major | tonumber), (.minor | tonumber)]) as $version
      | .value[] | select(.name == $name) | {version: $version, udid}]
    | sort_by(.version) | last | .udid // empty'
}

# Checks the String Catalog of scheme $1 against the keys extracted by its last simulator build.
check_strings() {
  scripts/check-strings.sh "$1/Localizable.xcstrings" \
    "$derived"/Build/Intermediates.noindex/Enduva.build/Debug-*simulator/"$1".build/Objects-normal/*/*.stringsdata
}

# Only the committed Package.resolved counts; simulator builds need no signing.
# No index store: nothing reads it from these command-line builds.
# Only the host's architecture, which the simulators run: the iPhone destination sets no active architecture for the
# embedded Watch app, so its simulator build (and every package it uses) would also compile for the other one.
common="-project Enduva.xcodeproj -derivedDataPath $derived -onlyUsePackageVersionsFromResolvedFile CODE_SIGNING_ALLOWED=NO \
  COMPILER_INDEX_STORE_ENABLE=NO ARCHS=$(uname -m) -quiet"

# Sets $udid to the iPhone simulator's UDID.
iphone() {
  name=${IOS_SIMULATOR:-iPhone 18 Pro}
  udid=$(simulator iOS "$name")
  if [ -z "$udid" ]; then
    echo "error: no available iOS simulator named \"$name\"" >&2
    exit 1
  fi
}

# Builds first, for a generic simulator destination, and only then boots the simulator (`bootstatus -b` boots it and
# waits; an already booted device is fine) and runs the tests by UDID. On CI the build takes 1-2 minutes before a boot,
# but 5-12 minutes while a freshly created simulator boots or has just booted, so booting earlier to overlap the two is
# slower (measured on PR #188).
ios() {
  # shellcheck disable=SC2086 # $common is a list of plain words.
  xcodebuild build-for-testing $common -scheme Enduva -destination 'generic/platform=iOS Simulator'
  iphone
  xcrun simctl bootstatus "$udid" -b
  # shellcheck disable=SC2086
  xcodebuild test-without-building $common -scheme Enduva -destination "id=$udid"
  check_strings Enduva
  check_strings EnduvaWatch
  check_strings EnduvaWidgets
}

watchos() {
  # shellcheck disable=SC2086
  xcodebuild build $common -scheme EnduvaWatch -destination 'generic/platform=watchOS Simulator'
  check_strings EnduvaWatch
}

case "${1:-all}" in
  ios) ios ;;
  watchos) watchos ;;
  # Two plain commands: on the left of `&&`, a failure inside `ios` wouldn't stop it (set -e is off there).
  all)
    ios
    watchos
    ;;
  *) echo "usage: $0 [ios|watchos]" >&2; exit 64 ;;
esac
