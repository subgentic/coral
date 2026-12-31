# Settings & System API

System-level endpoints for settings, health checks, CLI tools, filesystem browsing, tags, network info, authentication, and team operations.

## Settings

In the dashboard, a switch, select or choice saves when you change it. A text or number
field saves when you leave it or press Enter. The row announces “Saved” for two seconds.
A failed save restores the old value and says “Not saved. Try again.” Close leaves Settings
without an unsaved-changes question. Chief and Dropbox use their own setup and action flows.


### Get All Settings

```
GET /api/settings
```

Returns all user settings as key-value pairs. Sensitive keys are filtered out.

**Access:** Operator only — an agent's token gets 403 `forbidden_for_agent`, and the route is not reachable through Coral Hub.

**Response:**
```json
{
  "settings": {
    "key1": "value1",
    "key2": "value2"
  }
}
```

### Update Settings

```
PUT /api/settings
```

Upserts registered key-value settings. Unknown keys return 400.

**Access:** Operator only — an agent's token gets 403 `forbidden_for_agent`, and the route is not reachable through Coral Hub. A value is a string, `true`/`false` or a whole number (`null` clears it); an array, an object or a fraction is refused with 400 and nothing is saved. Keys that have their own route (terminal backend, the Hub link's trust switches, Sign in with Coral Hub, the identity mode, Manage other computers) are refused here and named in the error.

**Request Body:**
```json
{
  "setting_name": "value",
  "another_setting": true
}
```

**Response:** `{"ok": true}`

**Note:** Booleans are converted to Python-style `"True"` / `"False"` strings. Coral reads its
boolean settings in any case, so `true` and `"true"` mean the same.

**One registry (#5147):** every setting is declared once in `internal/settings` (`specs.go`): its type (on/off, whole number with its limits, one of a list, text), its default, whether a change applies live, at restart or only in the dashboard, and who writes it. `PUT /api/settings` checks a value against that declaration, and the server reads a setting only through its typed readers (`settings.Bool`, `Int`, `Enum`, `Text`, `Raw`), so the words for on and off (`true`, `1`, `yes`, `on` / `false`, `0`, `no`, `off`, any case), the default and the clamp are decided in one place. Two switches that widen exposure, `remote_access_enabled` and `hub_mode`, are on only for the word `true`. A test (`internal/settings/census_test.go`) fails on code that indexes a settings map directly instead of using the readers. To add a setting, declare it in `specs.go`; a key not declared there is refused by the PUT and panics in a reader.

**Settings with no control in the dashboard** (set them with this route):

| Key | Default | Effect |
|---|---|---|
| `auto_summarize` | off | `true` runs the batch summarizer over finished sessions. Read at startup: restart Coral after changing it. |
| `terminal_replay_bytes` | 262144 | How much recent terminal output a newly opened terminal is sent first (see websockets.md), clamped to 4 KiB to 16 MiB. Applies to terminals opened from then on. |

*(Related settings that also have dashboard controls: `auto_goals` in Settings > Defaults > Advanced — off by default (#26370), read on every pass, controls live agent goal lines and `POST /api/sessions/live/{name}/goal`; `update_channel` (`approved` or `agentic`) in Settings > Updates — controls which release notices are shown, while the updater installs approved releases only.)*

**CLI paths:** `cli_path_<type>` (Settings › Providers: `claude`, `codex`, `agy`,
`antigravity`, `gemini`, `pi`, `opencode`, `hermes`) is the program Coral runs for that agent type. The `gemini` type is Antigravity compatibility: it runs agy, with agy's flags and model list (`agy` and `gemini` share one path field in Settings), so a path that is the real Gemini CLI is refused when a launch or the CLI check reaches it, with a setup error naming the setting. A new value
must be an absolute path to an executable regular file (a symlink to one is fine) with no
shell metacharacters (`' " \` $ ; & | < > * ? !`) or control characters; `""` clears it.
Otherwise the whole request is refused with `400` and the reason, and nothing in it is
saved. A value equal to the saved one is not checked again, so a CLI uninstalled since
doesn't block saving other settings.

### Get Default Prompt Templates

```
GET /api/settings/default-prompts
```

Returns default prompt and system prompt templates for orchestrator and worker agents.

**Response:**
```json
{
  "default_prompt_orchestrator": "...",
  "default_prompt_worker": "...",
  "default_system_prompt_orchestrator": "...",
  "default_system_prompt_worker": "...",
  "team_reminder_orchestrator": "...",
  "team_reminder_worker": "..."
}
```

### Agent model suggestions

```
GET /api/agent-models
```

Returns the curated model-name suggestions keyed by agent type. These are UI
suggestions; launch requests may still provide a free-form model string.

### Models each agent CLI offers

```
GET  /api/agents/models?type=claude|codex|agy|antigravity|gemini|pi
POST /api/agents/models/refresh?type=...
```

The models the agent's own CLI lists for the user's login (Coral never asks for a vendor key):

| Type | Where the list comes from |
|---|---|
| Claude Code | the CLI's initialize reply (the `/model` picker's list); nothing else from that reply is kept |
| Codex | `codex debug models`, or the catalog shipped with codex when that fails |
| agy, antigravity, gemini | `agy models` |
| pi | `pi --list-models` |

The GET answers at once from a cache and never runs a CLI itself:
`{agent_type, models: [{value, display_name, description?, efforts?}], fetched_at, refreshing, source, error?}`.

- `value` is what to send as a launch's `model`.
- While the CLI hasn't listed its own models (or can't), `models` is the curated list above, with `source: "builtin"`.
- A missing or day-old list is fetched in the background: `refreshing: true` means ask again shortly.
- `error` is a short reason, never the CLI's output.

The refresh fetches now (202). It is the Operator's (not an agent token, not Coral Hub), and a second refresh of the same CLI within 30 seconds answers 429 `models_refresh_limit` (`X-Coral-Limit: action`). Lists are cached per CLI build (path, modification time, size), so updating a CLI refreshes its list.

A launch's `model` must be a model id: letters, digits and `. _ : / @ [ ] + -`, at most 128 characters, starting with an ASCII letter or digit. Anything else is answered 400.

### Custom models (Settings > Providers > Custom models, #5480)

```
GET /api/custom-models
PUT /api/custom-models   {"models": [{"family", "value", "display_name"?, "efforts"?}]}
```

Model ids the Operator adds per provider (`family`: `claude`, `codex`, `agy` (also antigravity and gemini), `pi`, `opencode` (an id like `provider/model`) or `hermes`), with the thinking levels each takes. Both routes refuse agent tokens. Through Coral Hub they are restricted to the verified linked owner (GET at View, PUT at Launch); other viewers get 403 `owner_only`. The PUT takes at most 64 KiB, with `models` as the required and only top-level key (an empty list clears it). It replaces the whole set: it is checked as a whole, stored in one transaction, and an error (400) names the `row`, `family` and `field` and changes nothing. The GET answers `{models, limits}` (the PUT answers the same): `limits` holds the caps (50 per provider, 200 in all, 128 characters for an id, 80 for a name) and `efforts`, the levels each provider's CLI takes: Claude and agy `low`, `medium`, `high`, `xhigh`, `max` (`--effort`); Codex `minimal`, `low`, `medium`, `high`, `xhigh` (`-c model_reasoning_effort=...`); Pi `off`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max` (`--thinking`); Hermes `none`, `minimal`, `low`, `medium`, `high`, `xhigh`, `max`, `ultra` (`--reasoning`). OpenCode has no thinking levels. The Gemini compatibility type has none.

An id is a model id as above (never flag-shaped), is checked again whenever it is read, and reaches a CLI only through one function that checks it (a test holds that no code builds `--model <value>` itself). The customs are added at read time, after the CLI's own models, to both catalogs the pickers read: `GET /api/agent-models` (ids) and `GET /api/agents/models?type=` (each with `custom: true` and the levels the Operator set as `efforts`). A custom id that the CLI lists too keeps its place and takes the Operator's name and levels.

The session list and `GET /api/sessions/live/{name}/info` carry `model`, the model the agent actually uses as its own transcript records it (Claude Code's assistant entries, Codex's `turn_context`), so it follows a `/model` switch: `model_source: "transcript"`. For Antigravity (`agy`), Coral's hook reports `modelName` (`model_source: "hook"`). Until a turn or hook has reported one, it is the launch's model (`model_source: "launch"`).

---

## Health & Status

### API discovery and embedded docs

| Method | Path | Description |
|---|---|---|
| `GET` | `/api/spec.json` | Machine-readable API metadata used by custom views. |
| `GET` | `/api/agent-docs` | List embedded documentation as `{name,title,summary?}` entries. Optional `summary` is one line of plain text: a `summary:` front-matter value or leading blockquote takes precedence over the first prose paragraph; omitted when absent. |
| `GET` | `/api/agent-docs/{name}` | Return one document as JSON with `name`, `content`, and `path`. |
| `GET` | `/api/agent-docs/all` | Return all documents concatenated as Markdown. |

An agent reads them with `coral-agent docs [topic|all]`, which sends its session token; the routes need a credential like any other. The `path` in a document's reply (`agent_docs/<name>.md`) names the file in Coral's source repository, not a file on this computer: the docs are embedded in the program.

### Health Check

```
GET /api/health
```

Public liveness check; it requires no authentication. Polled by the native app every 5 seconds.

**Response:** includes `{"status":"ok","version":"...","hub":false,"instance_id":"..."}` and additional Hub capability fields.

### System Status

```
GET /api/system/status
```

Returns server startup status, version, and tier information.

**Response:**
```json
{
  "startup_complete": true,
  "version": "1.0.0",
  "tier_name": "prod"
}
```

### Update Check

```
GET /api/system/update-check
```

Checks GitHub releases for available updates (5-second timeout). The answer is cached for an hour (a failure for five minutes) and concurrent calls share one request, so repeated calls, an agent's included, make one request to GitHub. `?refresh=1` (the dashboard's "Check for Updates") asks again when the cached answer is over a minute old.

The channel is the `update_channel` setting (`approved` by default). On `approved` Coral asks for the release marked latest; on `agentic` it asks for the ten newest releases of the pinned repository and offers the highest plain `vX.Y.Z` (no `-rc`, `-beta`, `-dev` or `-forDropbox` tag, no draft), whether or not it is approved yet. A build that is already newer than what the channel offers is never told to move back. The two channels are cached separately.

**Response:**
```json
{
  "available": true,
  "current": "1.0.0",
  "latest": "1.1.0",
  "release_url": "https://github.com/subgentic/coral/releases",
  "channel": "approved",
  "approved": true
}
```

`channel` is `approved` or `agentic`. `approved` is false when the offered release has not been approved yet (it is still a pre-release); it is always true on the approved channel. On the agentic channel `release_url` is that release's own page.

### Update status (channel facts)

```
GET /api/system/update
```

The updater's status (it answers 404 while the update feature is off) also carries, additive and each only when known: `channel`; `approved` `{"version", "approved_at"}` (the newest approved release; `approved_at` is "" when its notes carry no `Approved: <time>` line, and is for display only: what is approved is decided by the release's pre-release flag and by `releases/latest`, never by that line); `past_approved: true` when the running build is newer than the newest approved release; and, on the agentic channel and never through Coral Hub, `waiting`: up to five `{"version", "published_at", "notes"}` of unapproved releases newer than the newest approved one, newest first, with the notes as plain text of at most 2000 characters (control and format characters removed). The route never waits for GitHub: until the first answer is cached only `channel` is present, and the next poll has the rest. Coral never approves anything: approving is the Operator's act on GitHub.

Checking for an update (the update feature only; both routes answer 404 while it is off, are local only: never carried through Coral Hub, and an agent's token is refused):

```
POST /api/system/update/check
PUT  /api/system/update/settings   {"auto": true|false}
```

`POST .../check` starts one background check (202): Coral looks for the newest promoted release, verifies it and stages it; it never installs itself: an install is the person's relaunch, or, with `update_auto_install` on (the default, #11170), Coral's own once it has been idle (no agent working, no automated input in flight, nobody typing in the dashboard for five minutes, held and looked at again before the apply; never on Windows, where the install asks a person). A failed automatic install starts the old Coral again, is recorded in the updater's history and is tried again after a day at most. The status carries `auto_install` (`on`, `state` off, waiting, soon, backoff, started or none, `reason`, `retry_at`) for the control. It answers 409 `busy` while a check runs, 409 `unsupported_install` (with `install_kind` and, for a Homebrew cask, `upgrade_command: "brew upgrade --cask coral"`) for an install Coral does not update, 409 `switch_off` when the updater is off, and 429 `too_soon` (one a minute). `PUT .../settings` saves `update_auto` ("check for updates automatically", on by default): the background job checks five minutes after Coral starts and then every six hours (up to half an hour later), doubling the wait after a failure up to a day, only while this is on. The status's `auto` field (local callers only) is that switch. A Homebrew-managed install is never checked for a package, staged or applied: the notice stays and `brew upgrade --cask coral` is the way.

---

## CLI Check

```
GET /api/system/cli-check
```

Verifies whether a CLI tool is installed and returns its path and version.

| Parameter | Type | Description |
|-----------|------|-------------|
| `type` | string | Agent type to check (e.g., `"claude"`) |
| `binary` | string | A CLI name (`claude`, `codex`, `agy`, `pi`, `opencode`, `hermes`) or the absolute path of one |

One of `type` or `binary` must be provided.

`binary` is the Operator's (the dashboard or the command line outside an agent): with an agent's token it returns 403 `operator_only`, and through Coral Hub it is never carried (the connector's query table does not list it, and the handler refuses it as well). A path must be the CLI path configured in Settings or a file named like the CLI's binary (for `type`'s CLI when `type` is given), and it is refused (400, nothing runs) when it or what it links to is in Coral's data folder, a live agent's working folder or a temp folder. Only live agents' folders are known to Coral: a path inside any other project folder is the Operator's own responsibility, the same as a CLI path typed in Settings. `type` alone needs no permission.

**Through Coral Hub** (for the New agent dialog's check, #4579) `GET /api/system/cli-check?type=<agent type>` is carried at the Launch tier, never View, because it runs `<cli> --version` on the computer. The connector accepts only `type` (exactly one of `claude`, `codex`, `agy`, `antigravity`, `gemini`, `pi`, `opencode`, `hermes`: an unknown type would be answered as found), `source=cli_recheck`, and `signin=1`; any other query key, a repeated key and a viewer below Launch mode are refused. The reply names nothing of the computer's account: no `path`, `binary` is the CLI's own name even when a configured path cannot be run (`configured: true` and the `message` say so without the path), and `version` is only the version number (`2.1.300`, not the CLI's whole first line). A local caller's reply is unchanged.

**Response (found):**
```json
{
  "found": true,
  "path": "/usr/local/bin/claude",
  "version": "1.2.3",
  "agent_type": "claude"
}
```

**Response (not found):**
```json
{
  "found": false,
  "binary": "claude",
  "agent_type": "claude",
  "install_command": "curl -fsSL https://claude.ai/install.sh | bash"
}
```

---

## Filesystem Browser

```
GET /api/filesystem/list?path=~
```

Lists visible (non-hidden) directories within a path. Tunnel and other bounded
callers are restricted to the home directory or configured project roots after
resolving links. The local dashboard is not restricted to the home directory.
With `check=1`, a missing or refused folder returns 200 with
`{"missing":true,"entries":[]}`; otherwise it returns 403.

| Parameter | Type | Default | Description |
|-----------|------|---------|-------------|
| `path` | string | `~` | Directory path (supports `~` expansion) |

**Response:**
```json
{
  "path": "/Users/username",
  "entries": ["Documents", "Projects", "Desktop"]
}
```

**Through Coral Hub** the home directory is shown as `~` and a folder under it as `~/Projects`, never as an absolute path (it would name the computer's account), and Browse asks for `~/Projects` when a folder is clicked: the connector accepts exactly `~` and `~/<relative path>` for `path` on this route and on `is-git` (the relative part is checked like any file reference: no `..`, no absolute path, no `~user`), and nowhere else. The folder must still lie inside the home directory or a project root after links are resolved and must not be a credential folder; anything else answers like a missing folder (#4527).

**What bounded Browse and file reads refuse (#4531).** For callers subject to `strictBounds` (including tunnel requests), a path is refused when any component matches the sensitive list in `internal/server/routes/file_bounds.go` (`sensitivePath`; case-insensitive, so `NTUSER.DAT` and `Library/Keychains` match on any OS). A refused folder is not listed, `is-git` answers `false` for it, and a refused file reads as missing. The list covers:

- **Credential folders:** `.ssh`, `.gnupg`, `.aws`, `.azure`, `.azure-devops`, `.gcloud`, `.config` (gh, gcloud and the rest), `.kube`, `.minikube`, `.helm`, `.docker`, `.oci`, `.ibmcloud`, `.bluemix`, `.aliyun`, `.vault`, `.pulumi`, `.cloudflared`, `.wrangler`, `.heroku`, `.stripe`, `.ngrok`, `.subversion`, `.nuget`, `.composer`, `.kaggle`, `.huggingface`, `.npm`, `.cargo`, `.m2`, `.gradle`, `.terraform`, and similar platform CLIs' folders.
- **Password managers, mail and keyrings:** `.password-store`, `.1password`, `.op`, `.bitwarden`, `.lastpass`, `.thunderbird`, `.mutt`, `.local/share/keyrings`, `.local/share/gnome-keyring`, `.local/share/kwalletd`, `.local/share/python_keyring`, and files `.kdbx`, `.kdb`, `.keychain`, `.keychain-db`.
- **Browser profiles:** `.mozilla`, `.cache/huggingface`, `snap/firefox|chromium|brave`, macOS `Library/Application Support`, `Library/Cookies`, `Library/Safari`, `Library/Keychains`, `Library/Mail`, `Library/Messages`, `Library/Containers`, `Library/Group Containers`, `Library/Preferences`, `Library/Accounts`, and Windows' `AppData/Roaming` and `AppData/LocalLow` whole, and the named folders of `AppData/Local` (`Google`, `Microsoft`, `Packages`, `Mozilla`, `BraveSoftware`, `Vivaldi`, `Opera Software`, `1Password`, `Comms`: browser profiles, credential stores, password managers); `AppData/Local` as a whole is not refused, since the temp folder (`AppData/Local/Temp`) and tools (`Programs`) live there.
- **Credential files by name:** `.env*`, `.netrc`/`_netrc`, `.npmrc`, `.pypirc`, `.pgpass`, `.git-credentials`, `.terraformrc`, `.vault-token`, `.databrickscfg`, `.boto`, `.dockercfg`, `.yarnrc`, `.condarc`, `.msmtprc`, `.authinfo`, `.hgrc`, `.wgetrc`, `.curlrc`, `kaggle.json`, `NTUSER.DAT`, SSH keys, and by extension `.pem`, `.key`, `.p12`, `.pfx`, `.p8`, `.ovpn`, `.tfvars`, `.tfstate`, `.jks`, `.jceks`, shell history.
- **Agent CLIs' state, in the home folder only:** `.claude`, `.codex`, `.gemini`, `.pi`, `.agy`, `.antigravity`, `.cursor`, `.continue`, `.codeium`, `.windsurf`, `.opencode`, `.qwen`, `.copilot`, `.augment`, `.goose`, `.aider` (a project's own `.claude` folder stays readable).
- **Coral's own data folder** (`~/.coral`, `CORAL_DATA_DIR`, or the `--home` folder the server runs with).

A folder with an ordinary name (`projects`, a checkout called `huggingface`) is not refused; add a new location to the lists and to `sensitive_path_audit_test.go`.

### Check for a Git repository

```
GET /api/filesystem/is-git?path=/absolute/path
```

Returns `{"is_git":true}` when the path contains a `.git` entry. A missing or
invalid path returns `false`.

### Upload an image

```
POST /api/upload
```

Send multipart form field `file`, and `session_id` (the agent the image is for). PNG, JPEG, GIF, WebP, BMP, TIFF and SVG
images up to 20 MiB are stored under Coral's uploads directory. A JPEG, PNG or GIF is saved without its metadata
(GPS, camera, thumbnail; no re-encoding; a JPEG keeps its Orientation tag so a portrait photo is not on its side).
HEIC is not converted or stripped: a file named `.heic` (or `.heif`, `.avif`, or declared as one of those types) is refused with a sentence that says to send a JPEG or PNG instead, and HEIC bytes that arrive under an
allowed name are saved for the agent unchanged, metadata included, and get no artifact. A WebP, TIFF or BMP is also saved for the
agent unchanged; the artifact step refuses a WebP or TIFF that carries metadata (`artifact_error`).
The response contains `ok`, absolute `path`, original `filename`, and byte `size`.

The Operator's only (an agent's token is refused). The image is also stored as an artifact on that agent's session
(`uploaded_by` owner, `source` paste), which Coral Hub serves through the existing `GET /api/artifacts/{id}`; the reply
then has `artifact` (`id`, `uri` as `coral://artifacts/<id>`, `media_type`, `size`, `name`, `inline`), and the id is the
SHA-256 of the file at `path`. Otherwise it has `artifact_error`, a sentence saying why, and the upload still succeeded:
SVG (kept for the agent only, never shared), a WebP or TIFF that carries metadata, a file that is not a recognised picture,
a `session_id` that is not a live session of this Coral, the store's size cap, the disk guard, or the dashboard's own hourly
window for these (100 a hour, 512 MiB, separate from every agent's). BMP and TIFF are artifacts that the chat shows as a
chip, not a thumbnail. The text the dashboard types into the agent for each image is `<path> coral://artifacts/<id>`.

**Who sees it.** An image cannot be redacted. Through Coral Hub every artifact, a pasted image included, is for this
computer's OWNER only (the account it is linked to; #5575): a request through the tunnel for an artifact, its metadata, its
comments or a list of them is answered `403 owner_only` unless the connector's stamp, the owner marker and the enrolled owner
label all match; a grantee, a view-only user and an agent get nothing. There is no switch for it and no notice before a paste:
the setting `hub_share_pasted_images` and `PUT /api/cloud/share-pasted-images` are gone, and a stored value is ignored. This
computer's dashboard and the command line are not affected.

```
DELETE /api/shared-images/{id}?session_id=<agent session>
```

Removes that session's shared copy of a pasted image (the Operator's, never through Coral Hub). The object itself goes only
when no other session or board lists it and it is not kept; the agent's own file is not touched. `404` for anything that is
not a pasted image of that session. A pasted image's record also follows `uploads_retention_days` (below), and a task result
cannot name one (it is the Operator's, not the agent's upload).

Uploads are kept for `uploads_retention_days` (default 30, 1-365): a background job
removes older ones hourly. The folder is capped at `uploads_max_mb` (default 1024,
50-102400): a new upload evicts the oldest uploads to fit, never one from the last hour;
if it still doesn't fit the answer is `507` with the reason.

### One-shot run history
`oneshot_runs_kept` (default 50, 1-10000) is how many finished one-shot (API task) runs are kept, the same as an ordinary scheduled job's 50: when a new one-shot run starts, older finished ones beyond the limit are deleted (and quiet ones beyond 10, counted apart). A run that is pending or running is never deleted. Lowering the limit trims on the next one-shot run.

### Delete an upload

```
GET /api/upload/{name}
```

Serves one uploaded image to the dashboard (the thumbnail on a chat image chip). `name` is the file name
(the last element of the upload's `path`), a base name only: `400` for a separator, a dot segment, a hidden or
device name, a folder or a link; `404` if it is gone. The type is what the bytes are: PNG, JPEG, GIF or WebP
(`415` for anything else, SVG included, whatever the name says). The reply is `X-Content-Type-Options: nosniff`,
`Content-Disposition: inline` with a plain file name, a sandboxing `Content-Security-Policy` and a `private, no-cache` header, up to
the 20 MiB upload cap. The Operator's (the dashboard, the command line); an agent's token is refused. Local
only: never through Coral Hub (the chip there keeps its name).

```
DELETE /api/upload/{name}
```

`name` is the file name (the last element of the upload's `path`). Only a regular file
directly in the uploads directory: `400` for anything else, `404` if it's gone. Local
only: never through Coral Hub.

---

## Tags

Tags can be applied to sessions and folders for organization.

### List Tags

```
GET /api/tags
```

**Response:**
```json
[
  {"id": 1, "name": "Important", "color": "#58a6ff"},
  {"id": 2, "name": "Bug Fix", "color": "#d1242f"}
]
```

### Create Tag

```
POST /api/tags
```

**Request Body:**
```json
{
  "name": "New Tag",
  "color": "#58a6ff"
}
```

| Field | Type | Required | Description |
|-------|------|----------|-------------|
| `name` | string | Yes | Tag name |
| `color` | string | No | Hex color code (default: `"#58a6ff"`) |

**Response:** Created tag object.

**Errors:** `409` if tag already exists.

### Delete Tag

```
DELETE /api/tags/{tagID}
```

**Response:** `{"ok": true}`

### Add Tag to Session

```
POST /api/sessions/history/{sessionID}/tags
```

**Request Body:** `{"tag_id": 1}`

**Response:** `{"ok": true}` (idempotent)

### Remove Tag from Session

```
DELETE /api/sessions/history/{sessionID}/tags/{tagID}
```

**Response:** `{"ok": true}`

### Folder Tags

```
GET    /api/folder-tags                    # All folder-tag mappings
GET    /api/folder-tags/{folderName}       # Tags for a specific folder
POST   /api/folder-tags/{folderName}       # Add tag to folder (body: {"tag_id": 1})
DELETE /api/folder-tags/{folderName}/{tagID}  # Remove tag from folder
```

`GET /api/folder-tags` returns a map of folder names to tag arrays:
```json
{
  "folder1": [{"id": 1, "name": "Tag1", "color": "#58a6ff"}],
  "folder2": [...]
}
```

---

## Network & QR Code

### Network Information

```
GET /api/system/network-info
```

Returns local network addresses. Prefers RFC1918 private addresses as primary.

**Response:**
```json
{
  "ips": ["192.168.1.100", "10.0.0.50"],
  "primary": "192.168.1.100",
  "port": 8420,
  "remote_access_effective": false,
  "scheme": "http"
}
```

### QR Code Generator

```
GET /api/system/qr?url={url}
```

Returns a 256x256 PNG QR code image encoding the given URL.

- **Content-Type:** `image/png`
- **Cache-Control:** `private, no-store`
- **Error correction:** Medium

---

## Authentication

### Auth Page

```
GET /auth
```

Returns the sign-in or password-setup page selected by the server's current state. Agents must not sign in on the Operator's behalf.

### Validate API Key

```
POST /auth/key
```

**Request Body:** `{"key": "coral_sk_..."}`

**Response (success):** `{"ok": true}` (sets secure session cookie)

**Response (failure):** `{"error": "Invalid API key"}`

**Rate limited:** Returns `429` on excessive attempts.

### Get API Key

```
GET /api/system/api-key
```

Returns the current API key to a verified Operator on this computer. A remote
request returns 403; a local caller without verified Operator identity returns
401 `operator_only`. Locality alone does not grant access. Agents must use their
own session token.

**Response:** `{"key": "coral_sk_abc123..."}`

### Regenerate API Key

```
POST /api/system/api-key/regenerate
```

Generates a new random API key and saves it to disk; browser sign-ins are
invalidated. The same local verified-Operator checks as the read route apply.
This does not stop running agent processes.

**Response:** `{"key": "coral_sk_newkey..."}`

### Auth Status

```
GET /api/system/auth-status
```

**Response:**
```json
{
  "authenticated": true,
  "method": "localhost",
  "password_set": true,
  "local": true,
  "strict_local_auth": true
}
```

**Possible methods:** `"localhost"`, `"key"`, `"session"`, `"none"`

---

## Indexer

### Refresh Index

```
POST /api/indexer/refresh
```

Manually triggers a session index refresh.

**Response:** `{"ok": true}` or `{"error": "Indexer not available"}`

---

## Teams

### Import Team from Folder

```
POST /api/teams/import
```

Imports a team definition from a folder of markdown files: `SKILL.md` (the orchestrator) and `agents/*.md`.

The Operator's only: an agent's token gets 403 `forbidden_for_agent` (the identity layer answers before the handler). Through Coral Hub it is Launch tier. The path must be an absolute folder that is not the file system's root, the home folder, a dot-folder or a sensitive location (`.ssh`, `.aws`, `.git` and the like). Only regular files are read, never a symlink, a dot-file or a sensitive name; each file is at most 256 KiB and `agents/` at most 50 files (400 otherwise).

**Request Body:**
```json
{"path": "/path/to/team-directory"}
```

**Response:**
```json
{
  "name": "team-directory",
  "agents": [
    {
      "name": "Orchestrator",
      "role": "orchestrator",
      "prompt": "...",
      "description": "...",
      "tools": ["tool1"]
    }
  ]
}
```

See [Import Team from Folder](../docs/import-team-folder.md) for the expected directory structure and frontmatter format.

### Generate Team (Async)

```
POST /api/teams/generate
```

Uses Claude CLI to generate a team definition from a directive.

**Request Body:**
```json
{
  "directive": "Create a team to build a web application",
  "composition": "3-4 members with backend and frontend skills"
}
```

| Field | Type | Required | Max Length | Description |
|-------|------|----------|-----------|-------------|
| `directive` | string | Yes | 4000 bytes | What the team should do |
| `composition` | string | No | 4000 bytes | Team structure hints |

**Response:** `202 Accepted`
```json
{"job_id": "gen-12345-abcde-67890", "status": "pending"}
```

Timeout: 120 seconds. Requires Claude CLI to be installed.

### Get Generation Status

```
GET /api/teams/generate/{jobId}
```

**Response (pending):**
```json
{"job_id": "gen-...", "status": "pending"}
```

**Response (complete):**
```json
{
  "job_id": "gen-...",
  "status": "complete",
  "result": {
    "name": "Generated Team",
    "agents": [...],
    "flags": ""
  }
}
```

**Response (error):**
```json
{"job_id": "gen-...", "status": "error", "error": "..."}
```

Jobs expire after 10 minutes (`404` after expiry).

---

## Middleware

### Install update (Windows)

```
POST /api/system/update/install
```

On Windows an update installs from its MSI, and Windows Installer asks the person at the computer (UAC) to allow it. So only that person starts it: the dashboard on this computer, or the signed command line, as the user Coral runs as. Never through Coral Hub (403; the route is not in the tunnel table), never an agent (its session token is refused with 403 `operator_only`), never another local user. The request names no path or URL, and the update is the one Coral staged and verified, which the updater verifies again. The body is empty, `{}`, or `{"version":"x.y.z"}`: the version the page showed. It is a check, never a choice: when it is not the staged version the answer is 409 `stale_version` and nothing starts, so a click installs what the person read (the dashboard always sends it). The status (`GET /api/system/update`) says `local_install: true` only to a request from this computer's own dashboard on Windows; through Coral Hub it is absent, and the page draws no Install update there.

What happens: the server writes a one-time marker (`<data>/updates/install-trigger.json`, private, good for 2 minutes), copies the installed `coral-update.exe` into `<data>/updates/apply` (hash-checked against the installed program, so a running updater never holds the install folder open), starts that copy as `apply` detached from Coral (no console, its own process group, out of Coral's job objects where the job allows breakaway, no inherited handle), and answers 202 `{"ok":true,"version":...,"quitting":true}`. The server then quits with exit code 5; the tray's supervisor takes 5 as "the updater has Coral" and ends itself and the dashboard window instead of starting the server again. `coral-update apply` consumes the marker first: run by hand, from a script or stale, it prints `not_requested` (or `request_expired`, `request_invalid`) and asks Windows nothing.

409 answers (the server keeps running, nothing changed): `unsupported_platform` (not Windows: macOS and Linux install through the updater too, and on every platform an install needs a person's click on this computer (Update and relaunch on macOS and Linux, Install update on Windows); the Windows Installer prompt is only what makes Windows ask once more), `install_unavailable` (this Coral is not under the tray), `nothing_staged`, `stale_version` (the version the page showed is not the staged one), `apply_not_enabled` (the updater's apply switch is off for this platform; every release platform has it on since #7325), `updates_off` (a development, beta or Dropbox build, or `CORAL_AUTO_UPDATE=off`), `install_not_supported` (not a Coral registered with Windows Installer for this computer under Program Files: a portable copy, or one Windows does not know), `updater_unavailable` (the installed updater could not be asked), `busy` (one is already under way); 500 `updater_not_started` when the copy or the start failed. The server asks the installed updater first (`coral-update status --json`: `feature`, `apply_enabled` and the `install` object every platform fills, `{kind, unsupported, writable}`, where `writable` means the updater can replace this install: on Windows `msi` and writable for a per-machine MSI the apply can update, `portable`, `unregistered` or `unwritable` with the apply's word in `unsupported` otherwise; it reads local files only) and quits for the update only when the updater would install, because once the server has quit nobody else starts Coral. If the updater then answers without installing anything (`off`, `not_enabled`, `unsupported_install`, or the updates folder unusable), it starts Coral again from the server's own folder, which the one-time marker records (`install_dir`), and says `restart_failed` in its answer when that fails.

Coral Hub's relaunch (`POST /api/system/update/relaunch`, and the status when a request comes through Coral Hub) is ON in every build with the updater (`updateRelaunchFeature` in `internal/server/routes/relaunch_feature_on.go`, on since v2.0.51), so an update can be started from Coral Hub as well as by the click on this computer (Update and relaunch on macOS and Linux, Install update on Windows; on Windows a Hub relaunch is refused, as below). The status's `last_rollback.reason` is one of `did_not_start`, `not_healthy` (the updater's health check failed), `swap_failed` (the swap did not happen: it failed, or the installed folder was not found; one word on purpose, the set is closed for Coral Hub), `verify_failed` or `interrupted` (the apply was cut off and rolled back), else `other`. This computer's own update routes are on in every build once the updater is there (#7343): `GET /api/system/update` for the dashboard (it says `relaunch_available: false` while the Hub's relaunch is off, and the page then draws no Coral Hub row in Settings and no relaunch switch under Coral Hub and remote access; the cloud status says the same as `hub_relaunch_available`), `POST /api/system/update/check`, `PUT /api/system/update/settings`, `POST /api/system/update/relaunch-local` and `POST /api/system/update/install`. So is the background job: with the automatic switch on (the default; `CORAL_AUTO_UPDATE=off` or the Settings switch turns it off, a Homebrew install and the development, beta and Dropbox builds never check), Coral looks for a promoted release a few times a day (five minutes after it starts, then about every six hours, longer after a failure), downloads it and verifies it, and keeps it staged; it contacts GitHub only. Once it is on, it is refused on Windows with 409 `local_approval_needed`: it would leave Coral stopped behind a prompt nobody sees. macOS and Linux keep it. The Windows apply is ON too (`applyEnabledWindows` in `cmd/coral-update/apply_switch.go`, #7320: a real 1.4.161 MSI to the promoted 1.4.162 on a Windows runner, with off, no click, a stale click, a tampered package and a downgrade all refused; real non-admin installs and the rollback were not exercised there; MSI installs only, a portable copy never updates); the macOS apply is ON since v1.4.167 (`applyEnabledDarwin`, #7325): a macOS Coral updates itself from a staged, re-verified release (Sigstore, the pinned Developer ID team, the signature of the new app checked with codesign and spctl) by an atomic swap of the app and a relaunch, and swaps back if the new app does not stay up; it was proved by a real install of the promoted 1.4.162 over a 1.4.161 app. Linux is ON too (`applyEnabledLinux`, #7327's rehearsal, run 40131682431: update, tampered package, wrong key, unhealthy new release and crash all pass): a tarball install in a folder Coral owns and the user can write updates by exchanging the folder with a new one built beside it, keeping the old for the rollback; a package manager's files, a shared folder or an unwritable one are refused with the reason. Until Windows releases are Authenticode-signed, a Windows package is accepted on its checksums and the Sigstore bundle alone (the update's history says `unsigned_package`); once they are signed, one reviewed line (`RequireSignedWindowsPackage` in `internal/updater/apply/authenticode_require.go`, off now) makes the signature required, and the signer is pinned down to the leaf's whole subject (the hex of its DER, not a display text) and its Trusted Signing certificate policy (both empty until the first signed release; the switch cannot be on while either is empty, and release.yml checks the signed MSI against the same pins before publishing, and refuses to build a release that is not signed while the switch is on). The rollback package, the version already installed, is never required to be signed.

### API Key Middleware

- Strict local auth is on by default: localhost alone is not a credential.
- The dashboard uses its sign-in cookie; signed CLI requests and agent session tokens have their own identity and route permissions.
- Remote callers need a permitted credential. API-key auth does not replace an agent's session identity.
- See [Authentication](auth.md) for public paths, Hub-only mode and proxy handling.

## Settings row help

Details linked from the Settings dialog.

### Tell me when a new version is out

A notice in this browser. Downloading and installing are under Updates.

### Desktop alerts

An alert on this computer while this tab is in the background.

This browser only. Shows the agent and computer names (your OS may keep them in its notification history), never agent output. May duplicate a local alert.

### Git scan interval

How often Coral rescans git for changed files. Scanning a large repository is slow — stretch this out, or turn it off and use the refresh button.

### Fit pane width

With the tmux backend, the terminal takes the size of this browser window.

### Terminal backend

Agents keep running when you quit Coral, and can reach each other's terminals.

tmux: Agents keep running when Coral restarts, upgrades or crashes, and Coral picks them up again afterwards. Coral keeps its terminals in a tmux server whose socket sits in your Coral data folder. Any agent, and any other program running as you, can find that socket and read or type into other agents' terminals. Choose this if you restart or upgrade Coral often.

pty: Coral holds each terminal itself, so there is no shared socket for an agent to use against another agent. The price: agents end whenever Coral restarts, upgrades or crashes (Coral puts them to sleep first when it stops cleanly, and marks them asleep at the next start after a crash). When Coral starts again it wakes them one at a time (not if Coral has restarted several times in a row; up to the number set below; more after you confirm; you can turn this off), and they resume their conversation, but a tool that was running is not continued.

macOS: with pty, other programs normally cannot reach Coral's terminals; with tmux they can, through the socket. Neither backend separates Coral from programs running with your full user rights; for that, run agents under a separate account.

Linux: with pty, a program running as you can still reach Coral's terminals through /proc today, so pty protects agents from tmux-style access, not from every program running as you.

This Coral runs agents in its own terminals (pty), the only backend here (no tmux on this system). Agents end when Coral restarts or upgrades; when it starts again Coral wakes them (up to the number set below; more after you confirm; you can turn this off), and they resume their conversation.

### Wake agents after a restart

Resumes what was running when Coral stopped.

Coral wakes them one at a time when it starts, and they resume their conversation with the permissions they ran with, including an agent that bypassed permissions. More than the number below: Coral asks first. Agents you put to sleep stay asleep.

### Custom models

Model ids are passed to the CLI as they are written here. They appear in every model picker, including the one that switches a running agent's model.

### Default working directory

The folder a new agent starts in.

### Default thinking

How much Claude thinks before it answers, for agents launched with no choice of their own. A model that does not take a level uses the nearest one it does.

### Resume after API errors

Wakes an agent again after a rate limit or API error. When an agent's CLI stops on a rate limit, an overload or another API error, Coral wakes it again after about 2, then 5, then 15 minutes, and stops trying after the third. Waking the agent yourself starts the count again.

### Name each agent's goal

Haiku writes a short goal line from your requests.

Coral asks Claude Code's smallest model (Haiku) for a short goal line for each agent, from your requests only: once when the agent first answers, then for a new request at most every 30 minutes. Each one is a short call made with your Claude Code account (about 1,300 input tokens). When off, the goal shows your first prompt.

### Run agents at lower priority

Keeps the dashboard quick while agents are busy. Agents and everything they start (builds, test runs) run below Coral itself (nice +10 on Mac and Linux, below normal on Windows), so the dashboard, Coral Hub and your own apps stay quick while agents use every CPU. It changes scheduling only, never what an agent may do. Applies to agents started after the change.

### Attach files linked in posts

Saves an image or Markdown file an agent links in a post, so the team can open it. When on, an agent's own board post that links a local image (png, jpg, gif, webp) or Markdown file changed in the last day has it stored as an artifact, so the team and Coral Hub can open it. When off, links stay as written and agents upload with coral-agent artifact upload.

### Coral artifact reminders

Asks an agent to publish to Coral when it publishes to claude.ai. When an agent publishes to claude.ai, Coral types one note into its terminal asking for a Coral artifact instead (coral-agent artifact upload) and a link to it. Once per artifact; Coral never uploads or posts for the agent. When off, nothing is typed.

### Enable launch into git worktree (experimental)

Experimental, and off until you turn it on: a team can then be launched into its own git worktree.

### Skip Codex's review of Coral's hooks

Turns off a safety check: Codex will not ask you to review Coral's hooks.

Codex asks you to review new hooks before it runs them, because a trusted hook runs outside its sandbox. This is on by default, on every OS: Coral trusts its own hooks, and only those exact commands, for each Codex agent it launches, so the agent starts without that question; your own hooks and a repository's still ask, while plugin hooks follow the separate trusted-publishers list below it. Turn the switch off and Codex asks every time. Applies to Codex agents launched after the change, and can only be changed on this computer.

### Artifact store limit

The most space stored artifacts may take.

Above it, agents' new uploads are refused until you delete some (Team Artifacts > Delete). 0 means no limit. Saved task and session diffs aren't counted.

### Received files limit

The most space received files may take.

Files sent to this computer by other teams and Corals. Above it, new received files are refused; nothing is deleted, and your agents' own uploads are not affected. The default is 2; 0 means no limit.

### Older than

Prune deletes saved diffs of finished tasks and stopped sessions, and artifacts nothing links, older than the days you choose. Shrink rewrites saved diffs of finished tasks without secrets, dot-files, binaries and big files (the code changes stay). Kept artifacts and anything still linked are never touched. Each shows what it would do first.

### Prune every hour

Does the same as Prune by itself, once an hour. After you turn it on, nothing is removed until you review what it would do, or 24 hours later; each run frees at most 2 GiB.

### Terminal logs

Kept after an agent is stopped.

Each agent's terminal output stays in the logs folder of Coral's data folder. Deleting removes the logs of agents that have ended; the log of a live, sleeping or archived agent is never touched.

### Examples

The example job and workflow Coral added to Automations.

They are there to show what Automations does. Removing them deletes only those; your own jobs and workflows stay.

### Board message search

An index that makes a search of board messages faster.

On by default. It takes disk, about 0.6 times the text of the messages, and is built in the background after Coral starts: a search reads every message until it is ready. To turn it off, start Coral with CORAL_BOARD_SEARCH_INDEX=off; the index is then dropped.

### Kept worktrees

Kept because they still hold your work.

Git worktrees Coral made for teams and jobs and kept when they stopped. Remove one when you no longer need it: Coral never forces a removal, so unsaved changes or unmerged commits keep it.

### Accounts

Agents sign in through each CLI's own login, not a key stored in Coral. Check asks Claude, Pi, and OpenCode; Pi signs in per provider and says which one. Where the CLI has a non-interactive login (Claude: `claude auth login`), a Sign in button starts it on this computer; through the Hub the button is hidden and the text says to sign in on the computer. Pi's login is interactive (start pi and run /login), so it shows the instruction text instead of a button.

### Database encryption

Applies after restart.

Official release packages store `sessions.db` and `messageboard.db` as plain, unencrypted SQLite (`SQLite format 3` header) and hide this setting. Whole-database encryption (SQLCipher) is an experimental, opt-in source-build feature (`CGO_ENABLED=1` with `-tags sqlcipher,fts5`) and is not included in release downloads. In an encrypted source build, Coral never stores a database password in browser storage, URLs, logs, or ordinary settings.

### Usage analytics

Anonymous product events only, no prompts.

No prompts, transcripts or secrets are sent.

### Record what Coral types (debug)

Saves everything Coral sends to agent terminals, including anything typed or pasted, such as passwords. For troubleshooting only: turn it off afterwards. Applies immediately.

### Remote access

Lets other devices control agents and read files as you do; unencrypted unless TLS is on.

They can also change settings. TLS is on when Coral was started with --tls-cert and --tls-key, or when you reach it through Coral Hub. A device needs your password or API key.

### Manage other computers

Adds a Computers tab; whoever signs in here controls every computer you add.

It uses this Coral's own address, port and sign-in: the API key from other computers, and Remote access above for who can reach it. Nothing new listens. Turning it off keeps the computers you added.

### Default model

Pick a default model from each provider's list, or type any model id (leave it blank to use the CLI's own default). Applies at once to new agents unless you pick another model at launch.

### Custom permission modes

A custom mode is the list of permission flags passed to the CLI at launch, one per line. Custom modes appear after the built-in modes wherever a permission mode is chosen. Coral only accepts each CLI's permission flags and checks them again at every launch.

### Resume at limit reset

Off by default. When on, agents stopped by a vendor usage limit resume automatically once the vendor's reset time arrives; agents that exited on their own stay asleep.

### Google sharing (experimental)

Off until you turn it on. Lets you share a Markdown artifact directly to a Google Doc (macOS only).
