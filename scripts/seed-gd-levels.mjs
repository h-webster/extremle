/**
 * Pre-fills the GD level cache (song, downloads, likes — see src/lib/gdLevelCache.ts)
 * for every level in the current top-150 pool, straight from the official GD
 * servers. Levels already cached are skipped, so re-run it any time new levels
 * are placed on the list.
 *
 * Usage: npm run seed-gd-levels           (dry run — fetches and prints, writes nothing)
 *        npm run seed-gd-levels -- --yes  (writes missing levels to Redis)
 *
 * The GD parsing mirrors src/lib/gdServers.ts.
 */
import { readFileSync } from "node:fs";
import { Redis } from "@upstash/redis";

const WRITE = process.argv.includes("--yes");
const BATCH_SIZE = 10;

function loadEnvLocal() {
  try {
    const text = readFileSync(new URL("../.env.local", import.meta.url), "utf8");
    for (const line of text.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq === -1) continue;
      const key = trimmed.slice(0, eq).trim();
      const value = trimmed.slice(eq + 1).trim().replace(/^["']|["']$/g, "");
      if (!(key in process.env)) process.env[key] = value;
    }
  } catch {
    // no .env.local — fine, env vars may already be set in the shell
  }
}

// --- Pointercrate pool (mirrors getDailyPool() / scripts/list-pool.mjs) ---
async function getPool() {
  const demons = [];
  let after = 0;
  while (demons.length < 150) {
    const res = await fetch(`https://pointercrate.com/api/v2/demons/listed/?after=${after}&limit=100`);
    if (!res.ok) throw new Error(`Pointercrate demons fetch failed: ${res.status}`);
    const page = await res.json();
    if (page.length === 0) break;
    for (const d of page) {
      if (d.rated === false || d.rated_position == null) continue;
      demons.push({ ...d, position: d.rated_position });
    }
    after += page.length;
  }
  return demons.filter((d) => d.position <= 150).sort((a, b) => a.position - b.position);
}

// --- Official GD servers (mirrors src/lib/gdServers.ts) ---
const OFFICIAL_SONGS = [
  ["Stereo Madness", "ForeverBound"], ["Back On Track", "DJVI"], ["Polargeist", "Step"],
  ["Dry Out", "DJVI"], ["Base After Base", "DJVI"], ["Can't Let Go", "DJVI"],
  ["Jumper", "Waterflame"], ["Time Machine", "Waterflame"], ["Cycles", "DJVI"],
  ["xStep", "DJVI"], ["Clutterfunk", "Waterflame"], ["Theory of Everything", "DJ-Nate"],
  ["Electroman Adventures", "Waterflame"], ["Clubstep", "DJ-Nate"], ["Electrodynamix", "DJ-Nate"],
  ["Hexagon Force", "Waterflame"], ["Blast Processing", "Waterflame"],
  ["Theory of Everything 2", "DJ-Nate"], ["Geometrical Dominator", "Waterflame"],
  ["Deadlocked", "F-777"], ["Fingerdash", "MDK"], ["Dash", "MDK"],
];

function parsePairs(record, sep) {
  const parts = record.split(sep);
  const map = new Map();
  for (let i = 0; i + 1 < parts.length; i += 2) map.set(parts[i], parts[i + 1]);
  return map;
}

function parseGdLevelsResponse(text) {
  const result = new Map();
  const sections = text.split("#");
  if (sections.length < 3 || !sections[0] || sections[0] === "-1") return result;
  const songs = new Map();
  for (const record of sections[2].split("~:~")) {
    if (!record) continue;
    const s = parsePairs(record, "~|~");
    if (s.get("1") && s.get("2")) songs.set(s.get("1"), { name: s.get("2"), author: s.get("4") || "Unknown" });
  }
  for (const record of sections[0].split("|")) {
    const l = parsePairs(record, ":");
    const levelId = Number(l.get("1"));
    if (!levelId) continue;
    const customSongId = l.get("35");
    let song;
    if (customSongId && customSongId !== "0") song = songs.get(customSongId);
    else {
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

async function fetchBatch(levelIds) {
  const res = await fetch("https://www.boomlings.com/database/getGJLevels21.php", {
    method: "POST",
    headers: { "Content-Type": "application/x-www-form-urlencoded", "User-Agent": "" },
    body: new URLSearchParams({ str: levelIds.join(","), type: "10", secret: "Wmfd2893gb7" }).toString(),
  });
  if (!res.ok) throw new Error(`GD servers returned ${res.status}`);
  return parseGdLevelsResponse(await res.text());
}

// --- Main ---
loadEnvLocal();
const url = process.env.UPSTASH_REDIS_REST_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN;
if (!url || !token) {
  console.error("Missing UPSTASH_REDIS_REST_URL / UPSTASH_REDIS_REST_TOKEN.");
  process.exit(1);
}
const redis = new Redis({ url, token });
const key = (levelId) => `demonle:gdlevel:${levelId}`;

const pool = await getPool();
const withId = pool.filter((d) => d.level_id);
const noId = pool.filter((d) => !d.level_id);
const existing = await redis.mget(...withId.map((d) => key(d.level_id)));
const missing = withId.filter((_, i) => existing[i] == null);
console.log(`${pool.length} pool levels, ${withId.length - missing.length} already cached, ${missing.length} to fetch.`);
for (const d of noId) console.log(`  #${d.position} ${d.name}: no GD level_id on Pointercrate, skipped`);

let written = 0;
const failed = [];
for (let i = 0; i < missing.length; i += BATCH_SIZE) {
  const batch = missing.slice(i, i + BATCH_SIZE);
  const info = await fetchBatch(batch.map((d) => d.level_id));
  for (const d of batch) {
    const entry = info.get(d.level_id);
    if (!entry || (entry.songName == null && entry.downloads == null)) {
      failed.push(d);
      continue;
    }
    const song = entry.songName ? `${entry.songName} by ${entry.songAuthor}` : "(no song name)";
    console.log(`  #${String(d.position).padStart(3)} ${d.name}: ${song}, ${entry.downloads} downloads, ${entry.likes} likes`);
    if (WRITE) {
      await redis.set(key(d.level_id), { ...entry, fetchedAt: Date.now() }, { nx: true });
      written++;
    }
  }
  await new Promise((r) => setTimeout(r, 1000)); // be gentle with RobTop's servers
}

for (const d of failed) console.log(`  #${d.position} ${d.name}: GD servers returned nothing`);
console.log(WRITE ? `Wrote ${written} levels.` : "Dry run — nothing written. Re-run with --yes to save.");
