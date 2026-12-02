# Sleeper Live Activity

An iOS app that shows the user's live Sleeper fantasy matchup as a Live Activity on the lock screen and Dynamic Island. There is one activity per league, and a backend updates it by push while the app is closed.

Personal project for one user plus about a dozen friends who may be in different leagues. It ships through TestFlight, not the App Store. It must run free apart from the $99/year Apple Developer fee.

## Goals
- Show my score vs. my opponent's, updated within about 30–60 seconds of a scoring change
- Run one Live Activity per league, with several leagues at once
- Tapping an activity opens Sleeper, or this app as a fallback

## Non-goals
- App Store release
- Lineup management, trades, or chat (those stay in Sleeper)
- Android, ESPN, Yahoo
- Replacing Sleeper's own notifications

## Architecture
- **The phone never polls Sleeper for scores.** A server-side poller checks Sleeper and pushes through APNs only when a score changes.
- The app registers each league's activity push token with the backend.
- The backend keys each subscription by `(league_id, roster_id, activity push token)`.
- The backend polls once per league, not once per user.
- The Live Activity UI lives in a widget extension. Avatars are shared through an App Group.
- Activities appear only while a game is live. The backend push-to-starts an activity when the first game with a player in the matchup kicks off, and ends it after the last one finishes. Thursday, Sunday, and Monday are separate runs. Don't poll outside game windows.

## Live Activity content
- **Lock screen:** both team names, both avatars, both scores, league name, and projected score if available
- **Dynamic Island:** compact (my score vs. theirs), expanded (avatars, scores, top players), and minimal (my score only)
- **Stale indicator:** shown if no update has arrived in a few minutes
- **Final state:** shown when games end, then the activity ends
- **Tap:** `widgetURL` on the lock screen and `Link` in the expanded island, with a distinct URL per league

## Sleeper API
Public, read-only, no key. Guidance is about 1,000 calls/min. Base URL: `https://api.sleeper.app/v1`.
- `/state/nfl`: current week and season type (verified working)
- `/user/{username}`: user ID and avatar
- `/user/{user_id}/leagues/nfl/{season}`: the user's leagues
- `/league/{league_id}/users`, `/league/{league_id}/rosters`: team names, avatars, roster ↔ owner mapping
- `/user/{user_id}/leagues/nfl/{season}`: league `status` is `in_season` during the season
- `/league/{league_id}/matchups/{week}`: team and player points. This is the live score source, which is not officially documented. Fields: `roster_id`, `matchup_id` (opponent shares it), `points`, `starters`, `starters_points`, `players_points`. There are no projections here.
- `https://api.sleeper.app/schedule/nfl/{season_type}/{season}` (no `/v1`, undocumented): every game with `week`, `date`, `home`, `away`, `status`. Seen statuses: `pre_game`, `complete`. The in-progress value is unconfirmed. **No kickoff time.**
- `/players/nfl`: about 14 MB. Fetch at most once a day. Maps player ID → NFL team. Defense IDs are team codes (e.g. `HOU`).
- Avatars: `https://sleepercdn.com/avatars/{avatar_id}` (thumbs at `/avatars/thumbs/{avatar_id}`)
- Player headshots: `https://sleepercdn.com/content/nfl/players/{player_id}.jpg` (community-documented, unverified)
- Live/final detection: map both teams' starters → NFL teams → schedule game status. Kickoff times are still unknown, so the poller checks the schedule every tick instead of sleeping until kickoff.

## Layout
- `poller/`: Node 24 TypeScript, run directly with no build step or dependencies. Run `node src/poll.ts [--once] <username...>`. The shell aliases `cat` to `bat`, so don't use `cat` heredocs.
  - `src/sleeper.ts`: API client and player cache (`.cache/players.json`)
  - `src/poll.ts`: resolves usernames → leagues → rosters, polls every 30s, logs START / UPDATE / END / FINAL per matchup

## Constraints and design rules
Figures marked (unverified) come from memory. Check Apple's docs before relying on them.
- **Push payload is about 4 KB:** send only scores and text. Live Activity views can't load remote images, so the app downloads avatars at activity start into the App Group and the view reads local files.
- **Activity duration is about 8h active, plus up to 4h on the lock screen (unverified):** a Sunday slate outlasts this, so the backend needs end/restart logic.
- **Concurrent activities per app are capped (believed to be 5, unverified):** the user picks which leagues are live.
- **Updates are throttled:** set `NSSupportsLiveActivitiesFrequentUpdates = YES` and push only on score changes.
- **Push-to-start needs iOS 17.2+:** on older iOS, fall back to starting from the app.
- **Cloudflare cron runs at most once a minute:** use a Durable Object alarm or a home loop for 30-second polling.
- **Dead tokens:** the backend must drop tokens for ended activities and for tokens APNs rejects.

## Deep linking (untested)
Sleeper's URL scheme is undocumented. Test `sleeper://` and `https://sleeper.com/leagues/{league_id}` on a real device. Fallback: open this app, which calls `UIApplication.open` on Sleeper's link or shows an in-app matchup view.

## Setup and users
Each person enters a Sleeper username, and the app resolves their leagues and roster IDs. There are no accounts or passwords. A settings screen adds usernames, picks leagues, and toggles each league on or off.

## Build order
Build the free parts first. Pay the $99 only once the app is ready for a real phone.
1. Poller script against Sleeper (league, matchups, users) that only logs scores
2. Live Activity UI in the Simulator with fake data: lock screen, all three island layouts, App Group avatars
3. Multi-league model: one activity per league, settings screen, deep-link URLs
4. Test Sleeper tap-through on a real device
5. Enroll in the Developer Program and create the APNs `.p8` key
6. Backend: token table, APNs sender with JWT, dead-token cleanup
7. Wire the poller to APNs and test on a live game day
8. TestFlight for friends

## Risks
- Sleeper's live scoring endpoints are undocumented and could change
- The deep link may open only the Sleeper app, not the matchup screen
- The activity cap and 8-hour limit need restart logic to cover a full Sunday
- Simulator support for Live Activity pushes is uncertain, so real push testing waits for the paid account

## Open questions
- [ ] Are the friends in one league or several?
- [ ] Is opening Sleeper enough, or must the tap land on the matchup screen?
- [ ] Poller host: Cloudflare Worker + Durable Object, or a machine at home?
- [ ] Show projected points, or only live points?
- [ ] Minimum iOS version (17.2 for push-to-start)?
- [ ] Source for kickoff times. Sleeper's schedule gives status and date only.
- [ ] The schedule's in-progress status string (the poller logs it when first seen)
- [ ] Where to get projected points (not in the matchups endpoint)
