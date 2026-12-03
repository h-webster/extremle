import { NextRequest, NextResponse } from "next/server";
import { getCompletionStats } from "@/lib/completions";
import type { CompletionStats, Difficulty } from "@/types/game";

// Same Edge Runtime as the other API routes (see levels/route.ts).
export const runtime = "edge";

const DIFFICULTIES: Difficulty[] = ["easy", "hard", "extreme"];

/**
 * Current played/won counts for one puzzle, so a finished game's result card
 * shows the up-to-date win rate instead of the one saved when the player
 * finished. Read-only; edge-cached for a minute per date+difficulty.
 */
export async function GET(request: NextRequest) {
  const date = request.nextUrl.searchParams.get("date") ?? "";
  const difficulty = request.nextUrl.searchParams.get("difficulty") as Difficulty;
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !DIFFICULTIES.includes(difficulty)) {
    return NextResponse.json({ error: "date and difficulty are required" }, { status: 400 });
  }
  const stats = await getCompletionStats(date, difficulty);
  if (!stats) {
    return NextResponse.json({ error: "Completion stats unavailable" }, { status: 503 });
  }
  return NextResponse.json<CompletionStats>(stats, {
    headers: { "Cache-Control": "public, s-maxage=60, stale-while-revalidate=300" },
  });
}
