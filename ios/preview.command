#!/usr/bin/env python3
"""在专用 iPhone 模拟器中启动完整的 Spontra Debug 版。"""
import json
import os
from pathlib import Path
import subprocess
import sys

NAME = "Spontra Preview"
PROJECT = "SpontraApp.xcodeproj"


def output(*args):
    return subprocess.check_output(args, text=True).strip()


def preview_device():
    inventory = json.loads(output("xcrun", "simctl", "list", "-j"))
    phones = "com.apple.CoreSimulator.SimDeviceType.iPhone-"
    runtimes = [r for r in inventory["runtimes"] if r["isAvailable"]
                and r["identifier"].startswith("com.apple.CoreSimulator.SimRuntime.iOS-")]
    runtimes.sort(key=lambda r: tuple(map(int, r["version"].split("."))), reverse=True)
    candidate = None
    for runtime in runtimes:
        if int(runtime["version"].split(".")[0]) < 18:
            continue
        key = runtime["identifier"]
        devices = [d for d in inventory["devices"].get(key, []) if d["isAvailable"]
                   and d.get("deviceTypeIdentifier", "").startswith(phones)]
        for device in devices:
            if device["name"] == NAME:
                return device["udid"]
        models = [t["identifier"] for t in runtime.get("supportedDeviceTypes", [])
                  if t["identifier"].startswith(phones)]
        if not candidate and (models or devices):
            candidate = (models[0] if models else devices[0]["deviceTypeIdentifier"], key)
    if not candidate:
        sys.exit("请在 Xcode 的 Settings → Components 中安装 iOS 18 或更新版本的 iPhone 模拟器。")
    return output("xcrun", "simctl", "create", NAME, *candidate)


def main():
    os.chdir(Path(__file__).resolve().parent)
    if not Path(PROJECT, "project.xcworkspace/xcshareddata/swiftpm/Package.resolved").is_file():
        sys.exit("缺少 Package.resolved，请从完整的 Spontra 项目中启动预览。")
    try:
        sdk = output("xcrun", "--sdk", "iphonesimulator", "--show-sdk-version")
    except (FileNotFoundError, subprocess.CalledProcessError):
        sys.exit("需要安装 Xcode 26 或更新版本的 Mac。请在 Xcode → Settings → Locations 中选好 Command Line Tools。")
    if int(sdk.split(".")[0]) < 26:
        sys.exit(f"当前模拟器 SDK 为 {sdk}，请切换到 Xcode 26 或更新版本。")
    device = preview_device()
    print("正在构建 Spontra，首次运行需要下载 Swift 依赖。", flush=True)
    subprocess.run(["xcodebuild", "-project", PROJECT, "-scheme", "SpontraApp",
                    "-configuration", "Debug", "-destination", f"platform=iOS Simulator,id={device}",
                    "-disableAutomaticPackageResolution", "-derivedDataPath", "DerivedData", "build"], check=True)
    subprocess.run(["xcrun", "simctl", "bootstatus", device, "-b"], check=True)
    subprocess.run(["xcrun", "simctl", "install", device,
                    "DerivedData/Build/Products/Debug-iphonesimulator/Spontra.app"], check=True)
    subprocess.run(["open", "-a", "Simulator", "--args", "-CurrentDeviceUDID", device], check=True)
    subprocess.run(["xcrun", "simctl", "launch", "--terminate-running-process", device,
                    "com.spontra.ios", "-tab", "stream", "-ticker", "MSFT", "-theme", "dark"], check=True)


if __name__ == "__main__":
    try:
        main()
    except FileNotFoundError as error:
        sys.exit(f"找不到 {error.filename}，请检查 Xcode 是否完整安装。")
    except subprocess.CalledProcessError as error:
        if error.cmd[0] == "xcodebuild":
            print("如提示插件未授权，请先在 Xcode 打开工程，核对并允许 A2UISchemaGeneratorPlugin。", file=sys.stderr)
        sys.exit(f"预览失败，退出码 {error.returncode}。请查看上方的报错。")
