#!/bin/sh
set -eu

# Local builds keep Xcode's interactive plug-in approval.
case "${CI_XCODE_CLOUD:-}" in
  TRUE|true|1) ;;
  *) exit 0 ;;
esac

cd "$(dirname "$0")/.."
/usr/bin/python3 -B - <<'PY'
import json
import os
import re
from pathlib import Path
from release import version

ref = os.environ.get("CI_GIT_REF", "")
if os.environ.get("CI_WORKFLOW") == "iOS Main Tests":
    if os.environ.get("CI_TAG") or (ref and ref != "refs/heads/main"):
        raise SystemExit("iOS Main Tests only accepts main")
    branch = os.environ.get("CI_BRANCH") or ref.removeprefix("refs/heads/")
    if branch != "main":
        raise SystemExit("Expected the main branch")
    print("Testing main without changing MARKETING_VERSION")
else:
    # Keep the original tag requirement for releases and unknown workflows.
    tag = os.environ.get("CI_TAG") or ref.removeprefix("refs/tags/")
    if ref and ref != f"refs/tags/{tag}":
        raise SystemExit("TestFlight requires a matching Git tag")
    marketing = version(tag)
    project = Path("SpontraApp.xcodeproj/project.pbxproj")
    updated, count = re.subn(r"MARKETING_VERSION = [^;]+;", f"MARKETING_VERSION = {marketing};", project.read_text())
    if count != 2:
        raise SystemExit("Expected one marketing version each for Debug and Release")
    project.write_text(updated)
    print(f"TestFlight: {tag} -> {marketing}")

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
