import { LocalStorage, Toast, showToast } from "@raycast/api";
import { useCallback, useEffect, useRef, useState } from "react";

const KEY = "favorite-ports";

async function readFavorites(): Promise<number[]> {
  const raw = await LocalStorage.getItem<string>(KEY);
  try {
    const parsed: unknown = raw ? JSON.parse(raw) : [];
    return Array.isArray(parsed) ? parsed.filter((value): value is number => Number.isInteger(value)) : [];
  } catch {
    return [];
  }
}

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * Favorite ports stored in LocalStorage. Within one open command, rapid toggles never work
 * on a stale list; a failed save is rolled back, and a failed read disables toggling so the
 * stored list is never overwritten.
 */
export function useFavorites() {
  const [favorites, setFavorites] = useState<number[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const loaded = useRef(false);
  const latest = useRef<number[]>([]);
  // Last list known to be stored; failed saves roll back to it.
  const persisted = useRef<number[]>([]);
  const queue = useRef<Promise<void>>(Promise.resolve());

  useEffect(() => {
    readFavorites()
      .then((value) => {
        latest.current = value;
        persisted.current = value;
        setFavorites(value);
        loaded.current = true;
      })
      .catch((error) =>
        showToast({ style: Toast.Style.Failure, title: "Could not load favorites", message: errorMessage(error) }),
      )
      .finally(() => setIsLoading(false));
  }, []);

  const toggleFavorite = useCallback((port: number) => {
    // Toggling before (or after a failed) read would overwrite the stored list.
    if (!loaded.current) return;
    const current = latest.current;
    const next = current.includes(port) ? current.filter((p) => p !== port) : [...current, port];
    latest.current = next;
    setFavorites(next);
    // Saves run one at a time so they settle in toggle order; the queue itself never rejects.
    // A synchronous throw from setItem is routed to the failure handler, and the final
    // catch keeps a throwing toast from rejecting the queue.
    queue.current = queue.current
      .then(() => LocalStorage.setItem(KEY, JSON.stringify(next)))
      .then(
        () => {
          persisted.current = next;
        },
        (error) => {
          // Roll back to the last stored list unless a later toggle already replaced this value.
          if (latest.current === next) {
            latest.current = persisted.current;
            setFavorites(persisted.current);
          }
          return showToast({
            style: Toast.Style.Failure,
            title: "Could not save favorites",
            message: errorMessage(error),
          });
        },
      )
      .then(
        () => undefined,
        () => undefined,
      );
  }, []);

  return { favorites, isLoading, toggleFavorite };
}
