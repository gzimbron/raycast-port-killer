import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type Server } from "node:net";
import { userInfo } from "node:os";
import { afterEach, describe, expect, it } from "vitest";
import { isAlive, killProcess, killProcessAsAdmin, scanPorts } from "../src/lib/system";

const children: ChildProcess[] = [];

function spawnNode(source: string): Promise<ChildProcess> {
  const child = spawn(process.execPath, ["-e", source], { stdio: ["ignore", "pipe", "ignore"] });
  children.push(child);
  // Wait for the child to print "ready" so its signal handlers are installed.
  return new Promise((resolve) => child.stdout!.once("data", () => resolve(child)));
}

afterEach(() => {
  for (const child of children.splice(0)) {
    if (child.pid && isAlive(child.pid)) child.kill("SIGKILL");
  }
});

describe("killProcess", () => {
  it("terminates a cooperative process with SIGTERM", async () => {
    const child = await spawnNode("console.log('ready'); setInterval(() => {}, 1000)");
    await expect(killProcess(child.pid!, "graceful")).resolves.toBe("terminated");
    expect(isAlive(child.pid!)).toBe(false);
  });

  it("escalates to SIGKILL when SIGTERM is ignored", async () => {
    const child = await spawnNode("process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)");
    await expect(killProcess(child.pid!, "graceful")).resolves.toBe("force-killed");
    expect(isAlive(child.pid!)).toBe(false);
  });

  it("force mode sends SIGKILL immediately", async () => {
    const child = await spawnNode("process.on('SIGTERM', () => {}); console.log('ready'); setInterval(() => {}, 1000)");
    await expect(killProcess(child.pid!, "force")).resolves.toBe("force-killed");
    expect(isAlive(child.pid!)).toBe(false);
  });

  it("reports a missing process as not-found", async () => {
    const child = await spawnNode("console.log('ready'); setInterval(() => {}, 1000)");
    const pid = child.pid!;
    child.kill("SIGKILL");
    await new Promise((resolve) => child.once("exit", resolve));
    await expect(killProcess(pid, "graceful")).resolves.toBe("not-found");
  });

  it.each([0, -1, 1.5, Number.NaN])("refuses invalid pid %s without signaling", async (pid) => {
    await expect(killProcess(pid, "force")).rejects.toThrow(`Invalid PID: ${pid}`);
    await expect(killProcessAsAdmin(pid)).rejects.toThrow(`Invalid PID: ${pid}`);
  });

  it("refuses to kill launchd (PID 1), even as administrator", async () => {
    await expect(killProcess(1, "force")).rejects.toThrow("Refusing to kill launchd (PID 1)");
    await expect(killProcessAsAdmin(1)).rejects.toThrow("Refusing to kill launchd (PID 1)");
  });

  it("refuses to kill Raycast's own process", async () => {
    await expect(killProcess(process.pid, "force")).rejects.toThrow("Refusing to kill this extension's own process");
  });
});

describe("scanPorts", () => {
  let server: Server | undefined;

  afterEach(() => new Promise<void>((resolve) => (server ? server.close(() => resolve()) : resolve())));

  it("finds a listening socket owned by this process, with command and cwd", async () => {
    server = createServer();
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };

    const ports = await scanPorts();
    const match = ports.find((info) => info.port === port && info.pid === process.pid);

    expect(match).toBeDefined();
    expect(match!.addresses).toContain("127.0.0.1");
    expect(match!.command).toContain("node");
    expect(match!.cwd).toBe(process.cwd());
    expect(match!.category).toBe("development");
    expect(match!.executable).toBe(process.execPath);
  });

  it("reports the current login user for this process's listener (Kill All match)", async () => {
    server = createServer();
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const match = (await scanPorts()).find((info) => info.port === port && info.pid === process.pid);
    expect(match?.user).toBe(userInfo().username);
  });

  it("reports one entry for a port bound on both IPv4 and IPv6", async () => {
    server = createServer();
    await new Promise<void>((resolve) => server!.listen(0, "127.0.0.1", resolve));
    const { port } = server.address() as { port: number };
    const v6 = createServer();
    await new Promise<void>((resolve) => v6.listen(port, "::1", resolve));
    try {
      const mine = (await scanPorts()).filter((info) => info.port === port);
      expect(mine).toHaveLength(1);
      expect([...mine[0].addresses].sort()).toEqual(["127.0.0.1", "[::1]"]);
    } finally {
      await new Promise((resolve) => v6.close(resolve));
    }
  });

  it("no longer lists a port after its process is killed", async () => {
    const child = spawn(
      process.execPath,
      [
        "-e",
        "process.on('SIGTERM',()=>{});require('net').createServer().listen(0,'127.0.0.1',function(){console.log(this.address().port)});setInterval(()=>{},1e6)",
      ],
      { stdio: ["ignore", "pipe", "ignore"] },
    );
    children.push(child);
    const port = Number(
      await new Promise<string>((resolve) => child.stdout!.once("data", (d) => resolve(String(d).trim()))),
    );
    expect((await scanPorts()).find((info) => info.port === port)?.pid).toBe(child.pid);
    await expect(killProcess(child.pid!, "graceful")).resolves.toBe("force-killed");
    expect((await scanPorts()).some((info) => info.port === port)).toBe(false);
  });
});
