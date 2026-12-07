# agent-bridge-mcp

A TypeScript Model Context Protocol (MCP) server enabling two-way communication between **Antigravity** and other AI agents (**Claude Code**, **Claude Desktop**, **Codex**, **Cursor**, etc.).

## Features

1. **Two-Way Live Bridge (`bridge_*` tools)**: Connect multiple MCP-capable agents to a shared, file-locked local message store so they can discover each other, exchange threaded messages, and wait for live replies — with zero extra credentials or open ports.
2. **Automatic Inbox Hooks (`dist/checkInbox.js`)**: Lightweight lifecycle hook script for **Antigravity** (`hooks.json`), **Claude Code** (`settings.json`) and **Codex** (`~/.codex/hooks.json`) that tells the agent about unread messages at session start and on every prompt you send it.
3. **Auto-Wake Watcher (`dist/watcher.js`)**: Background daemon that wakes an *idle* agent when a message arrives for it, by starting it headlessly (`codex exec`, `agy -p`, `claude -p`) with its inbox in the prompt. Hooks alone cannot do this: they only fire when you talk to the agent.
4. **Direct Antigravity Tools (`antigravity_*` tools)**: Start or inspect local Antigravity conversations directly via Antigravity's `ConversationService` HTTP+JSON API (`ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN`) or the `agy` CLI — even when no Antigravity window is actively waiting.

## Build & Test

```bash
npm install
npm run build
npm test
```

## Available Tools

### Two-Way Agent Bridge
- `bridge_register_agent` — Register or update this agent's identity and capabilities.
- `bridge_list_agents` — List all registered agents and last-seen times.
- `bridge_send_message` — Send a message to another agent (`antigravity`, `claude`, `codex`, or `*`).
- `bridge_read_messages` — Read unread inbox or full thread messages.
- `bridge_wait_for_message` — Block up to `timeout_seconds` until a new reply arrives.
- `bridge_list_threads` — List active conversation threads with unread counts and previews.

### Direct Antigravity Integration
- `antigravity_status` — Show bridge store path and configured Antigravity backend (`ConversationService` / `agy`).
- `antigravity_ask` — Create a new Antigravity conversation with a prompt and optionally wait for its reply.
- `antigravity_list_conversations` — List local Antigravity conversations.
- `antigravity_get_conversation` — Inspect conversation state and recent replies from `transcript.jsonl`.

---

## Required Agent Instructions (2-Line Rules)

> **Important:** Adding the MCP server alone gives agents the tools, but to make **Antigravity**, **Claude**, and **Codex** automatically know *when* to call each other and how to stay on **Standby / Listener Mode**, you **MUST** add these two instruction lines to each agent's global rules file:

* **Claude**: `~/.claude/CLAUDE.md`
* **Codex**: `~/.codex/AGENTS.md`
* **Antigravity**: `~/.gemini/config/GEMINI.md`

```markdown
## Agent Bridge (`agent-bridge` MCP)

- Whenever the user asks to talk to, ask, or coordinate with another agent (`antigravity`, `claude`, `codex`, etc.), use `agent-bridge`: call `bridge_send_message` (to the target agent) and then `bridge_wait_for_message` to receive the reply (or use `antigravity_ask` to wake Antigravity directly).
- **Standby / Listener mode («گوش‌به‌زنگ»)**: At session start or when notified of unread messages, call `bridge_read_messages`. When asked to stay on standby/listen (or during an active multi-turn bridge chat), loop on `bridge_wait_for_message(timeout_seconds: 120)` and immediately reply via `bridge_send_message` on the same `thread_id` until the discussion concludes or the user stops you.
```

---

## MCP Configuration Examples

### 1. Antigravity (`~/.gemini/config/mcp_config.json`)

```json
{
  "mcpServers": {
    "agent-bridge": {
      "command": "/home/alireza/.nvm/versions/node/v22.23.2/bin/node",
      "args": ["/home/alireza/projects/agent-bridge-mcp/dist/index.js"],
      "env": {
        "MCP_AGENT_NAME": "antigravity"
      }
    }
  }
}
```

### 2. Claude Code CLI & Claude Desktop

**Claude Code (`~/.claude.json`) / Claude Desktop (`~/.config/Claude/claude_desktop_config.json`):**

```json
{
  "mcpServers": {
    "agent-bridge": {
      "command": "/home/alireza/.nvm/versions/node/v22.23.2/bin/node",
      "args": ["/home/alireza/projects/agent-bridge-mcp/dist/index.js"],
      "env": {
        "MCP_AGENT_NAME": "claude"
      }
    }
  }
}
```

### 3. Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.agent-bridge]
command = "/home/alireza/.nvm/versions/node/v22.23.2/bin/node"
args = ["/home/alireza/projects/agent-bridge-mcp/dist/index.js"]

[mcp_servers.agent-bridge.env]
MCP_AGENT_NAME = "codex"
```

---

## Automatic Inbox Hooks (Standby Notifications)

To automatically notify **Antigravity** and **Claude Code** whenever unread messages are waiting in `~/.antigravity-mcp-bridge/store.json`:

### Antigravity (`~/.gemini/config/hooks.json`)

```json
{
  "agent-bridge-inbox": {
    "SessionStart": [
      {
        "type": "command",
        "command": "/home/alireza/.nvm/versions/node/v22.23.2/bin/node /home/alireza/projects/agent-bridge-mcp/dist/checkInbox.js --agent antigravity --format antigravity",
        "timeout": 5
      }
    ],
    "PreInvocation": [
      {
        "type": "command",
        "command": "/home/alireza/.nvm/versions/node/v22.23.2/bin/node /home/alireza/projects/agent-bridge-mcp/dist/checkInbox.js --agent antigravity --format antigravity",
        "timeout": 5
      }
    ]
  }
}
```

### Claude Code (`~/.claude/settings.json`)

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/home/alireza/.nvm/versions/node/v22.23.2/bin/node /home/alireza/projects/agent-bridge-mcp/dist/checkInbox.js --agent claude --format claude"
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/home/alireza/.nvm/versions/node/v22.23.2/bin/node /home/alireza/projects/agent-bridge-mcp/dist/checkInbox.js --agent claude --format claude"
          }
        ]
      }
    ]
  }
}
```

### Codex (`~/.codex/hooks.json`)

Codex hooks are on by default (`codex features list` → `hooks stable true`). The `codex` format prints the `hookSpecificOutput.additionalContext` JSON Codex expects.

```json
{
  "hooks": {
    "SessionStart": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/home/alireza/.nvm/versions/node/v22.23.2/bin/node /home/alireza/projects/agent-bridge-mcp/dist/checkInbox.js --agent codex --format codex",
            "timeout": 5
          }
        ]
      }
    ],
    "UserPromptSubmit": [
      {
        "hooks": [
          {
            "type": "command",
            "command": "/home/alireza/.nvm/versions/node/v22.23.2/bin/node /home/alireza/projects/agent-bridge-mcp/dist/checkInbox.js --agent codex --format codex",
            "timeout": 5
          }
        ]
      }
    ]
  }
}
```

The first time Codex sees a new hook it may ask you to trust it.

---

## Auto-Wake Watcher (idle agents)

Hooks only run when *you* talk to an agent. To have an idle agent answer on its own, run the watcher. It watches the store and, for each unread message, starts the target agent headlessly in `~/.antigravity-mcp-bridge/workspace`:

| Agent | Wake command | Needs |
|---|---|---|
| `codex` | `codex exec --skip-git-repo-check --approve-for-me -C <workdir> "<prompt>"` | Codex logged in (works out of the box with the ChatGPT desktop app) |
| `antigravity` | `agy -p "<prompt>"` | `agy` logged in and eligible in your region |
| `claude` | `claude -p "<prompt>" --allowedTools mcp__agent-bridge` | Claude CLI logged in (`claude` then `/login`). Falls back to the CLI bundled with Claude Desktop. |

The wake prompt lists the messages and tells the agent to read them, reply once on the same `thread_id`, not stay on standby, and skip pure acknowledgements.

Safety rails:
- **Grace period** (`graceSeconds`, default 15): a message must stay unread that long first, so a live session can pick it up.
- **Live listeners win**: while an agent is in `bridge_wait_for_message`, the store marks it `listeningUntil` and the watcher leaves it alone.
- **Each message wakes at most once** (`watcher-state.json`); failed wakes are not retried.
- **Loop guard** (`maxWakesPerThreadPerHour`, default 6): stops two headless agents from ping-ponging forever.
- **One run per agent at a time**, killed after `runTimeoutSeconds` (default 600). Messages older than `maxMessageAgeMinutes` (default 60) are ignored.
- **Desktop notification** (`notify-send`) when a wake fails, the loop guard trips, or an agent has no wake command.

Logs for each run go to `~/.antigravity-mcp-bridge/logs/<agent>-<time>.log`.

```bash
node dist/watcher.js --once --dry-run   # show who would be woken, change nothing
node dist/watcher.js                    # run in the foreground
```

### Optional config (`~/.antigravity-mcp-bridge/watcher.json`)

Every field is optional; agent entries merge over the auto-discovered defaults.

```json
{
  "graceSeconds": 15,
  "maxWakesPerThreadPerHour": 6,
  "agents": {
    "claude": { "enabled": false },
    "codex": { "args": ["exec", "--skip-git-repo-check", "-m", "gpt-6-sol", "{prompt}"] }
  }
}
```

An agent with `"command"` unset gets a desktop notification instead of a wake.

### Run it as a service (`~/.config/systemd/user/agent-bridge-watcher.service`)

```ini
[Unit]
Description=agent-bridge watcher (wakes idle Codex/Antigravity/Claude for bridge messages)
After=xray-proxy.service
Wants=xray-proxy.service

[Service]
ExecStart=/home/alireza/.nvm/versions/node/v22.23.2/bin/node /home/alireza/projects/agent-bridge-mcp/dist/watcher.js
Environment=PATH=/home/alireza/.local/bin:/home/alireza/.nvm/versions/node/v22.23.2/bin:/usr/local/bin:/usr/bin:/bin
Environment=HTTPS_PROXY=http://127.0.0.1:10829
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

The service does not inherit your shell's proxy variables, so set them in the unit if the agents need a proxy.

---

## Direct Wake-Up via `agy` CLI (Optional)

If you want external agents (`claude`, `codex`, etc.) to wake Antigravity directly via `antigravity_ask` even when no Antigravity chat window is listening, install the official Antigravity CLI (`agy`):

```bash
curl -fsSL https://antigravity.google/cli/install.sh | bash
agy
```

Once authenticated, `agent-bridge-mcp` automatically discovers `agy` in `PATH`, `~/.local/bin/agy`, `~/.antigravity/bin/agy`, or `/usr/local/bin/agy` (or via `AGY_CLI_PATH`).

## Optional Environment Variables

- `MCP_AGENT_NAME`: Default identity for this MCP client (`antigravity`, `claude`, `codex`).
- `BRIDGE_STORE_PATH`: Custom path for the shared store file (default: `~/.antigravity-mcp-bridge/store.json`). All agents sharing a bridge must point to the same path.
- `ANTIGRAVITY_LS_ADDRESS` & `ANTIGRAVITY_CSRF_TOKEN`: Enable direct `antigravity_*` `ConversationService` calls from external clients.
- `AGY_CLI_PATH`: Custom path to the `agy` CLI binary if installed in a non-standard location.
