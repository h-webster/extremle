import { Redis } from "@upstash/redis";

/**
 * Redis cache for GDBrowser level data (song, downloads, likes), keyed by GD
 * level_id. GDBrowser is unofficial and sits behind Cloudflare, so fetches
 * often fail. With this cache, one successful fetch per level is enough:
 * after that, every guess and reveal reads the saved copy.
 *
 * Entries are kept forever and never refetched: a level's song never changes,
 * and download/like counts only drift slowly, which is fine for rough hints.
 * So GDBrowser is only ever needed for a level that has never been seen. Same conditional-client / graceful-no-op pattern as completions.ts:
 * without Redis env vars, this does nothing and callers just fetch live.
 */
const redis =
  process.env.UPSTASH_REDIS_REST_URL && process.env.UPSTASH_REDIS_REST_TOKEN
    ? new Redis({
        url: process.env.UPSTASH_REDIS_REST_URL,
        token: process.env.UPSTASH_REDIS_REST_TOKEN,
      })
    : null;

export interface CachedGdLevel {
  songName?: string;
  songAuthor?: string;
  downloads?: number;
  likes?: number;
  fetchedAt: number;
}

function levelKey(levelId: number) {
  return `demonle:gdlevel:${levelId}`;
}

export async function getCachedGdLevel(levelId: number): Promise<CachedGdLevel | null> {
  if (!redis) return null;
  try {
    return (await redis.get<CachedGdLevel>(levelKey(levelId))) ?? null;
  } catch (err) {
    console.error("Failed to read cached GD level", levelId, err);
    return null;
  }
}

export async function setCachedGdLevel(levelId: number, entry: CachedGdLevel): Promise<void> {
  if (!redis) return;
  try {
    await redis.set(levelKey(levelId), entry);
  } catch (err) {
    console.error("Failed to cache GD level", levelId, err);
  }
}
