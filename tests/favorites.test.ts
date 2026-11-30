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

beforeEach(() => {
  h.slots = [];
  h.effects = [];
  store.clear();
  api.getItem.mockReset().mockImplementation(async (k: string) => store.get(k));
  api.setItem.mockReset().mockImplementation(async (k: string, v: string) => void store.set(k, v));
  api.showToast.mockReset();
});

describe("useFavorites", () => {
  it("F1 ignores toggles before load and keeps stored data", async () => {
    store.set("favorite-ports", "[3000]");
    const first = render();
    first.toggleFavorite(8080);
    expect(api.setItem).not.toHaveBeenCalled();
    await flush();
    expect(render().favorites).toEqual([3000]);
    expect(store.get("favorite-ports")).toBe("[3000]");
  });
  it("F2 rapid toggles via the first-render (memoized) callback never use a stale list", async () => {
    store.set("favorite-ports", "[3000]");
    const first = render();
    await flush();
    first.toggleFavorite(5173);
    first.toggleFavorite(3000);
    first.toggleFavorite(8080);
    first.toggleFavorite(5173);
    expect(render().favorites).toEqual([8080]);
    await flush();
    expect(api.setItem.mock.calls.map((c) => c[1])).toEqual(["[3000,5173]", "[5173]", "[5173,8080]", "[8080]"]);
    expect(render().favorites).toEqual([8080]);
    await flush();
    expect(store.get("favorite-ports")).toBe("[8080]");
  });
  it("F3 setItem rejection rolls the toggle back and shows a failure toast", async () => {
    const first = render();
    await flush();
    api.setItem.mockRejectedValueOnce(new Error("disk full"));
    first.toggleFavorite(3000);
    expect(render().favorites).toEqual([3000]);
    await flush();
    expect(render().favorites).toEqual([]);
    expect(api.showToast).toHaveBeenCalledWith({
      style: "FAILURE",
      title: "Could not save favorites",
      message: "disk full",
    });
    api.setItem.mockRejectedValueOnce("weird");
    first.toggleFavorite(4000);
    await flush();
    expect(api.showToast).toHaveBeenLastCalledWith(expect.objectContaining({ message: "weird" }));
  });
  it("F4 corrupt/non-array/non-integer stored values load safely", async () => {
    store.set("favorite-ports", "{not json");
    render();
    await flush();
    expect(render().favorites).toEqual([]);
    h.slots = [];
    h.effects = [];
    store.set("favorite-ports", '[3000,"80",1.5,null,22]');
    render();
    await flush();
    expect(render().favorites).toEqual([3000, 22]);
  });
  it("F5 getItem rejection: loading ends, toggles stay disabled so stored favorites are not overwritten", async () => {
    api.getItem.mockRejectedValueOnce(new Error("boom"));
    render();
    await flush();
    const r = render();
    expect(r.isLoading).toBe(false);
    expect(r.favorites).toEqual([]);
    r.toggleFavorite(3000);
    expect(api.setItem).not.toHaveBeenCalled();
    expect(api.showToast).toHaveBeenCalledWith({
      style: "FAILURE",
      title: "Could not load favorites",
      message: "boom",
    });
  });
});
