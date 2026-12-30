#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
umask 077
mkdir -p ../outputs/ios-ui
out=$(mktemp -d "$PWD/../outputs/ios-ui/run.XXXXXX")
echo "测试记录 $out"
device=${DEVICE_TYPE:-com.apple.CoreSimulator.SimDeviceType.iPhone-18-Pro}
runtime=${IOS_RUNTIME:-com.apple.CoreSimulator.SimRuntime.iOS-27-2}
id=$(xcrun simctl create "Spontra UI ${out##*/}" "$device" "$runtime")
cleanup() {
    xcrun simctl shutdown "$id" >/dev/null 2>&1 || true
    xcrun simctl delete "$id" || echo "临时模拟器未删除 $id" >&2
}
trap cleanup EXIT
{
    date -u
    git rev-parse HEAD
    git status --short
    xcodebuild -version
    echo "$device $runtime $id"
    echo "筛选 ${*:-全部}"
} > "$out/environment.txt"
xcrun simctl boot "$id"
xcrun simctl bootstatus "$id" -b
selection=()
if (( $# == 0 )); then set -- GuestJourneyTests; fi
for test in "$@"; do
    selection+=("-only-testing:SpontraAppUITests/$test")
done
test_status=0
xcodebuild test -project SpontraApp.xcodeproj -scheme SpontraUI \
    -destination "id=$id" -disableAutomaticPackageResolution \
    -testLanguage zh-Hans -testRegion CN -parallel-testing-enabled NO \
    -resultBundlePath "$out/UI.xcresult" \
    ${selection[@]+"${selection[@]}"} 2>&1 | tee "$out/xcodebuild.log" || test_status=$?
if [[ ! -f "$out/UI.xcresult/Info.plist" ]]; then
    echo "未生成测试报告，请检查 $out/xcodebuild.log" >&2
    exit 1
fi
xcrun xcresulttool get test-results summary --path "$out/UI.xcresult" > "$out/summary.json"
if (( test_status != 0 )); then exit "$test_status"; fi
python3 - "$out/summary.json" <<'PY'
import json, sys
result = json.load(open(sys.argv[1]))
if result.get('result') != 'Passed' or not result.get('passedTests') or result.get('skippedTests') or result.get('expectedFailures'):
    sys.exit('未执行有效用例或存在跳过与预期失败，请检查报告')
print(f"通过 {result['passedTests']} 项模拟器测试")
PY
