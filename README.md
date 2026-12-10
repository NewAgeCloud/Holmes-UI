# HolmesGPT Web UI

> **Restrictive proprietary license.** Use of the unmodified software is currently free within the scope permitted by the license, but the source code, its components, and derivative versions may not be extracted, modified, reused, or redistributed. See [LICENSE](LICENSE) for the complete terms. Future versions or commercial offerings may be subject to separate terms or fees.

A single-user web application for investigating systems with HolmesGPT. It includes a streaming chat with approve/reject prompts when HolmesGPT requests tool authorization, SQLite conversation history, GitHub Copilot model synchronization, and rendering of observability results and Grafana panels returned by HolmesGPT.

The application has no built-in login. Keep it on a trusted local network or put it behind an authenticated reverse proxy before exposing it to other users. HolmesGPT, SQLite, and the UI backend bind to `127.0.0.1` by default. Grafana and its MCP server are configured and operated independently.

The chat displays an approximate context size based on the saved HolmesGPT history (one token per four UTF-8 bytes of serialized data). Before the first message, it displays zero saved tokens and the selected model's input limit when available. When the raw history is unavailable, the estimate uses saved messages and tool results and is marked as partial. This is not a tokenizer count and excludes any instructions or context added internally by HolmesGPT, so the consumed percentage is only a rough estimate. A percentage is shown only when the Copilot model catalog supplies an input limit. The Copilot quota indicator shows premium requests when GitHub supplies a finite quota; other subscription types, including AI credits when not exposed by that endpoint, are shown as unavailable. Both indicators refresh after a response, and the Copilot quota is also refreshed periodically.

## Screenshots

### Investigation workspace

![HolmesGPT investigation workspace](docs/screenshots/home.png)

### Configuration

![HolmesGPT configuration page](docs/screenshots/settings.png)

## Requirements

- Python 3.12 or newer
- Node.js 18 or newer and npm
- `make` and Bash available in `PATH`
- A HolmesGPT source checkout with its Python dependencies installed. The default path is `~/holmesgpt`; set `HOLMES_REPO_DIR` to use another path.

The UI port is selected dynamically at startup. It starts at `3000` and moves to the next available port if that port is already in use. Set `HOLMES_UI_PORT` (or `PORT`) to require a specific port; startup fails clearly if that explicit port is unavailable. The selected port is written to `~/.holmes-ui/api.port` while the application is running.

If HolmesGPT is started by a custom command, set `HOLMES_SERVER_COMMAND`. Holmes listens on `127.0.0.1:5050` by default; override this with `HOLMES_PORT`.

## Quick start

From the project root, install dependencies and build the frontend:

```bash
make all
```

Start the application and its local services:

```bash
make start
```

To create a transferable production bundle instead, run:

```bash
make release
```

This writes a versioned archive to `release/` containing the application source, the built frontend, and the launcher. Node.js is only required on the build machine, not on the production server. On a Windows build machine without GNU Make, first run `npm --prefix frontend run build`, then run `python scripts/package-release.py`.

## Publish a GitHub release

Push a version tag to build the production bundle and attach it to a GitHub Release:

```bash
git tag v1.0.0
git push origin v1.0.0
```

The `Production release` GitHub Actions workflow runs `make release` and uploads `holmesgpt-web-ui-<tag>.tar.gz` to the release. The workflow uses the repository-provided `GITHUB_TOKEN`; the workflow's `contents` permission must allow writes. To create only a local bundle without publishing, run `make release` instead.

Open the URL printed by the launcher, for example `http://127.0.0.1:3000`. Press `Ctrl+C` in the launcher terminal to stop the managed processes. Logs, PID files, and the active UI port are stored under `~/.holmes-ui/`.

The launcher starts HolmesGPT on `127.0.0.1:5050` and FastAPI on the dynamically selected UI port. Grafana and MCP services must already be configured for HolmesGPT independently. To use a HolmesGPT checkout outside `~/holmesgpt`, set `HOLMES_REPO_DIR` before running `make start`. If Holmes is managed externally, set `HOLMES_SERVER_COMMAND` instead.

To publish the UI through a reverse proxy, set a fixed `HOLMES_UI_PORT`, proxy requests to that port, and preserve the incoming path prefix. Do not expose the internal Holmes or UI services directly.

## Production deployment (Linux)

Build the release archive on a build machine with Python, Node.js, npm, and `make`:

```bash
make release
```

Copy the generated `release/holmesgpt-web-ui-*.tar.gz` to the production host as `/tmp/holmesgpt-web-ui-release.tar.gz`. The production host needs Python 3.12+, HolmesGPT, and `tar`; it does not need Node.js.

Create a dedicated service account and install the archive:

```bash
sudo useradd --system --create-home --home-dir /var/lib/holmes-ui --shell /usr/sbin/nologin holmes-ui
sudo install -d -o holmes-ui -g holmes-ui /opt/holmes-ui /opt/holmesgpt
sudo tar -xzf /tmp/holmesgpt-web-ui-release.tar.gz -C /opt/holmes-ui
```

Place the HolmesGPT source checkout in `/opt/holmesgpt`. Install the UI and Holmes dependencies into the same virtual environment because the launcher uses one Python interpreter for FastAPI and HolmesGPT:

```bash
sudo -u holmes-ui python3 -m venv /opt/holmes-ui/.venv
sudo -u holmes-ui /opt/holmes-ui/.venv/bin/python -m pip install -r /opt/holmes-ui/backend/requirements.txt
sudo -u holmes-ui /opt/holmes-ui/.venv/bin/python -m pip install -e /opt/holmesgpt
sudo chown -R holmes-ui:holmes-ui /opt/holmes-ui /opt/holmesgpt
```

Create `/etc/holmes-ui.env` with the HolmesGPT settings and any optional overrides. A fixed UI port is recommended for a system service and reverse proxy:

```dotenv
HOLMES_REPO_DIR=/opt/holmesgpt
HOLMES_PORT=5050
HOLMES_UI_PORT=3000
```

Configure Grafana and its MCP server in the external HolmesGPT deployment. The UI only renders panel URLs and results returned by HolmesGPT.

Restrict the environment file to root and the service group, and make the deployed files readable by the service account:

```bash
sudo chown root:holmes-ui /etc/holmes-ui.env
sudo chmod 640 /etc/holmes-ui.env
```

Create `/etc/systemd/system/holmes-ui.service`:

```ini
[Unit]
Description=HolmesGPT Web UI and local services
Wants=network-online.target
After=network-online.target

[Service]
Type=simple
User=holmes-ui
Group=holmes-ui
WorkingDirectory=/opt/holmes-ui
Environment=HOME=/var/lib/holmes-ui
Environment=PYTHON=/opt/holmes-ui/.venv/bin/python
Environment=PATH=/usr/local/bin:/usr/bin:/bin
EnvironmentFile=/etc/holmes-ui.env
ExecStart=/opt/holmes-ui/scripts/start.sh
Restart=on-failure
RestartSec=5
KillMode=mixed
TimeoutStopSec=45

[Install]
WantedBy=multi-user.target
```

Enable and start the service, then verify its health:

```bash
sudo systemctl daemon-reload
sudo systemctl enable --now holmes-ui
sudo systemctl status holmes-ui
curl --fail http://127.0.0.1:3000/api/health
```

For public access, configure DNS, TLS, and authentication at a reverse proxy to the fixed `HOLMES_UI_PORT`. Keep the configured UI port and port `5050` private; the application itself does not provide login protection.

To deploy an update, build a new archive with `make release`, copy it to the server, extract it over `/opt/holmes-ui`, and restart the service. Reinstall backend dependencies only when `backend/requirements.txt` changes:

```bash
sudo tar -xzf /tmp/holmesgpt-web-ui-release.tar.gz -C /opt/holmes-ui
sudo chown -R holmes-ui:holmes-ui /opt/holmes-ui
sudo systemctl restart holmes-ui
```

## Development

Create a Python virtual environment and install backend dependencies:

```bash
python3 -m venv .venv
source .venv/bin/activate
python -m pip install -r backend/requirements.txt
```

Install frontend dependencies:

```bash
npm --prefix frontend ci
```

Run the API and frontend in separate terminals. Set the same port in both terminals if you do not use the default:

```bash
export HOLMES_UI_PORT=3000
python -m uvicorn app.main:app --app-dir backend --host 127.0.0.1 --port "$HOLMES_UI_PORT"
```

```bash
export HOLMES_UI_PORT=3000
npm --prefix frontend run dev
```

Open `http://127.0.0.1:5173`. Vite forwards relative API requests to the backend port configured by `HOLMES_UI_PORT` (default: `3000`). Build production assets with:

```bash
npm --prefix frontend run build
```

## Configuration and model sync

The backend reads UTF-8 files directly inside `~/.holmes/prompts/system` and `~/.holmes/prompts/contexts` and sends their contents to HolmesGPT as additional system instructions. Files are loaded in filename order for each request; empty files and subdirectories are ignored. Missing directories are optional, but unreadable files or directories fail the request. Set `HOLMES_SYSTEM_PROMPTS_DIR` and `HOLMES_CONTEXTS_DIR` to override the respective directories. By default, both paths follow `HOLMES_HOME` when it is set. Restart the backend after changing environment variables; file edits take effect on the next new chat turn. An approval resumes the system prompt saved with the pending conversation.

By default, these files are not displayed directly in the UI, and raw conversation history is kept on the backend, but the model can still reveal or use their contents in its responses or tool calls. The raw history can contain the instructions and is stored in the local SQLite database. Restrict access to the files, database, HolmesGPT server, and any model provider or tracing service accordingly.

To enable the read-only **Prompts et contextes** page, set `HOLMES_UI_SHOW_PROMPTS=true` before starting the backend. It is disabled by default; `false` disables both the navigation link and the prompts API. Restart the backend after changing this variable. Anyone with access to the UI can read these files when enabled, so protect access with an authenticated reverse proxy.

The launcher creates `~/.holmes/config.yaml` and `~/.holmes/model_list.yaml` only when they do not already exist. The settings page stores the Holmes URL and selected model. Configured MCP servers and ToolSets are shown read-only; they and Grafana credentials are managed outside this application, in the configuration used by HolmesGPT. The UI renders images, metrics, logs, alerts, and panel iframe URLs returned by HolmesGPT. GitHub Copilot models are synchronized at application startup, after OAuth login, and every 24 hours. The sync preserves other providers and manual model entries, adds Copilot headers, and removes only stale entries managed by the sync process.

The application first tries Holmes model reload endpoints. If the running Holmes version does not expose one, the managed Holmes process is restarted through its PID file. A Holmes process started outside this launcher and without a reload endpoint must be restarted manually.

## Persistent data

- SQLite history: `~/.holmes-ui/history.db`
- UI settings and Copilot model manifest: `~/.holmes-ui/settings.yaml` and `~/.holmes-ui/copilot-models.yaml`
- Holmes configuration and model list: `~/.holmes/config.yaml` and `~/.holmes/model_list.yaml`
- GitHub Copilot/LiteLLM files: `~/.config/litellm/github_copilot/`
- Logs and PID files: `~/.holmes-ui/logs/` and `~/.holmes-ui/*.pid`

LiteLLM's `access-token` file contains the raw GitHub OAuth token. `api-key.json` contains the short-lived Copilot token cache (`token`, `expires_at`, and `endpoints.api`). Treat both as secrets; do not commit or share them.