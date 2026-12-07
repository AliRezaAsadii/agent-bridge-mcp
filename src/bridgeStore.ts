import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";

export interface AgentInfo {
  name: string;
  description?: string;
  capabilities?: string[];
  registeredAt: string;
  lastSeenAt: string;
  /** Set while the agent is blocked in bridge_wait_for_message (ISO deadline). */
  listeningUntil?: string;
}

export interface BridgeMessage {
  id: string;
  threadId: string;
  from: string;
  to: string;
  content: string;
  metadata?: Record<string, unknown>;
  createdAt: string;
  readBy: string[];
}

export interface BridgeState {
  version: 1;
  agents: Record<string, AgentInfo>;
  messages: BridgeMessage[];
}

export interface ThreadSummary {
  threadId: string;
  participants: string[];
  messageCount: number;
  unreadCount: number;
  lastMessageAt: string;
  lastFrom: string;
  lastPreview: string;
}

const STALE_LOCK_MS = 15_000;
const LOCK_RETRY_MS = 25;
const LOCK_MAX_WAIT_MS = 5_000;

function sleepSync(ms: number): void {
  const buf = new SharedArrayBuffer(4);
  const arr = new Int32Array(buf);
  Atomics.wait(arr, 0, 0, ms);
}

function sleepAsync(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function emptyState(): BridgeState {
  return { version: 1, agents: {}, messages: [] };
}

export class BridgeStore {
  public readonly storePath: string;
  private readonly lockPath: string;

  constructor(storePath?: string) {
    this.storePath =
      storePath ||
      process.env.BRIDGE_STORE_PATH ||
      path.join(os.homedir(), ".antigravity-mcp-bridge", "store.json");
    this.lockPath = `${this.storePath}.lock`;
  }

  private ensureDir(): void {
    fs.mkdirSync(path.dirname(this.storePath), { recursive: true });
  }

  private acquireLock(): number {
    this.ensureDir();
    const deadline = Date.now() + LOCK_MAX_WAIT_MS;
    while (true) {
      try {
        return fs.openSync(this.lockPath, "wx");
      } catch (err: unknown) {
        const code = (err as NodeJS.ErrnoException).code;
        if (code !== "EEXIST") throw err;

        try {
          const stat = fs.statSync(this.lockPath);
          if (Date.now() - stat.mtimeMs > STALE_LOCK_MS) {
            fs.unlinkSync(this.lockPath);
            continue;
          }
        } catch {
          continue;
        }

        if (Date.now() >= deadline) {
          throw new Error(`Timed out waiting for bridge store lock: ${this.lockPath}`);
        }
        sleepSync(LOCK_RETRY_MS);
      }
    }
  }

  private releaseLock(fd: number): void {
    try {
      fs.closeSync(fd);
    } catch {
      // ignore
    }
    try {
      fs.unlinkSync(this.lockPath);
    } catch {
      // ignore
    }
  }

  private readStateUnlocked(): BridgeState {
    if (!fs.existsSync(this.storePath)) {
      return emptyState();
    }
    const raw = fs.readFileSync(this.storePath, "utf8").trim();
    if (!raw) return emptyState();
    const parsed = JSON.parse(raw) as Partial<BridgeState>;
    return {
      version: 1,
      agents: parsed.agents ?? {},
      messages: Array.isArray(parsed.messages) ? parsed.messages : [],
    };
  }

  private writeStateUnlocked(state: BridgeState): void {
    this.ensureDir();
    const tmpPath = `${this.storePath}.${process.pid}.${Date.now()}.tmp`;
    fs.writeFileSync(tmpPath, JSON.stringify(state, null, 2), "utf8");
    fs.renameSync(tmpPath, this.storePath);
  }

  private withLock<T>(fn: (state: BridgeState) => { result: T; dirty: boolean }): T {
    const fd = this.acquireLock();
    try {
      const state = this.readStateUnlocked();
      const { result, dirty } = fn(state);
      if (dirty) {
        this.writeStateUnlocked(state);
      }
      return result;
    } finally {
      this.releaseLock(fd);
    }
  }

  public registerAgent(
    name: string,
    description?: string,
    capabilities?: string[],
  ): AgentInfo {
    const normalized = name.trim();
    if (!normalized) throw new Error("Agent name cannot be empty.");
    const now = new Date().toISOString();

    return this.withLock((state) => {
      const existing = state.agents[normalized];
      const info: AgentInfo = {
        name: normalized,
        description: description ?? existing?.description,
        capabilities: capabilities ?? existing?.capabilities,
        registeredAt: existing?.registeredAt ?? now,
        lastSeenAt: now,
      };
      state.agents[normalized] = info;
      return { result: info, dirty: true };
    });
  }

  public listAgents(): AgentInfo[] {
    return this.withLock((state) => ({
      result: Object.values(state.agents).sort((a, b) =>
        b.lastSeenAt.localeCompare(a.lastSeenAt),
      ),
      dirty: false,
    }));
  }

  public sendMessage(params: {
    from: string;
    to: string;
    content: string;
    threadId?: string;
    metadata?: Record<string, unknown>;
  }): BridgeMessage {
    const from = params.from.trim();
    const to = params.to.trim();
    if (!from) throw new Error("'from' agent name cannot be empty.");
    if (!to) throw new Error("'to' agent name cannot be empty.");

    const now = new Date().toISOString();
    const message: BridgeMessage = {
      id: `msg_${crypto.randomUUID().slice(0, 12)}`,
      threadId: params.threadId?.trim() || `thread_${crypto.randomUUID().slice(0, 8)}`,
      from,
      to,
      content: params.content,
      metadata: params.metadata,
      createdAt: now,
      readBy: [from],
    };

    return this.withLock((state) => {
      if (!state.agents[from]) {
        state.agents[from] = { name: from, registeredAt: now, lastSeenAt: now };
      } else {
        state.agents[from].lastSeenAt = now;
      }
      state.messages.push(message);
      return { result: message, dirty: true };
    });
  }

  public readMessages(params: {
    agent: string;
    from?: string;
    threadId?: string;
    unreadOnly?: boolean;
    includeSent?: boolean;
    limit?: number;
    markAsRead?: boolean;
  }): BridgeMessage[] {
    const agent = params.agent.trim();
    if (!agent) throw new Error("'agent' name cannot be empty.");
    const unreadOnly = params.unreadOnly ?? false;
    const includeSent = params.includeSent ?? false;
    const markAsRead = params.markAsRead ?? true;
    const limit = Math.max(1, Math.min(params.limit ?? 50, 200));
    const now = new Date().toISOString();

    return this.withLock((state) => {
      let dirty = false;
      if (state.agents[agent]) {
        state.agents[agent].lastSeenAt = now;
        dirty = true;
      }

      const matched = state.messages.filter((m) => {
        const isAddressed = m.to === agent || m.to === "*";
        const isSent = includeSent && m.from === agent;
        if (!isAddressed && !isSent) return false;
        if (params.from && m.from !== params.from) return false;
        if (params.threadId && m.threadId !== params.threadId) return false;
        if (unreadOnly && m.readBy.includes(agent)) return false;
        return true;
      });

      const sliced = matched.slice(-limit);

      if (markAsRead) {
        for (const m of sliced) {
          if ((m.to === agent || m.to === "*") && !m.readBy.includes(agent)) {
            m.readBy.push(agent);
            dirty = true;
          }
        }
      }

      // Return copies so callers cannot mutate state
      const result = sliced.map((m) => ({ ...m, readBy: [...m.readBy] }));
      return { result, dirty };
    });
  }

  /**
   * Read-only view of an agent's unread inbox: does not mark messages as read
   * and does not touch lastSeenAt, so hooks and the watcher never write the store.
   */
  public peekUnread(agent: string, limit = 50): { agent?: AgentInfo; messages: BridgeMessage[] } {
    const name = agent.trim();
    if (!name) throw new Error("'agent' name cannot be empty.");

    return this.withLock((state) => {
      const messages = state.messages
        .filter(
          (m) =>
            (m.to === name || m.to === "*") && m.from !== name && !m.readBy.includes(name),
        )
        .slice(-Math.max(1, limit))
        .map((m) => ({ ...m, readBy: [...m.readBy] }));
      const info = state.agents[name];
      return { result: { agent: info ? { ...info } : undefined, messages }, dirty: false };
    });
  }

  private setListening(agent: string, until: string | undefined): void {
    try {
      this.withLock((state) => {
        const info = state.agents[agent];
        if (!info) return { result: undefined, dirty: false };
        if (until) info.listeningUntil = until;
        else delete info.listeningUntil;
        return { result: undefined, dirty: true };
      });
    } catch {
      // Listening state is advisory only
    }
  }

  public async waitForMessage(params: {
    agent: string;
    from?: string;
    threadId?: string;
    timeoutSeconds?: number;
    markAsRead?: boolean;
  }): Promise<{ messages: BridgeMessage[]; timedOut: boolean }> {
    const timeoutMs = Math.max(1, Math.min(params.timeoutSeconds ?? 60, 300)) * 1000;
    const deadline = Date.now() + timeoutMs;

    const check = (): BridgeMessage[] =>
      this.readMessages({
        agent: params.agent,
        from: params.from,
        threadId: params.threadId,
        unreadOnly: true,
        includeSent: false,
        markAsRead: params.markAsRead ?? true,
      });

    const initial = check();
    if (initial.length > 0) {
      return { messages: initial, timedOut: false };
    }

    this.ensureDir();
    const dir = path.dirname(this.storePath);

    // Tell the watcher a live session is already listening, so it does not
    // start a second headless copy of this agent for the same messages.
    this.setListening(params.agent, new Date(deadline).toISOString());
    try {
      return await this.waitLoop(check, dir, deadline);
    } finally {
      this.setListening(params.agent, undefined);
    }
  }

  private async waitLoop(
    check: () => BridgeMessage[],
    dir: string,
    deadline: number,
  ): Promise<{ messages: BridgeMessage[]; timedOut: boolean }> {
    while (Date.now() < deadline) {
      const remaining = deadline - Date.now();
      const waitChunk = Math.min(remaining, 500);

      await new Promise<void>((resolve) => {
        let settled = false;
        const done = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          if (watcher) watcher.close();
          resolve();
        };

        let watcher: fs.FSWatcher | undefined;
        try {
          watcher = fs.watch(dir, (_event, filename) => {
            if (!filename || filename === path.basename(this.storePath)) {
              done();
            }
          });
          watcher.on("error", () => done());
        } catch {
          // fallback to pure timer polling
        }

        const timer = setTimeout(done, waitChunk);
      });

      const found = check();
      if (found.length > 0) {
        return { messages: found, timedOut: false };
      }
      // Small yield if watcher triggered before rename settled
      if (Date.now() < deadline) {
        await sleepAsync(20);
      }
    }

    return { messages: [], timedOut: true };
  }

  public listThreads(params?: { agent?: string; limit?: number }): ThreadSummary[] {
    const agent = params?.agent?.trim();
    const limit = Math.max(1, Math.min(params?.limit ?? 30, 100));

    return this.withLock((state) => {
      const map = new Map<
        string,
        {
          participants: Set<string>;
          messageCount: number;
          unreadCount: number;
          lastMessage: BridgeMessage;
        }
      >();

      for (const m of state.messages) {
        if (agent && m.from !== agent && m.to !== agent && m.to !== "*") {
          continue;
        }
        let entry = map.get(m.threadId);
        if (!entry) {
          entry = {
            participants: new Set<string>(),
            messageCount: 0,
            unreadCount: 0,
            lastMessage: m,
          };
          map.set(m.threadId, entry);
        }
        entry.participants.add(m.from);
        if (m.to !== "*") entry.participants.add(m.to);
        entry.messageCount += 1;
        if (agent && (m.to === agent || m.to === "*") && !m.readBy.includes(agent)) {
          entry.unreadCount += 1;
        }
        if (m.createdAt >= entry.lastMessage.createdAt) {
          entry.lastMessage = m;
        }
      }

      const summaries: ThreadSummary[] = Array.from(map.entries())
        .map(([threadId, e]) => ({
          threadId,
          participants: Array.from(e.participants),
          messageCount: e.messageCount,
          unreadCount: e.unreadCount,
          lastMessageAt: e.lastMessage.createdAt,
          lastFrom: e.lastMessage.from,
          lastPreview:
            e.lastMessage.content.length > 140
              ? `${e.lastMessage.content.slice(0, 140)}...`
              : e.lastMessage.content,
        }))
        .sort((a, b) => b.lastMessageAt.localeCompare(a.lastMessageAt))
        .slice(0, limit);

      return { result: summaries, dirty: false };
    });
  }
}
