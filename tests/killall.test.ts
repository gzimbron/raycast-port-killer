import { describe, expect, it } from "vitest";
import { selectKillAllTargets, filterPorts, type Category, type PortInfo } from "../src/lib/ports";
const p = (pid: number, user: string, category: Category, port = 3000 + pid, name = `p${pid}`): PortInfo => ({
  port,
  pid,
  processName: name,
  user,
  addresses: ["*"],
  command: "x",
  category,
});
describe("selectKillAllTargets edge cases", () => {
  it("K1 category filter other than system still excludes nothing extra and keeps port order", () => {
    const all = [p(20, "me", "database", 5432), p(21, "me", "development", 80), p(20, "me", "database", 6000)];
    expect(selectKillAllTargets(filterPorts(all, "", "database"), "database", "me")).toEqual([
      { pid: 20, processName: "p20", ports: [5432, 6000] },
    ]);
  });
  it("K2 system included when System selected but still pid<=1 and other-user excluded", () => {
    const sys = [p(1, "root", "system"), p(1, "me", "system"), p(30, "root", "system"), p(31, "me", "system")];
    expect(selectKillAllTargets(sys, "system", "me")).toEqual([{ pid: 31, processName: "p31", ports: [3031] }]);
  });
  it("K3 system processes skipped under 'all' even if owned by me", () => {
    expect(selectKillAllTargets([p(40, "me", "system")], "all", "me")).toEqual([]);
  });
  it("K4 does not mutate input", () => {
    const input = [p(50, "me", "other"), p(51, "x", "system")];
    const copy = JSON.parse(JSON.stringify(input));
    selectKillAllTargets(input, "all", "me");
    expect(input).toEqual(copy);
  });
  it("K5 user compare is exact (case-sensitive, no trimming)", () => {
    expect(selectKillAllTargets([p(60, "Me", "other"), p(61, "me ", "other")], "all", "me")).toEqual([]);
  });
  it("K6 pid 0/negative never returned", () => {
    expect(selectKillAllTargets([p(0, "me", "other"), p(-5, "me", "other")], "all", "me")).toEqual([]);
  });
});
