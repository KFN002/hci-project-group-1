import json
import os
from dataclasses import dataclass, replace
from http.client import HTTPException as HTTPClientError
from urllib import request
from urllib.error import HTTPError, URLError

from fastapi import HTTPException


MAX_RESPONSE_BYTES = 1024 * 1024
BUILTIN_MODELS = ("llama3.2", "qwen2.5", "gemma2")


def positive_int(name: str, default: int) -> int:
    raw = os.getenv(name)
    value = int(raw.strip() if raw and raw.strip() else str(default))
    if value < 1:
        raise ValueError(f"{name} must be a positive integer")
    return value


@dataclass(frozen=True)
class Ollama:
    url: str
    model: str
    context_window: int
    output_tokens: int
    timeout: int

    @classmethod
    def from_environment(cls) -> "Ollama":
        return cls(
            url=os.getenv("OLLAMA_URL", "http://127.0.0.1:11434").rstrip("/"),
            model=os.getenv("OLLAMA_MODEL", BUILTIN_MODELS[0]),
            context_window=positive_int("OLLAMA_CONTEXT_WINDOW", 8192),
            output_tokens=positive_int("OLLAMA_MAX_OUTPUT_TOKENS", 1536),
            timeout=positive_int("OLLAMA_TIMEOUT", 180),
        )

    def supported_models(self) -> tuple[str, ...]:
        models = {}
        for choice in (self.model, *BUILTIN_MODELS):
            models.setdefault(model_name(choice), choice)
        return tuple(models.values())

    def for_review(self, selected: str | None) -> "Ollama":
        if not selected:
            return self
        supported = self.supported_models()
        requested = model_name(selected)
        for choice in supported:
            if model_name(choice) == requested:
                return replace(self, model=choice)
        raise HTTPException(400, f"Choose a supported model: {', '.join(supported)}.")

    def generate(self, prompt: str) -> tuple[str, bool]:
        result = self._request("/api/generate", timeout=self.timeout, payload={
            "model": self.model,
            "prompt": prompt,
            "stream": False,
            "options": {"num_ctx": self.context_window, "num_predict": self.output_tokens},
        })
        summary = result.get("response")
        if not isinstance(summary, str) or not summary.strip() or result.get("done") is False:
            raise HTTPException(502, "Ollama returned an empty or invalid review.")
        try:
            summary.encode("utf-8")
        except UnicodeError as exc:
            raise HTTPException(502, "Ollama returned an invalid review.") from exc
        return summary.strip(), result.get("done_reason") == "length"

    def model_ready(self) -> bool:
        return model_name(self.model) in self._installed_model_names()

    def available_models(self) -> list[str]:
        installed = self._installed_model_names()
        return [choice for choice in self.supported_models() if model_name(choice) in installed]

    def _installed_model_names(self) -> set[str]:
        result = self._request("/api/tags", timeout=min(3, self.timeout))
        models = result.get("models")
        if not isinstance(models, list):
            raise HTTPException(502, "Ollama returned an invalid model list.")
        installed: set[str] = set()
        for tag in models:
            if isinstance(tag, dict):
                name = model_name(tag.get("name")) or model_name(tag.get("model"))
                if name is not None:
                    installed.add(name)
        return installed

    def _request(
        self, path: str, *, timeout: int, payload: dict[str, object] | None = None,
    ) -> dict[str, object]:
        try:
            data = json.dumps(payload).encode("utf-8") if payload is not None else None
            api_request = request.Request(
                f"{self.url}{path}", data=data,
                headers={"Content-Type": "application/json"} if data is not None else {},
            )
            with request.urlopen(api_request, timeout=timeout) as response:
                body = response.read(MAX_RESPONSE_BYTES + 1)
        except HTTPError as exc:
            exc.close()
            if exc.code == 404 and path == "/api/generate":
                raise HTTPException(503, f"Install the Ollama model '{self.model}' and retry.") from exc
            raise HTTPException(502, "Ollama could not complete the request.") from exc
        except (OSError, ValueError, HTTPClientError) as exc:
            reason = exc.reason if isinstance(exc, URLError) else exc
            if isinstance(reason, TimeoutError):
                raise HTTPException(504, "The Ollama request timed out.") from exc
            raise HTTPException(502, "Ollama is unavailable. Check that the service is running.") from exc

        if len(body) > MAX_RESPONSE_BYTES:
            raise HTTPException(502, "Ollama returned an oversized response.")
        try:
            result = json.loads(body)
        except (UnicodeError, ValueError, RecursionError) as exc:
            raise HTTPException(502, "Ollama returned an invalid response.") from exc
        if not isinstance(result, dict):
            raise HTTPException(502, "Ollama returned an invalid response.")
        return result


def model_name(value: object) -> str | None:
    if not isinstance(value, str) or not value:
        return None
    return value if ":" in value.rsplit("/", 1)[-1] else f"{value}:latest"
