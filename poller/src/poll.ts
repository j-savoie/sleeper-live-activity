// Polls Sleeper for tracked matchups and logs score changes.
// Usage: node src/poll.ts [--once] <username> [username...]
import * as sleeper from "./sleeper.ts";
import type { Game, Matchup, Player } from "./sleeper.ts";

const TICK_MS = 30_000;

type Team = { rosterId: number; name: string; avatar: string | null };
type Tracked = { leagueId: string; leagueName: string; me: Team; teams: Map<number, Team> };
type Phase = "idle" | "live" | "final";
type Snapshot = { myPoints: number; oppPoints: number | null; opp: Team | null; top: string[] };

const args = process.argv.slice(2);
const once = args.includes("--once");
const usernames = args.filter((a) => !a.startsWith("--"));
if (!usernames.length) {
  console.error("usage: node src/poll.ts [--once] <username> [username...]");
  process.exit(1);
}

const log = (msg: string) => console.log(`[${new Date().toLocaleTimeString()}] ${msg}`);

async function resolve(season: string): Promise<Tracked[]> {
  const tracked: Tracked[] = [];
  for (const username of usernames) {
    const user = await sleeper.getUser(username);
    if (!user) {
      log(`unknown user ${username}`);
      continue;
    }
    for (const league of await sleeper.getLeagues(user.user_id, season)) {
      if (league.status !== "in_season" && league.status !== "post_season") continue;
      const [rosters, users] = await Promise.all([sleeper.getRosters(league.league_id), sleeper.getLeagueUsers(league.league_id)]);
      const usersById = new Map(users.map((u) => [u.user_id, u]));
      const teams = new Map<number, Team>();
      for (const r of rosters) {
        const u = r.owner_id ? usersById.get(r.owner_id) : undefined;
        teams.set(r.roster_id, {
          rosterId: r.roster_id,
          name: u?.metadata?.team_name || u?.display_name || `Team ${r.roster_id}`,
          avatar: u?.metadata?.avatar ?? (u?.avatar ? sleeper.avatarUrl(u.avatar) : null),
        });
      }
      const mine = rosters.find((r) => r.owner_id === user.user_id);
      if (!mine) continue;
      tracked.push({ leagueId: league.league_id, leagueName: league.name, me: teams.get(mine.roster_id)!, teams });
    }
  }
  return tracked;
}

function snapshot(t: Tracked, matchups: Matchup[], players: Record<string, Player>): Snapshot | null {
  const mine = matchups.find((m) => m.roster_id === t.me.rosterId);
  if (!mine) return null;
  const opp = mine.matchup_id == null ? undefined : matchups.find((m) => m.matchup_id === mine.matchup_id && m.roster_id !== mine.roster_id);
  const top = mine.starters
    .map((id, i) => ({ id, pts: mine.starters_points[i] ?? 0 }))
    .sort((a, b) => b.pts - a.pts)
    .slice(0, 2)
    .map((p) => `${players[p.id]?.name ?? p.id} ${p.pts}`);
  return {
    myPoints: mine.points,
    oppPoints: opp?.points ?? null,
    opp: opp ? t.teams.get(opp.roster_id) ?? null : null,
    top,
  };
}

// Live if any starter's NFL game is in progress; final once every starter's game is done
function phaseOf(starters: string[], players: Record<string, Player>, gamesByTeam: Map<string, Game>): Phase {
  const games = starters
    .map((id) => players[id]?.team)
    .filter((team): team is string => !!team)
    .map((team) => gamesByTeam.get(team))
    .filter((g): g is Game => !!g);
  if (games.some((g) => g.status !== "pre_game" && g.status !== "complete")) return "live";
  if (games.every((g) => g.status === "complete")) return "final";
  return "idle";
}

const fmt = (t: Tracked, s: Snapshot) =>
  `${t.leagueName}: ${t.me.name} ${s.myPoints.toFixed(2)} - ${s.oppPoints?.toFixed(2) ?? "—"} ${s.opp?.name ?? "(no opponent)"}  [top: ${s.top.join(", ")}]`;

async function main() {
  let week = -1;
  let tracked: Tracked[] = [];
  const phases = new Map<string, Phase>(); // key: leagueId:rosterId
  const last = new Map<string, string>();
  const seenStatuses = new Set(["pre_game", "complete"]);

  while (true) {
    try {
      const state = await sleeper.getState();
      if (state.week !== week) {
        week = state.week;
        tracked = await resolve(state.league_season ?? state.season);
        phases.clear();
        log(`week ${week}: tracking ${tracked.map((t) => `${t.leagueName} (roster ${t.me.rosterId})`).join(", ") || "nothing"}`);
      }
      const players = await sleeper.getPlayers();
      const games = (await sleeper.getSchedule(state.season_type, state.season)).filter((g) => g.week === week);
      for (const g of games) {
        if (!seenStatuses.has(g.status)) {
          seenStatuses.add(g.status);
          log(`new game status seen: "${g.status}" (${g.away}@${g.home})`);
        }
      }
      const gamesByTeam = new Map<string, Game>();
      for (const g of games) gamesByTeam.set(g.home, g).set(g.away, g);

      // One matchups call per league per tick, shared by every roster tracked in it
      const matchupCache = new Map<string, Promise<Matchup[]>>();
      const matchupsFor = (leagueId: string) => {
        if (!matchupCache.has(leagueId)) matchupCache.set(leagueId, sleeper.getMatchups(leagueId, week));
        return matchupCache.get(leagueId)!;
      };

      for (const t of tracked) {
        const key = `${t.leagueId}:${t.me.rosterId}`;
        const matchups = await matchupsFor(t.leagueId);
        const s = snapshot(t, matchups, players);
        if (!s) continue;
        if (once) {
          console.log(fmt(t, s));
          continue;
        }

        const mine = matchups.find((m) => m.roster_id === t.me.rosterId)!;
        const opp = matchups.find((m) => m.matchup_id === mine.matchup_id && m.roster_id !== mine.roster_id);
        const phase = phaseOf([...mine.starters, ...(opp?.starters ?? [])], players, gamesByTeam);
        const prev = phases.get(key);
        phases.set(key, phase);

        const line = fmt(t, s);
        if (phase === "live" && prev !== "live") log(`START ${line}`);
        else if (phase === "live" && last.get(key) !== line) log(`UPDATE ${line}`);
        else if (phase !== "live" && prev === "live") log(`${phase === "final" ? "FINAL" : "END (slate over)"} ${line}`);
        last.set(key, line);
      }
    } catch (err) {
      log(`error: ${(err as Error).message}`);
    }
    if (once) return;
    await new Promise((r) => setTimeout(r, TICK_MS));
  }
}

main();
