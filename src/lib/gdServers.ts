/**
 * Level info (song, downloads, likes) straight from the official Geometry Dash
 * servers, the same source GDBrowser wraps. Mirrored in scripts/seed-gd-levels.mjs.
 *
 * Quirks: the servers reject requests that carry a normal User-Agent, so it's
 * sent empty; the `secret` is the game client's public constant, not a credential.
 * Response format: `levels#creators#songs#page#hash`, each record a flat
 * `key:value:key:value` (levels) or `key~|~value~|~...` (songs) list.
 */
const GD_LEVELS_URL = "https://www.boomlings.com/database/getGJLevels21.php";
const GD_SECRET = "Wmfd2893gb7";

export interface GdLevelInfo {
  songName?: string;
  songAuthor?: string;
  downloads?: number;
  likes?: number;
}

/** Built-in songs (used when a level has no custom song), by the level's official-song index. */
const OFFICIAL_SONGS: [string, string][] = [
  ["Stereo Madness", "ForeverBound"],
  ["Back On Track", "DJVI"],
  ["Polargeist", "Step"],
  ["Dry Out", "DJVI"],
  ["Base After Base", "DJVI"],
  ["Can't Let Go", "DJVI"],
  ["Jumper", "Waterflame"],
  ["Time Machine", "Waterflame"],
  ["Cycles", "DJVI"],
  ["xStep", "DJVI"],
  ["Clutterfunk", "Waterflame"],
  ["Theory of Everything", "DJ-Nate"],
  ["Electroman Adventures", "Waterflame"],
  ["Clubstep", "DJ-Nate"],
  ["Electrodynamix", "DJ-Nate"],
  ["Hexagon Force", "Waterflame"],
  ["Blast Processing", "Waterflame"],
  ["Theory of Everything 2", "DJ-Nate"],
  ["Geometrical Dominator", "Waterflame"],
  ["Deadlocked", "F-777"],
  ["Fingerdash", "MDK"],
  ["Dash", "MDK"],
];

function parsePairs(record: string, sep: string): Map<string, string> {
  const parts = record.split(sep);
  const map = new Map<string, string>();
  for (let i = 0; i + 1 < parts.length; i += 2) map.set(parts[i], parts[i + 1]);
  return map;
}

/** Parses a getGJLevels21 response into level_id → info. */
export function parseGdLevelsResponse(text: string): Map<number, GdLevelInfo> {
  const result = new Map<number, GdLevelInfo>();
  const sections = text.split("#");
  if (sections.length < 3 || !sections[0] || sections[0] === "-1") return result;

  const songs = new Map<string, { name: string; author: string }>();
  for (const record of sections[2].split("~:~")) {
    if (!record) continue;
    const s = parsePairs(record, "~|~");
    const id = s.get("1");
    const name = s.get("2");
    if (id && name) songs.set(id, { name, author: s.get("4") || "Unknown" });
  }

  for (const record of sections[0].split("|")) {
    const l = parsePairs(record, ":");
    const levelId = Number(l.get("1"));
    if (!levelId) continue;
    const customSongId = l.get("35");
    let song: { name: string; author: string } | undefined;
    if (customSongId && customSongId !== "0") {
      song = songs.get(customSongId);
    } else {
      const official = OFFICIAL_SONGS[Number(l.get("12") ?? -1)];
      if (official) song = { name: official[0], author: official[1] };
    }
    const downloads = Number(l.get("10"));
    const likes = Number(l.get("14"));
    result.set(levelId, {
      songName: song?.name,
      songAuthor: song?.author,
      downloads: Number.isFinite(downloads) ? downloads : undefined,
      likes: Number.isFinite(likes) ? likes : undefined,
    });
  }
  return result;
}

/** Fetches one level from the official servers. Returns null on any failure. */
export async function fetchGdLevelOfficial(levelId: number): Promise<GdLevelInfo | null> {
  try {
    const res = await fetch(GD_LEVELS_URL, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "" },
      body: new URLSearchParams({ str: String(levelId), type: "10", secret: GD_SECRET }).toString(),
      cache: "no-store",
    });
    if (!res.ok) return null;
    const info = parseGdLevelsResponse(await res.text()).get(levelId);
    if (!info || (info.songName == null && info.downloads == null)) return null;
    return info;
  } catch {
    return null;
  }
}
