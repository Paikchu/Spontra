#!/usr/bin/env python3
"""Audit iOS SwiftUI views for DesignTokens corner-radius and Dynamic Type compliance."""

from __future__ import annotations

import argparse
import re
import sys
from dataclasses import dataclass
from pathlib import Path

ROUNDED_RECT_RE = re.compile(r"RoundedRectangle\s*\(\s*cornerRadius\s*:\s*([^,\)]+)")
NUMERIC_LITERAL_RE = re.compile(r"^[0-9]+(?:\.[0-9]+)?$")
CARD_SURFACE_LITERAL_RE = re.compile(
    r"\.cardSurface\s*\([^\)]*radius\s*:\s*([0-9]+(?:\.[0-9]+)?)\b"
)
FIXED_FONT_RE = re.compile(r"\.font\s*\(\s*\.system\s*\(\s*size\s*:")


@dataclass
class Violation:
    file: str
    line: int
    rule: str
    snippet: str


@dataclass
class AuditResult:
    files_scanned: int
    rounded_rect_total: int
    rounded_rect_token: int
    rounded_rect_exempt: int
    violations: list[Violation]

    @property
    def adoption_rate(self) -> float:
        if self.rounded_rect_total == 0:
            return 100.0
        return (self.rounded_rect_token / self.rounded_rect_total) * 100.0


def is_exempt(line: str, rule: str) -> bool:
    if f"swiftlint:disable:this {rule}" in line:
        return True
    if "swiftlint:disable:this all" in line or "token-audit:ignore" in line:
        return True
    return False


def audit_directory(target_dir: Path) -> AuditResult:
    swift_files = sorted(target_dir.rglob("*.swift"))
    rr_total = 0
    rr_token = 0
    rr_exempt = 0
    violations: list[Violation] = []

    for swift_file in swift_files:
        rel = str(swift_file.relative_to(target_dir))
        lines = swift_file.read_text(encoding="utf-8").splitlines()
        for line_no, line in enumerate(lines, 1):
            stripped = line.strip()
            if stripped.startswith("//"):
                continue

            for match in ROUNDED_RECT_RE.finditer(line):
                arg = match.group(1).strip()
                rr_total += 1
                if "DesignTokens.Layout." in arg:
                    rr_token += 1
                elif is_exempt(line, "hardcoded_corner_radius"):
                    rr_exempt += 1
                elif NUMERIC_LITERAL_RE.match(arg):
                    violations.append(
                        Violation(
                            file=rel,
                            line=line_no,
                            rule="hardcoded_corner_radius",
                            snippet=stripped,
                        )
                    )
                else:
                    violations.append(
                        Violation(
                            file=rel,
                            line=line_no,
                            rule="hardcoded_corner_radius",
                            snippet=stripped,
                        )
                    )

            for _ in CARD_SURFACE_LITERAL_RE.finditer(line):
                if not is_exempt(line, "hardcoded_corner_radius"):
                    violations.append(
                        Violation(
                            file=rel,
                            line=line_no,
                            rule="hardcoded_corner_radius",
                            snippet=stripped,
                        )
                    )

            if FIXED_FONT_RE.search(line) and not is_exempt(line, "fixed_system_font"):
                violations.append(
                    Violation(
                        file=rel,
                        line=line_no,
                        rule="fixed_system_font",
                        snippet=stripped,
                    )
                )

    return AuditResult(
        files_scanned=len(swift_files),
        rounded_rect_total=rr_total,
        rounded_rect_token=rr_token,
        rounded_rect_exempt=rr_exempt,
        violations=violations,
    )


def main(argv: list[str] | None = None) -> int:
    default_views = Path(__file__).resolve().parents[1] / "SpontraApp" / "Views"
    parser = argparse.ArgumentParser(description="Audit iOS SwiftUI views for DesignTokens compliance.")
    parser.add_argument(
        "target",
        nargs="?",
        type=Path,
        default=default_views,
        help="Directory containing SwiftUI views to audit (default: ios/SpontraApp/Views).",
    )
    parser.add_argument(
        "--min-adoption",
        type=float,
        default=95.0,
        help="Minimum required RoundedRectangle corner-radius token adoption percentage (default: 95.0).",
    )
    args = parser.parse_args(argv)

    if not args.target.exists():
        print(f"Target directory not found: {args.target}", file=sys.stderr)
        return 2

    result = audit_directory(args.target)
    print(
        f"DesignTokens audit ({args.target}): "
        f"{result.files_scanned} files, "
        f"corner-radius token adoption {result.rounded_rect_token}/{result.rounded_rect_total} "
        f"({result.adoption_rate:.1f}%, {result.rounded_rect_exempt} exempted), "
        f"{len(result.violations)} violation(s)."
    )

    for v in result.violations:
        print(f"  {v.file}:{v.line}: error [{v.rule}] {v.snippet}", file=sys.stderr)

    failed = False
    if result.violations:
        failed = True
    if result.adoption_rate < args.min_adoption:
        print(
            f"Corner-radius token adoption {result.adoption_rate:.1f}% is below threshold {args.min_adoption:.1f}%.",
            file=sys.stderr,
        )
        failed = True

    return 1 if failed else 0


if __name__ == "__main__":
    raise SystemExit(main())
