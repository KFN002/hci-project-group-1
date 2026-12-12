PYTHON ?= uv run --locked python
NODE ?= node

.PHONY: setup run test config build up model down logs

setup:
	uv sync --locked

run:
	uv run --locked dr

test:
	PYTHONPATH="src$${PYTHONPATH:+:$$PYTHONPATH}" $(PYTHON) -m unittest discover -s tests -p 'test_*.py'
	@if command -v "$(NODE)" >/dev/null 2>&1; then $(NODE) --test; else printf '%s\n' 'Node.js unavailable. JavaScript tests skipped.'; fi

config:
	docker compose config -q

build:
	docker compose build app

up:
	docker compose up --build -d

model:
	docker compose run --rm ollama-model

down:
	docker compose down

logs:
	docker compose logs -f
