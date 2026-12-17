import asyncio
import io
import json
import os
import unittest
from threading import Event
from urllib.error import HTTPError, URLError
from unittest.mock import patch

from docx import Document
from pypdf import PdfWriter
from pypdf.generic import DecodedStreamObject, DictionaryObject, NameObject

from document_reviewer.main import ReviewRequestLimits, app


async def request(path, method="GET", body=b"", content_type=None, *, streamed=False, asgi_app=app):
    headers = [(b"host", b"testserver")]
    if not streamed:
        headers.append((b"content-length", str(len(body)).encode()))
    if content_type:
        headers.append((b"content-type", content_type.encode()))
    scope = {
        "type": "http",
        "asgi": {"version": "3.0", "spec_version": "2.4"},
        "http_version": "1.1",
        "scheme": "http",
        "method": method,
        "path": path,
        "raw_path": path.encode(),
        "root_path": "",
        "query_string": b"",
        "headers": headers,
        "client": ("127.0.0.1", 50000),
        "server": ("testserver", 80),
    }
    messages = []
    incoming = asyncio.Queue()
    if streamed:
        halfway = len(body) // 2
        incoming.put_nowait({"type": "http.request", "body": body[:halfway], "more_body": True})
        body = body[halfway:]
    incoming.put_nowait({"type": "http.request", "body": body, "more_body": False})

    async def send(message):
        messages.append(message)

    await asyncio.wait_for(asgi_app(scope, incoming.get, send), timeout=5)
    content = b"".join(message["body"] for message in messages if "body" in message)
    return messages[0]["status"], content


async def post_form(path, *, files=(), fields=None, **request_options):
    boundary = b"review-test-boundary"
    parts = []
    for name, value in (fields or {}).items():
        parts.append(f'Content-Disposition: form-data; name="{name}"\r\n\r\n'.encode() + value.encode())
    for filename, content in files:
        parts.append(
            f'Content-Disposition: form-data; name="files"; filename="{filename}"\r\n'
            "Content-Type: application/octet-stream\r\n\r\n".encode() + content
        )
    delimiter = b"--" + boundary
    body = b"".join(delimiter + b"\r\n" + part + b"\r\n" for part in parts) + delimiter + b"--\r\n"
    status, content = await request(
        path, method="POST", body=body, content_type=f"multipart/form-data; boundary={boundary.decode()}",
        **request_options,
    )
    return status, json.loads(content)


def searchable_pdf():
    writer = PdfWriter()
    page = writer.add_blank_page(width=200, height=200)
    page[NameObject("/Resources")] = DictionaryObject({
        NameObject("/Font"): DictionaryObject({
            NameObject("/F1"): DictionaryObject({
                NameObject("/Type"): NameObject("/Font"),
                NameObject("/Subtype"): NameObject("/Type1"),
                NameObject("/BaseFont"): NameObject("/Helvetica"),
            }),
        }),
    })
    contents = DecodedStreamObject()
    contents.set_data(b"BT /F1 12 Tf 12 96 Td (The PDF has searchable text.) Tj ET")
    page[NameObject("/Contents")] = contents
    result = io.BytesIO()
    writer.write(result)
    return result.getvalue()


class ReviewApiTests(unittest.IsolatedAsyncioTestCase):
    def setUp(self):
        self.enterContext(patch.dict(os.environ, {
            "OLLAMA_URL": "http://ollama.test",
            "OLLAMA_MODEL": "review-test:latest",
        }))
        self.generated = []
        self.generate_response = json.dumps({"response": "# Example review"}).encode()
        self.installed_models = [{"name": "review-test:latest"}]
        self.provider = self.enterContext(patch("urllib.request.urlopen", side_effect=self.ollama))

    def ollama(self, outgoing, *args, **kwargs):
        url = getattr(outgoing, "full_url", outgoing)
        if url.endswith("/api/tags"):
            return io.BytesIO(json.dumps({"models": self.installed_models}).encode())
        self.assertTrue(url.endswith("/api/generate"), url)
        self.generated.append(json.loads(outgoing.data))
        return io.BytesIO(self.generate_response)

    async def test_app_and_assets_available_without_model(self):
        self.provider.side_effect = URLError("unavailable")
        for path, marker in (
            ("/", b"Document Reviewer"),
            ("/health", b"ok"),
            ("/scripts/index.js", b"import"),
            ("/styles/index.css", b":root"),
        ):
            with self.subTest(path=path):
                status, content = await request(path)
                self.assertEqual(status, 200)
                self.assertIn(marker, content)
        self.provider.assert_not_called()
        status, _ = await request("/ready")
        self.assertEqual(status, 503)

    async def test_reports_active_model_and_readiness(self):
        status, content = await request("/api/config")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(content)["model"], "review-test:latest")
        status, content = await request("/ready")
        self.assertEqual(status, 200)
        self.assertEqual(json.loads(content)["model"], "review-test:latest")
        self.installed_models = [{"name": "other-model:latest"}]
        status, _ = await request("/ready")
        self.assertEqual(status, 503)

    async def test_model_choices_report_only_available_supported_models(self):
        self.installed_models = [
            {"name": "qwen2.5:latest"},
            {"model": "gemma2:latest"},
            {"name": "unlisted:latest"},
            {"name": "review-test:latest"},
        ]
        status, content = await request("/api/models")

        self.assertEqual(status, 200)
        choices = json.loads(content)
        self.assertEqual(choices["default_model"], "review-test:latest")
        self.assertIn("llama3.2", choices["supported_models"])
        self.assertCountEqual(choices["models"], ["qwen2.5", "gemma2", "review-test:latest"])

    async def test_selected_model_is_used_for_initial_and_follow_up_reviews(self):
        status, first = await post_form(
            "/api/reviews", files=[("notes.txt", b"A detail.")], fields={"model": "qwen2.5"},
        )
        self.assertEqual(status, 200, first)
        self.assertEqual(first["model"], "qwen2.5")
        self.assertEqual(self.generated[-1]["model"], "qwen2.5")

        status, followup = await post_form("/api/reviews/followup", fields={
            "prompt": "Make the result shorter.",
            "summary": first["summary"],
            "model": "gemma2",
        })
        self.assertEqual(status, 200, followup)
        self.assertEqual(followup["model"], "gemma2")
        self.assertEqual(self.generated[-1]["model"], "gemma2")

        status, _ = await post_form(
            "/api/reviews", files=[("notes.txt", b"A detail.")], fields={"model": "unlisted"},
        )
        self.assertEqual(status, 400)
        self.assertEqual(len(self.generated), 2)

    async def test_all_invalid_and_unsupported_uploads_skip_inference(self):
        for filename, content, expected in (
            ("unsupported.csv", b"col,data", 415),
            ("empty.txt", b" \n", 422),
            ("broken.pdf", b"Not a PDF.", 422),
        ):
            with self.subTest(filename=filename):
                status, result = await post_form("/api/reviews", files=[(filename, content)])
                self.assertEqual(status, expected)
                self.assertIn("detail", result)
        self.provider.assert_not_called()

    async def test_upload_limit_checks_declared_and_streamed_body_size(self):
        with patch("document_reviewer.main.MAX_UPLOAD_BYTES", 256):
            for streamed in (False, True):
                with self.subTest(streamed=streamed):
                    status, result = await post_form(
                        "/api/reviews", files=[("notes.txt", b"Brief note. " * 20)], streamed=streamed,
                    )
                    self.assertEqual(status, 413)
                    self.assertIn("upload limit", result["detail"])
        self.provider.assert_not_called()

    async def test_busy_review_leaves_health_responsive_and_releases_capacity(self):
        started = Event()
        release = Event()

        def delayed_model(outgoing, *args, **kwargs):
            started.set()
            release.wait(timeout=3)
            return self.ollama(outgoing, *args, **kwargs)

        self.provider.side_effect = delayed_model
        with patch.dict(os.environ, {"MAX_CONCURRENT_REVIEWS": "1"}):
            limited_app = ReviewRequestLimits(app)
        upload = {"files": [("notes.txt", b"A detail.")], "asgi_app": limited_app}
        first = asyncio.create_task(post_form("/api/reviews", **upload))
        try:
            self.assertTrue(await asyncio.to_thread(started.wait, 2))
            self.assertEqual((await request("/health", asgi_app=limited_app))[0], 200)
            self.assertEqual((await post_form("/api/reviews", **upload))[0], 429)
        finally:
            release.set()
            first_status, _ = await first
        self.assertEqual(first_status, 200)
        self.assertEqual((await post_form("/api/reviews", **upload))[0], 200)

    async def test_review_keeps_later_source_and_reports_missing_text(self):
        blank_pdf = io.BytesIO()
        writer = PdfWriter()
        writer.add_blank_page(width=100, height=100)
        writer.write(blank_pdf)
        status, result = await post_form("/api/reviews", files=[
            ("notes.txt", b"Early detail. " * 7_000),
            ("notes.txt", b"Late unique evidence."),
            ("blank.pdf", blank_pdf.getvalue()),
        ])
        self.assertEqual(status, 200, result)
        self.assertIsNone(result["confidence"])
        self.assertEqual([source["id"] for source in result["source_texts"]], ["1", "2", "3"])
        self.assertIn("Early detail.", self.generated[0]["prompt"])
        self.assertIn("Late unique evidence.", self.generated[0]["prompt"])
        self.assertEqual(
            {item["id"]: item["status"] for item in result["source_coverage"]},
            {"1": "partial", "2": "included", "3": "no_text"},
        )

    async def test_follow_up_reuses_source_ids_and_does_not_invent_confidence(self):
        status, result = await post_form("/api/reviews/followup", fields={
            "summary": "# Previous\nOriginal text.",
            "prompt": "Make the result shorter.",
            "sources": json.dumps([
                {"id": "1", "filename": "long.txt", "text": "Early material. " * 7_000},
                {"id": "2", "filename": "short.txt", "text": "A late detail."},
            ]),
        })
        self.assertEqual(status, 200, result)
        self.assertIsNone(result["confidence"])
        self.assertEqual(result["response"], "# Example review")
        self.assertIn("A late detail.", self.generated[0]["prompt"])
        self.assertIn("Make the result shorter.", self.generated[0]["prompt"])
        self.assertEqual([item["id"] for item in result["source_coverage"]], ["1", "2"])

    async def test_searchable_pdf_and_docx_keep_their_source_text(self):
        document = Document()
        document.add_paragraph("Before the table.")
        table = document.add_table(rows=1, cols=2)
        table.cell(0, 0).text = "Year"
        table.cell(0, 1).text = "2026"
        document.add_paragraph("After the table.")
        docx = io.BytesIO()
        document.save(docx)

        status, result = await post_form("/api/reviews", files=[
            ("archive/report.pdf", searchable_pdf()),
            ("current/report.docx", docx.getvalue()),
        ])

        self.assertEqual(status, 200, result)
        self.assertEqual(
            [source["filename"] for source in result["source_texts"]],
            ["archive/report.pdf", "current/report.docx"],
        )
        self.assertEqual(result["source_texts"][0]["text"], "The PDF has searchable text.")
        self.assertEqual(result["source_texts"][1]["text"], "Before the table.\nYear | 2026\nAfter the table.")

    async def test_utf16_text_files_and_exact_bom_boundary_extract_cleanly(self):
        utf16_le = "Revenue was 6.25 million.\r\nCosts fell 4.2%.".encode("utf-16-le")
        utf16_be = "Credit rating stayed BBB+.".encode("utf-16-be")
        padded_exact = b"\xef\xbb\xbf" + (b"a" * (32 * 1024)) + b"\n"

        status, result = await post_form("/api/reviews", files=[
            ("le.txt", b"\xff\xfe" + utf16_le),
            ("be.txt", b"\xfe\xff" + utf16_be),
            ("exact.txt", padded_exact),
        ])

        self.assertEqual(status, 200, result)
        self.assertEqual(result["source_texts"][0]["text"], "Revenue was 6.25 million.\nCosts fell 4.2%.")
        self.assertEqual(result["source_texts"][1]["text"], "Credit rating stayed BBB+.")
        self.assertFalse(result["source_texts"][2]["extraction_truncated"])
        self.assertEqual(len(result["source_texts"][2]["text"]), 32 * 1024)

    async def test_blank_optional_numeric_env_vars_fall_back_to_defaults(self):
        with patch.dict(os.environ, {"OLLAMA_TIMEOUT": "   ", "OLLAMA_CONTEXT_WINDOW": ""}):
            status, content = await request("/api/config")
            self.assertEqual(status, 200)
            self.assertEqual(json.loads(content)["model"], "review-test:latest")
        with patch.dict(os.environ, {"OLLAMA_TIMEOUT": "0"}):
            with self.assertRaises(ValueError):
                await request("/ready")

    async def test_provider_errors_have_clear_http_statuses(self):
        for payload in (b"invalid JSON", b'{"response": null}', b'{"response": " "}'):
            with self.subTest(payload=payload):
                self.generate_response = payload
                status, result = await post_form("/api/reviews", files=[("notes.txt", b"A detail.")])
                self.assertEqual(status, 502)
                self.assertIn("detail", result)
        for error, expected in (
            (URLError("unavailable"), 502),
            (TimeoutError(), 504),
            (HTTPError("http://ollama.test/api/generate", 404, "model missing", {}, None), 503),
        ):
            with self.subTest(expected=expected):
                self.provider.side_effect = error
                status, result = await post_form("/api/reviews", files=[("notes.txt", b"A detail.")])
                self.assertEqual(status, expected)
                self.assertIn("detail", result)
