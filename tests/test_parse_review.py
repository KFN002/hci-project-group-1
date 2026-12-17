import unittest

from fastapi import HTTPException

from document_reviewer.review_context import parse_review


class ParseReviewTests(unittest.TestCase):
    def test_exact_final_line_is_parsed_and_removed(self):
        self.assertEqual(parse_review("Summary text.\nCONFIDENCE_SCORE: 85"), ("Summary text.", "85"))

    def test_review_without_a_score_is_unchanged(self):
        self.assertEqual(parse_review("Summary text."), ("Summary text.", None))

    def test_markdown_decoration_and_percent_sign_are_accepted(self):
        for line in (
            "**CONFIDENCE_SCORE:** 85",
            "**Confidence Score:** **85%**",
            "- **CONFIDENCE_SCORE:** `85/100`",
            "**CONFIDENCE_SCORE: 85**",
            "CONFIDENCE_SCORE: 85%",
            "_CONFIDENCE_SCORE_: 85",
            "Confidence score: 85/100",
            "`CONFIDENCE_SCORE`: 85%",
            "`CONFIDENCE_SCORE: 85`",
            "## CONFIDENCE_SCORE: 85",
            "- CONFIDENCE_SCORE: 85",
            "* CONFIDENCE_SCORE: 85",
            "- **CONFIDENCE_SCORE:** 85/100.",
            "> CONFIDENCE_SCORE: 85",
            "CONFIDENCE_SCORE: 85.",
        ):
            with self.subTest(line=line):
                self.assertEqual(parse_review(f"Summary text.\n\n{line}"), ("Summary text.", "85"))

    def test_score_before_the_sources_list_does_not_leak_into_the_summary(self):
        summary, score = parse_review(
            "Summary text.\n\nCONFIDENCE_SCORE: 70\n\n## Sources\n[1] report.txt"
        )
        self.assertEqual(score, "70")
        self.assertNotIn("CONFIDENCE", summary)
        self.assertEqual(summary, "Summary text.\n\n## Sources\n[1] report.txt")

    def test_invalid_score_is_removed_but_not_reported(self):
        for value in ("high", "101", "-5", "8.5"):
            with self.subTest(value=value):
                self.assertEqual(parse_review(f"Summary text.\nCONFIDENCE_SCORE: {value}"), ("Summary text.", None))

    def test_the_last_score_wins_and_every_label_line_is_removed(self):
        self.assertEqual(
            parse_review("CONFIDENCE_SCORE: 10\nSummary text.\nCONFIDENCE_SCORE: 90"),
            ("Summary text.", "90"),
        )

    def test_prose_mentioning_confidence_is_kept(self):
        text = "The auditor's confidence score: 85 was disputed."
        self.assertEqual(parse_review(text), (text, None))

    def test_review_containing_only_a_score_is_rejected(self):
        with self.assertRaises(HTTPException) as caught:
            parse_review("CONFIDENCE_SCORE: 85")
        self.assertEqual(caught.exception.status_code, 502)


if __name__ == "__main__":
    unittest.main()
