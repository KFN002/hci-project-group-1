import unittest
from io import BytesIO

from docx import Document

from document_reviewer.documents import MAX_SOURCE_BYTES, extract_source


class DocumentExtractionTests(unittest.TestCase):
    def test_windows_line_endings_do_not_consume_the_text_budget(self):
        text = "1234\r\n" * 6000 + "Last detail"
        for encoding in ("utf-8", "utf-8-sig", "utf-16"):
            with self.subTest(encoding=encoding):
                stream = BytesIO(text.encode(encoding))
                source = extract_source("1", "notes.txt", stream)
                self.assertFalse(stream.closed)
                self.assertEqual(source.text, text.replace("\r\n", "\n"))
                self.assertFalse(source.extraction_truncated)

    def test_exact_limit_ignores_whitespace_but_detects_later_content(self):
        text = "a" * MAX_SOURCE_BYTES
        padding = "\r\n" + " " * MAX_SOURCE_BYTES
        for encoding in ("utf-8-sig", "utf-16"):
            for suffix, truncated in (("\r\n", False), (padding, False), (padding + "b", True)):
                with self.subTest(encoding=encoding, suffix_length=len(suffix)):
                    stream = BytesIO((text + suffix).encode(encoding))
                    source = extract_source("1", "notes.txt", stream)
                    self.assertFalse(stream.closed)
                    self.assertEqual(source.text, text)
                    self.assertEqual(source.extraction_truncated, truncated)

    def test_utf8_limit_preserves_whole_characters_after_leading_whitespace(self):
        text = "a" * (MAX_SOURCE_BYTES - 1)
        stream = BytesIO((" " * MAX_SOURCE_BYTES + text + "€").encode("utf-16"))
        source = extract_source("1", "notes.txt", stream)
        self.assertEqual(source.text, text)
        self.assertTrue(source.extraction_truncated)

    def test_empty_word_table_does_not_create_evidence(self):
        document = Document()
        table = document.add_table(rows=2, cols=2)
        table.cell(0, 0).text = " \t"
        stream = BytesIO()
        document.save(stream)
        source = extract_source("1", "empty.docx", stream)
        self.assertEqual(source.text, "")
        self.assertFalse(source.extraction_truncated)

    def test_word_table_keeps_distinct_equal_values_and_merged_heading_once(self):
        document = Document()
        document.add_paragraph("Before")
        table = document.add_table(rows=3, cols=2)
        table.cell(0, 0).merge(table.cell(0, 1)).text = "Budget"
        table.cell(2, 0).text = "$10"
        table.cell(2, 1).text = "$10"
        document.add_paragraph("After")
        stream = BytesIO()
        document.save(stream)
        source = extract_source("1", "table.docx", stream)
        self.assertEqual(source.text, "Before\nBudget\n$10 | $10\nAfter")
