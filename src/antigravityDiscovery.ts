import fs from "node:fs";

/**
 * Finds the ConversationService of a running Antigravity desktop app.
 *
 * The desktop app starts `language_server --override_ide_name antigravity` with a
 * per-launch CSRF token in its environment (ANTIGRAVITY_SERVER_CSRF_TOKEN) and listens
 * on random 127.0.0.1 ports. Both change on every launch, so they are discovered at
 * call time from /proc instead of being configured. Linux only; the token is never logged.
 */

export interface LanguageServerEndpoint {
  pid: number;
  address: string;
  csrfToken: string;
}

function readProc(pid: string, file: string): string | null {
  try {
    return fs.readFileSync(`/proc/${pid}/${file}`, "utf8");
  } catch {
    return null;
  }
}

function antigravityLanguageServers(): Array<{ pid: number; csrfToken: string }> {
  let pids: string[];
  try {
    pids = fs.readdirSync("/proc").filter((p) => /^\d+$/.test(p));
  } catch {
    return [];
  }
  const found: Array<{ pid: number; csrfToken: string }> = [];
  for (const pid of pids) {
    const cmdline = readProc(pid, "cmdline");
    if (!cmdline) continue;
    const args = cmdline.split("\0");
    if (!args[0]?.endsWith("/language_server")) continue;
    const ide = args.indexOf("--override_ide_name");
    if (ide === -1 || args[ide + 1] !== "antigravity") continue;

    const env = readProc(pid, "environ");
    const token = env
      ?.split("\0")
      .find((kv) => kv.startsWith("ANTIGRAVITY_SERVER_CSRF_TOKEN="))
      ?.slice("ANTIGRAVITY_SERVER_CSRF_TOKEN=".length);
    if (token) found.push({ pid: Number(pid), csrfToken: token });
  }
  return found;
}

/** 127.0.0.1 ports in LISTEN state owned by the given process. */
function listeningPorts(pid: number): number[] {
  const inodes = new Set<string>();
  try {
    for (const fd of fs.readdirSync(`/proc/${pid}/fd`)) {
      try {
        const m = /^socket:\[(\d+)\]$/.exec(fs.readlinkSync(`/proc/${pid}/fd/${fd}`));
        if (m) inodes.add(m[1]);
      } catch {
        // fd closed while scanning
      }
    }
  } catch {
    return [];
  }

  const ports: number[] = [];
  const table = readProc(String(pid), "net/tcp") ?? "";
  for (const line of table.split("\n").slice(1)) {
    const cols = line.trim().split(/\s+/);
    // cols: sl local_address rem_address st ... inode(9)
    if (cols.length < 10 || cols[3] !== "0A") continue;
    if (!inodes.has(cols[9])) continue;
    const [hexAddr, hexPort] = cols[1].split(":");
    if (hexAddr !== "0100007F") continue;
    ports.push(parseInt(hexPort, 16));
  }
  return ports;
}

async function probe(address: string, csrfToken: string): Promise<boolean> {
  try {
    const res = await fetch(`http://${address}/product.v1.ConversationService/ListConversations`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "Connect-Protocol-Version": "1",
        "x-antigravity-csrf-token": csrfToken,
      },
      body: JSON.stringify({ pageSize: 1 }),
      signal: AbortSignal.timeout(3000),
    });
    return res.ok;
  } catch {
    return false;
  }
}

export async function discoverLanguageServer(): Promise<LanguageServerEndpoint | null> {
  for (const { pid, csrfToken } of antigravityLanguageServers()) {
    for (const port of listeningPorts(pid)) {
      const address = `127.0.0.1:${port}`;
      if (await probe(address, csrfToken)) return { pid, address, csrfToken };
    }
  }
  return null;
}
