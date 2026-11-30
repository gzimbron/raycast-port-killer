import { beforeEach, describe, expect, it, vi } from "vitest";

const store = new Map<string, string>();
const api = vi.hoisted(() => ({
  getItem: vi.fn(),
  setItem: vi.fn(),
  showToast: vi.fn(),
}));
vi.mock("@raycast/api", () => ({
  LocalStorage: { getItem: api.getItem, setItem: api.setItem },
  Toast: { Style: { Failure: "FAILURE" } },
  showToast: api.showToast,
}));
// Minimal single-instance hook harness: refs/state persist, effects run once, callbacks memoized on first render.
const h = vi.hoisted(() => ({ slots: [] as unknown[], i: 0, effects: [] as (() => void)[], rerender: () => {} }));
vi.mock("react", () => ({
  useState: (init: unknown) => {
    const i = h.i++;
    if (!(i in h.slots)) h.slots[i] = { v: init };
    const slot = h.slots[i] as { v: unknown };
    return [
      slot.v,
      (n: unknown) => {
        slot.v = typeof n === "function" ? (n as (x: unknown) => unknown)(slot.v) : n;
      },
    ];
  },
  useRef: (init: unknown) => {
    const i = h.i++;
    if (!(i in h.slots)) h.slots[i] = { current: init };
    return h.slots[i];
  },
  useEffect: (fn: () => void) => {
    const i = h.i++;
    if (!(i in h.slots)) {
      h.slots[i] = true;
      h.effects.push(fn);
    }
  },
  useCallback: (fn: unknown) => {
    const i = h.i++;
    if (!(i in h.slots)) h.slots[i] = fn;
    return h.slots[i];
  },
}));
import { useFavorites } from "../src/lib/favorites";

function render() {
  h.i = 0;
  const r = useFavorites();
  for (const e of h.effects.splice(0)) e();
  return r;
}
const flush = () => new Promise((r) => setTimeout(r, 0));

let pending: { res: () => void; rej: (e: unknown) => void }[] = [];
const fail = (i: number) => pending[i].rej(new Error("e" + i));

beforeEach(() => {
  h.slots = [];
  h.effects = [];
  store.clear();
  pending = [];
  api.getItem.mockReset().mockImplementation(async (k: string) => store.get(k));
  api.setItem.mockReset().mockImplementation(
    (k: string, v: string) =>
      new Promise<void>((res, rej) =>
        pending.push({
          res: () => {
            store.set(k, v);
            res();
          },
          rej,
        }),
      ),
  );
  api.showToast.mockReset();
});

const ok = (i: number) => pending[i].res();
const stored = () => JSON.parse(store.get("favorite-ports") ?? "[]");

/** Toggles ports 1..n, then settles each save in order, flushing so the next queued save starts. */
async function run(n: number, steps: ("ok" | "fail")[]) {
  store.set("favorite-ports", "[]");
  const r = render();
  await flush();
  for (let port = 1; port <= n; port++) r.toggleFavorite(port);
  await flush();
  for (const [index, step] of steps.entries()) {
    if (step === "ok") ok(index);
    else fail(index);
    await flush();
  }
  return render().favorites;
}

describe("useFavorites rollback", () => {
  it("saves run one at a time, in toggle order", async () => {
    store.set("favorite-ports", "[]");
    const r = render();
    await flush();
    r.toggleFavorite(1);
    r.toggleFavorite(2);
    await flush();
    expect(pending).toHaveLength(1);
    ok(0);
    await flush();
    expect(pending).toHaveLength(2);
    ok(1);
    await flush();
    expect(stored()).toEqual([1, 2]);
    expect(render().favorites).toEqual([1, 2]);
  });

  it.each([
    ["R1 A fails, B fails", 2, ["fail", "fail"], []],
    ["R3 A fails, B ok", 2, ["fail", "ok"], [1, 2]],
    ["R4 A ok, B fails", 2, ["ok", "fail"], [1]],
    ["R5 A ok, B fails, C fails", 3, ["ok", "fail", "fail"], [1]],
    ["A fails, B ok, C fails", 3, ["fail", "ok", "fail"], [1, 2]],
    ["all ok", 3, ["ok", "ok", "ok"], [1, 2, 3]],
  ] as const)("%s: UI equals the stored list", async (_name, n, steps, expected) => {
    const ui = await run(n, [...steps]);
    expect(ui).toEqual(expected);
    expect(ui).toEqual(stored());
  });

  it("R6 toggling after a rollback starts from the stored list", async () => {
    store.set("favorite-ports", "[]");
    const r = render();
    await flush();
    r.toggleFavorite(1);
    r.toggleFavorite(2);
    await flush();
    fail(0);
    await flush();
    fail(1);
    await flush();
    expect(render().favorites).toEqual([]);
    r.toggleFavorite(3);
    await flush();
    ok(2);
    await flush();
    expect(render().favorites).toEqual([3]);
    expect(stored()).toEqual([3]);
  });
});

describe("save queue never gets stuck", () => {
  it("an async-rejecting showToast rolls back and does not block later saves", async () => {
    api.showToast.mockImplementation(() => Promise.reject(new Error("toast-async")));
    store.set("favorite-ports", "[5]");
    const r = render();
    await flush();
    r.toggleFavorite(1);
    await flush();
    fail(0);
    await flush();
    await flush();
    expect(render().favorites).toEqual([5]);
    r.toggleFavorite(2);
    await flush();
    expect(pending).toHaveLength(2);
    ok(1);
    await flush();
    expect(stored()).toEqual([5, 2]);
    expect(render().favorites).toEqual([5, 2]);
  });

  it("a synchronously throwing showToast does not block later saves", async () => {
    api.showToast.mockImplementation(() => {
      throw new Error("toast");
    });
    store.set("favorite-ports", "[]");
    const r = render();
    await flush();
    r.toggleFavorite(1);
    await flush();
    fail(0);
    await flush();
    r.toggleFavorite(2);
    await flush();
    expect(pending).toHaveLength(2);
  });

  it("a synchronously throwing setItem rolls back and does not block later saves", async () => {
    store.set("favorite-ports", "[]");
    const r = render();
    await flush();
    api.setItem.mockImplementationOnce(() => {
      throw new Error("sync");
    });
    r.toggleFavorite(1);
    await flush();
    expect(render().favorites).toEqual([]);
    r.toggleFavorite(2);
    await flush();
    expect(pending).toHaveLength(1);
    ok(0);
    await flush();
    expect(stored()).toEqual([2]);
    expect(render().favorites).toEqual([2]);
  });
});
