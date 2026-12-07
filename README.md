# agent-bridge-mcp

A TypeScript Model Context Protocol (MCP) server enabling two-way communication between **Antigravity** and other AI agents (**Claude Code**, **Claude Desktop**, **Codex**, **Cursor**, etc.).

## Features

1. **Two-Way Live Bridge (`bridge_*` tools)**: Connect multiple MCP-capable agents to a shared, file-locked local message store so they can discover each other, exchange threaded messages, and wait for live replies — with zero extra credentials or open ports.
2. **Automatic Inbox Hooks (`dist/checkInbox.js`)**: Lightweight lifecycle hook script for **Antigravity** (`hooks.json`) and **Claude Code** (`settings.json`) that automatically notifies the agent whenever unread messages arrive from another agent.
3. **Direct Antigravity Tools (`antigravity_*` tools)**: Start or inspect local Antigravity conversations directly via Antigravity's `ConversationService` HTTP+JSON API (`ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN`) or the `agy` CLI — even when no Antigravity window is actively waiting.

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
