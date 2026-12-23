export type KeyOf = (e: any) => string | undefined;

export interface DedupeOpts {
  ttlMs?: number;      // how long to remember IDs
  maxKeys?: number;    // soft cap for memory
  keyOf?: KeyOf;       // how to extract the id from an event
}

export interface Dedupe {
  seen(id: string): boolean;
  /**
   * Legacy API: checks and marks the id as seen immediately.
   *
   * Prefer claim/commit/release when available. checkAndRemember() cannot
   * represent "in progress" vs "successfully processed", so callers that need
   * retry-safe dedupe should use the lifecycle API.
   */
  checkAndRemember(e: any): boolean;
  size(): number;
  /**
   * Optional lifecycle API (preferred).
   *
   * - returns "acquired" when caller owns processing for this event key
   * - returns "duplicate" when key was already successfully processed
   * - if another caller is in-flight, waits for its outcome and then returns
   *   "duplicate" (committed) or "acquired" (released/failed)
   */
  claim?(e: any): Promise<"acquired" | "duplicate"> | "acquired" | "duplicate";
  /** Mark a claimed key as successfully processed. */
  commit?(e: any): Promise<void> | void;
  /** Release a claimed key after a failed/incomplete attempt. */
  release?(e: any): Promise<void> | void;
}

type MemoryDedupeEntry =
  | { status: "done"; expiresAt: number }
  | {
      status: "inflight";
      expiresAt: number;
      waiters: Array<(result: "acquired" | "duplicate") => void>;
    };

export function makeMemoryDedupe(opts: DedupeOpts = {}): Dedupe {
  const ttl = Number(process.env.DEDUPE_TTL_MS ?? opts.ttlMs ?? 10 * 60 * 1000);
  const max = Number(process.env.DEDUPE_MAX_KEYS ?? opts.maxKeys ?? 100_000);

  const keyOf: KeyOf =
    opts.keyOf ??
    ((e: any) =>
      e?.id ??
      e?.meta?.id ??
      e?.meta?.headers?.messageId ??
      e?.meta?.corrId);

  const map = new Map<string, MemoryDedupeEntry>();

  function resolveKey(e: any): string | undefined {
    const id = typeof e === "string" ? e : keyOf(e);
    return typeof id === "string" && id.length > 0 ? id : undefined;
  }

  function gc(now = Date.now()) {
    // TTL cleanup. Do not evict in-flight entries; release them only via API.
    for (const [k, entry] of map) {
      if (entry.status === "done" && entry.expiresAt <= now) {
        map.delete(k);
      } else if (entry.status === "inflight" && entry.expiresAt <= now) {
        // Expired inflight (e.g. crashed/stuck claimant): release so waiters
        // can retry instead of hanging forever.
        const waiters = entry.waiters.splice(0);
        map.delete(k);
        const next = waiters.shift();
        if (next) {
          map.set(k, { status: "inflight", expiresAt: now + ttl, waiters });
          next("acquired");
        }
      }
    }
    // Size guard (simple oldest-expiry eviction for done entries only).
    if (map.size > max) {
      const arr = [...map.entries()]
        .filter(([, entry]) => entry.status === "done")
        .sort((a, b) => a[1].expiresAt - b[1].expiresAt);
      const toRemove = map.size - max;
      for (let i = 0; i < toRemove && i < arr.length; i++) map.delete(arr[i][0]);
    }
  }

  function rememberDone(id: string) {
    const now = Date.now();
    gc(now);
    map.set(id, { status: "done", expiresAt: now + ttl });
  }

  function seen(id: string): boolean {
    const entry = map.get(id);
    const now = Date.now();
    if (!entry) return false;
    if (entry.status === "done" && entry.expiresAt > now) return true;
    if (entry.status === "done") map.delete(id);
    return false;
  }

  async function claim(e: any): Promise<"acquired" | "duplicate"> {
    const key = resolveKey(e);
    if (!key) return "acquired";

    const now = Date.now();
    gc(now);
    const entry = map.get(key);

    if (entry?.status === "done" && entry.expiresAt > now) {
      return "duplicate";
    }

    if (entry?.status === "inflight" && entry.expiresAt > now) {
      return await new Promise<"acquired" | "duplicate">((resolve) => {
        entry.waiters.push(resolve);
      });
    }

    if (entry) {
      map.delete(key);
    }

    map.set(key, {
      status: "inflight",
      expiresAt: now + ttl,
      waiters: [],
    });
    return "acquired";
  }

  function commit(e: any): void {
    const key = resolveKey(e);
    if (!key) return;
    const entry = map.get(key);
    const now = Date.now();
    gc(now);
    if (entry?.status === "inflight") {
      const waiters = entry.waiters.splice(0);
      map.set(key, { status: "done", expiresAt: now + ttl });
      for (const waiter of waiters) waiter("duplicate");
      return;
    }
    // Best-effort: if no inflight record exists, remember as done.
    rememberDone(key);
  }

  function release(e: any): void {
    const key = resolveKey(e);
    if (!key) return;
    const entry = map.get(key);
    if (!entry || entry.status !== "inflight") return;

    const waiters = entry.waiters.splice(0);
    const next = waiters.shift();
    if (!next) {
      map.delete(key);
      return;
    }

    // Hand off ownership to next waiter; keep same inflight entry.
    entry.expiresAt = Date.now() + ttl;
    entry.waiters = waiters;
    next("acquired");
  }

  return {
    seen,
    checkAndRemember(e: any): boolean {
      const id = resolveKey(e);
      if (!id) return true; // nothing to de-dupe on -> treat as new one
      if (seen(id)) return false;
      rememberDone(id);
      return true;
    },
    claim,
    commit,
    release,
    size() {
      // Count both inflight and non-expired done entries.
      const now = Date.now();
      let count = 0;
      for (const [, entry] of map) {
        if (entry.status === "inflight") count++;
        else if (entry.expiresAt > now) count++;
      }
      return count;
    },
  };
}
