https://github.com/KFN002/hci-project-group-1

# Document Reviewer

A Webapp that helps the user manually review any mistakes AIs could make during Document analysis.

## Manage projects

Choose **New project**, enter a name, and create an empty project or select its first files. Use **Add files** and **Add folder** to add sources later. **Search Document** finds files across the projects open in this browser session.

Remove a file from its project or use **Delete project** to remove the whole workspace with its review history. Both actions are scoped to the app. A file change clears the active review and export so you can run a new review with the updated files. Earlier versions retain their original source evidence in history.

The reviewer accepts TXT, PDF, DOCX, DOC, XLSX, and PPTX. Excel reviews use worksheet cells and available cached formula results. PowerPoint reviews use slide text and table cells. After running a review, open an Office file in the app to inspect the text extracted for review.

## Build & Run

### With Docker Compose

Install Docker with the Compose plugin, then run these commands from the project directory.

```bash
docker compose up --build -d
docker compose logs -f ollama-model
```

The `ollama-model` service downloads the selected model the first time and exits once it is available. The named `ollama-models` volume keeps models between restarts. On a subsequent start, setup reuses the installed model. The first build and model download require an internet connection.

To install an additional supported model, run `OLLAMA_MODEL=qwen2.5 make model` while the stack is running. Then select it from the model menu in the app.

Open [Document Reviewer](http://127.0.0.1:8000) once the model is ready. The app binds to the host loopback interface and talks to Ollama on the Compose network. The browser assets ship with the app.

```bash
curl -fsS http://127.0.0.1:8000/health
curl -fsS http://127.0.0.1:8000/ready
```

`/health` checks that the web app is running. `/ready` checks that the configured Ollama model is available. If readiness fails during setup, check `docker compose logs ollama ollama-model` and use `make model` to retry provisioning. To change the host port, model, or inference settings, copy `.env.example` to `.env` and update its settings.

Stop the stack with `docker compose down`. The model volume is retained.

#### Use host Ollama on Docker Desktop

To use native Ollama, for example for GPU acceleration on a Mac, start Ollama and pull the same model configured for the app. Then start only the web service.

```bash
ollama pull llama3.2
OLLAMA_URL=http://host.docker.internal:11434 docker compose up --build -d app
curl -fsS http://127.0.0.1:8000/ready
```

If you started the bundled Ollama earlier, run `docker compose down` before switching. The native Ollama instance must be reachable from Docker Desktop. [Docker Desktop networking](https://docs.docker.com/desktop/features/networking/networking-how-tos/) · [Ollama Docker on macOS](https://docs.ollama.com/faq#how-do-i-use-ollama-with-gpu-acceleration-in-docker)

### Run natively

To build the repository from scratch (and run it), it's highly recommended you use [`uv`](https://docs.astral.sh/uv/getting-started/installation/) as it's a faster and more convenient alternative to standard `pip`. \
The app requires Python 3.12 or newer. You can also install it with standard `pip`.

#### With `uv`

In order to execute the following steps, `uv` must already be installed in your machine. Once you have it, then run:

```bash
# if you already cloned the project, skip these 2 steps
git clone https://github.com/KFN002/hci-project-group-1.git hci
cd hci

# initialize Ollama and install the model used by the app
ollama serve
# in another terminal, from the project directory, run:
ollama pull llama3.2

# after cloning the project and you're on the directory, run these:
uv sync --locked
uv run --locked dr
```

Keep Ollama running while using the app. The app supports the local Ollama models `llama3.2`, `qwen2.5`, and `gemma2`. You can select one from the model menu after installing it with `ollama pull <model>`. Set `OLLAMA_MODEL` to change the default.

#### Without `uv`

If you choose to use `pip` instead, then you have to create the venv manually and install the packages in requirements.txt (after cloning the project)

```bash
# if you already cloned the project, skip these 2 steps
git clone https://github.com/KFN002/hci-project-group-1.git hci
cd hci

# after cloning the project and you're on the directory, run these:
python3 -m venv .venv

# if using Linux/MacOS/... (UNIX-like), execute this command:
source .venv/bin/activate

# if using Windows, execute this command:
.venv\Scripts\activate

# after setting up venv, install the packages:
python3 -m pip install --upgrade pip
python3 -m pip install -r requirements.txt
python3 -m pip install --editable .
```

Before starting the server, initialize ollama with:
```bash
# initialize Ollama and install the model used by the app
ollama serve
# in another terminal, from the project directory, run:
ollama pull llama3.2
```

Afterwards, to be able to actually start the development server:

```bash
dr
```

Or you can also run uvicorn directly, with:

```bash
python3 -m uvicorn document_reviewer.main:app --reload
```

### Make targets

| Target | Action |
| --- | --- |
| `make setup` | Install the locked Python dependencies for native development |
| `make run` | Start the native app |
| `make test` | Run the Python tests and the JavaScript tests when Node.js is available. Use `make test PYTHON=.venv/bin/python` with an existing Python environment |
| `make config` | Validate the Compose configuration |
| `make build` | Build the app image |
| `make up` | Build and start the Compose stack |
| `make model` | Ensure the configured model is installed in bundled Ollama |
| `make logs` | Follow the Compose logs |
| `make down` | Stop the stack and retain the model volume |

## API

FastAPI serves the API reference at `/docs`. Project documentation is also available on the [repository wiki](https://github.com/KFN002/hci-project-group-1/wiki).

Each review accepts up to 12 sources, 25 MiB per file, and a 64 MiB total upload request. The extractor retains up to 32 KiB of text per source and extracts text from up to 200 pages per PDF. The model's context budget can limit the text used in a review further. Legacy `.doc` text extraction is best effort.

## Dependencies

The direct runtime dependencies are listed in [`requirements.txt`](requirements.txt) for pip users and in [`pyproject.toml`](pyproject.toml) for both pip and uv.

Browser library versions and license notices are listed in the [vendored asset documentation](src/assets/vendor/README.md).

## Academic Information

This project is a group project conducted by Kirill, Gonçalo, Smridh, Omar, Efe and Fatima for the module of Human-Computer Interactions (LZSCC.241). 
