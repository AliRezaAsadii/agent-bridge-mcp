#!/usr/bin/env node
import fs from "node:fs";
import { BridgeStore } from "./bridgeStore.js";

type OutputFormat = "antigravity" | "claude" | "codex" | "plain";

function parseArgs(argv: string[]): { agent: string; format: OutputFormat } {
  let agent = process.env.MCP_AGENT_NAME?.trim() || "antigravity";
  let format: OutputFormat = "plain";

  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === "--agent" && argv[i + 1]) {
      agent = argv[++i];
    } else if (arg === "--format" && argv[i + 1]) {
      const f = argv[++i];
      if (f === "antigravity" || f === "claude" || f === "codex" || f === "plain") {
        format = f;
      }
    }
  }
  return { agent, format };
}

function readStdinJson(): Record<string, unknown> | null {
  try {
    if (process.stdin.isTTY) return null;
    const raw = fs.readFileSync(0, "utf8").trim();
    if (!raw) return null;
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

function main() {
  const { agent, format } = parseArgs(process.argv.slice(2));
  const stdinPayload =
    format === "antigravity" || format === "codex" ? readStdinJson() : null;

  // For Antigravity PreInvocation hooks, only inject on the first invocation of a turn
  // so intermediate tool loops do not receive duplicate inbox reminders.
  if (
    format === "antigravity" &&
    stdinPayload &&
    stdinPayload.hookEventName === "PreInvocation" &&
    typeof stdinPayload.invocationNum === "number" &&
    stdinPayload.invocationNum > 1
  ) {
    process.stdout.write("{}\n");
    return;
  }

  const store = new BridgeStore();
  if (!fs.existsSync(store.storePath)) {
    if (format === "antigravity") process.stdout.write("{}\n");
    return;
  }

  const { messages: unread } = store.peekUnread(agent, 10);

  if (unread.length === 0) {
    if (format === "antigravity") process.stdout.write("{}\n");
    return;
  }

  const summaries = unread
    .map((m) => {
      const preview = m.content.length > 120 ? `${m.content.slice(0, 120)}...` : m.content;
      return `- from "${m.from}" (thread: ${m.threadId}): ${preview}`;
    })
    .join("\n");

  const notice =
    `[agent-bridge] You have ${unread.length} unread message(s) for "${agent}":\n` +
    `${summaries}\n` +
    `Use bridge_read_messages to read them and bridge_send_message (with the same thread_id) to reply.`;

  if (format === "antigravity") {
    const out = {
      injectSteps: [
        {
          systemMessage: {
            systemMessage: notice,
          },
        },
      ],
    };
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } else if (format === "codex") {
    // Codex hooks.json contract (SessionStart / UserPromptSubmit)
    const event =
      typeof stdinPayload?.hook_event_name === "string"
        ? stdinPayload.hook_event_name
        : "UserPromptSubmit";
    const out = { hookSpecificOutput: { hookEventName: event, additionalContext: notice } };
    process.stdout.write(`${JSON.stringify(out)}\n`);
  } else {
    process.stdout.write(`${notice}\n`);
  }
}

try {
  main();
} catch {
  // Never break an agent's hook loop on transient read errors
  if (process.argv.includes("antigravity")) {
    process.stdout.write("{}\n");
  }
}
