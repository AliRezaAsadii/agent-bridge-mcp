import { execFile } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { discoverLanguageServer } from "./antigravityDiscovery.js";

const execFileAsync = promisify(execFile);

export interface ConversationObject {
  id: string;
  metadata?: {
    createTime?: string;
    projectId?: string;
    environmentId?: string;
    parentConversationId?: string;
    rootConversationId?: string;
    tags?: string[];
  };
  annotations?: {
    title?: string;
    tags?: string[];
    archived?: boolean;
    pinned?: boolean;
    starred?: boolean;
    conversationGroupId?: string;
  };
  state?: {
    summary?: string;
    runState?: "RUN_STATE_IDLE" | "RUN_STATE_RUNNING" | "RUN_STATE_CANCELLING" | string;
    updateTime?: string;
  };
}

export interface AntigravityStatus {
  conversationServiceConfigured: boolean;
  /** "env" when set via ANTIGRAVITY_LS_ADDRESS, "desktop_app" when found from the running app. */
  conversationServiceSource: "env" | "desktop_app" | null;
  lsAddress: string | null;
  agyCliPath: string | null;
  appDataDir: string;
}

export class AntigravityClient {
  private lsAddress: string | undefined;
  private csrfToken: string | undefined;
  private readonly lsFromEnv: boolean;
  private readonly appDataDir: string;
  private readonly agyCliHint: string | undefined;

  constructor() {
    this.lsAddress = process.env.ANTIGRAVITY_LS_ADDRESS?.trim() || undefined;
    this.csrfToken = process.env.ANTIGRAVITY_CSRF_TOKEN?.trim() || undefined;
    this.lsFromEnv = Boolean(this.lsAddress && this.csrfToken);
    this.appDataDir =
      process.env.ANTIGRAVITY_APP_DATA_DIR?.trim() ||
      path.join(os.homedir(), ".gemini", "antigravity");
    this.agyCliHint = process.env.AGY_CLI_PATH?.trim() || undefined;
  }

  public isConversationServiceConfigured(): boolean {
    return Boolean(this.lsAddress && this.csrfToken);
  }

  /**
   * Make ConversationService usable: explicit env vars win, otherwise look for a
   * running Antigravity desktop app. Pass refresh to rediscover after the app restarts.
   */
  public async resolveConversationService(refresh = false): Promise<boolean> {
    if (this.lsFromEnv) return true;
    if (this.isConversationServiceConfigured() && !refresh) return true;
    const endpoint = await discoverLanguageServer();
    this.lsAddress = endpoint?.address;
    this.csrfToken = endpoint?.csrfToken;
    return Boolean(endpoint);
  }

  public async findAgyCli(): Promise<string | null> {
    const candidates = [
      this.agyCliHint,
      path.join(os.homedir(), ".local", "bin", "agy"),
      path.join(os.homedir(), ".antigravity", "bin", "agy"),
      "/usr/local/bin/agy",
    ].filter((p): p is string => Boolean(p));

    for (const candidate of candidates) {
      if (fs.existsSync(candidate)) {
        return candidate;
      }
    }

    try {
      const { stdout } = await execFileAsync("which", ["agy"], { timeout: 2000 });
      const resolved = stdout.trim();
      return resolved || null;
    } catch {
      return null;
    }
  }

  public async getStatus(): Promise<AntigravityStatus> {
    const configured = await this.resolveConversationService();
    return {
      conversationServiceConfigured: configured,
      conversationServiceSource: configured ? (this.lsFromEnv ? "env" : "desktop_app") : null,
      lsAddress: this.lsAddress ?? null,
      agyCliPath: await this.findAgyCli(),
      appDataDir: this.appDataDir,
    };
  }

  private async callService<T>(method: string, body: Record<string, unknown>): Promise<T> {
    await this.resolveConversationService();
    try {
      return await this.callServiceOnce<T>(method, body);
    } catch (err) {
      // The desktop app gets a new port and token on every launch
      if (this.lsFromEnv || !(await this.resolveConversationService(true))) throw err;
      return this.callServiceOnce<T>(method, body);
    }
  }

  private async callServiceOnce<T>(method: string, body: Record<string, unknown>): Promise<T> {
    if (!this.lsAddress || !this.csrfToken) {
      throw new Error(
        "Antigravity ConversationService is not configured. Set ANTIGRAVITY_LS_ADDRESS and ANTIGRAVITY_CSRF_TOKEN environment variables, or use the bridge_* tools for two-way agent chat.",
      );
    }

    const url = `http://${this.lsAddress}/product.v1.ConversationService/${method}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": this.csrfToken,
      },
      body: JSON.stringify(body),
    });

    const text = await res.text();
    if (!res.ok) {
      throw new Error(`ConversationService/${method} failed (${res.status}): ${text}`);
    }
    return JSON.parse(text) as T;
  }

  public async createConversation(params: {
    prompt?: string;
    title?: string;
    model?: string;
    tags?: string[];
    projectId?: string;
    environmentId?: string;
  }): Promise<ConversationObject> {
    const payload: Record<string, unknown> = {};
    if (params.title) payload.title = params.title;
    if (params.model) payload.model = params.model;
    if (params.tags?.length) payload.tags = params.tags;
    if (params.projectId) payload.projectId = params.projectId;
    if (params.environmentId) payload.environmentId = params.environmentId;
    if (params.prompt) payload.prompt = [{ text: params.prompt }];

    const resp = await this.callService<{ conversation: ConversationObject }>(
      "CreateConversation",
      payload,
    );
    return resp.conversation;
  }

  public async listConversations(params: {
    pageSize?: number;
    pageToken?: string;
    projectId?: string;
    tags?: string[];
    includeArchived?: boolean;
  }): Promise<{ conversations: ConversationObject[]; nextPageToken?: string }> {
    const payload: Record<string, unknown> = {
      pageSize: params.pageSize ?? 20,
      includeArchived: params.includeArchived ?? false,
    };
    if (params.pageToken) payload.pageToken = params.pageToken;
    if (params.projectId) payload.projectId = params.projectId;
    if (params.tags?.length) payload.tags = params.tags;

    const resp = await this.callService<{
      conversations?: ConversationObject[];
      nextPageToken?: string;
    }>("ListConversations", payload);
    return {
      conversations: resp.conversations ?? [],
      nextPageToken: resp.nextPageToken,
    };
  }

  public async getConversation(conversationId: string): Promise<ConversationObject> {
    return this.callService<ConversationObject>("GetConversation", { conversationId });
  }

  public readTranscriptReplies(conversationId: string, maxReplies = 3): string[] {
    const transcriptPath = path.join(
      this.appDataDir,
      "brain",
      conversationId,
      ".system_generated",
      "logs",
      "transcript.jsonl",
    );
    if (!fs.existsSync(transcriptPath)) {
      return [];
    }

    const lines = fs.readFileSync(transcriptPath, "utf8").split("\n");
    const replies: string[] = [];

    for (const line of lines) {
      const trimmed = line.trim();
      if (!trimmed) continue;
      try {
        const entry = JSON.parse(trimmed) as Record<string, unknown>;
        const text = extractAssistantText(entry);
        if (text) replies.push(text);
      } catch {
        // skip malformed line
      }
    }

    return replies.slice(-maxReplies);
  }

  public async ask(params: {
    prompt: string;
    title?: string;
    model?: string;
    tags?: string[];
    projectId?: string;
    wait?: boolean;
    timeoutSeconds?: number;
  }): Promise<{
    backend: "conversation_service" | "agy_cli";
    conversationId?: string;
    runState?: string;
    summary?: string;
    reply: string | null;
    timedOut: boolean;
  }> {
    if (await this.resolveConversationService()) {
      const conv = await this.createConversation({
        prompt: params.prompt,
        title: params.title ?? "External Agent Request",
        model: params.model ?? "flash",
        tags: params.tags ?? ["mcp-bridge"],
        projectId: params.projectId,
      });

      const wait = params.wait ?? true;
      if (!wait) {
        return {
          backend: "conversation_service",
          conversationId: conv.id,
          runState: conv.state?.runState,
          summary: conv.state?.summary,
          reply: null,
          timedOut: false,
        };
      }

      const timeoutMs = Math.max(5, Math.min(params.timeoutSeconds ?? 120, 600)) * 1000;
      const deadline = Date.now() + timeoutMs;
      let latest = conv;
      let sawRunning = latest.state?.runState === "RUN_STATE_RUNNING";

      while (Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 1500));
        latest = await this.getConversation(conv.id);
        const state = latest.state?.runState;
        if (state === "RUN_STATE_RUNNING") {
          sawRunning = true;
        }
        const replies = this.readTranscriptReplies(conv.id, 1);
        if (state === "RUN_STATE_IDLE" && (sawRunning || replies.length > 0)) {
          return {
            backend: "conversation_service",
            conversationId: latest.id,
            runState: state,
            summary: latest.state?.summary,
            reply: replies[0] ?? null,
            timedOut: false,
          };
        }
      }

      const replies = this.readTranscriptReplies(conv.id, 1);
      return {
        backend: "conversation_service",
        conversationId: latest.id,
        runState: latest.state?.runState,
        summary: latest.state?.summary,
        reply: replies[0] ?? null,
        timedOut: true,
      };
    }

    const agyCli = await this.findAgyCli();
    if (agyCli) {
      const timeoutMs = Math.max(5, Math.min(params.timeoutSeconds ?? 120, 600)) * 1000;
      const { stdout } = await execFileAsync(agyCli, ["-p", params.prompt], {
        timeout: timeoutMs,
        maxBuffer: 10 * 1024 * 1024,
      });
      return {
        backend: "agy_cli",
        reply: stdout.trim(),
        timedOut: false,
      };
    }

    throw new Error(
      "Neither Antigravity ConversationService (a running Antigravity desktop app, or ANTIGRAVITY_LS_ADDRESS + ANTIGRAVITY_CSRF_TOKEN) nor `agy` CLI is available. Use `bridge_send_message` + `bridge_wait_for_message` to talk with an open Antigravity session instead.",
    );
  }
}

function extractAssistantText(entry: Record<string, unknown>): string | null {
  const type = String(entry.type ?? entry.stepType ?? "").toUpperCase();
  const role = String(entry.role ?? "").toLowerCase();

  // Handle common transcript shapes cleanly
  if (
    type.includes("PLANNER_RESPONSE") ||
    type.includes("ASSISTANT") ||
    role === "assistant" ||
    role === "model"
  ) {
    if (typeof entry.response === "string" && entry.response.trim()) {
      return entry.response.trim();
    }
    if (typeof entry.text === "string" && entry.text.trim()) {
      return entry.text.trim();
    }
    if (typeof entry.content === "string" && entry.content.trim()) {
      return entry.content.trim();
    }
    const pr = entry.plannerResponse as Record<string, unknown> | undefined;
    if (pr && typeof pr.response === "string" && pr.response.trim()) {
      return pr.response.trim();
    }
    if (pr && typeof pr.modifiedResponse === "string" && pr.modifiedResponse.trim()) {
      return pr.modifiedResponse.trim();
    }
  }
  return null;
}
