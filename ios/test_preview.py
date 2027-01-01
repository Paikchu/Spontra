import json
from pathlib import Path
import shutil
import subprocess
import sys
import tempfile
import unittest

ROOT = Path(__file__).resolve().parent
PHONE = "com.apple.CoreSimulator.SimDeviceType.iPhone-16"
RUNTIME = "com.apple.CoreSimulator.SimRuntime.iOS-"


class PreviewTests(unittest.TestCase):
    def setUp(self):
        temp = tempfile.TemporaryDirectory(prefix="Spontra 预览 ")
        self.addCleanup(temp.cleanup)
        self.path = Path(temp.name)
        shutil.copy(ROOT / "preview.command", self.path)
        (self.path / "python3").symlink_to(sys.executable)
        lock = Path("SpontraApp.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved")
        (self.path / lock.parent).mkdir(parents=True)
        shutil.copy(ROOT / lock, self.path / lock)
        for name in ("xcrun", "xcodebuild", "open"):
            stub = self.path / name
            stub.write_text("""#!/usr/bin/env python3
import json, os, sys
cmd = [os.path.basename(sys.argv[0]), *sys.argv[1:]]
with open("calls", "a") as log:
    print(json.dumps(cmd), file=log)
if cmd[1] == "--sdk": print(os.environ["SDK"])
elif cmd[1:3] == ["simctl", "list"]: print(os.environ["INVENTORY"])
elif cmd[1:3] == ["simctl", "create"]: print("new-phone")
elif cmd[0] == "xcodebuild": sys.exit(int(os.environ["BUILD_STATUS"]))
""")
            stub.chmod(0o755)

    def invoke(self, versions, name="Personal", status=0, ok=True, sdk="26.1"):
        inventory = {"runtimes": [{"version": v, "identifier": RUNTIME + v, "isAvailable": True,
                                   "supportedDeviceTypes": [{"identifier": PHONE}]} for v in versions],
                     "devices": {RUNTIME + "26": [{"name": name, "udid": "existing-phone",
                                  "deviceTypeIdentifier": PHONE, "isAvailable": True}]}}
        result = subprocess.run([self.path / "preview.command"], text=True, capture_output=True,
                                env={"PATH": str(self.path), "INVENTORY": json.dumps(inventory), "SDK": sdk,
                                     "BUILD_STATUS": str(status)})
        calls = [json.loads(line) for line in (self.path / "calls").read_text().splitlines()]
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        return calls

    def test_create_dedicated_simulator_and_open_msft(self):
        calls = self.invoke(["18", "26"])
        self.assertEqual(calls[2], ["xcrun", "simctl", "create", "Spontra Preview", PHONE, RUNTIME + "26"])
        self.assertIn("-disableAutomaticPackageResolution", calls[3])
        self.assertIn("Debug", calls[3])
        self.assertEqual(calls[3][-1], "build")
        self.assertEqual(calls[4], ["xcrun", "simctl", "bootstatus", "new-phone", "-b"])
        self.assertEqual(calls[5], ["xcrun", "simctl", "install", "new-phone",
                                    "DerivedData/Build/Products/Debug-iphonesimulator/Spontra.app"])
        self.assertEqual(calls[-1], ["xcrun", "simctl", "launch", "--terminate-running-process",
                         "new-phone", "com.spontra.ios", "-tab", "stream", "-ticker", "MSFT", "-theme", "dark"])

    def test_reuse_and_stop_on_build_failure(self):
        calls = self.invoke(["26"], name="Spontra Preview", status=65, ok=False)
        self.assertEqual(len(calls), 3)
        self.assertIn("platform=iOS Simulator,id=existing-phone", calls[-1])

    def test_no_supported_runtime(self):
        self.assertEqual(len(self.invoke(["17"], ok=False)), 2)

    def test_old_sdk_stops_before_creating_simulator(self):
        self.assertEqual(len(self.invoke(["18"], sdk="18.5", ok=False)), 1)

    def test_existing_simulator_is_reused(self):
        calls = self.invoke(["26"], name="Spontra Preview")
        self.assertIn("platform=iOS Simulator,id=existing-phone", calls[2])
        self.assertNotIn("create", [c[2] for c in calls if c[1] == "simctl"])
        self.assertIn("existing-phone", calls[-1])


if __name__ == "__main__":
    unittest.main()
