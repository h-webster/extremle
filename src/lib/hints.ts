import { getAredlTagsByLevelId } from "@/lib/aredl";
import { getCachedGdLevel, setCachedGdLevel } from "@/lib/gdLevelCache";
import { fetchGdLevelOfficial } from "@/lib/gdServers";
import { getDemonDetail, listTierLabel, type PointercrateDemon } from "@/lib/pointercrate";
import type { Difficulty, FullReveal, RevealedHints, SongInfo } from "@/types/game";

interface GdBrowserLevel {
  songName?: string;
  songAuthor?: string;
  downloads?: number;
  likes?: number;
}

/** Live fetch from GDBrowser, an unofficial source keyed by the raw GD level_id. Returns null on any failure (it often hits a Cloudflare challenge). */
async function fetchGdBrowserLevelLive(levelId: number): Promise<GdBrowserLevel | null> {
  try {
    const res = await fetch(`https://gdbrowser.com/api/level/${levelId}`, {
      next: { revalidate: 21600 },
    });
    if (!res.ok) return null;
    const body = (await res.json()) as GdBrowserLevel;
    // Only count it as a success if it actually carries the fields we use.
    if (!body?.songName && body?.downloads == null) return null;
    return body;
  } catch {
    return null;
  }
}

/**
 * Song info and download/like counts for a level. Reads the Redis cache first
 * (see gdLevelCache.ts; `npm run seed-gd-levels` pre-fills it for the whole
 * pool), so one successful fetch per level is enough, ever. On a miss it asks
 * the official GD servers first, then GDBrowser as a backup.
 */
async function fetchGdBrowserLevel(levelId: number | null): Promise<GdBrowserLevel | null> {
  if (!levelId) return null;
  const cached = await getCachedGdLevel(levelId);
  if (cached) return cached;

  const live = (await fetchGdLevelOfficial(levelId)) ?? (await fetchGdBrowserLevelLive(levelId));
  if (live) {
    const entry = {
      songName: live.songName,
      songAuthor: live.songAuthor,
      downloads: live.downloads,
      likes: live.likes,
      fetchedAt: Date.now(),
    };
    await setCachedGdLevel(levelId, entry);
    return entry;
  }
  return null;
}

function songFromLevel(level: GdBrowserLevel | null): SongInfo | null {
  if (!level?.songName) return null;
  return { name: level.songName, author: level.songAuthor ?? "Unknown" };
}

/** AREDL and pointercrate don't share IDs, so tags are matched by the underlying GD level_id. */
async function fetchTags(levelId: number | null): Promise<string[] | null> {
  if (!levelId) return null;
  const tagsByLevelId = await getAredlTagsByLevelId();
  return tagsByLevelId.get(levelId) ?? null;
}

type HintBuilder = (target: PointercrateDemon) => Promise<Partial<RevealedHints>> | Partial<RevealedHints>;

function listTierHint(target: PointercrateDemon): Partial<RevealedHints> {
  return { listTier: listTierLabel(target.position) };
}

async function tagsHint(target: PointercrateDemon): Promise<Partial<RevealedHints>> {
  return { tags: await fetchTags(target.level_id) };
}

function publisherVerifiedHint(target: PointercrateDemon): Partial<RevealedHints> {
  return { publisher: target.publisher.name, verifier: target.verifier.name };
}

async function songHint(target: PointercrateDemon): Promise<Partial<RevealedHints>> {
  return { song: songFromLevel(await fetchGdBrowserLevel(target.level_id)) };
}

function thumbnailHint(target: PointercrateDemon): Partial<RevealedHints> {
  return { thumbnailUrl: target.thumbnail };
}

async function downloadsLikesHint(target: PointercrateDemon): Promise<Partial<RevealedHints>> {
  const level = await fetchGdBrowserLevel(target.level_id);
  if (level?.downloads == null || level?.likes == null) return { downloadsLikes: null };
  return { downloadsLikes: { downloads: level.downloads, likes: level.likes } };
}

async function victorsHint(target: PointercrateDemon): Promise<Partial<RevealedHints>> {
  const detail = await getDemonDetail(target.id);
  return { recordsCount: detail.records.filter((r) => r.status === "approved").length };
}

const HINT_SCHEDULES: Record<Difficulty, HintBuilder[]> = {
  easy: [listTierHint, tagsHint, publisherVerifiedHint, songHint, thumbnailHint],
  hard: [listTierHint, tagsHint, downloadsLikesHint, victorsHint, publisherVerifiedHint],
  extreme: [listTierHint, downloadsLikesHint],
};

export async function buildHints(
  target: PointercrateDemon,
  guessNumber: number,
  difficulty: Difficulty
): Promise<RevealedHints> {
  const unlocked = HINT_SCHEDULES[difficulty].slice(0, guessNumber);
  const results = await Promise.all(unlocked.map((build) => build(target)));
  return Object.assign({}, ...results) as RevealedHints;
}

export async function buildFullReveal(target: PointercrateDemon): Promise<FullReveal> {
  const [detail, level, tags] = await Promise.all([
    getDemonDetail(target.id),
    fetchGdBrowserLevel(target.level_id),
    fetchTags(target.level_id),
  ]);

  return {
    id: target.id,
    name: target.name,
    position: target.position,
    listTier: listTierLabel(target.position),
    publisher: detail.publisher.name,
    verifier: detail.verifier.name,
    tags,
    song: songFromLevel(level),
    thumbnailUrl: target.thumbnail,
    videoUrl: target.video,
    levelId: target.level_id,
    downloadsLikes:
      level?.downloads != null && level?.likes != null
        ? { downloads: level.downloads, likes: level.likes }
        : null,
    recordsCount: detail.records.filter((r) => r.status === "approved").length,
  };
}
