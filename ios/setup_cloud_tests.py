"""Preview or create the Spontra Xcode Cloud test workflow."""
import argparse
import json
import os
import re
from urllib.error import HTTPError
from urllib.request import Request, urlopen

NAME = "iOS Main Tests"
RELEASE = "iOS Tag to TestFlight"
PROJECT = "ios/SpontraApp.xcodeproj"


def request(path, payload=None):
    token = os.environ.get("ASC_TOKEN")
    if not token:
        raise SystemExit("Set ASC_TOKEN to a short-lived App Store Connect API JWT.")
    body = json.dumps(payload).encode() if payload else None
    req = Request("https://api.appstoreconnect.apple.com/v1/" + path, data=body,
                  headers={"Authorization": "Bearer " + token, "Content-Type": "application/json"})
    try:
        with urlopen(req, timeout=30) as response:
            return json.load(response)
    except HTTPError as error:
        raise SystemExit(f"App Store Connect {error.code}: {error.read().decode()}") from None


def simulator(devices):
    options = []
    for device in devices:
        if device["kind"] != "SIMULATOR" or not device["deviceTypeName"].startswith("iPhone"):
            continue
        for runtime in device["availableRuntimes"]:
            match = re.fullmatch(r"iOS (\d+(?:\.\d+)*)", runtime["runtimeName"])
            if match and int(match[1].split(".")[0]) >= 18:
                version = tuple(map(int, match[1].split(".")))
                target = {key: device[key] for key in ("kind", "deviceTypeName", "deviceTypeIdentifier")}
                options.append((version, {**target, **runtime}))
    if not options:
        raise SystemExit("No iPhone simulator with iOS 18+ in the release Xcode version.")
    return max(options, key=lambda item: item[0])[1]


def workflow(page):
    if page.get("links", {}).get("next"):
        raise SystemExit("Incomplete workflow list. Check App Store Connect before creating.")
    rows = page["data"]
    if any(row["attributes"]["name"] == NAME for row in rows):
        raise SystemExit(f"{NAME} already exists. No changes made.")
    releases = [row for row in rows if row["attributes"]["name"] == RELEASE
                and row["attributes"]["containerFilePath"] == PROJECT]
    if len(releases) != 1:
        raise SystemExit("Expected one Spontra TestFlight workflow.")
    links = releases[0]["relationships"]
    keys = ("product", "repository", "xcodeVersion", "macOsVersion")
    relationships = {key: {"data": links[key]["data"]} for key in keys}
    xcode = relationships["xcodeVersion"]["data"]
    devices = next((row["attributes"]["testDestinations"] for row in page["included"]
                    if row["type"] == xcode["type"] and row["id"] == xcode["id"]), [])
    # The Test action builds the app and its test bundle before running XCTest.
    attrs = {
        "name": NAME, "description": "Build Spontra and run SpontraAppTests on iPhone.",
        "containerFilePath": PROJECT, "clean": False, "isEnabled": True,
        "branchStartCondition": {
            "source": {"isAllMatch": False, "patterns": [{"pattern": "main", "isPrefix": False}]},
            "filesAndFoldersRule": {"mode": "START_IF_ANY_FILE_MATCHES",
                                    "matchers": [{"directory": "ios"}]},
            "autoCancel": True,
        },
        "actions": [{
            "name": "Test iOS", "actionType": "TEST", "scheme": "SpontraApp",
            "platform": "IOS", "isRequiredToPass": True,
            "testConfiguration": {"kind": "USE_SCHEME_SETTINGS", "testDestinations": [simulator(devices)]},
        }],
    }
    return {"data": {"type": "ciWorkflows", "attributes": attrs, "relationships": relationships}}


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--create", action="store_true")
    args = parser.parse_args()
    apps = request("apps?filter[bundleId]=com.spontra.ios")["data"]
    if len(apps) != 1:
        raise SystemExit("Expected one app with bundle ID com.spontra.ios.")
    product = request(f"apps/{apps[0]['id']}/ciProduct")["data"]
    page = request(f"ciProducts/{product['id']}/workflows?include=product,repository,xcodeVersion,macOsVersion")
    payload = workflow(page)
    if args.create:
        print("Created", NAME, request("ciWorkflows", payload)["data"]["id"])
    else:
        print(json.dumps(payload, indent=2))


if __name__ == "__main__":
    main()
