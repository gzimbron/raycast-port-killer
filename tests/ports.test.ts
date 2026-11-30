import { describe, expect, it } from "vitest";
import {
  decodeLsofEscapes,
  detectCategory,
  filterPorts,
  groupByProcess,
  parseLsofCwd,
  parseNetstatListen,
  parsePsOwners,
  parsePsExecutables,
  parseLsofExecutables,
  revealPath,
  plural,
  parseLsofListen,
  parsePortArguments,
  parsePsCommands,
  selectKillAllTargets,
  type Category,
  type PortInfo,
} from "../src/lib/ports";

const LSOF_LISTEN = [
  "p684",
  "cControlCenter",
  "Lgzimbron",
  "f9",
  "tIPv4",
  "n*:7000",
  "f10",
  "tIPv6",
  "n*:7000",
  "f11",
  "tIPv4",
  "n*:5000",
  "p39218",
  "cnode",
  "Lgzimbron",
  "f19",
  "tIPv6",
  "n[::1]:5173",
  "f20",
  "tIPv4",
  "n127.0.0.1:5173",
  "p100",
  "cCode\\x20Helper",
  "Lgzimbron",
  "f3",
  "tIPv4",
  "n127.0.0.1:3000",
  "",
].join("\n");

function port(overrides: Partial<PortInfo>): PortInfo {
  return {
    port: 3000,
    pid: 1,
    processName: "node",
    user: "me",
    addresses: ["*"],
    command: "node server.js",
    category: "development",
    ...overrides,
  };
}

describe("parseLsofListen", () => {
  it("returns one entry per port and pid, sorted by port, merging addresses", () => {
    expect(parseLsofListen(LSOF_LISTEN)).toEqual([
      { port: 3000, pid: 100, processName: "Code Helper", user: "gzimbron", addresses: ["127.0.0.1"] },
      { port: 5000, pid: 684, processName: "ControlCenter", user: "gzimbron", addresses: ["*"] },
      { port: 5173, pid: 39218, processName: "node", user: "gzimbron", addresses: ["[::1]", "127.0.0.1"] },
      { port: 7000, pid: 684, processName: "ControlCenter", user: "gzimbron", addresses: ["*"] },
    ]);
  });

  it("returns an empty list for empty output", () => {
    expect(parseLsofListen("")).toEqual([]);
  });

  it("ignores names without a numeric port", () => {
    expect(parseLsofListen("p1\ncfoo\nLu\nf1\nn*:*\n")).toEqual([]);
  });
});

describe("decodeLsofEscapes", () => {
  it("decodes \\xHH sequences, including multi-byte UTF-8", () => {
    expect(decodeLsofEscapes("Code\\x20Helper")).toBe("Code Helper");
    expect(decodeLsofEscapes("\\xe4\\xbc\\x81")).toBe("企");
    expect(decodeLsofEscapes("plain")).toBe("plain");
  });
});

describe("parsePsCommands", () => {
  it("maps pid to full command line", () => {
    const output =
      "  684 /System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter\n39218 node /Users/me/app/node_modules/.bin/vite --port 5173\n";
    const map = parsePsCommands(output);
    expect(map.get(684)).toBe("/System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter");
    expect(map.get(39218)).toBe("node /Users/me/app/node_modules/.bin/vite --port 5173");
    expect(map.size).toBe(2);
  });
});

describe("parseNetstatListen", () => {
  const NETSTAT = [
    "Active Internet connections (including servers)",
    "Proto Recv-Q Send-Q  Local Address          Foreign Address        (state)          rxbytes      txbytes  rhiwat  shiwat          process:pid    state  options           gencnt    flags   flags1 usecnt rtncnt fltrs",
    "tcp4       0      0  192.168.3.1.63858      69.6.227.198.443       SYN_SENT               0            0  131072  131072        gentle-ai:51672  00104 00000000 0000000001291016 00000080 04000900      2      0 000000",
    "tcp6       0      0  ::1.3450               *.*                    LISTEN                 0            0  131072  131072             Orca:90090  00100 00000106 000000000127bd19 00000001 00000800      1      0 000000",
    "tcp4       0      0  127.0.0.1.3450         *.*                    LISTEN                 0            0  131072  131072             Orca:90090  00100 00000106 000000000127bd18 00000001 00000800      1      0 000000",
    "tcp46      0      0  *.631                  *.*                    LISTEN                 0            0  131072  131072           cupsd:508    00100 00000006 000000000126dead 00000000 00080800      1      0 000000",
    "tcp4       0      0  127.0.0.1.8021         *.*                    LISTEN                 0            0  131072  131072      Orca Helper:1      00100 00000006 000000000126dead 00000000 00080800      1      0 000000",
    "",
  ].join("\n");

  it("returns LISTEN sockets with pid, merged addresses and IPv6 brackets, ignoring other states", () => {
    expect(parseNetstatListen(NETSTAT)).toEqual([
      { port: 631, pid: 508, processName: "cupsd", user: "", addresses: ["*"] },
      { port: 3450, pid: 90090, processName: "Orca", user: "", addresses: ["[::1]", "127.0.0.1"] },
      { port: 8021, pid: 1, processName: "Orca Helper", user: "", addresses: ["127.0.0.1"] },
    ]);
  });
});

describe("parseNetstatListen edge rows", () => {
  const row = (local: string, proc: string, proto = "tcp4") =>
    `${proto}       0      0  ${local.padEnd(22)} *.*                    LISTEN                 0            0  131072  131072 ${proc.padStart(16)}    00100 00000006 0000000000001511 00000001 00000800      1      0 000000`;

  it("handles scoped IPv6, tcp46, merged launchd rows, and rejects port 0 and pid 0", () => {
    const out = [
      row("fe80::1%lo0.8080", "Orca Helper:90968", "tcp6"),
      row("*.9000", "io.tailscale.ipn:961", "tcp46"),
      row("127.0.0.1.8021", "launchd:1"),
      row("::1.8021", "launchd:1", "tcp6"),
      row("127.0.0.1.0", "x:5"),
      row("127.0.0.1.80", "x:0"),
    ].join("\n");
    expect(parseNetstatListen(out)).toEqual([
      { port: 8021, pid: 1, processName: "launchd", user: "", addresses: ["127.0.0.1", "[::1]"] },
      { port: 8080, pid: 90968, processName: "Orca Helper", user: "", addresses: ["[fe80::1%lo0]"] },
      { port: 9000, pid: 961, processName: "io.tailscale.ipn", user: "", addresses: ["*"] },
    ]);
  });
});

describe("parsePsOwners", () => {
  it("maps pid to user and executable basename, keeping spaces", () => {
    const map = parsePsOwners(
      "    1 root /sbin/launchd\n  508 root /usr/sbin/cupsd\n  900 me /Applications/Foo Bar.app/Contents/MacOS/Foo Bar\n",
    );
    expect(map.get(1)).toEqual({ user: "root", name: "launchd" });
    expect(map.get(508)).toEqual({ user: "root", name: "cupsd" });
    expect(map.get(900)).toEqual({ user: "me", name: "Foo Bar" });
  });
});

describe("plural", () => {
  it("pluralizes by count", () => {
    expect(plural(1, "process", "processes")).toBe("1 process");
    expect(plural(2, "process", "processes")).toBe("2 processes");
    expect(plural(0, "port")).toBe("0 ports");
  });
});

describe("parseLsofCwd", () => {
  it("maps pid to working directory", () => {
    const map = parseLsofCwd("p684\nfcwd\nn/\np39218\nfcwd\nn/Users/me/my\\x20app\n");
    expect(map.get(684)).toBe("/");
    expect(map.get(39218)).toBe("/Users/me/my app");
  });
});

describe("detectCategory", () => {
  it.each([
    ["nginx", "web-server"],
    ["postgres", "database"],
    ["redis-server", "database"],
    ["node", "development"],
    ["ControlCenter", "system"],
    ["rapportd", "system"],
    ["Spotify", "other"],
  ] as const)("%s -> %s", (name, category) => {
    expect(detectCategory(name)).toBe(category);
  });
});

describe("parsePortArguments", () => {
  it("accepts ports separated by spaces or commas and dedupes them", () => {
    expect(parsePortArguments("3000, 5173 3000")).toEqual({ ports: [3000, 5173], invalid: [] });
  });

  it("accepts a leading colon", () => {
    expect(parsePortArguments(":8080")).toEqual({ ports: [8080], invalid: [] });
  });

  it("reports invalid values, including out-of-range ports", () => {
    expect(parsePortArguments("abc 0 70000 22")).toEqual({ ports: [22], invalid: ["abc", "0", "70000"] });
  });
});

describe("filterPorts", () => {
  const ports = [
    port({ port: 3000, processName: "node", category: "development" }),
    port({ port: 5432, pid: 2, processName: "postgres", category: "database" }),
    port({ port: 7000, pid: 3, processName: "ControlCenter", category: "system" }),
  ];

  it("matches by port prefix, with or without colon", () => {
    expect(filterPorts(ports, "54", "all").map((p) => p.port)).toEqual([5432]);
    expect(filterPorts(ports, ":30", "all").map((p) => p.port)).toEqual([3000]);
  });

  it("matches process name case-insensitively and pid exactly", () => {
    expect(filterPorts(ports, "POST", "all").map((p) => p.port)).toEqual([5432]);
    expect(filterPorts(ports, "3", "all").map((p) => p.port)).toEqual([3000, 7000]);
  });

  it("filters by category", () => {
    expect(filterPorts(ports, "", "system").map((p) => p.port)).toEqual([7000]);
  });
});

describe("groupByProcess", () => {
  it("groups ports by pid preserving first-seen order", () => {
    const groups = groupByProcess([
      port({ port: 3000, pid: 1 }),
      port({ port: 5000, pid: 2, processName: "ControlCenter" }),
      port({ port: 7000, pid: 2, processName: "ControlCenter" }),
    ]);
    expect(groups.map((g) => [g.pid, g.processName, g.ports.map((p) => p.port)])).toEqual([
      [1, "node", [3000]],
      [2, "ControlCenter", [5000, 7000]],
    ]);
  });
});

describe("selectKillAllTargets", () => {
  const p = (pid: number, user: string, category: Category, port = 3000 + pid): PortInfo => ({
    port,
    pid,
    processName: `p${pid}`,
    user,
    addresses: ["*"],
    command: "x",
    category,
  });
  const list = [
    p(1, "me", "system"),
    p(10, "me", "system"),
    p(11, "me", "development"),
    p(12, "root", "other"),
    p(13, "", "other"),
    p(11, "me", "development", 9999),
  ];

  it("skips system unless selected, pid<=1 and other or unknown users; groups ports by pid", () => {
    expect(selectKillAllTargets(list, "all", "me")).toEqual([{ pid: 11, processName: "p11", ports: [3011, 9999] }]);
    expect(
      selectKillAllTargets(
        list.filter((i) => i.category === "system"),
        "system",
        "me",
      ),
    ).toEqual([{ pid: 10, processName: "p10", ports: [3010] }]);
    expect(selectKillAllTargets([], "all", "me")).toEqual([]);
  });
});

describe("parsePsExecutables", () => {
  it("maps pid to the comm column, keeping spaces", () => {
    const map = parsePsExecutables(
      "  670 /usr/libexec/rapportd\n67149 Raycast Backend\n  684 /System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter\n",
    );
    expect(map.get(670)).toBe("/usr/libexec/rapportd");
    expect(map.get(67149)).toBe("Raycast Backend");
    expect(map.get(684)).toBe("/System/Library/CoreServices/ControlCenter.app/Contents/MacOS/ControlCenter");
  });
});

describe("parseLsofExecutables", () => {
  it("takes the first txt file of each process as its executable", () => {
    const map = parseLsofExecutables(
      "p670\nftxt\nn/usr/libexec/rapportd\nftxt\nn/System/Library/foo.loctable\np25272\nftxt\nn/Users/me/my\\x20tools/opencode\nftxt\nn/private/var/db/x\n",
    );
    expect(map.get(670)).toBe("/usr/libexec/rapportd");
    expect(map.get(25272)).toBe("/Users/me/my tools/opencode");
    expect(map.size).toBe(2);
  });
});

describe("revealPath", () => {
  it("reveals the outermost .app bundle for app executables", () => {
    expect(revealPath("/Applications/Orca.app/Contents/MacOS/Orca")).toBe("/Applications/Orca.app");
    expect(revealPath("/Applications/Orca.app/Contents/Frameworks/Orca Helper.app/Contents/MacOS/Orca Helper")).toBe(
      "/Applications/Orca.app",
    );
  });

  it("returns plain executables unchanged", () => {
    expect(revealPath("/opt/homebrew/bin/node")).toBe("/opt/homebrew/bin/node");
  });
});
