/**
 * Pure helpers for discovering listening TCP ports.
 *
 * Discovery mirrors PortKiller: `lsof -iTCP -sTCP:LISTEN -P -n +c 0`, but uses lsof's
 * machine-readable `-F` output so parsing does not depend on column widths.
 */

export type Category = "web-server" | "database" | "development" | "system" | "other";

export type CategoryFilter = Category | "all";

export interface ListeningSocket {
  port: number;
  pid: number;
  processName: string;
  user: string;
  /** Bind addresses, e.g. "*", "127.0.0.1", "[::1]". */
  addresses: string[];
}

export interface PortInfo extends ListeningSocket {
  /** Full command line, falls back to the process name. */
  command: string;
  /** Working directory of the process, when it could be read. */
  cwd?: string;
  /** Absolute path of the executable, when it could be read. */
  executable?: string;
  category: Category;
}

export interface ProcessGroup {
  pid: number;
  processName: string;
  user: string;
  command: string;
  cwd?: string;
  executable?: string;
  category: Category;
  ports: PortInfo[];
}

export const CATEGORY_LABELS: Record<Category, string> = {
  "web-server": "Web Server",
  database: "Database",
  development: "Development",
  system: "System",
  other: "Other",
};

/** Decodes lsof `\xHH` escapes (spaces, non-ASCII bytes) into a UTF-8 string. */
export function decodeLsofEscapes(value: string): string {
  if (!value.includes("\\x")) return value;
  const bytes: number[] = [];
  for (let i = 0; i < value.length; i++) {
    if (value[i] === "\\" && value[i + 1] === "x" && /^[0-9a-fA-F]{2}$/.test(value.slice(i + 2, i + 4))) {
      bytes.push(parseInt(value.slice(i + 2, i + 4), 16));
      i += 3;
    } else {
      bytes.push(...Buffer.from(value[i], "utf8"));
    }
  }
  return Buffer.from(bytes).toString("utf8");
}

/** Splits an lsof NAME like `127.0.0.1:3000`, `*:3000` or `[::1]:3000` into address and port. */
function splitAddress(name: string): { address: string; port: number } | undefined {
  const index = name.lastIndexOf(":");
  if (index <= 0) return undefined;
  const portText = name.slice(index + 1);
  if (!/^\d+$/.test(portText)) return undefined;
  const port = Number(portText);
  if (port < 1 || port > 65535) return undefined;
  return { address: name.slice(0, index), port };
}

/** Parses `lsof -nP -iTCP -sTCP:LISTEN -F pcLtn +c 0` output. */
export function parseLsofListen(output: string): ListeningSocket[] {
  const byKey = new Map<string, ListeningSocket>();
  let pid = 0;
  let processName = "";
  let user = "";

  for (const line of output.split("\n")) {
    if (!line) continue;
    const field = line[0];
    const value = line.slice(1);
    switch (field) {
      case "p":
        pid = Number(value);
        processName = "";
        user = "";
        break;
      case "c":
        processName = decodeLsofEscapes(value);
        break;
      case "L":
        user = value;
        break;
      case "n": {
        const parsed = splitAddress(value);
        if (!parsed || !Number.isInteger(pid) || pid <= 0) break;
        const key = `${parsed.port}-${pid}`;
        const existing = byKey.get(key);
        if (existing) {
          if (!existing.addresses.includes(parsed.address)) existing.addresses.push(parsed.address);
        } else {
          byKey.set(key, { port: parsed.port, pid, processName, user, addresses: [parsed.address] });
        }
        break;
      }
    }
  }

  return [...byKey.values()].sort((a, b) => a.port - b.port || a.pid - b.pid);
}

/**
 * Parses `netstat -anv -p tcp` output. Unlike unprivileged lsof, netstat reports the
 * owning pid of every listener, including root and other users' processes.
 */
export function parseNetstatListen(output: string): ListeningSocket[] {
  const byKey = new Map<string, ListeningSocket>();
  const pattern = /^tcp(?:4|6|46)\s+\d+\s+\d+\s+(\S+)\s+\S+\s+LISTEN\s+(?:\d+\s+){4}(.+?):(\d+)\s+[0-9a-f]{5}\s/;
  for (const line of output.split("\n")) {
    const match = line.match(pattern);
    if (!match) continue;
    const [, local, processName, pidText] = match;
    const dot = local.lastIndexOf(".");
    const portText = local.slice(dot + 1);
    if (dot <= 0 || !/^\d+$/.test(portText)) continue;
    const port = Number(portText);
    const pid = Number(pidText);
    if (port < 1 || port > 65535 || pid <= 0) continue;
    const host = local.slice(0, dot);
    const address = host.includes(":") ? `[${host}]` : host;
    const key = `${port}-${pid}`;
    const existing = byKey.get(key);
    if (existing) {
      if (!existing.addresses.includes(address)) existing.addresses.push(address);
    } else {
      byKey.set(key, { port, pid, processName: processName.trim(), user: "", addresses: [address] });
    }
  }
  return [...byKey.values()].sort((a, b) => a.port - b.port || a.pid - b.pid);
}

/** Parses `ps -o pid=,user=,comm= -p <pids>` output into owner and executable name. */
export function parsePsOwners(output: string): Map<number, { user: string; name: string }> {
  const map = new Map<number, { user: string; name: string }>();
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(\S+)\s+(.*\S)\s*$/);
    if (match) map.set(Number(match[1]), { user: match[2], name: match[3].split("/").pop() || match[3] });
  }
  return map;
}

/** "1 process", "2 processes". */
export function plural(count: number, singular: string, pluralForm = `${singular}s`): string {
  return `${count} ${count === 1 ? singular : pluralForm}`;
}

/** Parses `ps -o pid=,command= -p <pids>` output. */
export function parsePsCommands(output: string): Map<number, string> {
  const map = new Map<number, string>();
  for (const line of output.split("\n")) {
    const match = line.match(/^\s*(\d+)\s+(.*\S)\s*$/);
    if (match) map.set(Number(match[1]), match[2]);
  }
  return map;
}

/** Parses `ps -o pid=,comm= -p <pids>` output (comm is usually the executable's absolute path). */
export function parsePsExecutables(output: string): Map<number, string> {
  return parsePsCommands(output);
}

/** Parses `lsof -a -d txt -Fn -p <pids>` output: the first txt file of a process is its executable. */
export function parseLsofExecutables(output: string): Map<number, string> {
  const map = new Map<number, string>();
  let pid = 0;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid > 0 && !map.has(pid)) map.set(pid, decodeLsofEscapes(line.slice(1)));
  }
  return map;
}

/** Path to reveal in Finder: the outermost `.app` bundle for app executables, else the file itself. */
export function revealPath(executable: string): string {
  const index = executable.indexOf(".app/");
  return index === -1 ? executable : executable.slice(0, index + 4);
}

/** Parses `lsof -a -d cwd -Fn -p <pids>` output. */
export function parseLsofCwd(output: string): Map<number, string> {
  const map = new Map<number, string>();
  let pid = 0;
  for (const line of output.split("\n")) {
    if (line.startsWith("p")) pid = Number(line.slice(1));
    else if (line.startsWith("n") && pid > 0) map.set(pid, decodeLsofEscapes(line.slice(1)));
  }
  return map;
}

const CATEGORY_RULES: [Category, string[]][] = [
  ["web-server", ["nginx", "apache", "httpd", "caddy", "traefik", "lighttpd"]],
  ["database", ["postgres", "mysql", "mariadb", "redis", "mongo", "sqlite", "cockroach", "clickhouse"]],
  [
    "development",
    [
      "node",
      "npm",
      "yarn",
      "pnpm",
      "bun",
      "deno",
      "python",
      "ruby",
      "php",
      "java",
      "go",
      "cargo",
      "swift",
      "vite",
      "webpack",
      "esbuild",
      "next",
      "nuxt",
      "remix",
    ],
  ],
  ["system", ["launchd", "rapportd", "sharingd", "airplay", "control", "kernel", "mds", "spotlight"]],
];

/** Categorizes a process by name, using the same rules as PortKiller. */
export function detectCategory(processName: string): Category {
  const name = processName.toLowerCase();
  for (const [category, needles] of CATEGORY_RULES) {
    if (needles.some((needle) => name.includes(needle))) return category;
  }
  return "other";
}

/** Parses user input like "3000, 5173 :8080" into unique valid ports. */
export function parsePortArguments(input: string): { ports: number[]; invalid: string[] } {
  const ports: number[] = [];
  const invalid: string[] = [];
  for (const token of input.split(/[\s,]+/).filter(Boolean)) {
    const text = token.replace(/^:/, "");
    const value = Number(text);
    if (/^\d+$/.test(text) && value >= 1 && value <= 65535) {
      if (!ports.includes(value)) ports.push(value);
    } else {
      invalid.push(token);
    }
  }
  return { ports, invalid };
}

/** Filters by port prefix, process name, exact pid, and category. */
export function filterPorts(ports: PortInfo[], query: string, category: CategoryFilter): PortInfo[] {
  const text = query.trim().toLowerCase().replace(/^:/, "");
  return ports.filter((info) => {
    if (category !== "all" && info.category !== category) return false;
    if (!text) return true;
    return (
      String(info.port).startsWith(text) || String(info.pid) === text || info.processName.toLowerCase().includes(text)
    );
  });
}

/** Groups ports by owning process (PortKiller's "Tree View"). */
export function groupByProcess(ports: PortInfo[]): ProcessGroup[] {
  const groups = new Map<number, ProcessGroup>();
  for (const info of ports) {
    const group = groups.get(info.pid);
    if (group) {
      group.ports.push(info);
    } else {
      groups.set(info.pid, {
        pid: info.pid,
        processName: info.processName,
        user: info.user,
        command: info.command,
        cwd: info.cwd,
        executable: info.executable,
        category: info.category,
        ports: [info],
      });
    }
  }
  return [...groups.values()];
}

export interface KillAllTarget {
  pid: number;
  processName: string;
  ports: number[];
}

/**
 * Processes "Kill All Shown" may kill: System processes only when the System category is
 * selected, never PID <= 1, and only processes owned by `currentUser` (others would fail
 * with permission denied; unknown owners are skipped to stay safe).
 */
export function selectKillAllTargets(
  visible: PortInfo[],
  category: CategoryFilter,
  currentUser: string,
): KillAllTarget[] {
  const shown = category === "system" ? visible : visible.filter((info) => info.category !== "system");
  return groupByProcess(shown)
    .filter((group) => group.pid > 1 && group.user === currentUser)
    .map((group) => ({ pid: group.pid, processName: group.processName, ports: group.ports.map((info) => info.port) }));
}

/** URL to open a port in the browser. */
export function localUrl(port: number): string {
  return `http://localhost:${port}`;
}
