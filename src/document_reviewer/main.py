"""Entry point for the Document Reviewer web application."""

import os
from pathlib import Path
from threading import BoundedSemaphore

import uvicorn
from fastapi import FastAPI, File, Form, HTTPException, UploadFile
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import FileResponse, HTMLResponse, JSONResponse
from fastapi.staticfiles import StaticFiles
from starlette.types import ASGIApp, Message, Receive, Scope, Send

from .documents import (
    MAX_FILE_BYTES,
    MAX_FILES,
    MAX_FOLLOWUP_BYTES,
    MAX_PDF_PAGES,
    MAX_SOURCE_BYTES,
    MAX_UPLOAD_BYTES,
    SUPPORTED_EXTENSIONS,
    display_filename,
    extract_source,
    followup_sources,
)
from .ollama import Ollama, positive_int
from .review_context import build_context, parse_review


class ReviewRequestLimits:
    """Bound review uploads and concurrent work before reading multipart data."""

    def __init__(self, app: ASGIApp) -> None:
        self.app = app
        self.slots = BoundedSemaphore(positive_int("MAX_CONCURRENT_REVIEWS", 2))

    async def __call__(self, scope: Scope, receive: Receive, send: Send) -> None:
        if scope["type"] != "http" or scope["method"] != "POST":
            await self.app(scope, receive, send)
            return
        path = scope["path"].removeprefix(scope.get("root_path", "")).rstrip("/")
        limits = {"/api/reviews": MAX_UPLOAD_BYTES, "/api/reviews/followup": MAX_FOLLOWUP_BYTES}
        limit = limits.get(path)
        if limit is None:
            await self.app(scope, receive, send)
            return

        size_error = "The review request exceeds the upload limit."
        for name, value in scope["headers"]:
            if name == b"content-length":
                try:
                    declared_size = int(value)
                except ValueError:
                    declared_size = -1
                if declared_size < 0:
                    await JSONResponse({"detail": "Invalid Content-Length."}, status_code=400)(scope, receive, send)
                    return
                if declared_size > limit:
                    await JSONResponse({"detail": size_error}, status_code=413)(scope, receive, send)
                    return
        if not self.slots.acquire(blocking=False):
            response = JSONResponse(
                {"detail": "The review service is busy. Wait for another review to finish and retry."},
                status_code=429,
                headers={"Retry-After": "5"},
            )
            await response(scope, receive, send)
            return

        received = 0

        async def limited_receive() -> Message:
            nonlocal received
            message = await receive()
            if message["type"] == "http.request":
                received += len(message.get("body", b""))
                if received > limit:
                    raise HTTPException(413, size_error)
            return message

        try:
            await self.app(scope, limited_receive, send)
        finally:
            self.slots.release()


static_root = Path(__file__).resolve().parent.parent
app = FastAPI(title="Document Reviewer", version="0.1.0")
app.add_middleware(ReviewRequestLimits)
app.mount("/styles", StaticFiles(directory=static_root / "styles"), name="styles")
app.mount("/scripts", StaticFiles(directory=static_root / "scripts"), name="scripts")
app.mount("/assets", StaticFiles(directory=static_root / "assets"), name="assets")


@app.get("/", response_class=HTMLResponse)
async def read_root() -> FileResponse:
    return FileResponse(static_root / "views" / "index.html", media_type="text/html")


@app.get("/health")
async def health_check() -> dict[str, str]:
    return {"status": "ok"}


@app.get("/ready")
async def readiness() -> dict[str, str]:
    ollama = Ollama.from_environment()
    try:
        model_ready = await run_in_threadpool(ollama.model_ready)
    except HTTPException as exc:
        raise HTTPException(503, "Ollama is unavailable or not ready.") from exc
    if not model_ready:
        raise HTTPException(503, f"The configured Ollama model '{ollama.model}' is not installed.")
    return {"status": "ready", "model": ollama.model}


@app.get("/api/config")
async def review_config() -> dict[str, object]:
    return {
        "model": Ollama.from_environment().model,
        "supported_extensions": SUPPORTED_EXTENSIONS,
        "max_file_bytes": MAX_FILE_BYTES,
        "max_upload_bytes": MAX_UPLOAD_BYTES,
        "max_files": MAX_FILES,
        "max_source_bytes": MAX_SOURCE_BYTES,
        "max_pdf_pages": MAX_PDF_PAGES,
        "max_followup_bytes": MAX_FOLLOWUP_BYTES,
    }


@app.get("/api/models")
async def list_models() -> dict[str, object]:
    ollama = Ollama.from_environment()
    try:
        available = await run_in_threadpool(ollama.available_models)
    except HTTPException as exc:
        raise HTTPException(503, "Ollama is unavailable or did not return its installed models.") from exc
    return {
        "default_model": ollama.model,
        "supported_models": ollama.supported_models(),
        "models": available,
    }


@app.post("/api/reviews")
async def create_review(
    files: list[UploadFile] = File(...),
    project_name: str = Form("Project"),
    initial_prompt: str = Form(""),
    user_context: str = Form(""),
    model: str | None = Form(None),
) -> dict[str, object]:
    if len(files) > MAX_FILES:
        raise HTTPException(413, f"A review can include up to {MAX_FILES} files.")

    for uploaded in files:
        filename = display_filename(uploaded.filename or "document")
        if Path(uploaded.filename or "").suffix.lower() not in SUPPORTED_EXTENSIONS:
            raise HTTPException(415, f"{filename} is not a supported file type.")
        if uploaded.size is not None and uploaded.size > MAX_FILE_BYTES:
            raise HTTPException(413, f"{filename} exceeds the 25 MiB per-file limit.")

    ollama = Ollama.from_environment().for_review(model)
    sources = []
    for index, uploaded in enumerate(files, start=1):
        sources.append(await run_in_threadpool(
            extract_source, str(index), uploaded.filename or "document", uploaded.file,
        ))
    if not any(source.text.strip() for source in sources):
        if any(source.extraction_truncated for source in sources):
            raise HTTPException(422, "No document text could be extracted within the processing limits.")
        raise HTTPException(422, "No document text could be extracted. Use documents that contain text or spreadsheet values.")

    context = build_context(ollama, sources, project_name, initial_prompt, user_context)
    output, output_truncated = await run_in_threadpool(ollama.generate, context.prompt)
    summary, confidence = parse_review(output)
    return {
        "filename": "Summary.md",
        "summary": summary,
        "model": ollama.model,
        "confidence": confidence,
        "source_texts": [source.as_response() for source in sources],
        **context.metadata(output_truncated),
    }


@app.post("/api/reviews/followup")
async def follow_up_review(
    prompt: str = Form(...),
    summary: str = Form(...),
    project_name: str = Form("Project"),
    source_catalog: str = Form(""),
    user_context: str = Form(""),
    sources: str = Form(""),
    model: str | None = Form(None),
) -> dict[str, object]:
    if not prompt.strip() or not summary.strip():
        raise HTTPException(422, "Enter a follow-up request and provide an existing summary.")
    ollama = Ollama.from_environment().for_review(model)
    documents = followup_sources(sources, source_catalog)
    context = build_context(ollama, documents, project_name, prompt, user_context, previous_summary=summary)
    output, output_truncated = await run_in_threadpool(ollama.generate, context.prompt)
    response, confidence = parse_review(output)
    return {
        "response": response,
        "model": ollama.model,
        "confidence": confidence,
        **context.metadata(output_truncated),
    }


def main() -> None:
    host = os.getenv("HOST", "127.0.0.1")
    port = int(os.getenv("PORT", "8000"))
    reload = os.getenv("RELOAD", "true").lower() == "true"
    uvicorn.run("document_reviewer.main:app", host=host, port=port, reload=reload)
