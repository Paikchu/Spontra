import json
import re
import xml.etree.ElementTree as ET
import shutil
import subprocess
import tempfile
import unittest
from pathlib import Path
from unittest.mock import patch

import setup_cloud_tests as cloud

ROOT = Path(__file__).resolve().parent


def fixture():
    links = {key: {"data": {"type": kind, "id": key}} for key, kind in
             [("product", "ciProducts"), ("repository", "scmRepositories"),
              ("xcodeVersion", "ciXcodeVersions"), ("macOsVersion", "ciMacOsVersions")]}
    release = {"attributes": {"name": cloud.RELEASE, "containerFilePath": cloud.PROJECT},
               "relationships": links}
    device = {"kind": "SIMULATOR", "deviceTypeName": "iPhone 16", "deviceTypeIdentifier": "phone",
              "availableRuntimes": [{"runtimeName": f"iOS {v}", "runtimeIdentifier": str(v)}
                                    for v in (17, 18, 26)]}
    return {"data": [release], "included": [{**links["xcodeVersion"]["data"],
            "attributes": {"testDestinations": [device]}}]}


class CloudTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory()
        self.addCleanup(temp.cleanup)
        self.home = Path(temp.name)
        self.root = self.home / "ios"
        for name in ("ci_scripts", "SpontraApp.xcodeproj"):
            shutil.copytree(ROOT / name, self.root / name)
        shutil.copy(ROOT / "release.py", self.root)
        self.project = self.root / "SpontraApp.xcodeproj/project.pbxproj"
        self.original = self.project.read_bytes()

    def invoke(self, workflow=cloud.NAME, script="ci_post_clone.sh", ok=True, **env):
        result = subprocess.run([self.root / "ci_scripts" / script], capture_output=True,
                                env={"HOME": str(self.home), "CI_XCODE_CLOUD": "TRUE",
                                     "CI_WORKFLOW": workflow, **env})
        self.assertEqual(result.returncode == 0, ok, result.stderr)

    def test_main(self):
        for _ in range(2):
            self.invoke(CI_GIT_REF="refs/heads/main", CI_BRANCH="main")
        self.assertEqual(self.project.read_bytes(), self.original)
        plugins = self.home / "Library/org.swift.swiftpm/security/plugins.json"
        self.assertEqual(len(json.loads(plugins.read_text())), 1)

    def test_test_workflow_rejects_tags_branches_and_archives(self):
        self.invoke(ok=False)
        self.invoke(CI_TAG="ios-v1.0.3", CI_BRANCH="main", ok=False)
        self.invoke(CI_GIT_REF="refs/heads/feature", ok=False)
        self.invoke(script="ci_pre_xcodebuild.sh", CI_XCODEBUILD_ACTION="archive", ok=False)
        self.invoke(script="ci_pre_xcodebuild.sh", CI_XCODEBUILD_ACTION="test-without-building")
        self.assertEqual(self.project.read_bytes(), self.original)

    def test_release(self):
        self.invoke(cloud.RELEASE, CI_GIT_REF="refs/tags/ios-v1.0.10", CI_TAG="ios-v1.0.10")
        self.assertEqual(self.project.read_text().count("MARKETING_VERSION = 1.0.10;"), 2)
        self.invoke(cloud.RELEASE, script="ci_pre_xcodebuild.sh", CI_XCODEBUILD_ACTION="archive")

    def test_release_fails_closed(self):
        self.invoke(cloud.RELEASE, CI_GIT_REF="refs/heads/main", ok=False)
        self.invoke(cloud.RELEASE, CI_TAG="ios-v1.0.0", ok=False)
        self.invoke(cloud.RELEASE, CI_GIT_REF="refs/tags/ios-v1.0.5", CI_TAG="ios-v1.0.4", ok=False)
        self.invoke("unknown", ok=False)
        self.assertEqual(self.project.read_bytes(), self.original)

    def test_pins(self):
        lock = next(self.root.rglob("Package.resolved"))
        lock.write_text('{"pins":[]}')
        self.invoke(CI_BRANCH="main", ok=False)
        self.invoke(cloud.RELEASE, CI_TAG="ios-v1.0.4", ok=False)
        self.assertFalse((self.home / "Library").exists())

    def test_shared_scheme_includes_guest_ui_and_unit_tests(self):
        scheme = ROOT / "SpontraApp.xcodeproj/xcshareddata/xcschemes/SpontraApp.xcscheme"
        action = ET.parse(scheme).find("TestAction")
        self.assertEqual(action.get("language"), "zh-Hans")
        targets = {item.find("BuildableReference").get("BlueprintName"): item
                   for item in action.findall("Testables/TestableReference") if item.get("skipped") == "NO"}
        self.assertIn("SpontraAppTests", targets)
        ui = targets["SpontraAppUITests"]
        self.assertEqual(ui.get("parallelizable"), "NO")
        self.assertEqual(ui.get("useTestSelectionWhitelist"), "YES")
        ids = [item.get("Identifier") for item in ui.findall("SelectedTests/Test")]
        self.assertGreaterEqual(len(set(ids)), 6)
        spec = (ROOT / "project.yml").read_text()
        self.assertEqual(ids, re.findall(r"^ +- (GuestJourneyTests/.*)$", spec, re.M))
        source = (ROOT / "SpontraAppUITests/GuestJourneyTests.swift").read_text()
        for identifier in ids:
            self.assertIn("func " + identifier.split("/")[1] + " {", source)

    def test_workflow(self):
        page = fixture()
        attrs = cloud.workflow(page)["data"]["attributes"]
        self.assertEqual([a["actionType"] for a in attrs["actions"]], ["TEST"])
        self.assertEqual(attrs["actions"][0]["testConfiguration"]["testDestinations"][0]["runtimeName"], "iOS 26")
        page["data"].append({"attributes": attrs})
        with self.assertRaises(SystemExit):
            cloud.workflow(page)

    def test_preview_only_reads(self):
        with patch.object(cloud, "request", side_effect=[{"data": [{"id": "app"}]},
                {"data": {"id": "product"}}, fixture()]) as api, patch("sys.argv", ["setup"]), patch("builtins.print"):
            cloud.main()
            self.assertEqual(api.call_count, 3)
            self.assertTrue(all(len(call.args) == 1 for call in api.call_args_list))


if __name__ == "__main__":
    unittest.main()
