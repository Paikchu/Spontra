#!/bin/sh
set -eu

# Refuse an archive even if the test workflow is edited in App Store Connect.
if [ "${CI_WORKFLOW:-}" = 'iOS Main Tests' ] && [ "${CI_XCODEBUILD_ACTION:-}" = archive ]; then
    echo 'iOS Main Tests cannot archive. Use the TestFlight tag workflow.' >&2
    exit 1
fi

SCRIPT_DIR="$(dirname "$0")"
VIEWS_DIR="$SCRIPT_DIR/../SpontraApp/Views"
if [ -d "$VIEWS_DIR" ] && [ -f "$SCRIPT_DIR/check_design_tokens.py" ]; then
    /usr/bin/python3 -B "$SCRIPT_DIR/check_design_tokens.py" "$VIEWS_DIR"
fi
