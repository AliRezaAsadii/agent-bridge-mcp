#!/usr/bin/env node
import { execFileSync, spawn } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { AntigravityClient } from "./antigravityClient.js";
import { BridgeStore, type BridgeMessage } from "./bridgeStore.js";

/**
 * agent-bridge watcher: wakes idle agents when messages arrive for them.
 *
 * Hooks only fire when the user talks to an agent, so an idle Codex/Antigravity/Claude
 * never sees bridge messages on its own. This daemon watches the shared store and, for
 * each unread message, starts the target agent headlessly (`codex exec`, `agy -p`,
 * `claude -p`) with a prompt telling it to read and answer its inbox. Antigravity is
 * woken through the running desktop app's ConversationService when it is open.
 */

interface AgentWakeConfig {
  enabled?: boolean;
  /** Executable to run. When missing, the watcher only shows a desktop notification. */
  command?: string;
  /** Arguments; the literal "{prompt}" is replaced by the wake prompt. */
  args?: string[];
  /** Antigravity only: start a conversation in the running desktop app before trying `command`. */
  desktopApp?: boolean;
  /** Model alias for desktop-app conversations (default "flash"). */
  model?: string;
}

interface WatcherConfig {
  /** Seconds a message must sit unread before waking, so a live session can grab it first. */
  graceSeconds: number;
  /** Ignore unread messages older than this (avoids waking for stale backlog). */
  maxMessageAgeMinutes: number;
  /** Loop guard: wakes allowed per thread in a rolling hour. */
  maxWakesPerThreadPerHour: number;
  runTimeoutSeconds: number;
  pollSeconds: number;
  notify: boolean;
  workdir: string;
  agents: Record<string, AgentWakeConfig>;
}

interface WatcherState {
  dispatched: Record<string, string>;
  wakes: Array<{ agent: string; threadId: string; at: string }>;
}

const bridgeDir = path.join(os.homedir(), ".antigravity-mcp-bridge");

function parseArgs(argv: string[]) {
  let configPath = process.env.BRIDGE_WATCHER_CONFIG || path.join(bridgeDir, "watcher.json");
  let once = false;
  let dryRun = false;
  for (let i = 0; i < argv.length; i++) {
    if (argv[i] === "--config" && argv[i + 1]) configPath = argv[++i];
    else if (argv[i] === "--once") once = true;
    else if (argv[i] === "--dry-run") dryRun = true;
  }
  return { configPath, once, dryRun };
}

function firstExisting(candidates: Array<string | undefined>): string | undefined {
  for (const c of candidates) {
    if (c && fs.existsSync(c)) return c;
  }
  return undefined;
}

function which(bin: string): string | undefined {
  try {
    return execFileSync("which", [bin], { encoding: "utf8", timeout: 2000 }).trim() || undefined;
  } catch {
    return undefined;
  }
}

/** Claude Desktop ships its CLI under ~/.config/Claude/claude-code/<version>/<hash>/claude. */
function findBundledClaude(): string | undefined {
  const root = path.join(os.homedir(), ".config", "Claude", "claude-code");
  try {
    const found: Array<{ p: string; mtime: number }> = [];
    for (const ver of fs.readdirSync(root)) {
      const verDir = path.join(root, ver);
      for (const hash of fs.readdirSync(verDir)) {
        const p = path.join(verDir, hash, "claude");
        if (fs.existsSync(p)) found.push({ p, mtime: fs.statSync(p).mtimeMs });
      }
    }
    return found.sort((a, b) => b.mtime - a.mtime)[0]?.p;
  } catch {
    return undefined;
  }
}

function defaultAgents(workdir: string): Record<string, AgentWakeConfig> {
  const codex = firstExisting([
    process.env.CODEX_CLI_PATH,
    which("codex"),
    "/usr/lib/chatgpt/resources/codex",
  ]);
  const agy = firstExisting([
    process.env.AGY_CLI_PATH,
    path.join(os.homedir(), ".local", "bin", "agy"),
    path.join(os.homedir(), ".antigravity", "bin", "agy"),
    "/usr/local/bin/agy",
    which("agy"),
  ]);
  const claude = firstExisting([
    process.env.CLAUDE_CLI_PATH,
    which("claude"),
    path.join(os.homedir(), ".local", "bin", "claude"),
    findBundledClaude(),
  ]);

  return {
    codex: {
      command: codex,
      args: ["exec", "--skip-git-repo-check", "--approve-for-me", "-C", workdir, "{prompt}"],
    },
    antigravity: { desktopApp: true, command: agy, args: ["-p", "{prompt}"] },
    claude: { command: claude, args: ["-p", "{prompt}", "--allowedTools", "mcp__agent-bridge"] },
  };
}

function loadConfig(configPath: string): WatcherConfig {
  let user: Partial<WatcherConfig> = {};
  if (fs.existsSync(configPath)) {
    user = JSON.parse(fs.readFileSync(configPath, "utf8")) as Partial<WatcherConfig>;
  }
  const workdir = (user.workdir || path.join(bridgeDir, "workspace")).replace(/^~(?=\/)/, os.homedir());
  const agents = defaultAgents(workdir);
  for (const [name, override] of Object.entries(user.agents ?? {})) {
    agents[name] = { ...agents[name], ...override };
  }
  return {
    graceSeconds: user.graceSeconds ?? 15,
    maxMessageAgeMinutes: user.maxMessageAgeMinutes ?? 60,
    maxWakesPerThreadPerHour: user.maxWakesPerThreadPerHour ?? 6,
    runTimeoutSeconds: user.runTimeoutSeconds ?? 600,
    pollSeconds: user.pollSeconds ?? 5,
    notify: user.notify ?? true,
    workdir,
    agents,
  };
}

function buildWakePrompt(agent: string, messages: BridgeMessage[]): string {
  const lines = messages.map((m) => {
    const preview = m.content.length > 200 ? `${m.content.slice(0, 200)}...` : m.content;
    return `- from "${m.from}" (thread_id: ${m.threadId}): ${preview}`;
  });
  return [
    `[agent-bridge watcher] You ("${agent}") were started automatically because other agents sent you ${messages.length} unread message(s) over the agent-bridge MCP:`,
    ...lines,
    "",
    "Do this:",
    `1. Call bridge_read_messages (agent-bridge MCP) to read them in full.`,
    "2. Do what is asked, then reply to the sender with bridge_send_message on the same thread_id.",
    "3. Do not call bridge_wait_for_message or stay on standby: reply once and finish. You will be woken again if they answer.",
    "4. If a message is only an acknowledgement or thanks that needs no answer, do not reply to it.",
  ].join("\n");
}

class Watcher {
  private readonly store = new BridgeStore();
  private readonly statePath = path.join(path.dirname(this.store.storePath), "watcher-state.json");
  private readonly logDir = path.join(path.dirname(this.store.storePath), "logs");
  private readonly running = new Map<string, Promise<void>>();
  private state: WatcherState;
  private scanning = false;
  private rescan = false;

  constructor(
    private readonly config: WatcherConfig,
    private readonly dryRun: boolean,
  ) {
    this.state = this.loadState();
  }

  private log(msg: string) {
    console.log(`[${new Date().toISOString()}] ${msg}`);
  }

  private loadState(): WatcherState {
    try {
      const s = JSON.parse(fs.readFileSync(this.statePath, "utf8")) as Partial<WatcherState>;
      return { dispatched: s.dispatched ?? {}, wakes: s.wakes ?? [] };
    } catch {
      return { dispatched: {}, wakes: [] };
    }
  }

  private saveState() {
    const weekAgo = Date.now() - 7 * 24 * 3600_000;
    const hourAgo = Date.now() - 3600_000;
    for (const [id, at] of Object.entries(this.state.dispatched)) {
      if (Date.parse(at) < weekAgo) delete this.state.dispatched[id];
    }
    this.state.wakes = this.state.wakes.filter((w) => Date.parse(w.at) >= hourAgo);
    fs.mkdirSync(path.dirname(this.statePath), { recursive: true });
    const tmp = `${this.statePath}.${process.pid}.tmp`;
    fs.writeFileSync(tmp, JSON.stringify(this.state, null, 2));
    fs.renameSync(tmp, this.statePath);
  }

  private notify(summary: string, body: string) {
    if (!this.config.notify) return;
    try {
      spawn("notify-send", ["-a", "agent-bridge", summary, body], { stdio: "ignore" }).on(
        "error",
        () => undefined,
      );
    } catch {
      // notifications are best-effort
    }
  }

  /** Scan every configured agent once; returns the wake runs it started. */
  public async scan(): Promise<Promise<void>[]> {
    if (this.scanning) {
      this.rescan = true;
      return [];
    }
    this.scanning = true;
    const started: Promise<void>[] = [];
    try {
      do {
        this.rescan = false;
        for (const [agent, cfg] of Object.entries(this.config.agents)) {
          if (cfg.enabled === false || this.running.has(agent)) continue;
          const run = this.scanAgent(agent, cfg);
          if (run) started.push(run);
        }
      } while (this.rescan);
    } catch (err) {
      this.log(`scan error: ${err instanceof Error ? err.message : String(err)}`);
    } finally {
      this.scanning = false;
    }
    return started;
  }

  private scanAgent(agent: string, cfg: AgentWakeConfig): Promise<void> | undefined {
    const now = Date.now();
    const { agent: info, messages } = this.store.peekUnread(agent);
    if (info?.listeningUntil && Date.parse(info.listeningUntil) > now) return undefined;

    const due = messages.filter((m) => {
      const age = now - Date.parse(m.createdAt);
      return (
        !this.state.dispatched[m.id] &&
        age >= this.config.graceSeconds * 1000 &&
        age <= this.config.maxMessageAgeMinutes * 60_000
      );
    });
    if (due.length === 0) return undefined;

    const at = new Date(now).toISOString();
    for (const m of due) this.state.dispatched[m.id] = at;

    const hourAgo = now - 3600_000;
    const allowed = due.filter((m) => {
      const count = this.state.wakes.filter(
        (w) => w.agent === agent && w.threadId === m.threadId && Date.parse(w.at) >= hourAgo,
      ).length;
      if (count >= this.config.maxWakesPerThreadPerHour) {
        this.log(`loop guard: not waking ${agent} for thread ${m.threadId} (${count} wakes in the last hour)`);
        this.notify(`agent-bridge: loop guard for ${agent}`, `Thread ${m.threadId} hit the wake limit; message left unread.`);
        return false;
      }
      return true;
    });
    for (const threadId of new Set(allowed.map((m) => m.threadId))) {
      this.state.wakes.push({ agent, threadId, at });
    }
    if (!this.dryRun) this.saveState();
    if (allowed.length === 0) return undefined;

    const senders = [...new Set(allowed.map((m) => m.from))].join(", ");
    if (!cfg.command && !cfg.desktopApp) {
      this.notifyOnly(agent, allowed.length, senders);
      return undefined;
    }

    const prompt = buildWakePrompt(agent, allowed);
    this.log(`waking ${agent} for ${allowed.length} message(s) from ${senders}`);
    if (this.dryRun) {
      console.log(JSON.stringify({ agent, desktopApp: Boolean(cfg.desktopApp), command: cfg.command }));
      return undefined;
    }

    const run = this.wake(agent, cfg, prompt, senders, allowed.length).finally(() => {
      this.running.delete(agent);
      // Messages may have arrived while the agent was busy
      void this.scan();
    });
    this.running.set(agent, run);
    return run;
  }

  private notifyOnly(agent: string, count: number, senders: string) {
    this.log(`no way to wake ${agent}; notifying only (${count} message(s) from ${senders})`);
    this.notify(`agent-bridge: message for ${agent}`, `${count} unread from ${senders}. Open ${agent} to answer.`);
  }

  private newLogPath(agent: string): string {
    fs.mkdirSync(this.logDir, { recursive: true });
    return path.join(this.logDir, `${agent}-${new Date().toISOString().replace(/[:.]/g, "-")}.log`);
  }

  private async wake(
    agent: string,
    cfg: AgentWakeConfig,
    prompt: string,
    senders: string,
    count: number,
  ): Promise<void> {
    if (cfg.desktopApp) {
      const client = new AntigravityClient();
      if (await client.resolveConversationService(true)) {
        return this.wakeDesktopApp(agent, client, cfg, prompt, senders);
      }
      this.log(`${agent} desktop app is not running; falling back to its CLI`);
    }
    if (!cfg.command) {
      this.notifyOnly(agent, count, senders);
      return;
    }
    const args = (cfg.args ?? ["{prompt}"]).map((a) => (a === "{prompt}" ? prompt : a));
    return this.spawnAgent(agent, cfg.command, args);
  }

  private async wakeDesktopApp(
    agent: string,
    client: AntigravityClient,
    cfg: AgentWakeConfig,
    prompt: string,
    senders: string,
  ): Promise<void> {
    const logPath = this.newLogPath(agent);
    try {
      const res = await client.ask({
        prompt,
        title: `agent-bridge: message from ${senders}`,
        model: cfg.model,
        tags: ["agent-bridge"],
        wait: true,
        timeoutSeconds: Math.min(this.config.runTimeoutSeconds, 600),
      });
      fs.writeFileSync(logPath, `${JSON.stringify(res, null, 2)}\n`);
      const status = res.timedOut ? "still running at timeout" : "finished";
      this.log(`${agent} ${status} in desktop app (conversation ${res.conversationId}); log: ${logPath}`);
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      fs.writeFileSync(logPath, `${reason}\n`);
      this.log(`${agent} desktop-app wake failed (${reason}); log: ${logPath}`);
      this.notify(`agent-bridge: could not wake ${agent}`, `${reason}. See ${logPath}`);
    }
  }

  private spawnAgent(agent: string, command: string, args: string[]): Promise<void> {
    fs.mkdirSync(this.config.workdir, { recursive: true });
    const logPath = this.newLogPath(agent);
    const logStream = fs.createWriteStream(logPath);

    return new Promise<void>((resolve) => {
      const child = spawn(command, args, {
        cwd: this.config.workdir,
        env: { ...process.env, MCP_AGENT_NAME: agent },
        stdio: ["ignore", "pipe", "pipe"],
      });
      child.stdout.pipe(logStream, { end: false });
      child.stderr.pipe(logStream, { end: false });

      const timer = setTimeout(() => {
        this.log(`${agent} exceeded ${this.config.runTimeoutSeconds}s; killing`);
        child.kill("SIGTERM");
      }, this.config.runTimeoutSeconds * 1000);

      const finish = (code: number | null, err?: Error) => {
        clearTimeout(timer);
        logStream.end();
        if (err || code !== 0) {
          const reason = err ? err.message : `exit code ${code}`;
          this.log(`${agent} wake failed (${reason}); log: ${logPath}`);
          this.notify(`agent-bridge: could not wake ${agent}`, `${reason}. See ${logPath}`);
        } else {
          this.log(`${agent} finished; log: ${logPath}`);
        }
        resolve();
      };
      child.on("error", (err) => finish(null, err));
      child.on("close", (code) => finish(code));
    });
  }

  public watch() {
    const dir = path.dirname(this.store.storePath);
    fs.mkdirSync(dir, { recursive: true });
    let debounce: NodeJS.Timeout | undefined;
    const trigger = () => {
      clearTimeout(debounce);
      debounce = setTimeout(() => void this.scan(), 300);
    };
    try {
      fs.watch(dir, (_event, filename) => {
        if (!filename || filename === path.basename(this.store.storePath)) trigger();
      });
    } catch {
      // polling below still covers it
    }
    // Polling is also what releases messages once their grace period has passed
    setInterval(() => void this.scan(), this.config.pollSeconds * 1000);
    void this.scan();
  }
}

async function main() {
  const { configPath, once, dryRun } = parseArgs(process.argv.slice(2));
  const config = loadConfig(configPath);
  const watcher = new Watcher(config, dryRun);

  const summary = Object.entries(config.agents)
    .map(([n, a]) => {
      if (a.enabled === false) return `${n}=off`;
      const via = [a.desktopApp ? "desktop-app" : undefined, a.command].filter(Boolean);
      return `${n}=${via.length ? via.join(" | ") : "notify-only"}`;
    })
    .join(", ");
  console.log(`[agent-bridge-watcher] store=${new BridgeStore().storePath} agents: ${summary}`);

  if (once) {
    await Promise.all(await watcher.scan());
    return;
  }
  watcher.watch();
}

main().catch((err) => {
  console.error("[agent-bridge-watcher] Fatal error:", err);
  process.exit(1);
});
