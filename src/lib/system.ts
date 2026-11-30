import { execFile } from "node:child_process";
import { promisify } from "node:util";
import {
  detectCategory,
  parseLsofCwd,
  parseLsofListen,
  parseLsofExecutables,
  parseNetstatListen,
  parsePsCommands,
  parsePsExecutables,
  parsePsOwners,
  type ListeningSocket,
  type PortInfo,
} from "./ports";

const execFileAsync = promisify(execFile);

const LSOF = "/usr/sbin/lsof";
const PS = "/bin/ps";
const NETSTAT = "/usr/sbin/netstat";

/** How long a process gets to exit after SIGTERM before SIGKILL (same as PortKiller). */
const GRACE_PERIOD_MS = 500;
const POLL_MS = 25;

export type KillMode = "graceful" | "force";
export type KillResult = "terminated" | "force-killed" | "not-found";

export class PermissionDeniedError extends Error {
  constructor(public readonly pid: number) {
    super(`Permission denied to kill PID ${pid}`);
    this.name = "PermissionDeniedError";
  }
}

/** Runs a command and returns stdout. lsof exits 1 when nothing matches, so stdout is still used. */
async function run(file: string, args: string[]): Promise<string> {
  try {
    const { stdout } = await execFileAsync(file, args, { maxBuffer: 16 * 1024 * 1024 });
    return stdout;
  } catch (error) {
    const stdout = (error as { stdout?: string }).stdout;
    if (typeof stdout === "string") return stdout;
    throw error;
  }
}

/**
 * Adds listeners that unprivileged lsof cannot see (root and other users' processes),
 * taking owner and name from `ps`.
 */
async function withOtherUsersListeners(sockets: ListeningSocket[]): Promise<ListeningSocket[]> {
  const known = new Set(sockets.map((socket) => `${socket.port}-${socket.pid}`));
  const extra = parseNetstatListen(await run(NETSTAT, ["-anv", "-p", "tcp"]).catch(() => "")).filter(
    (socket) => !known.has(`${socket.port}-${socket.pid}`),
  );
  if (extra.length === 0) return sockets;

  const pids = [...new Set(extra.map((socket) => socket.pid))].join(",");
  const owners = parsePsOwners(await run(PS, ["-o", "pid=,user=,comm=", "-p", pids]).catch(() => ""));
  const enriched = extra.map((socket) => {
    const owner = owners.get(socket.pid);
    return owner ? { ...socket, user: owner.user, processName: owner.name } : socket;
  });
  return [...sockets, ...enriched].sort((a, b) => a.port - b.port || a.pid - b.pid);
}

/**
 * Absolute executable paths. `ps` comm is usually absolute; for the rest (e.g. "node")
 * lsof's first txt file is the executable.
 */
async function findExecutables(pids: string): Promise<Map<number, string>> {
  const result = new Map<number, string>();
  const unresolved: number[] = [];
  for (const [pid, comm] of parsePsExecutables(await run(PS, ["-o", "pid=,comm=", "-p", pids]))) {
    if (comm.startsWith("/")) result.set(pid, comm);
    else unresolved.push(pid);
  }
  if (unresolved.length > 0) {
    const fromLsof = parseLsofExecutables(await run(LSOF, ["-a", "-d", "txt", "-Fn", "-p", unresolved.join(",")]));
    for (const [pid, path] of fromLsof) if (path.startsWith("/")) result.set(pid, path);
  }
  return result;
}

/** Lists every listening TCP port with its owning process, command line and working directory. */
export async function scanPorts(): Promise<PortInfo[]> {
  const sockets = await withOtherUsersListeners(
    parseLsofListen(await run(LSOF, ["-nP", "-iTCP", "-sTCP:LISTEN", "-F", "pcLtn", "+c", "0"])),
  );
  if (sockets.length === 0) return [];

  const pids = [...new Set(sockets.map((socket) => socket.pid))].join(",");
  // Command lines and working directories are best-effort enrichments.
  const [commands, cwds, executables] = await Promise.all([
    run(PS, ["-o", "pid=,command=", "-p", pids])
      .then(parsePsCommands)
      .catch(() => new Map<number, string>()),
    run(LSOF, ["-a", "-d", "cwd", "-Fn", "-p", pids])
      .then(parseLsofCwd)
      .catch(() => new Map<number, string>()),
    findExecutables(pids).catch(() => new Map<number, string>()),
  ]);

  return sockets.map((socket) => ({
    ...socket,
    command: commands.get(socket.pid) ?? socket.processName,
    cwd: cwds.get(socket.pid),
    executable: executables.get(socket.pid),
    category: detectCategory(socket.processName),
  }));
}

function assertKillablePid(pid: number): void {
  // pid 0 and negative pids signal whole process groups: never allow them.
  if (!Number.isInteger(pid) || pid <= 0) throw new Error(`Invalid PID: ${pid}`);
  // Killing launchd brings down macOS.
  if (pid === 1) throw new Error("Refusing to kill launchd (PID 1)");
  if (pid === process.pid) throw new Error("Refusing to kill this extension's own process");
}

/** True when the process exists (even if owned by another user). */
export function isAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

/** Sends a signal; returns false when the process no longer exists. */
function signal(pid: number, name: NodeJS.Signals): boolean {
  try {
    process.kill(pid, name);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ESRCH") return false;
    if (code === "EPERM") throw new PermissionDeniedError(pid);
    throw error;
  }
}

async function waitForExit(pid: number, timeoutMs: number): Promise<boolean> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    if (!isAlive(pid)) return true;
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
  }
  return !isAlive(pid);
}

/**
 * Kills a process. "graceful" sends SIGTERM and escalates to SIGKILL if the process
 * is still alive after the grace period; "force" sends SIGKILL right away.
 */
export async function killProcess(pid: number, mode: KillMode): Promise<KillResult> {
  assertKillablePid(pid);

  if (mode === "graceful") {
    if (!signal(pid, "SIGTERM")) return "not-found";
    if (await waitForExit(pid, GRACE_PERIOD_MS)) return "terminated";
  }

  if (!signal(pid, "SIGKILL")) return mode === "force" ? "not-found" : "terminated";
  await waitForExit(pid, GRACE_PERIOD_MS);
  return "force-killed";
}

/** Force kills a process through the macOS administrator password prompt. */
export async function killProcessAsAdmin(pid: number): Promise<void> {
  assertKillablePid(pid);
  const script = `do shell script "/bin/kill -9 ${pid}" with administrator privileges`;
  await execFileAsync("/usr/bin/osascript", ["-e", script]);
}
