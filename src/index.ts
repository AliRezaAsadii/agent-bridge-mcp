#!/usr/bin/env node
import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { StdioServerTransport } from "@modelcontextprotocol/sdk/server/stdio.js";
import { z } from "zod";
import { AntigravityClient } from "./antigravityClient.js";
import { BridgeStore } from "./bridgeStore.js";

const defaultAgentName = process.env.MCP_AGENT_NAME?.trim() || "external-agent";
const store = new BridgeStore();
const agyClient = new AntigravityClient();

const server = new McpServer({
  name: "agent-bridge-mcp",
  version: "1.0.0",
});

// Auto-register this MCP client identity in the shared bridge store on startup
try {
  store.registerAgent(defaultAgentName, "Connected via agent-bridge-mcp");
} catch (err) {
  console.error("[agent-bridge-mcp] Failed to auto-register agent:", err);
}

function jsonText(data: unknown) {
  return {
    content: [{ type: "text" as const, text: JSON.stringify(data, null, 2) }],
  };
}

function errorText(err: unknown) {
  const message = err instanceof Error ? err.message : String(err);
  return {
    isError: true,
    content: [{ type: "text" as const, text: JSON.stringify({ error: message }, null, 2) }],
  };
}

// ============================================================================
// 1. Two-Way Agent Bridge Tools (works across Antigravity, Claude, Cursor, etc.)
// ============================================================================

server.tool(
  "bridge_register_agent",
  "Register or update an agent identity in the shared two-way bridge so other agents can discover and message it.",
  {
    name: z
      .string()
      .optional()
      .describe(`Agent name (defaults to MCP_AGENT_NAME="${defaultAgentName}")`),
    description: z.string().optional().describe("Short description of this agent's role"),
    capabilities: z
      .array(z.string())
      .optional()
      .describe("List of capabilities or specialties (e.g. ['code-review', 'frontend'])"),
  },
  async ({ name, description, capabilities }) => {
    try {
      const info = store.registerAgent(name || defaultAgentName, description, capabilities);
      return jsonText({ ok: true, storePath: store.storePath, agent: info });
    } catch (err) {
      return errorText(err);
    }
  },
);

server.tool(
  "bridge_list_agents",
  "List all agents registered on the shared two-way bridge and when they were last seen.",
  {},
  async () => {
    try {
      return jsonText({
        currentAgent: defaultAgentName,
        storePath: store.storePath,
        agents: store.listAgents(),
      });
    } catch (err) {
      return errorText(err);
    }
  },
);

server.tool(
  "bridge_send_message",
  "Send a message to another agent (for example 'antigravity', 'claude', or '*' for broadcast) over the shared two-way bridge.",
  {
    to: z.string().describe("Target agent name (e.g. 'antigravity', 'claude', or '*')"),
    content: z.string().describe("Message content to send"),
    from: z
      .string()
      .optional()
      .describe(`Sender agent name (defaults to MCP_AGENT_NAME="${defaultAgentName}")`),
    thread_id: z
      .string()
      .optional()
      .describe("Optional conversation thread ID to continue an existing discussion"),
    metadata: z
      .record(z.unknown())
      .optional()
      .describe("Optional structured JSON metadata attached to the message"),
  },
  async ({ to, content, from, thread_id, metadata }) => {
    try {
      const msg = store.sendMessage({
        from: from || defaultAgentName,
        to,
        content,
        threadId: thread_id,
        metadata,
      });
      return jsonText({ ok: true, message: msg });
    } catch (err) {
      return errorText(err);
    }
  },
);

server.tool(
  "bridge_read_messages",
  "Read messages from the shared two-way bridge for this agent or a specific thread.",
  {
    agent: z
      .string()
      .optional()
      .describe(`Agent inbox to read (defaults to MCP_AGENT_NAME="${defaultAgentName}")`),
    from: z.string().optional().describe("Filter by sender agent name"),
    thread_id: z.string().optional().describe("Filter by thread ID"),
    unread_only: z
      .boolean()
      .optional()
      .default(true)
      .describe("Only return unread messages (default: true)"),
    include_sent: z
      .boolean()
      .optional()
      .default(false)
      .describe("Also include messages sent by this agent (useful when reading a full thread)"),
    limit: z.number().int().min(1).max(200).optional().default(50),
    mark_as_read: z
      .boolean()
      .optional()
      .default(true)
      .describe("Mark returned incoming messages as read (default: true)"),
  },
  async ({ agent, from, thread_id, unread_only, include_sent, limit, mark_as_read }) => {
    try {
      const target = agent || defaultAgentName;
      const messages = store.readMessages({
        agent: target,
        from,
        threadId: thread_id,
        unreadOnly: unread_only,
        includeSent: include_sent,
        limit,
        markAsRead: mark_as_read,
      });
      return jsonText({ agent: target, count: messages.length, messages });
    } catch (err) {
      return errorText(err);
    }
  },
);

server.tool(
  "bridge_wait_for_message",
  "Wait until a new unread message arrives for this agent on the shared two-way bridge (or until timeout). Use this right after bridge_send_message to receive a live reply.",
  {
    agent: z
      .string()
      .optional()
      .describe(`Agent inbox to listen on (defaults to MCP_AGENT_NAME="${defaultAgentName}")`),
    from: z.string().optional().describe("Optional filter for a specific sender"),
    thread_id: z.string().optional().describe("Optional filter for a specific thread ID"),
    timeout_seconds: z
      .number()
      .int()
      .min(1)
      .max(300)
      .optional()
      .default(60)
      .describe("Maximum seconds to wait for a reply (1-300, default: 60)"),
    mark_as_read: z.boolean().optional().default(true),
  },
  async ({ agent, from, thread_id, timeout_seconds, mark_as_read }) => {
    try {
      const target = agent || defaultAgentName;
      const res = await store.waitForMessage({
        agent: target,
        from,
        threadId: thread_id,
        timeoutSeconds: timeout_seconds,
        markAsRead: mark_as_read,
      });
      return jsonText({
        agent: target,
        timedOut: res.timedOut,
        count: res.messages.length,
        messages: res.messages,
      });
    } catch (err) {
      return errorText(err);
    }
  },
);

server.tool(
  "bridge_list_threads",
  "List active conversation threads on the shared two-way bridge.",
  {
    agent: z
      .string()
      .optional()
      .describe("Optional agent name to filter threads and compute unread counts"),
    limit: z.number().int().min(1).max(100).optional().default(30),
  },
  async ({ agent, limit }) => {
    try {
      const threads = store.listThreads({ agent, limit });
      return jsonText({ count: threads.length, threads });
    } catch (err) {
      return errorText(err);
    }
  },
);

// ============================================================================
// 2. Direct Antigravity Conversation Tools (via ConversationService or agy CLI)
// ============================================================================

server.tool(
  "antigravity_status",
  "Check which Antigravity direct backends are configured (ConversationService HTTP API and/or agy CLI) alongside the two-way bridge store path.",
  {},
  async () => {
    try {
      const status = await agyClient.getStatus();
      return jsonText({
        currentAgent: defaultAgentName,
        bridgeStorePath: store.storePath,
        ...status,
      });
    } catch (err) {
      return errorText(err);
    }
  },
);

server.tool(
  "antigravity_ask",
  "Start a new Antigravity conversation with a prompt (via ConversationService HTTP API or agy CLI) and optionally wait for the reply.",
  {
    prompt: z.string().describe("Prompt to send to Antigravity"),
    title: z.string().optional().describe("Optional title for the Antigravity conversation"),
    model: z
      .string()
      .optional()
      .describe("Optional model tier alias ('flash_lite', 'flash', 'pro') or model ID"),
    tags: z.array(z.string()).optional().describe("Optional tags for the conversation"),
    project_id: z.string().optional().describe("Optional Antigravity project ID"),
    wait: z
      .boolean()
      .optional()
      .default(true)
      .describe("Wait until Antigravity finishes and return its reply (default: true)"),
    timeout_seconds: z
      .number()
      .int()
      .min(5)
      .max(600)
      .optional()
      .default(120)
      .describe("Maximum seconds to wait for completion (default: 120)"),
  },
  async ({ prompt, title, model, tags, project_id, wait, timeout_seconds }) => {
    try {
      const res = await agyClient.ask({
        prompt,
        title,
        model,
        tags,
        projectId: project_id,
        wait,
        timeoutSeconds: timeout_seconds,
      });
      return jsonText(res);
    } catch (err) {
      return errorText(err);
    }
  },
);

server.tool(
  "antigravity_list_conversations",
  "List local Antigravity conversations via ConversationService.",
  {
    page_size: z.number().int().min(1).max(100).optional().default(20),
    project_id: z.string().optional(),
    tags: z.array(z.string()).optional(),
    include_archived: z.boolean().optional().default(false),
  },
  async ({ page_size, project_id, tags, include_archived }) => {
    try {
      const res = await agyClient.listConversations({
        pageSize: page_size,
        projectId: project_id,
        tags,
        includeArchived: include_archived,
      });
      return jsonText(res);
    } catch (err) {
      return errorText(err);
    }
  },
);

server.tool(
  "antigravity_get_conversation",
  "Inspect a single Antigravity conversation's run state, metadata, and latest transcript replies.",
  {
    conversation_id: z.string().describe("Antigravity conversation ID"),
    include_replies: z
      .boolean()
      .optional()
      .default(true)
      .describe("Also read latest assistant replies from transcript.jsonl"),
  },
  async ({ conversation_id, include_replies }) => {
    try {
      const conversation = await agyClient.getConversation(conversation_id);
      const replies = include_replies
        ? agyClient.readTranscriptReplies(conversation_id, 5)
        : undefined;
      return jsonText({ conversation, replies });
    } catch (err) {
      return errorText(err);
    }
  },
);

async function main() {
  const transport = new StdioServerTransport();
  await server.connect(transport);
  console.error(
    `[agent-bridge-mcp] Ready (agent=${defaultAgentName}, store=${store.storePath})`,
  );
}

main().catch((err) => {
  console.error("[agent-bridge-mcp] Fatal error:", err);
  process.exit(1);
});
