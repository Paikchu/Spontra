#!/bin/sh
set -eu

# Refuse an archive even if the test workflow is edited in App Store Connect.
if [ "${CI_WORKFLOW:-}" = 'iOS Main Tests' ] && [ "${CI_XCODEBUILD_ACTION:-}" = archive ]; then
    echo 'iOS Main Tests cannot archive. Use the TestFlight tag workflow.' >&2
    exit 1
fi
