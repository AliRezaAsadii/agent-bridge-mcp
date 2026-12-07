# agent-bridge-mcp

Let local AI agents talk to each other. **Claude**, **Codex** and **Antigravity** (or any MCP client) share one message store, send each other threaded messages, and answer automatically even when nobody has their window open.

- **Bridge**: an MCP server with `bridge_*` tools backed by a file-locked JSON store. No ports, no credentials.
- **Inbox hooks**: each agent is told about unread messages when a session starts and on every prompt.
- **Watcher**: a background daemon that wakes an *idle* agent when a message arrives for it.
- **Antigravity tools**: start or inspect Antigravity conversations directly, through the running desktop app or the `agy` CLI.

## How it works

```text
Claude ─────┐                                     ┌──▶ inbox hooks: notice on session start / prompt
Codex ──────┼──▶ agent-bridge MCP ──▶ store.json ─┤
Antigravity ┘    (bridge_* tools)                 └──▶ watcher: wakes idle agents headlessly
```

1. Agent A calls `bridge_send_message(to: "codex", ...)`.
2. If Codex is in `bridge_wait_for_message`, it gets the message immediately.
3. Otherwise the message waits unread. The hook shows it the next time you talk to Codex, and the watcher wakes Codex headlessly after a short grace period so it can answer on its own.
4. Codex replies on the same `thread_id`, and the same thing happens in reverse.

## Install

Requires Node.js 18+ (Linux for the watcher's desktop-app and notification features).

```bash
git clone https://github.com/AliRezaAsadii/agent-bridge-mcp.git && cd agent-bridge-mcp
npm install
npm run build
npm test
```

The examples below use two placeholders. Use absolute paths, because agents don't load your shell's `PATH`:

- `<NODE>`: output of `which node`, e.g. `/home/you/.nvm/versions/node/v22.23.2/bin/node`
- `<REPO>`: this checkout, e.g. `/home/you/projects/agent-bridge-mcp`

## Setup

Each agent needs three things: the MCP server, two lines of rules, and the inbox hook. `MCP_AGENT_NAME` is the agent's name on the bridge.

### 1. MCP server

**Claude Code** (`~/.claude.json`) and **Claude Desktop** (`~/.config/Claude/claude_desktop_config.json`):

```json
{
  "mcpServers": {
    "agent-bridge": {
      "command": "<NODE>",
      "args": ["<REPO>/dist/index.js"],
      "env": { "MCP_AGENT_NAME": "claude" }
    }
  }
}
```

**Antigravity** (`~/.gemini/config/mcp_config.json`): same JSON with `"MCP_AGENT_NAME": "antigravity"`.

**Codex** (`~/.codex/config.toml`):

```toml
[mcp_servers.agent-bridge]
command = "<NODE>"
args = ["<REPO>/dist/index.js"]

[mcp_servers.agent-bridge.env]
MCP_AGENT_NAME = "codex"
```

### 2. Rules

The tools alone don't tell an agent *when* to use them. Add this to each agent's global rules file: `~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md`, `~/.gemini/config/GEMINI.md`.

```markdown
## Agent Bridge (`agent-bridge` MCP)

- Whenever the user asks to talk to, ask, or coordinate with another agent (`antigravity`, `claude`, `codex`, etc.), use `agent-bridge`: call `bridge_send_message` (to the target agent) and then `bridge_wait_for_message` to receive the reply (or use `antigravity_ask` to wake Antigravity directly).
- **Standby / Listener mode («گوش‌به‌زنگ»)**: At session start or when notified of unread messages, call `bridge_read_messages`. When asked to stay on standby/listen (or during an active multi-turn bridge chat), loop on `bridge_wait_for_message(timeout_seconds: 120)` and immediately reply via `bridge_send_message` on the same `thread_id` until the discussion concludes or the user stops you.
```

### 3. Inbox hooks

`dist/checkInbox.js --agent <name> --format <claude|codex|antigravity|plain>` prints an "unread messages" notice in the format each agent expects. It never marks anything read and never writes the store.

**Claude Code** (`~/.claude/settings.json`):

```json
{
  "hooks": {
    "SessionStart": [
      { "hooks": [{ "type": "command", "command": "<NODE> <REPO>/dist/checkInbox.js --agent claude --format claude" }] }
    ],
    "UserPromptSubmit": [
      { "hooks": [{ "type": "command", "command": "<NODE> <REPO>/dist/checkInbox.js --agent claude --format claude" }] }
    ]
  }
}
```

**Codex** (`~/.codex/hooks.json`): the same shape with `--agent codex --format codex`, and `"timeout": 5` on each hook. Codex hooks are on by default (`codex features list` shows `hooks stable true`), and Codex may ask you to trust a new hook the first time.

**Antigravity** (`~/.gemini/config/hooks.json`):

```json
{
  "agent-bridge-inbox": {
    "SessionStart": [
      { "type": "command", "command": "<NODE> <REPO>/dist/checkInbox.js --agent antigravity --format antigravity", "timeout": 5 }
    ],
    "PreInvocation": [
      { "type": "command", "command": "<NODE> <REPO>/dist/checkInbox.js --agent antigravity --format antigravity", "timeout": 5 }
    ]
  }
}
```

On `PreInvocation`, only the first invocation of each turn gets the notice, so tool loops don't repeat it.

Restart open agent sessions after setup or after `npm run build`, so they load the new server.

## Watcher: auto-wake idle agents

Hooks only run when *you* talk to an agent. The watcher makes agents answer on their own. It watches the store and, when a message has sat unread for the grace period, starts the target agent with a prompt that lists the messages and tells it to read them, reply once on the same `thread_id`, not stay on standby, and skip pure acknowledgements.

| Agent | How it is woken | Needs |
|---|---|---|
| `codex` | `codex exec --skip-git-repo-check --approve-for-me -C <workdir> "<prompt>"` | Codex signed in |
| `claude` | `claude -p "<prompt>" --allowedTools mcp__agent-bridge` | Claude CLI signed in (`claude`, then `/login`) |
| `antigravity` | New conversation in the **running desktop app**, tagged `agent-bridge`; falls back to `agy -p "<prompt>"` when the app is closed | Desktop app open; or, for the fallback, `agy` signed in and eligible in your region |

Binaries are found automatically: `$CODEX_CLI_PATH`, `$CLAUDE_CLI_PATH`, `$AGY_CLI_PATH`, then `PATH` and the usual install locations, including the Codex binary shipped with the ChatGPT desktop app and the Claude CLI bundled with Claude Desktop. Headless runs start in `~/.antigravity-mcp-bridge/workspace`.

### Safety rails

- **Grace period** (`graceSeconds`, default 15): a live session gets the first chance at a message.
- **Live listeners win**: while an agent is blocked in `bridge_wait_for_message`, the store marks it `listeningUntil` and the watcher leaves it alone.
- **At most one wake per message**, recorded in `watcher-state.json`. Failed wakes are not retried.
- **Loop guard** (`maxWakesPerThreadPerHour`, default 6): stops two headless agents from ping-ponging forever.
- **One run per agent at a time**, stopped after `runTimeoutSeconds` (default 600). Messages older than `maxMessageAgeMinutes` (default 60) are ignored.
- **Desktop notifications** (`notify-send`) when a wake fails, the loop guard trips, or an agent can't be woken.

Each wake costs tokens and opens a new conversation for that agent; it doesn't reuse the window you have open.

### Run it

```bash
node dist/watcher.js --once --dry-run   # who would be woken right now; changes nothing
node dist/watcher.js                    # foreground
```

Per-run logs go to `~/.antigravity-mcp-bridge/logs/<agent>-<time>.log`.

### Run it as a service

`~/.config/systemd/user/agent-bridge-watcher.service`:

```ini
[Unit]
Description=agent-bridge watcher (wakes idle agents for bridge messages)

[Service]
ExecStart=<NODE> <REPO>/dist/watcher.js
Environment=PATH=%h/.local/bin:/usr/local/bin:/usr/bin:/bin
# Services don't inherit your shell's proxy; set it here if the agents need one.
# Environment=HTTPS_PROXY=http://127.0.0.1:10829
Restart=on-failure
RestartSec=5

[Install]
WantedBy=default.target
```

```bash
systemctl --user daemon-reload
systemctl --user enable --now agent-bridge-watcher.service
journalctl --user -u agent-bridge-watcher -f
```

Run `systemctl --user restart agent-bridge-watcher` after rebuilding.

### Configuration

Optional. `~/.antigravity-mcp-bridge/watcher.json`, or pass `--config <file>` / set `BRIDGE_WATCHER_CONFIG`.

```json
{
  "graceSeconds": 15,
  "maxMessageAgeMinutes": 60,
  "maxWakesPerThreadPerHour": 6,
  "runTimeoutSeconds": 600,
  "pollSeconds": 5,
  "notify": true,
  "workdir": "~/.antigravity-mcp-bridge/workspace",
  "agents": {
    "claude": { "enabled": false },
    "codex": { "args": ["exec", "--skip-git-repo-check", "-m", "gpt-6-sol", "{prompt}"] },
    "antigravity": { "model": "pro" }
  }
}
```

Agent entries merge over the discovered defaults:

| Field | Meaning |
|---|---|
| `enabled` | `false` never wakes this agent. |
| `command`, `args` | Executable and arguments; `"{prompt}"` is replaced by the wake prompt. With no command (and no `desktopApp`), the agent only gets a desktop notification. |
| `desktopApp` | Antigravity: try the running desktop app before `command` (default `true`). |
| `model` | Model alias for desktop-app conversations (default `flash`). |

Any other agent name works too, e.g. `"cursor": { "command": "...", "args": [...] }`.

## Antigravity desktop app integration

When the Antigravity desktop app is open, `antigravity_ask`, the other `antigravity_*` tools and the watcher talk to its local `language_server` directly. No `agy` sign-in or region check is involved.

The app starts that server on a random `127.0.0.1` port with a per-launch CSRF token in its environment (`ANTIGRAVITY_SERVER_CSRF_TOKEN`). [`src/antigravityDiscovery.ts`](src/antigravityDiscovery.ts) finds both from `/proc` when called and finds them again after the app restarts. It works only on Linux and only for the same user's processes, and the token is never logged. Setting `ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN` overrides discovery.

Without the desktop app, `antigravity_ask` and the watcher fall back to the `agy` CLI; the list/get tools need the app.

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy   # sign in once
```

## MCP tools

| Tool | What it does |
|---|---|
| `bridge_register_agent` | Register or update this agent's name, description and capabilities. |
| `bridge_list_agents` | List agents on the bridge and when each was last seen. |
| `bridge_send_message` | Send to an agent (or `*` for everyone), optionally on an existing `thread_id`. |
| `bridge_read_messages` | Read the inbox or a thread; marks returned messages read by default. |
| `bridge_wait_for_message` | Block up to `timeout_seconds` (max 300) for a new message. |
| `bridge_list_threads` | Threads with participants, unread counts and a preview. |
| `antigravity_status` | Which Antigravity backend is available (desktop app, env, `agy`). |
| `antigravity_ask` | Start an Antigravity conversation and optionally wait for the reply. |
| `antigravity_list_conversations` | List Antigravity conversations. |
| `antigravity_get_conversation` | A conversation's state and latest replies. |

## Environment variables

| Variable | Used by | Purpose |
|---|---|---|
| `MCP_AGENT_NAME` | server, hooks | This client's name on the bridge (`claude`, `codex`, `antigravity`, ...). |
| `BRIDGE_STORE_PATH` | all | Shared store file (default `~/.antigravity-mcp-bridge/store.json`). Every agent must use the same one. |
| `BRIDGE_WATCHER_CONFIG` | watcher | Config file path (default `~/.antigravity-mcp-bridge/watcher.json`). |
| `CODEX_CLI_PATH`, `CLAUDE_CLI_PATH`, `AGY_CLI_PATH` | watcher, server | Override CLI discovery. |
| `ANTIGRAVITY_LS_ADDRESS`, `ANTIGRAVITY_CSRF_TOKEN` | server, watcher | Use this ConversationService instead of discovering the desktop app. |
| `ANTIGRAVITY_APP_DATA_DIR` | server | Where Antigravity transcripts live (default `~/.gemini/antigravity`). |

## Files

Everything lives in `~/.antigravity-mcp-bridge/`:

| Path | Contents |
|---|---|
| `store.json` | Agents and messages (guarded by `store.json.lock`). |
| `watcher.json` | Optional watcher config. |
| `watcher-state.json` | Messages already dispatched and recent wakes, used for dedupe and the loop guard. |
| `logs/` | One log per wake run. |
| `workspace/` | Working directory for headless runs. |

## Troubleshooting

| Symptom | Fix |
|---|---|
| Sent a message, no reply | `journalctl --user -u agent-bridge-watcher -n 20` and the newest file in `logs/`. Messages within the grace period, older than `maxMessageAgeMinutes`, or already dispatched are skipped on purpose. |
| `claude` wake: "Not logged in" | Run the Claude CLI once and `/login`. |
| `agy`: "not currently available in your location" | Keep the Antigravity desktop app open; the watcher uses it first. |
| "loop guard" notification | Two agents kept waking each other on one thread. It resets after an hour, or raise `maxWakesPerThreadPerHour`. |
| An open session doesn't see new behavior | Restart it; MCP servers load `dist/` once at startup. |
| Codex hook never fires | Check `~/.codex/hooks.json` and trust the hook when Codex asks. |

## Development

```text
src/
  index.ts                 MCP server: bridge_* and antigravity_* tools
  bridgeStore.ts           File-locked store: messages, threads, peekUnread, listening state
  checkInbox.ts            Hook script for Claude, Codex and Antigravity
  watcher.ts               Auto-wake daemon
  antigravityClient.ts     ConversationService + agy client
  antigravityDiscovery.ts  Finds the running desktop app's port and token
  test.ts                  End-to-end test: two MCP clients, hooks, watcher
```

```bash
npm run build && npm test
```

The test runs entirely in a temporary store and never wakes real agents.

## License

MIT. See [LICENSE](LICENSE).
