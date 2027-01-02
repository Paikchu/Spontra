import json
import plistlib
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

    def _spontra_app_build_settings(self):
        text = (ROOT / "SpontraApp.xcodeproj/project.pbxproj").read_text()
        list_match = re.search(
            r'/\* Build configuration list for PBXNativeTarget "SpontraApp" \*/ = \{.*?'
            r'buildConfigurations = \((.*?)\);',
            text,
            re.S,
        )
        self.assertIsNotNone(list_match, "Missing SpontraApp XCConfigurationList")
        configs = {}
        for config_id, name in re.findall(r'([0-9A-F]{24}) /\* (Debug|Release) \*/', list_match.group(1)):
            block = re.search(
                rf'{config_id} /\* {name} \*/ = \{{.*?buildSettings = \{{(.*?)\n\t\t\t\}};',
                text,
                re.S,
            )
            self.assertIsNotNone(block, f"Missing {name} XCBuildConfiguration {config_id}")
            settings = {}
            for key, value in re.findall(r'^\t\t\t\t([A-Z0-9_]+) = ([^;]+);$', block.group(1), re.M):
                settings[key] = value.strip().strip('"')
            configs[name] = settings
        self.assertEqual(set(configs), {"Debug", "Release"})
        return text, configs

    def test_release_signing_uses_automatic_without_pinned_identity(self):
        _, configs = self._spontra_app_build_settings()
        for name in ("Debug", "Release"):
            self.assertEqual(configs[name].get("CODE_SIGN_STYLE"), "Automatic")
            self.assertNotIn("CODE_SIGN_IDENTITY", configs[name])
        spec = (ROOT / "project.yml").read_text()
        self.assertIn("CODE_SIGN_STYLE: Automatic", spec)
        self.assertNotIn("CODE_SIGN_IDENTITY", spec)

    def test_push_entitlements_split_between_debug_and_release(self):
        text, configs = self._spontra_app_build_settings()
        debug_rel = configs["Debug"].get("CODE_SIGN_ENTITLEMENTS")
        release_rel = configs["Release"].get("CODE_SIGN_ENTITLEMENTS")
        self.assertTrue(debug_rel and release_rel)
        self.assertNotEqual(debug_rel, release_rel)

        debug_entitlements = plistlib.loads((ROOT / debug_rel).read_bytes())
        release_entitlements = plistlib.loads((ROOT / release_rel).read_bytes())
        self.assertEqual(debug_entitlements.get("aps-environment"), "development")
        self.assertEqual(release_entitlements.get("aps-environment"), "production")

        spec = (ROOT / "project.yml").read_text()
        self.assertIn(f"CODE_SIGN_ENTITLEMENTS: {debug_rel}", spec)
        self.assertIn(f"CODE_SIGN_ENTITLEMENTS: {release_rel}", spec)
        self.assertNotIn("aps-environment: development", spec)
        resources = re.search(r'/\* Begin PBXResourcesBuildPhase section \*/(.*?)/\* End PBXResourcesBuildPhase section \*/', text, re.S)
        self.assertIsNotNone(resources)
        self.assertNotIn(".entitlements", resources.group(1))

    def test_ats_local_networking_scoped_to_debug_info_plist(self):
        text, configs = self._spontra_app_build_settings()
        debug_rel = configs["Debug"].get("INFOPLIST_FILE")
        release_rel = configs["Release"].get("INFOPLIST_FILE")
        self.assertTrue(debug_rel and release_rel)
        self.assertNotEqual(debug_rel, release_rel)

        debug_info = plistlib.loads((ROOT / debug_rel).read_bytes())
        release_info = plistlib.loads((ROOT / release_rel).read_bytes())
        self.assertNotIn("NSAppTransportSecurity", release_info)
        self.assertIs(debug_info.get("NSAppTransportSecurity", {}).get("NSAllowsLocalNetworking"), True)
        self.assertEqual(release_info.get("CFBundleDevelopmentRegion"), "$(DEVELOPMENT_LANGUAGE)")
        self.assertEqual(debug_info.get("CFBundleDevelopmentRegion"), "$(DEVELOPMENT_LANGUAGE)")
        self.assertEqual({k: v for k, v in debug_info.items() if k != "NSAppTransportSecurity"}, release_info)

        spec = (ROOT / "project.yml").read_text()
        self.assertNotIn("NSAppTransportSecurity", spec)
        self.assertNotIn("NSAllowsLocalNetworking", spec)
        self.assertIn(f"INFOPLIST_FILE: {debug_rel}", spec)
        self.assertIn(f"INFOPLIST_FILE: {release_rel}", spec)
        resources = re.search(r'/\* Begin PBXResourcesBuildPhase section \*/(.*?)/\* End PBXResourcesBuildPhase section \*/', text, re.S)
        self.assertIsNotNone(resources)
        self.assertNotIn(Path(debug_rel).name, resources.group(1))

    def test_bundle_regions_use_simplified_chinese(self):
        text = (ROOT / "SpontraApp.xcodeproj/project.pbxproj").read_text()
        project_block = re.search(r'/\* Begin PBXProject section \*/(.*?)/\* End PBXProject section \*/', text, re.S)
        self.assertIsNotNone(project_block)
        dev_region = re.search(r'developmentRegion = "?([^";]+)"?;', project_block.group(1))
        self.assertIsNotNone(dev_region)
        self.assertEqual(dev_region.group(1), "zh-Hans")
        known_match = re.search(r'knownRegions = \((.*?)\);', project_block.group(1), re.S)
        self.assertIsNotNone(known_match)
        known = [item.strip().strip('"') for item in known_match.group(1).split(",") if item.strip()]
        self.assertIn("zh-Hans", known)
        self.assertIn("Base", known)
        self.assertNotIn("en", known)
        spec = (ROOT / "project.yml").read_text()
        self.assertIn("developmentLanguage: zh-Hans", spec)


if __name__ == "__main__":
    unittest.main()
