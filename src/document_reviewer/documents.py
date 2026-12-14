import json
import re
from collections.abc import Iterable
from dataclasses import asdict, dataclass
from io import SEEK_END
from itertools import chain
from pathlib import Path
from typing import BinaryIO
from zipfile import ZipFile

from docx import Document
from docx.text.paragraph import Paragraph
from fastapi import HTTPException
from pypdf import PdfReader


MIB = 1024 * 1024
MAX_FILE_BYTES = 25 * MIB
MAX_UPLOAD_BYTES = 64 * MIB
MAX_FOLLOWUP_BYTES = 2 * MIB
MAX_FILES = 12
MAX_SOURCE_BYTES = 32 * 1024
MAX_PDF_PAGES = 200
MAX_OFFICE_PARTS = 4096
MAX_OFFICE_BYTES = 64 * MIB
SUPPORTED_EXTENSIONS = (".txt", ".pdf", ".docx", ".doc")
LEGACY_NO_TEXT = "[No extractable text found]"
CONTROL_CHARACTERS = re.compile(r"[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]")
CATALOG_HEADER = re.compile(r"^## Source \[([1-9][0-9]{0,5})\]: ([^\r\n]+)\r?$", re.MULTILINE)


@dataclass(frozen=True)
class Source:
    id: str
    filename: str
    text: str
    extraction_truncated: bool = False

    def as_response(self) -> dict[str, str | bool]:
        return asdict(self)


def utf8_prefix(text: str, size: int) -> str:
    if size <= 0:
        return ""
    return text.encode("utf-8", errors="replace")[:size].decode("utf-8", errors="ignore")


def display_filename(value: str) -> str:
    single_line = CONTROL_CHARACTERS.sub("", value.replace("\\", "/").replace("\n", " ").replace("\r", " "))
    return utf8_prefix(single_line, 256).strip() or "document"


def clean_text(text: str) -> str:
    text = text.replace("\r\n", "\n").replace("\r", "\n")
    return CONTROL_CHARACTERS.sub(" ", text).strip()


def extract_source(source_id: str, filename: str, stream: BinaryIO) -> Source:
    extension = Path(filename).suffix.lower()
    display = display_filename(filename)
    if stream.seek(0, SEEK_END) > MAX_FILE_BYTES:
        raise HTTPException(413, f"{display} exceeds the 25 MiB per-file limit.")
    stream.seek(0)
    try:
        text, truncated = _extract_text(extension, stream)
    except HTTPException:
        raise
    except Exception as exc:
        raise HTTPException(422, f"Could not read {display}. Check that the file opens and is unencrypted.") from exc
    return Source(source_id, display, text, truncated)


def _extract_text(extension: str, stream: BinaryIO) -> tuple[str, bool]:
    if extension == ".txt":
        # Leading UTF-8 or UTF-16 BOMs are common in text files exported by Windows applications.
        bom = stream.read(4)
        stream.seek(0)
        if bom.startswith((b"\xff\xfe", b"\xfe\xff")) and not bom.startswith((b"\xff\xfe\x00\x00", b"\x00\x00\xfe\xff")):
            data = stream.read(MAX_SOURCE_BYTES * 2 + 4)
            more = bool(stream.read(1))
            text = clean_text(data.decode("utf-16", errors="replace"))
        else:
            data = stream.read(MAX_SOURCE_BYTES + 4)
            more = bool(stream.read(1))
            text = clean_text(data.decode("utf-8-sig", errors="replace"))
        prefix = utf8_prefix(text, MAX_SOURCE_BYTES)
        return prefix, len(prefix) < len(text) or more
    if extension == ".pdf":
        reader = PdfReader(stream)
        page_count = len(reader.pages)
        text, truncated = collect_text(
            reader.pages[index].extract_text() or ""
            for index in range(min(page_count, MAX_PDF_PAGES))
        )
        return text, truncated or page_count > MAX_PDF_PAGES
    if extension == ".docx":
        with ZipFile(stream) as archive:
            entries = archive.infolist()
            if len(entries) > MAX_OFFICE_PARTS or sum(entry.file_size for entry in entries) > MAX_OFFICE_BYTES:
                raise HTTPException(413, "The expanded DOCX exceeds the processing limit.")
        stream.seek(0)
        document = Document(stream)
        blocks = (
            document.iter_inner_content() if hasattr(document, "iter_inner_content")
            else chain(document.paragraphs, document.tables)
        )
        return collect_text(
            block.text if isinstance(block, Paragraph) else "\n".join(
                " | ".join(cell.text for cell in row.cells) for row in block.rows
            )
            for block in blocks
        )
    if extension == ".doc":
        # Legacy binary Word support retains printable ASCII runs on a best-effort basis.
        return collect_text(
            match.group().decode("ascii") for match in re.finditer(rb"[ -~]{20,}", stream.read())
        )
    raise HTTPException(415, f"Unsupported file type: {extension or 'no extension'}.")


def collect_text(parts: Iterable[str]) -> tuple[str, bool]:
    retained: list[str] = []
    remaining = MAX_SOURCE_BYTES
    for part in parts:
        part = clean_text(part)
        if not part:
            continue
        if retained:
            part = f"\n{part}"
        prefix = utf8_prefix(part, remaining)
        if len(prefix) < len(part):
            retained.append(prefix)
            return "".join(retained).rstrip(), True
        remaining -= len(prefix.encode("utf-8"))
        retained.append(prefix)
    return "".join(retained), False


def followup_sources(sources_json: str, legacy_catalog: str) -> list[Source]:
    if not sources_json:
        headers = list(CATALOG_HEADER.finditer(legacy_catalog))
        if not headers:
            return [limit_source("1", "Source catalog", legacy_catalog)] if legacy_catalog.strip() else []
        return [
            limit_source(header[1], header[2], legacy_catalog[
                header.end():headers[index + 1].start() if index + 1 < len(headers) else len(legacy_catalog)
            ].strip())
            for index, header in enumerate(headers[:MAX_FILES])
        ]
    try:
        entries = json.loads(sources_json)
    except (ValueError, RecursionError) as exc:
        raise HTTPException(422, "Invalid follow-up sources.") from exc
    if not isinstance(entries, list):
        raise HTTPException(422, "Follow-up sources must be a list.")
    if len(entries) > MAX_FILES:
        raise HTTPException(413, f"A review can include up to {MAX_FILES} sources.")
    sources: list[Source] = []
    seen: set[str] = set()
    for entry in entries:
        if not isinstance(entry, dict):
            raise HTTPException(422, "Invalid follow-up source.")
        source_id = entry.get("id")
        filename = entry.get("filename")
        text = entry.get("text")
        truncated = entry.get("extraction_truncated", False)
        if (not isinstance(source_id, str) or not re.fullmatch(r"[1-9][0-9]{0,5}", source_id)
                or source_id in seen or not isinstance(filename, str)
                or not isinstance(text, str) or not isinstance(truncated, bool)):
            raise HTTPException(422, "Follow-up sources must contain unique numeric IDs, filenames and text.")
        seen.add(source_id)
        sources.append(limit_source(source_id, filename, text, truncated))
    return sources


def limit_source(source_id: str, filename: str, text: str, truncated: bool = False) -> Source:
    if text == LEGACY_NO_TEXT:
        text = ""
    try:
        encoded = text.encode("utf-8")
    except UnicodeError as exc:
        raise HTTPException(422, "Follow-up source text must contain valid Unicode.") from exc
    return Source(
        source_id, display_filename(filename), encoded[:MAX_SOURCE_BYTES].decode("utf-8", errors="ignore"),
        truncated or len(encoded) > MAX_SOURCE_BYTES,
    )
