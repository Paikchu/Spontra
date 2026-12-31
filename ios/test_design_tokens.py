import sys
import tempfile
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT / "ci_scripts"))

import check_design_tokens as audit  # noqa: E402


class DesignTokenGuardrailTests(unittest.TestCase):
    def test_views_pass_token_audit_above_threshold(self):
        views_dir = ROOT / "SpontraApp" / "Views"
        result = audit.audit_directory(views_dir)
        self.assertGreaterEqual(result.files_scanned, 27)
        self.assertEqual(result.violations, [])
        self.assertGreaterEqual(result.adoption_rate, 95.0)

    def test_rejects_hardcoded_corner_radius_and_fixed_font(self):
        with tempfile.TemporaryDirectory() as tmp:
            sample = Path(tmp) / "BadSampleView.swift"
            sample.write_text(
                """
                import SwiftUI
                struct BadSampleView: View {
                    var body: some View {
                        Text("Hello")
                            .font(.system(size: 16))
                            .background(.white, in: RoundedRectangle(cornerRadius: 12))
                            .cardSurface(radius: 14)
                    }
                }
                """,
                encoding="utf-8",
            )
            result = audit.audit_directory(Path(tmp))
            rules = [v.rule for v in result.violations]
            self.assertEqual(rules.count("hardcoded_corner_radius"), 2)
            self.assertEqual(rules.count("fixed_system_font"), 1)
            self.assertEqual(audit.main([tmp]), 1)

    def test_respects_explicit_lint_ignore_comments(self):
        with tempfile.TemporaryDirectory() as tmp:
            sample = Path(tmp) / "ExemptSampleView.swift"
            sample.write_text(
                """
                import SwiftUI
                struct ExemptSampleView: View {
                    let size: CGFloat = 32
                    var body: some View {
                        Text("AB")
                            .font(.system(size: size * 0.42, weight: .semibold)) // swiftlint:disable:this fixed_system_font
                            .clipShape(RoundedRectangle(cornerRadius: size * 0.225, style: .continuous)) // swiftlint:disable:this hardcoded_corner_radius
                    }
                }
                """,
                encoding="utf-8",
            )
            result = audit.audit_directory(Path(tmp))
            self.assertEqual(result.violations, [])

    def test_shared_primitives_adopted_and_registered_in_pbxproj(self):
        design_dir = ROOT / "SpontraApp" / "DesignSystem"
        pbxproj = (ROOT / "SpontraApp.xcodeproj" / "project.pbxproj").read_text(encoding="utf-8")
        for swift_file in sorted(design_dir.glob("*.swift")):
            self.assertIn(f"/* {swift_file.name} */", pbxproj)
            self.assertIn(f"/* {swift_file.name} in Sources */", pbxproj)

        views_dir = ROOT / "SpontraApp" / "Views"
        for tab_view in ("ValuationStageView.swift", "WorkspaceSidebar.swift", "TechnicalPriceChart.swift"):
            self.assertIn("SpontraTabSwitcher", (views_dir / tab_view).read_text(encoding="utf-8"))

        for cta_view in ("ValuationStageView.swift", "CompanyBusinessMapStageView.swift"):
            self.assertIn("SpontraPromptCTA", (views_dir / cta_view).read_text(encoding="utf-8"))

        self.assertIn(
            "DesignTokens.Layout.sheetFieldRadius",
            (views_dir / "InvestmentProfileEditorSheet.swift").read_text(encoding="utf-8"),
        )
        self.assertIn(
            ".scaledFont(",
            (views_dir / "HomeScheduledTasksView.swift").read_text(encoding="utf-8"),
        )


if __name__ == "__main__":
    unittest.main()
