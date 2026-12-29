#!/bin/sh
set -eu

# Local builds keep Xcode's interactive plug-in approval.
case "${CI_XCODE_CLOUD:-}" in
  TRUE|true|1) ;;
  *) exit 0 ;;
esac

cd "$(dirname "$0")/.."
/usr/bin/python3 - <<'PY'
import json
from pathlib import Path

# Review the generator again when updating the Swift SDK. Never approve an
# arbitrary revision from Package.resolved or disable validation for other tools.
revision = "bce719f454de76b5d2c9108f2eb76b180088e9ce"
lock = Path("SpontraApp.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved")
pins = [p for p in json.loads(lock.read_text())["pins"] if p["identity"] == "a2ui"]
if (len(pins) != 1 or pins[0]["location"] != "https://github.com/a2ui-project/a2ui.git"
        or pins[0]["state"]["revision"] != revision):
    raise SystemExit("Review the pinned A2UI schema generator before updating its fingerprint")

path = Path.home() / "Library/org.swift.swiftpm/security/plugins.json"
path.parent.mkdir(parents=True, exist_ok=True)
plugins = json.loads(path.read_text()) if path.exists() else []
entry = {"packageIdentity": "a2ui", "targetName": "A2UISchemaGeneratorPlugin", "fingerprint": revision}
if entry not in plugins:
    plugins.append(entry)
    path.write_text(json.dumps(plugins))
PY
