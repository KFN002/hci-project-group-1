import json
import re
from collections.abc import Iterable, Iterator
from contextlib import closing
from dataclasses import asdict, dataclass
from io import SEEK_END, TextIOWrapper
from itertools import chain, islice
from pathlib import Path
from typing import BinaryIO
from zipfile import ZipFile

from docx import Document
from docx.text.paragraph import Paragraph
from fastapi import HTTPException
from openpyxl import load_workbook
from openpyxl.utils import get_column_letter
from pptx import Presentation
from pptx.shapes.base import BaseShape
from pptx.shapes.group import GroupShape
from pptx.slide import Slide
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
MAX_XLSX_SHEETS = 32
MAX_XLSX_ROWS = 10_000
MAX_XLSX_COLUMNS = 128
MAX_XLSX_CELLS = 100_000
MAX_PPTX_SLIDES = 200
MAX_PPTX_ITEMS = 20_000
SUPPORTED_EXTENSIONS = (".txt", ".pdf", ".docx", ".doc", ".xlsx", ".pptx")
OFFICE_EXTENSIONS = (".docx", ".xlsx", ".pptx")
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
    if extension in OFFICE_EXTENSIONS:
        check_office_archive(extension, stream)

    if extension == ".txt":
        return extract_plain_text(stream)
    if extension == ".pdf":
        reader = PdfReader(stream)
        page_count = len(reader.pages)
        text, truncated = collect_text(
            reader.pages[index].extract_text() or ""
            for index in range(min(page_count, MAX_PDF_PAGES))
        )
        return text, truncated or page_count > MAX_PDF_PAGES
    if extension == ".docx":
        return collect_text(word_lines(stream))
    if extension == ".doc":
        # Legacy binary Word support retains printable ASCII runs on a best-effort basis.
        return collect_text(
            match.group().decode("ascii") for match in re.finditer(rb"[ -~]{20,}", stream.read())
        )
    if extension == ".xlsx":
        return extract_spreadsheet(stream)
    if extension == ".pptx":
        return extract_presentation(stream)
    raise HTTPException(415, f"Unsupported file type: {extension or 'no extension'}.")


def extract_plain_text(stream: BinaryIO) -> tuple[str, bool]:
    bom = stream.read(4)
    stream.seek(0)
    utf16 = bom.startswith((b"\xff\xfe", b"\xfe\xff")) and not bom.startswith(b"\xff\xfe\x00\x00")
    # Decode and normalize CRLF before counting bytes. Keep at most one character
    # per UTF-8 byte and check for meaningful content past any trailing whitespace.
    reader = TextIOWrapper(stream, encoding="utf-16" if utf16 else "utf-8-sig", errors="replace")
    text = ""
    truncated = False
    try:
        while chunk := reader.read(MAX_SOURCE_BYTES):
            chunk = CONTROL_CHARACTERS.sub(" ", chunk)
            if not text:
                chunk = chunk.lstrip()
            remaining = MAX_SOURCE_BYTES - len(text)
            text += chunk[:remaining]
            if chunk[remaining:].strip():
                truncated = True
                break
    finally:
        reader.detach()  # The caller owns the upload stream.
    text = text.rstrip()
    prefix = utf8_prefix(text, MAX_SOURCE_BYTES)
    return prefix.rstrip(), truncated or len(prefix) < len(text)


def word_lines(stream: BinaryIO) -> Iterator[str]:
    document = Document(stream)
    blocks = (
        document.iter_inner_content() if hasattr(document, "iter_inner_content")
        else chain(document.paragraphs, document.tables)
    )
    for block in blocks:
        if isinstance(block, Paragraph):
            yield block.text
            continue
        for row in block.rows:
            # A horizontal merge repeats the same cell object for each column it spans.
            cells = [clean_text(cell.text) for cell in dict.fromkeys(row.cells)]
            if any(cells):
                yield " | ".join(cells)


def check_office_archive(extension: str, stream: BinaryIO) -> None:
    with ZipFile(stream) as archive:
        entries = archive.infolist()
        if len(entries) > MAX_OFFICE_PARTS or sum(entry.file_size for entry in entries) > MAX_OFFICE_BYTES:
            raise HTTPException(413, f"The expanded {extension[1:].upper()} exceeds the processing limit.")
    stream.seek(0)


@dataclass
class ExtractionBudget:
    remaining: int
    truncated: bool = False

    def consume(self, count: int = 1) -> bool:
        if count > self.remaining:
            self.truncated = True
            return False
        self.remaining -= count
        return True

    def clean_value(self, text: str) -> str:
        if len(text) > MAX_SOURCE_BYTES:
            self.truncated = True
            text = text[:MAX_SOURCE_BYTES]
        return clean_text(text)


def extract_spreadsheet(stream: BinaryIO) -> tuple[str, bool]:
    # Read values saved in the workbook. Uncached formulas and external workbook links are skipped.
    with closing(load_workbook(stream, read_only=True, data_only=True, keep_links=False)) as workbook:
        worksheets = workbook.worksheets
        budget = ExtractionBudget(MAX_XLSX_CELLS, len(worksheets) > MAX_XLSX_SHEETS)
        with closing(spreadsheet_lines(worksheets[:MAX_XLSX_SHEETS], budget)) as lines:
            text, truncated = collect_text(lines)
    return text, truncated or budget.truncated


def spreadsheet_lines(worksheets, budget: ExtractionBudget) -> Iterator[str]:
    for sheet in worksheets:
        # Some workbook producers write stale dimensions. Stream actual rows within our own limits.
        sheet.reset_dimensions()
        with closing(sheet.iter_rows(values_only=True)) as rows:
            heading_written = False
            for row_number, row in enumerate(rows, start=1):
                if row_number > MAX_XLSX_ROWS:
                    budget.truncated = True
                    break
                if len(row) > MAX_XLSX_COLUMNS:
                    budget.truncated = True
                # Read-only iteration pads up to the last cell in a row. Charge
                # that work even when only the first columns are extracted.
                if not budget.consume(max(1, len(row))):
                    return
                cells = row[:MAX_XLSX_COLUMNS]
                for column, value in enumerate(cells, start=1):
                    text = "" if value is None else budget.clean_value(str(value))
                    if not text:
                        continue
                    if not heading_written:
                        title = budget.clean_value(sheet.title).replace("\n", " ")
                        yield f"Sheet: {title}"
                        heading_written = True
                    yield f"Row {row_number}, column {get_column_letter(column)}: {text}"


def extract_presentation(stream: BinaryIO) -> tuple[str, bool]:
    slides = Presentation(stream).slides
    budget = ExtractionBudget(MAX_PPTX_ITEMS, len(slides) > MAX_PPTX_SLIDES)
    text, truncated = collect_text(presentation_lines(islice(slides, MAX_PPTX_SLIDES), budget))
    return text, truncated or budget.truncated


def presentation_lines(slides: Iterable[Slide], budget: ExtractionBudget) -> Iterator[str]:
    for slide_number, slide in enumerate(slides, start=1):
        lines = slide_lines(slide.shapes, budget)
        first_line = next(lines, None)
        if first_line is not None:
            yield f"Slide {slide_number}"
            yield first_line
            yield from lines


def slide_lines(shapes: Iterable[BaseShape], budget: ExtractionBudget) -> Iterator[str]:
    for shape in shapes:
        if not budget.consume():
            return
        if isinstance(shape, GroupShape):
            yield from slide_lines(shape.shapes, budget)
        elif shape.has_text_frame:
            for paragraph in shape.text_frame.paragraphs:
                if not budget.consume():
                    return
                text = budget.clean_value(paragraph.text)
                if text:
                    yield text
        elif shape.has_table:
            for row_number, row in enumerate(shape.table.rows, start=1):
                for column, cell in enumerate(row.cells, start=1):
                    if not budget.consume():
                        return
                    if not cell.is_spanned and (text := budget.clean_value(cell.text)):
                        yield f"Table row {row_number}, column {column}: {text}"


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


def catalog_entries(catalog: str) -> list[dict[str, str]]:
    headers = list(islice(CATALOG_HEADER.finditer(catalog), MAX_FILES + 1))
    if not headers:
        return [{"id": "1", "filename": "Source catalog", "text": catalog}] if catalog.strip() else []
    entries = []
    for index, header in enumerate(headers):
        end = headers[index + 1].start() if index + 1 < len(headers) else len(catalog)
        entries.append({"id": header[1], "filename": header[2], "text": catalog[header.end():end].strip()})
    return entries


def followup_sources(sources_json: str, legacy_catalog: str) -> list[Source]:
    if sources_json:
        try:
            entries = json.loads(sources_json)
        except (ValueError, RecursionError) as exc:
            raise HTTPException(422, "Invalid follow-up sources.") from exc
    else:
        entries = catalog_entries(legacy_catalog)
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
        if not sources_json and text == LEGACY_NO_TEXT:
            text = ""
        sources.append(limit_source(source_id, filename, text, truncated))
    return sources


def limit_source(source_id: str, filename: str, text: str, truncated: bool = False) -> Source:
    try:
        encoded = text.encode("utf-8")
    except UnicodeError as exc:
        raise HTTPException(422, "Follow-up source text must contain valid Unicode.") from exc
    return Source(
        source_id, display_filename(filename), encoded[:MAX_SOURCE_BYTES].decode("utf-8", errors="ignore"),
        truncated or len(encoded) > MAX_SOURCE_BYTES,
    )
