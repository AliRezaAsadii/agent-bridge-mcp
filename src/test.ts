import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StdioClientTransport } from "@modelcontextprotocol/sdk/client/stdio.js";

function parseToolJson(result: unknown): Record<string, unknown> {
  const r = result as { content?: Array<{ type: string; text?: string }>; isError?: boolean };
  assert.ok(!r.isError, `Expected non-error tool result, got: ${JSON.stringify(r)}`);
  const text = r.content?.[0]?.text;
  assert.ok(typeof text === "string", "Expected text content in tool result");
  return JSON.parse(text) as Record<string, unknown>;
}

async function createAgentClient(agentName: string, storePath: string) {
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [path.resolve("dist/index.js")],
    env: {
      ...process.env,
      MCP_AGENT_NAME: agentName,
      BRIDGE_STORE_PATH: storePath,
    },
  });

  const client = new Client(
    { name: `test-${agentName}`, version: "1.0.0" },
    { capabilities: {} },
  );
  await client.connect(transport);
  return { client, transport };
}

async function runTests() {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "agy-mcp-test-"));
  const storePath = path.join(tmpDir, "store.json");

  const agy = await createAgentClient("antigravity", storePath);
  const claude = await createAgentClient("claude", storePath);

  try {
    // 1. Verify tools list
    const { tools } = await claude.client.listTools();
    const toolNames = tools.map((t) => t.name).sort();
    assert.ok(toolNames.includes("bridge_send_message"), "Missing bridge_send_message");
    assert.ok(toolNames.includes("bridge_wait_for_message"), "Missing bridge_wait_for_message");
    assert.ok(toolNames.includes("antigravity_ask"), "Missing antigravity_ask");
    assert.ok(toolNames.includes("antigravity_status"), "Missing antigravity_status");
    console.log(`✓ Listed ${toolNames.length} MCP tools:`, toolNames.join(", "));

    // 2. Verify agents auto-registered
    const agentsRes = parseToolJson(
      await claude.client.callTool({ name: "bridge_list_agents", arguments: {} }),
    );
    const agentNames = (agentsRes.agents as Array<{ name: string }>).map((a) => a.name);
    assert.ok(agentNames.includes("antigravity"), "antigravity not registered");
    assert.ok(agentNames.includes("claude"), "claude not registered");
    console.log("✓ Both agents auto-registered:", agentNames.join(", "));

    // 3. Claude sends a message to Antigravity
    const sendRes = parseToolJson(
      await claude.client.callTool({
        name: "bridge_send_message",
        arguments: {
          to: "antigravity",
          content: "Salam Antigravity! Ready to review the API?",
        },
      }),
    );
    const sentMsg = sendRes.message as { id: string; threadId: string; from: string; to: string };
    assert.equal(sentMsg.from, "claude");
    assert.equal(sentMsg.to, "antigravity");
    console.log(`✓ Claude sent message (${sentMsg.id}) on thread ${sentMsg.threadId}`);

    // 4. Verify checkInbox hook helper detects unread message without marking it read
    const hookOut = execFileSync(
      process.execPath,
      [path.resolve("dist/checkInbox.js"), "--agent", "antigravity", "--format", "antigravity"],
      {
        env: { ...process.env, BRIDGE_STORE_PATH: storePath },
        input: JSON.stringify({ hookEventName: "PreInvocation", invocationNum: 1 }),
        encoding: "utf8",
      },
    );
    const hookJson = JSON.parse(hookOut) as {
      injectSteps?: Array<{ systemMessage?: { systemMessage?: string } }>;
    };
    assert.ok(
      hookJson.injectSteps?.[0]?.systemMessage?.systemMessage?.includes("claude"),
      `Expected inbox hook to mention sender claude, got: ${hookOut}`,
    );
    console.log("✓ checkInbox hook detected unread message (Antigravity JSON contract)");

    // 5. Antigravity reads the message
    const readRes = parseToolJson(
      await agy.client.callTool({
        name: "bridge_read_messages",
        arguments: { unread_only: true },
      }),
    );
    assert.equal(readRes.count, 1);
    console.log("✓ Antigravity read unread message from Claude");

    // 5. Claude starts waiting concurrently while Antigravity replies
    const waitPromise = claude.client.callTool({
      name: "bridge_wait_for_message",
      arguments: {
        thread_id: sentMsg.threadId,
        timeout_seconds: 10,
      },
    });

    await new Promise((r) => setTimeout(r, 250));

    await agy.client.callTool({
      name: "bridge_send_message",
      arguments: {
        to: "claude",
        thread_id: sentMsg.threadId,
        content: "Salam Claude! Yes, send over the schema.",
      },
    });

    const waitRes = parseToolJson(await waitPromise);
    assert.equal(waitRes.timedOut, false);
    assert.equal(waitRes.count, 1);
    const replyMsg = (waitRes.messages as Array<{ from: string; content: string }>)[0];
    assert.equal(replyMsg.from, "antigravity");
    assert.match(replyMsg.content, /send over the schema/);
    console.log("✓ Claude received live reply via bridge_wait_for_message");

    // 6. Verify threads list and antigravity_status
    const threadsRes = parseToolJson(
      await agy.client.callTool({ name: "bridge_list_threads", arguments: {} }),
    );
    assert.equal(threadsRes.count, 1);
    const statusRes = parseToolJson(
      await claude.client.callTool({ name: "antigravity_status", arguments: {} }),
    );
    assert.equal(statusRes.bridgeStorePath, storePath);
    console.log("✓ bridge_list_threads and antigravity_status verified");

    console.log("\nALL TESTS PASSED!");
  } finally {
    await agy.client.close();
    await claude.client.close();
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

runTests().catch((err) => {
  console.error("Test failed:", err);
  process.exit(1);
});
