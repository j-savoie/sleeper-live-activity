// Thin client for Sleeper's public read-only API.
import { mkdir, readFile, stat, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";

const API = "https://api.sleeper.app";
const CACHE_DIR = join(import.meta.dirname, "..", ".cache");
const PLAYERS_TTL_MS = 24 * 60 * 60 * 1000; // Sleeper asks: fetch players at most once a day

export type NflState = { week: number; season: string; season_type: string; league_season?: string };
export type User = { user_id: string; username: string; display_name: string; avatar: string | null };
export type League = { league_id: string; name: string; status: string; avatar: string | null };
export type LeagueUser = { user_id: string; display_name: string; avatar: string | null; metadata?: { team_name?: string; avatar?: string } };
export type Roster = { roster_id: number; owner_id: string | null };
export type Matchup = {
  roster_id: number;
  matchup_id: number | null;
  points: number;
  starters: string[];
  starters_points: number[];
  players_points: Record<string, number>;
};
// status seen so far: "pre_game", "complete"; live value unconfirmed
export type Game = { game_id: string; week: number; date: string; home: string; away: string; status: string };
export type Player = { name: string; team: string | null; pos: string | null };

async function get<T>(path: string): Promise<T> {
  const res = await fetch(API + path);
  if (!res.ok) throw new Error(`${res.status} ${path}`);
  return res.json() as Promise<T>;
}

export const getState = () => get<NflState>("/v1/state/nfl");
export const getUser = (username: string) => get<User | null>(`/v1/user/${username}`);
export const getLeagues = (userId: string, season: string) => get<League[]>(`/v1/user/${userId}/leagues/nfl/${season}`);
export const getLeagueUsers = (leagueId: string) => get<LeagueUser[]>(`/v1/league/${leagueId}/users`);
export const getRosters = (leagueId: string) => get<Roster[]>(`/v1/league/${leagueId}/rosters`);
export const getMatchups = (leagueId: string, week: number) => get<Matchup[]>(`/v1/league/${leagueId}/matchups/${week}`);
// Undocumented; gives per-game status and date but no kickoff time
export const getSchedule = (seasonType: string, season: string) => get<Game[]>(`/schedule/nfl/${seasonType}/${season}`);

export const avatarUrl = (id: string, thumb = false) => `https://sleepercdn.com/avatars/${thumb ? "thumbs/" : ""}${id}`;

// ~14 MB raw; cached to disk as a slim id -> player map
export async function getPlayers(): Promise<Record<string, Player>> {
  const file = join(CACHE_DIR, "players.json");
  try {
    if (Date.now() - (await stat(file)).mtimeMs < PLAYERS_TTL_MS) return JSON.parse(await readFile(file, "utf8"));
  } catch {}
  const raw = await get<Record<string, { full_name?: string; first_name?: string; last_name?: string; team: string | null; position: string | null }>>("/v1/players/nfl");
  const slim: Record<string, Player> = {};
  for (const [id, p] of Object.entries(raw)) {
    slim[id] = { name: p.full_name ?? `${p.first_name ?? ""} ${p.last_name ?? ""}`.trim(), team: p.team, pos: p.position };
  }
  await mkdir(dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(slim));
  return slim;
}
