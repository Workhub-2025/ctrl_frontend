import "server-only";

import {
  isUpstashConfigured,
  upstashDel,
  upstashGetJson,
  upstashSetJson,
} from "@/lib/security/upstash-rest";

/**
 * Read cache for portal server loaders.
 *
 * Two tiers:
 * - In-process Map: every key. Warm Vercel isolates answer the next hit locally.
 * - Upstash Redis: ONLY keys listed in {@link SHARED_CACHE_KEY_PREFIXES}, which
 *   hold no personal data (assessment catalogue, organisation cache counters).
 *   Upstash must never hold personal data, so user- and tenant-scoped screens
 *   (user context, dashboards, overviews, candidate reports, admin aggregates)
 *   stay in process memory only. Add a prefix here only for data that cannot
 *   identify a person.
 *
 * Dev without Upstash uses the in-memory Map only.
 *
 * Do NOT cache JWTs, session cookies or passwords. User- or tenant-scoped keys
 * must include an id in the key string.
 *
 * Next.js `unstable_cache` is intentionally not used here: it is per-instance and
 * can behave inconsistently across serverless workers.
 */

type MemoryEntry = { value: unknown; expiresAt: number };

const memoryStore = new Map<string, MemoryEntry>();
const inFlight = new Map<string, Promise<unknown>>();

const KEY_PREFIX = "portal:";
const MAX_MEMORY_ENTRIES = 200;

/** Cache keys (without the `portal:` namespace) that may be shared via Upstash. */
const SHARED_CACHE_KEY_PREFIXES = ["catalogue:", "org-gen-probe:"] as const;

export function isSharedPortalCacheKey(key: string): boolean {
  return SHARED_CACHE_KEY_PREFIXES.some((prefix) => key.startsWith(prefix));
}

function namespacedKey(key: string) {
  return `${KEY_PREFIX}${key}`;
}

function readMemory<T>(key: string): T | null {
  const entry = memoryStore.get(key);
  if (!entry) {
    return null;
  }
  if (entry.expiresAt <= Date.now()) {
    memoryStore.delete(key);
    return null;
  }
  return entry.value as T;
}

function evictMemoryIfNeeded() {
  if (memoryStore.size < MAX_MEMORY_ENTRIES) {
    return;
  }
  const now = Date.now();
  for (const [entryKey, entry] of memoryStore) {
    if (entry.expiresAt <= now) {
      memoryStore.delete(entryKey);
    }
  }
  while (memoryStore.size >= MAX_MEMORY_ENTRIES) {
    const oldestKey = memoryStore.keys().next().value as string | undefined;
    if (!oldestKey) {
      break;
    }
    memoryStore.delete(oldestKey);
  }
}

function writeMemory(key: string, value: unknown, ttlMs: number) {
  evictMemoryIfNeeded();
  memoryStore.set(key, {
    value,
    expiresAt: Date.now() + ttlMs,
  });
}

export async function portalServerCacheGetOrSet<T>(
  key: string,
  ttlMs: number,
  factory: () => Promise<T>,
): Promise<T> {
  const redisKey = namespacedKey(key);

  const memoryHit = readMemory<T>(redisKey);
  if (memoryHit !== null) {
    return memoryHit;
  }

  const pending = inFlight.get(redisKey);
  if (pending) {
    return pending as Promise<T>;
  }

  const shared = isUpstashConfigured() && isSharedPortalCacheKey(key);

  const loadPromise = (async () => {
    try {
      if (shared) {
        const cached = await upstashGetJson<T>(redisKey);
        if (cached !== null) {
          writeMemory(redisKey, cached, ttlMs);
          return cached;
        }
      }

      const value = await factory();
      writeMemory(redisKey, value, ttlMs);
      if (shared) {
        void upstashSetJson(redisKey, value, ttlMs);
      }
      return value;
    } finally {
      inFlight.delete(redisKey);
    }
  })();

  inFlight.set(redisKey, loadPromise);
  return loadPromise;
}

export async function portalServerCacheDel(key: string): Promise<void> {
  const redisKey = namespacedKey(key);
  inFlight.delete(redisKey);
  memoryStore.delete(redisKey);

  if (isUpstashConfigured() && isSharedPortalCacheKey(key)) {
    await upstashDel(redisKey);
  }
}

export async function portalServerCacheDelMany(keys: string[]): Promise<void> {
  await Promise.all(keys.map((entryKey) => portalServerCacheDel(entryKey)));
}
