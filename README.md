# Champions Fantasy (دورة ابطال اوروبا)

FPL-style fantasy game. Static pages in `public/` plus a few serverless functions in `api/`. No npm dependencies.

## What's inside
| Path | What it does |
|---|---|
| `public/index.html` | Public site: My team, Join, Predictions, Leaderboard (Fantasy / Predictions / Team value), Fixtures, Standings, Knockout, Players, Rules |
| `public/admin.html` | Admin panel at `/admin` |
| `api/data.js` | Game data with live points and prices |
| `api/register.js` | New manager sign-up (username + password) |
| `api/user.js` | Manager login / logout / save squad / change password |
| `api/leaderboard.js` | Ranking table |
| `api/admin.js` | Everything the admin panel does |
| `api/_lib.js` | Database, scoring engine, sessions |
| `data/seed.json` | Starting data, used until the admin saves something |

## Setup on Vercel (one time)
1. **Push this folder to your GitHub repo.** Vercel redeploys automatically on every push.
   Project settings: Framework **Other**, Output Directory **public**.
2. **Database:** Vercel dashboard → your project → **Storage** → **Upstash Redis** (Marketplace) → Create → **Connect to project**.
   It adds `KV_REST_API_URL` and `KV_REST_API_TOKEN` automatically.
3. **Admin password:** Project → **Settings → Environment Variables**, add:
   - `ADMIN_PASSWORD`: your admin login password (long and unique)
   - `ADMIN_SECRET`: a random string of 40+ characters (it signs logins for both admins and managers)
4. **Redeploy:** Deployments → ⋯ → Redeploy, so the new variables take effect.
5. Open `https://<your-site>/admin`. If you see a yellow "Database not connected" bar, step 2 didn't take effect yet.

## Admin panel (`/admin`)
- **Results**: enter the score, tick who played, add goals, assists, own goals, cards and MVP. Points, prices and the leaderboard update immediately.
- **Deadlines**: gameweeks, their deadline, and which matches belong to each. "Auto deadline" sets each one N minutes before its first kick-off.
- **Fixtures & teams**: add or edit matches, mark each as Group or Knockout (only group matches count in the standings), set knockout teams once known, add teams and colours.
- **Players & prices**: edit names, teams and positions, add players, and set a fixed price override (leave it empty for the automatic price).
- **Managers**: see everyone with their points, export CSV, delete, and **Login code** (a new password for a manager who forgot theirs).
- **Settings**: points per action, budget, price formula, free transfers, hit cost, max players per team.

## Game rules (FPL-style)
- Squad: 1 GK, 2 CB, 2 CM, 1 ST, max 2 per team, captain scores ×2.
- Your squad at a gameweek's deadline scores for that gameweek's matches. Changes after a deadline count for the next one.
- Transfers: unlimited before your first deadline, then N free per gameweek (default 1), −4 points for each extra. Captain changes are free.
- Prices: each player has a base price set by the admin (tiers 5.0–11.0). Every 2 points earned after that adds 0.1, every 2 lost takes 0.1 off (minimum 4.0). Step, points-per-step and minimum are in Settings. Budget 47.0. Managers buy and sell at the current price; the bank holds the leftover money.
- Clean sheet goes to the GK and CBs of a team that concedes 0.

## Match predictions
- Logged-in managers predict the score of any match whose teams are set, until kick-off.
- Exact score +3, right winner or draw +1 (change both in Admin → Settings). Points come from the score entered in Admin → Results.
- Separate Predictions leaderboard (Leaderboard tab → Predictions). Everyone's picks for a match are shown once it kicks off.

## Data in Redis
`game` (all game data as one JSON) · `user:<id>` · `users` (set of ids) · `uname:<lowercase username>` (unique usernames).
