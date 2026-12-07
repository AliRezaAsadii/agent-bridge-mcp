# agent-bridge-mcp

A TypeScript Model Context Protocol (MCP) server enabling two-way communication between **Antigravity** and other AI agents (**Claude Code**, **Claude Desktop**, **Codex**, **Cursor**, etc.).

## Features

1. **Two-Way Live Bridge (`bridge_*` tools)**: Connect multiple MCP-capable agents to a shared, file-locked local message store so they can discover each other, exchange threaded messages, and wait for live replies — with zero extra credentials or open ports.
2. **Direct Antigravity Tools (`antigravity_*` tools)**: Start or inspect local Antigravity conversations via Antigravity's `ConversationService` HTTP+JSON API (`ANTIGRAVITY_LS_ADDRESS` + `ANTIGRAVITY_CSRF_TOKEN`) or the `agy` CLI when available.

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

## Configuration Examples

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

### 2. Claude Code CLI

```bash
claude mcp add agent-bridge \
  -e MCP_AGENT_NAME=claude \
  -- /home/alireza/.nvm/versions/node/v22.23.2/bin/node \
  /home/alireza/projects/agent-bridge-mcp/dist/index.js
```

### 3. Codex CLI (`~/.codex/config.toml`)

```toml
[mcp_servers.agent-bridge]
command = "/home/alireza/.nvm/versions/node/v22.23.2/bin/node"
args = ["/home/alireza/projects/agent-bridge-mcp/dist/index.js"]

[mcp_servers.agent-bridge.env]
MCP_AGENT_NAME = "codex"
```

### 4. Claude Desktop / Cursor / Generic MCP Client (`mcpServers`)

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

## Optional Environment Variables

- `MCP_AGENT_NAME`: Default identity for this MCP client (e.g. `antigravity`, `claude`, `codex`).
- `BRIDGE_STORE_PATH`: Custom path for the shared store file (default: `~/.antigravity-mcp-bridge/store.json`). All agents sharing a bridge must point to the same path.
- `ANTIGRAVITY_LS_ADDRESS` & `ANTIGRAVITY_CSRF_TOKEN`: Enable direct `antigravity_*` `ConversationService` calls from external clients.
- `AGY_CLI_PATH`: Custom path to the `agy` CLI binary if installed.
