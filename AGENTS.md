# Anansi

Personal operating system for goals, relationships, and values. Named after Anansi — the West African spider trickster — whose Adinkra symbol **Ananse Ntontan** (the spider's web) represents wisdom, creativity, and the complexity of life. The app's icon is that web.

Feature surface: your life in weeks with its chapters (past and planned), visual goal hierarchies with weighted connections, weekly progress retrospectives, a daily journal, a Personal CRM for reflecting on relationships, user-defined values that tag goals, and custom groups that span both people and tasks (e.g. "Family" can hold both my partner and the "call mom" task).

## Shipping

**Always commit and push to `main` when a change is done and its checks pass** ("Post-change verification" below), without asking. The app has one user, its owner, so there is no review step and no branch to open: a push to `main` is the deploy (live in about 2 minutes, see "Infrastructure"). Say what shipped and when it is live.

## Local dev

```bash
pnpm install           # pnpm 11, Node 24+ (engineStrict)
pnpm dev               # vite dev on :5173
pnpm build && pnpm start   # nitro bundle in .output/, served on :3000
```

Postgres comes from `.env` → `DATABASE_URL` (local docker, RDS, a Supabase session-pooler URL — anything). The migrations in `src/lib/data/db/migrations/` create the whole schema, Auth.js's `accounts` table included.

> **`env -u DATABASE_URL` is often needed in front of these commands.** A stale ambient `DATABASE_URL` in the shell beats `.env`, and the failure looks like an unrelated connection error rather than a config problem.

Auth is **Auth.js v5 core** (`@auth/core`) with **exactly one provider active at a time**, chosen by whether an IdP is configured:

| | provider | where |
|---|---|---|
| `OIDC_*` set | Pocket ID (OIDC) | production — SSO is the only door, `/register` is gated off |
| `OIDC_*` absent | Credentials (email + password) | `pnpm dev`, Playwright, `scripts/capture-screens.sh` |

The switch is the **presence of the env vars**, never `NODE_ENV` — see "Single sign-on" below. Either way the JWT session cookie is the same cookie, signed with `AUTH_SECRET` (generate with `openssl rand -base64 32`). No magic links, no email confirmation, no password reset in either mode.

Everything below in this section describes local dev, where the password path is the whole of sign-in. The conventional test user for automated flows (Playwright, manual smoke testing) is:

- **Email:** `santi@test.local`
- **Password:** `devpassword12345` (AuthScreens enforces 12)

Create it via the UI: open `http://localhost:5173/register`, fill in name + email + password, submit. The `signUp` server fn bcrypts the password, inserts the user row, and signs you in — no confirmation email, no second step. `scripts/seed-dev-data.ts` then fills every tab with a deterministic dataset.

There is no browserless sign-in any more: `POST /api/auth/callback/credentials` answers 404 since 2026-10-02, because it checked passwords outside the signIn server fn's rate limit (see `src/routes/api.auth.$.ts`). `scripts/capture-screens.sh` and `scripts/check-shell.mjs` still use it and need to sign in through `/login` in their browser instead.

If you lock yourself out: there's no password reset flow yet. Either re-register with a different email or wipe the user row from the DB and re-register.

Local dev DB only — do not reuse credentials in production.

## Stack

- **Framework:** TanStack Start (Vite 8 + Nitro), TanStack Router file routes, React 19 **+ React Compiler**, TypeScript
- **Data:** TanStack Query + `createServerFn` server functions. **No tRPC** — see "Data flow".
- **UI:** Tailwind **v4** (`@tailwindcss/vite`, no PostCSS step), React Flow (`@xyflow/react`), Lucide, dnd-kit, react-hot-toast, i18next
- **Backend:** Auth.js v5 core (`@auth/core` + `@auth/drizzle-adapter`), bcryptjs, **Zod 4**
- **Database:** PostgreSQL + Drizzle ORM + Drizzle Kit
- **Files:** the app's private S3 bucket on the box's Garage store, through the platform's canonical client (`src/server/object-store.ts`) — see "File storage"
- **Tooling:** pnpm 11 (with a supply-chain cooldown), ESLint flat config, Prettier (single quotes, no semicolons), `@t3-oss/env-core`

### React Compiler

Enabled in `vite.config.ts` via `@rolldown/plugin-babel` + `reactCompilerPreset()`.
ESLint has enforced the compiler's rules (`preserve-manual-memoization`,
`set-state-in-effect`, `purity`) as **errors** since the migration; for a while the
compiler itself was not installed, so the codebase paid the constraint cost and got
none of the auto-memoization.

> **It is a separate plugin, not an option on `viteReact()`.** `@vitejs/plugin-react`
> v6 moved its transform to oxc and **dropped the `babel` option entirely**, so the
> v4-era `viteReact({ babel: { plugins: [...] } })` spelling is now silently ignored —
> no error, no warning, and a build that looks completely normal while compiling
> nothing. The only way to tell the difference is to grep the build output for
> `react/compiler-runtime`; when it is working, ~39 client chunks import it and a
> small `compiler-runtime-*.js` chunk is emitted.

Applied to the client build only, which is where the value is (SSR renders each
component once). Compiled and uncompiled components interoperate, so a mixed build is
not a half-configured state.

### Zod 4

`z.coerce.date()` **cannot be rendered into JSON Schema** by zod 4 — it throws
`Date cannot be represented in JSON Schema` rather than silently emitting
`{type:'string', format:'date-time'}` the way zod 3 did. That matters only on the MCP
path, where the throw comes from inside `tools/list` and takes the whole catalog with
it; see `src/lib/mcp/tools/fields.ts` and the zod 4 section of `.golden/README.md`.

Two other zod 4 changes bit during the upgrade and are worth knowing:

- **`.default()` no longer parses its argument.** It short-circuits and returns the
  value as the output, so `z.object({ n: z.number().default(60) }).default({})` now
  yields `{}` with no `n`. **`.prefault()`** is the old behaviour.
- **`z.coerce.date()`'s input type is `unknown`**, which poisons any object spread
  built from a schema's *input* type. Type UI-facing mutations from the schema's
  **output** type instead — see the note in `lib/mutations/goals-data.ts`.

## Project Structure

```
src/
  routes/                    # file routes; routeTree.gen.ts is generated + gitignored
  router.tsx                 # QueryClient (staleTime 30s) + setupRouterSsrQueryIntegration
  start.ts                   # createStart → global request middleware (security headers)
  client.tsx                 # client entry — awaits the locale chunk BEFORE hydrateRoot

  server/                    # ── never imported by the client ──
    services/                # plain async (userId, input) fns. NO @tanstack imports.
      errors.ts              #   the AppError taxonomy
      auth.ts values.ts value-behaviors.ts goals.ts tasks.ts connections.ts data.ts
      tracking-items.ts sync-templates.ts weekly-sync.ts journal.ts attachments.ts file-refs.ts files.ts health.ts
      people.ts groups.ts next-bids.ts important-dates.ts bucket-list.ts captures.ts
      self.ts self-list-items.ts open-questions.ts personality.ts backup.ts ticktick.ts life.ts
    ticktick/               # the TickTick sync: client (Open API), crypto (token at rest), oauth (state cookie),
                             #   sync (the reconciliation), runner (debounce + poller)
    bucket.ts                # the app's bucket from S3_* (memory store outside production)
    transcribe.ts            # speech to text: the gateway's `stt` (Whisper), unavailable vs rejected
    tidy.ts                  # a voice note's words into a title and notes: the gateway's `smart` model
    object-store.ts          # the platform's S3 client, a VERBATIM copy (+ its vitest test)
    api/                     # v1.ts (the phone API's withApiKey) + file-response.ts
    fn/                      # createServerFn wrappers. EXPORT ONLY SERVER FNS (see below).
      values.fn.ts goals.fn.ts … + auth.fn.ts + locale.fn.ts + oauth.fn.ts
    middleware/auth.ts       # createMiddleware — a runtime value, so NOT in fn/
    auth/{config,session,actions}.ts

  lib/
    queries/                 # queryOptions factories + the qk key registry. Client-safe.
    mutations/               # useMutation hooks, grouped by surface
    computation/
      use-goal-progress.ts   # the memoized progress DFS (was GoalsContext's core)
      importance.ts
    api/types.ts             # ~726 lines of zod schemas, shared by services + fns + MCP
    data/                    # schema.ts, db connection, migrations/
    mcp/                     # MCP server + 130 tools + the OAuth 2.1 provider
    env.ts security-headers.ts horizon-period.ts week.ts image-upload.ts
    over-time.ts             # one tracking item over time: frames, the timeline, the missed weeks (pure; the screen and its tests)
    mentions.ts              # the mention grammar: how any text names a person (pure; server, editors, tests)
    journal.ts               # the journal's calendar-day helpers
    journal-meta.ts          # what a journal day carries besides its words (time, place, weather, steps, source), a file's caption, and lifting it out of imported text (pure; tested)
    contact.ts               # a person's contact card (nickname, phones, emails, addresses, company, birthday) and the three-way merge with the iPhone's Contacts (pure; tested)
    captures.ts              # captures: the TickTick title/notes rule, where a capture went (pure; tested)
    health.ts                # Apple Health: the phone's payload, HEALTH_METRICS, a metric over a week (pure; tested)
    sync-item.ts             # a sync item's pure rules: its mention ids, the picture limit, when a block folds
    personality.ts           # personality tests: the per-test details union, which result is newest, free-test links (pure; tested)
    personality-form.ts      # the manual result form's fields <-> a test's details (pure; tested)
    computation/goal-progress.ts # goal progress (pure): the web hook memoizes it, the phone API runs it
    computation/arrange.ts   # the goal graph's automatic layout (pure; the Arrange button and arrange_goals)
    ticktick.ts              # the TickTick sync's pure rules: days in a zone, TickTick dates, the three-way merge
    life.ts                  # the Life tab: the grid of weeks, chapter ranges, loose dates, chapter colours (pure; tested)
    api/life.ts              # the Life tab's zod schemas (settings, chapters, views, backups)
    theme.ts color-palette.ts emoji-utils.ts

  components/
    goals/                   # feature components
      AppShell.tsx           # sidebar + mobile drawer + user menu + global modals
      GoalsGraph.tsx GoalNode.tsx GoalModal.tsx EditableEdge.tsx
      TaskModal.tsx Tasks.tsx Horizons.tsx
      ValuesManager.tsx WeeklyRetrospective.tsx LifeProgress.tsx ItemOverTime.tsx
      PeopleManager.tsx PersonModal.tsx RelationshipsBoard.tsx
      WeeklySyncItemRow.tsx SyncItemParts.tsx (the Health line, the named blocks)
      Inbox.tsx              (captured thoughts and voice notes)
      Self.tsx SelfParts.tsx OpenQuestions.tsx PersonalityResults.tsx BucketListItemModal.tsx TabError.tsx
      ColorPicker.tsx DatePicker.tsx Avatar.tsx EmojiPickerLazy.tsx
    life/                    # the Life tab: Life (page), LifeWeeks (the SVG grid), ChapterModal, ViewModal,
                             #   WeekPanel, LifeSettingsForm + LifeSection (also in Profile)
    auth/AuthScreens.tsx
  i18n/                      # config, Provider, resources (lazy), en.json + es.json, useLocale
  styles/globals.css         # Tailwind v4 entry + ~70 design tokens

public/                      # icon.svg, icon.png, apple-icon.png
```

There is **no `uploads/` directory** and no disk. Every uploaded file is a `files` row in Postgres whose bytes live in the app's bucket — see "File storage".

## Routing

Real file routes, one per tab. `/app/<slug>` URLs are unchanged from the Next era.

```
__root.tsx          validateSearch { locale? } · head + shellComponent · <Toaster/> mounted once
index.tsx           /                       login.tsx  /login  { next?, error? }
privacy.tsx  terms.tsx                      register.tsx  /register  { next? }

app.tsx             /app LAYOUT — beforeLoad auth guard, { modal?: 'profile'|'import', ticktick?: 'connected'|'denied'|'failed' }
app.index.tsx       /app { goal? } renders the graph directly (NOT a redirect to /app/objectives)
app.objectives.tsx { goal? }      app.sync.tsx { week? }
app.tasks.tsx      { task?, goal?, view?: 'list' }  (board by default = Horizons; list = the flat list)
app.journal.tsx    { day? }  (absent = today, resolved in the browser)
app.people.tsx     { filter?, groupId?, person?, view?: 'board' }   app.bucket.tsx { item? }
                    (`goal`/`item`/`task` accept an id, or the literal `new` to open the create form)
app.pulse.tsx  app.self.tsx  app.values.tsx
app.life.tsx       { view?, chapter?: id | 'new', week?: YYYY-MM-DD }  (the Life tab: a view, a chapter's editor, a week's panel)
app.inbox.tsx      { capture?, archived?: true }  (captured thoughts; `capture` marks one: the link a TickTick task carries back)
app.tracking-items.tsx { item?, view? }  (the library; with `item`, that item over time)
app.progress.tsx
app.horizons.tsx  app.relationships.tsx   redirects only: → /app/tasks, → /app/people?view=board
app.$.tsx           /app/* → redirect to /app (preserves the old silent slug fallback)

api.auth.$.ts  api.mcp.ts  api.files.$id.ts  api.journal.$day.media.ts  api.healthz.ts
api.integrations.ticktick.{connect,callback}.ts   (the TickTick OAuth round trip)
oauth.{register,token,revoke}.ts  oauth.authorize.tsx  oauth.authorize.decision.ts
[.]well-known.oauth-authorization-server.ts   → /.well-known/oauth-authorization-server
[.]well-known.oauth-protected-resource.ts     → /.well-known/oauth-protected-resource
```

`[.]` is TanStack Router's escape for a literal dot in a filename, which is why the `.well-known` docs are served directly instead of through a rewrite.

> **A component rendered by more than one route must read search params with the route-agnostic hooks.**
> `GoalsGraph` is the component for both `/app` and `/app/objectives`. A bound `Route.useSearch()` / `Route.useNavigate()` throws `Invariant failed` when the component renders under the route it was *not* bound to — and the build is clean, so it only appears when someone opens that URL. Use `useSearch({ strict: false })` + `useNavigate()` with `to: '.'`, and declare the param in `validateSearch` on **every** route that renders the component, or the undeclared one silently strips it.

> **Write `validateSearch` as an inline function literal, never as a call to a generic helper.**
> A route file is circular with `routeTree.gen.ts`. TypeScript resolves that circularity for a function literal but bails for a generic call expression, falling back to `AnySchema` — so the route's search type silently becomes `{}`, `useSearch()` returns nothing, and every `navigate()` to it stops type-checking its params. The error surfaces at the *navigation site*, not at the route that caused it. Related: `z.catch()` makes a schema's input `unknown`, which intersects away every param in the navigation type. An inline function is tolerant of bad input for free — just coerce and default.

## Data flow

There is no tRPC. The chain is:

```
component  →  lib/queries/*.ts (queryOptions)  →  server/fn/*.fn.ts (createServerFn)
                                                       ↓ authMiddleware
                                                  server/services/*.ts  →  db
MCP tool  ────────────────────────────────────────────↗  (direct, in-process)
```

- **`server/services/*.ts`** holds all business logic as plain `(userId, input)` async functions. It imports `db`, the zod schemas and `AppError`, and nothing from `@tanstack/*`. That is what lets the 130 MCP tools call it directly: the MCP graph never touches the Start compiler, so there is no function-id registration, no CSRF, no Seroval, no HTTP hop.
- Services **re-parse their input** with the shared zod schema. Two entry points means two independent validators; parsing inside the service is the only guarantee that covers both, and it makes each service callable from a script without ceremony.
- **`server/fn/*.fn.ts`** wraps services for the browser. Every tab loader primes its queries with `prime(queryClient, ...options)` (`lib/queries/prime.ts`) and components read with `useSuspenseQuery`. On the server `prime` waits, so tab data is server-rendered and hydrated; in the browser it only starts the queries, so a tab switch is instant: from the cache when it has the data, else behind `TabSkeleton` (a Suspense boundary around the tab in `AppShell`, keyed by tab so it shows instead of holding the old tab). **Do not await queries in a tab loader in the browser**: that freezes the old page for the round trip, which is what made tabs slow. `AppShell` also preloads every tab (code and data) once the page is idle; the sidebar navigates with buttons, so there is no hover preload. A deep link that must redirect on a missing record (`/app/tracking-items?item=`) still awaits.
- **`lib/queries/keys.ts`** owns every query key (`qk.*`), replacing tRPC's `utils.*.invalidate()`. Invalidate by key **root** (`qk.people`), not by leaf — prefix matching covers the leaves.

> **A `.fn.ts` module must export ONLY server functions.** Exporting any plain runtime value makes the Start compiler treat the module as mixed and mis-register its function ids. `vite build` tolerates it; **`vite dev` throws `Invalid server function ID` at call time** — so it hides until someone clicks the thing. This is why `server/middleware/auth.ts` lives outside `fn/`: `createMiddleware` returns a runtime value.

> **Never `import 'server-only'`.** That package's exports map the `react-server` condition to an empty module and everything else to a bare `throw`, and Vite's SSR pass does not apply that condition — so the guard fires on the server it exists to protect and 500s every request. `vite build` does not catch it. The boundary is enforced by the `no-restricted-imports` rule in `eslint.config.mjs` (client-reachable directories may not import `~/server/**` or `~/lib/mcp/**`) plus `pnpm check:bundle`, which greps the built `.output/public/` and runs as part of `pnpm ci`.

**Errors across the wire.** Services throw `AppError`. `authMiddleware` converts it to an HTTP status plus a `CODE: message` string, because Seroval does not reconstruct an `Error` subclass on the client — so don't rely on `instanceof AppError` there; `lib/queries/errors.ts` parses the code back out of the message. The MCP path loses nothing: it calls services in-process, where `instanceof` holds and `_meta.trpc_code` stays exact.

**Mutations reject.** Under the old `GoalsContext` a failed write was swallowed into `console.error` and looked identical to a success. The hooks in `lib/mutations/` reject, and call sites toast. Optimistic paths (goal position, task scheduling, person category, the Self lists) snapshot, patch, and roll back.

**Week-keyed queries are never prefetched in a loader.** `weekStartOf` works in local time and a loader also runs on the server, so a server in UTC and a browser in UTC−3 would key differently and refetch on hydration. Pulse and WeeklyRetrospective use plain `useQuery` and compute the week client-side.

## Features

### Life (your life in weeks)
The Life tab (`/app/life`, under Compass in the sidebar) draws a life as weeks: one row per year of age starting at the birthday, one cell per Sunday-to-Saturday week (52 per row, now and then 53), from the birth date (`users.birth_date`) to the life expectancy (`users.life_expectancy_years`, default 80). Both are set on the tab (its first visit asks for the birth date) and in Profile → Your life.

- **Chapters** (`life_chapters`) are the periods of a life, behind or ahead: "Primary school", "Living in SF", "Starting a family". A title, an optional emoji, a colour (from `CHAPTER_COLORS` in `src/lib/life.ts`, the next unused one by default), notes, a start and an end. **A null start is the birth and a null end is the end of the expected life**, never "undefined". Past, now or ahead is computed from the dates, never stored. Chapters overlap freely. Each can link any number of goals (`life_chapter_goals`, archived goals hidden), and the list shows a pacing line for a chapter that is not over: its goals' progress (`useGoalProgress`) against how much of its time is gone.
- **Views** (`life_views` + `life_view_chapters`) are named selections of chapters ("Education", "Where I lived", "Family"): the pills above the grid. "All chapters" is the implicit view. A chapter created inside a view joins it.
- **The grid** (`LifeWeeks.tsx`) is one SVG, every pointer event handled on the SVG and the cell found from the coordinates. A cell takes the colour of the shortest chapter on it (`weekChapters`): solid behind, a tinted outline ahead; this week pulses in clay. Hovering a chapter in the list veils the grid and lights that chapter's weeks; hovering a cell lists its chapters and records. **Dragging across weeks starts a chapter over them**; clicking a week opens its panel.
- **The record.** A past week carries a dot sized by what was written then: sync items with notes, a block or a file, and journal days (`weeks` in `life.overview`, keyed by Sunday). The week panel (`?week=`, `life.week`) shows the chapters it falls in, its pictures, its journal days (each a link to `/app/journal?day=`) and its sync notes (a link to `/app/sync?week=`). A future week offers to start a chapter there.
- The editor takes dates by month and year; Claude can say them loosely (`2005`, `2005-03`) or as ages (`startAge: 6`), made exact by `looseDay` / the birthday in `lib/mcp/tools/life.ts`. The list suggests first chapters when there are none.

### Goals
- Hierarchical goals with parent-child links and free-positioned cards on a React Flow canvas.
- **Arrange.** One action tidies the canvas: `goals.arrange` lays every active goal out from its connections with the pure `arrangeGoals` (`src/lib/computation/arrange.ts`; the rules are in its header: columns left to right along the edges, groups stacked in the order they had, unconnected goals in rows underneath, the top-left corner fixed, a second run changes nothing). It runs on the server for both the Arrange button and the `arrange_goals` MCP tool, so they give the same picture; it answers what moved and from where, which is what the button's Undo (`goals.setPositions`) sends back. Card heights are estimated (`cardHeight`), not measured, because the server has no DOM. `parentId` plays no part: only connections are drawn, so only they shape the layout.
- **Weighted connections** between goals (0–100). Importance is computed live from outgoing-edge weights; **Low** ≤33.3, **Medium** 33.3–66.6, **High** ≥66.6.
- **Values** (named + colored) tag goals via `goal_values`; values also carry their own behavior list.

### Tasks
- Per-goal, with title, optional emoji (distinct from the goal's emoji), description, difficulty 1–3, completion, optional `scheduledAt` deadline, referent people, and group tags.
- **Tasks tab, two views** (`ViewSwitch`, top right; `?view=`): the board (default, `Horizons.tsx`) and the list (`Tasks.tsx`). Until November 2026 they were the Horizons and Tasks tabs.
- **List view** — searchable flat list grouped by parent goal. Row click → `TaskModal` (full editor). The graph + GoalModal still own quick row affordances (toggle complete, inline date picker, referent/group popovers); the Tasks tab is where description + emoji edits happen since they don't fit on a row.
- **Board view (Horizons)** buckets tasks into `Backlog` / `This Month` / `This Quarter` / `This Year` (plus `Past due` and `Later`, columns shown only when something is in them, that take no drops) by computing the bucket from `scheduledAt` and the current calendar — no enum stored, so a task auto-promotes as the deadline approaches. Only open tasks are on the board. Bucket math in `src/lib/horizon-period.ts`; the TickTick list mirrors the same columns as sections.

### Pulse (top-level daily landing)
Sync items + unified Upcoming feed (next bids + important dates) + On the Horizon (Month/Quarter/Year, year collapsed by default).

### Weekly retrospectives
**Weeks run Sunday to Saturday**, everywhere: the sync, Pulse, Over time, the date picker and the phone (`src/lib/week.ts`, `LocalDay.weekStart`). A sync done on a Sunday night opens the new week. Until November 2026 they ran Monday to Sunday; `0008_weeks_start_sunday` moved every stored week back a day and moved the pictures taken on an old week's closing Sunday (dated by their `IMG_YYYYMMDD_` name) to the next week.

User-owned tracking-items library (goal optional → "Unscoped"), reusable sync templates (one default per user auto-snapshots into each new sync), inline `text_content` per sync item, and binary attachments (rows in `attachments`, each pointing at a file: a `files` row whose bytes are in the bucket).

- **Named blocks.** Under its notes a sync item can hold blocks, each a short title over Markdown text (up to 200,000 characters): a meeting's `Transcript`, its `Summary`. On the web (`SyncItemBlocks` in `SyncItemParts.tsx`) a block reads as a quiet heading over its text, folds past 12 lines with "Show all", edits on click (title + `MentionField`, saved a second after the last keystroke) and deletes on hover after a confirm; "Add a block" asks for the title first. The phone shows them read-only. Claude writes them with `add_sync_item_block` / `update_sync_item_block`. An item with only a block counts as filled.
- **Pictures each week.** A tracking item may take a fixed number of pictures a week (`photos_per_week`, 1 to 12; null is any). Screens only, the server enforces nothing: when the week is full the add tile goes, and an item that takes one has a single slot, empty a tile that picks one file, filled the picture with "replace" on hover (the new one is uploaded, then the old attachment deleted). Same on the phone. Rules: `canAddPicture` / `pictureMode` in `src/lib/sync-item.ts`, `Core/SyncItemRules.swift` on the phone.
- **Apple Health.** The phone sends daily totals (`PUT /api/v1/health/days`, see "Phone API"), one `health_days` row per calendar day, each send replacing the day. A tracking item can follow one metric (`health_metric`, a key of `HEALTH_METRICS` in `src/lib/health.ts`: sleep, steps, active energy, exercise, workouts, weight, body fat, resting heart rate, HRV); its week on a sync, in Pulse and in its history then carries `health` (`weekSummary`, computed on read: the week's average, total, count or last reading, how many days had one, and each day), shown as "Sleep · 7.4 h avg · 6 of 7 nights" with a seven-bar sparkline above the notes, or a quiet "No Health data this week". Claude reads the days with `get_health_days`.


### Over time
One tracking item looked at across every week that recorded something for it: `/app/tracking-items?item=<id>` on the web (`ItemOverTime.tsx`), the Over time screen on the phone, `get_tracking_item_history` for Claude. All three read `trackingItems.history`.

- **Three views**, `?view=`: `play` (the pictures as a time-lapse, on a timeline that keeps the real distance between weeks, with play, speed, arrow keys and drag), `compare` (two pictures under a draggable divider, or side by side) and `all` (every week on a sheet by month, the weeks that recorded nothing folded into one gap each). An item with no pictures gets the sheet alone, as a list of its notes; with one picture there is nothing to compare.
- **A week is its Sunday as a calendar day.** `weekDayOf` (`src/lib/week.ts`) reads it off the stored instant whichever clock wrote it, so the screen needs no time zone and its route is prefetched like any other.
- The rules (what a frame is, where a week sits on the timeline, what a gap is) are pure and live in `src/lib/over-time.ts`; the phone has the same in `Core/History.swift`.
- Pictures are the originals, served by `/api/files/$id`; nothing is resized. The time-lapse fetches them once in order so the first play does not stutter.
- **Curating.** A picture can be removed where it is seen: the time-lapse has "Remove this picture" (Delete asks, Enter confirms, Escape leaves it), and the sheet has a pick mode where tiles are ticked and removed together after one confirmation. Both delete the attachment for good (`attachments.remove`), and a week left with nothing drops out of the history.
- Reached from the library (each row), from a weekly sync row, and on the phone from an item and from Pulse's menu. Archived and deleted items still answer by id.
### Journal
One entry per user per calendar day, written like a diary: `highlights` (the day in a few lines), `content` (prose), pictures (attachments with `parentType = 'journal_entry'`) and the people the day mentions. Built agent-first: the expected writer is a conversation with Claude at the end of the day (`write_journal_entry` / `append_journal_entry`), and the web tab and the phone read and edit the same days.

- **The day is the user's own, `YYYY-MM-DD`, always named by the caller.** The server's clock is UTC and never decides what "today" is: for a user in UTC-3 its day turns over at 21:00, exactly when a day gets written down. The web tab gets today from `useLocalToday` (null on the server and during hydration, the browser's day after), which is also why the route prefetches nothing.
- **An entry that holds nothing does not exist.** Writing a day empty deletes its row (unless pictures still hang on it), deleting a day's last picture does the same, and a read answers null.
- **Mentions.** The day's text names people with the app-wide mention grammar: see "Mentions" below.
- `?person=<id>` on `/app/people` opens that person's modal, which is what a mention links to.
- **What a day carries besides its words** (`journal_entries.meta`, jsonb, shape `journalMetaSchema` in `src/lib/journal-meta.ts`): `time` (HH:MM on the local clock) and `timeZone`, `place` (name, lat, lng), `weather` (condition, °C, wind), `steps`, and `source` (the app a day was imported from: Day One, Apple Journal, Obsidian, with its id there). Shown as one quiet line above the highlights (the place links to a map when it has coordinates). Written whole by `write` / `write_journal_entry` (`meta`, null clears); nothing on the web or the phone writes it yet. A file on a day has its own `attachments.meta` (`takenAt`, `place`, `caption`: the song that was playing, the walk it belongs to), drawn under it in the text and on its tile.
- **Tagged people.** A day can be about someone it does not name: `journal_mentions.tagged` rows, set only by `people` on a write (ids, replacing the set) and kept across text writes, where the named rows are rebuilt. The day's People row shows both; a tagged one has an × to take them off. `mentions.forPerson` and `list_journal_entries({ personId })` see both.
- **Imported days were cleaned up** (December 2026): the importers had written all of this as text (Day One's date line, `Lugar:`, `Coordenadas:` and `**Metadata**` list; Obsidian's `Created at` and its empty template headings; Apple Journal's `· Lugar · Tomada · Escuchando` captions after each marker; the `Personas:` line). `scripts/lift-journal-meta.ts` moved it into the columns above with `liftImportedMeta` (pure, tested), leaving the text as written; it is safe to run again (a lifted day has nothing left to lift), e.g. after restoring an old backup.

### Markdown
A journal day's text and a sync item's notes are stored as typed and shown as Markdown (`MarkdownText`, parsed by the pure `src/lib/markdown.ts`): headings, rules, lists, quotes, code, emphasis, links, and line breaks kept as written. Nothing is turned into HTML: the renderer builds elements from the parsed values. Mentions inside it go through `MentionText` as everywhere. A media marker (`[foto 2]`, `[video 1]`, `[audio 1]`, `[archivo 1]`) shows the nth attachment of that kind of the same day or sync item in its place, in the order they were added; imported diaries carry them where a picture sat. A marker with nothing behind it stays as written. An editor always shows the raw text.

### Capture (the Inbox)
One input for everything on the user's mind: press the iPhone's Action Button (or ask Siri, or tap a shortcut), say or type it, done. Text or a voice note. A voice note is **transcribed on the server**, by the box's Whisper (Large v3 Turbo) behind the LiteLLM gateway as its `stt` model (`src/server/transcribe.ts`, `LITELLM_BASE_URL` + `LITELLM_API_KEY`, a key allowed that model and `smart`, the chat model that tidies a note); the audio is kept. The phone records **16 kHz mono 16-bit WAV** (`audio/wav`) because the Whisper server refuses AAC and the image has no ffmpeg to convert. The language is Whisper's to detect (Spanish and English).

- **Stored and shown.** Every capture is a `captures` row (`services/captures.ts`), listed in the Inbox tab (`/app/inbox`, under Pulse: rows by day, the text or "Transcribing…", an `<audio>` player, where it went, a box at the top to capture from the web; on hover: send to a question, archive, delete). Pulse shows "Captured today · n" when there are any.
- **Routed once** (`route`, idempotent, one call per capture at a time, never throws to the caller): with `questionId` it becomes a note on that open question (`openQuestions.addNote`, so `@` mentions link) once it has words; otherwise it becomes a task in TickTick: in the **captures list** picked in Profile → TickTick (`ticktick_connections.capture_project_id`; a list for an agent to sort later, never the sync's list, made as a plain list when made there, suggested name "Loose threads"), else in the user's **TickTick Inbox** (a `POST /task` with no `projectId`; the answer names the Inbox's real id). The list it landed in is kept in `ticktick_project_id`, its name in `ticktick_list_name` ("Inbox" for the Inbox; the Inbox tab shows "→ TickTick · <list>"); a picked list that is gone (the create fails and the list is no longer among the user's) sets the setting back to the Inbox and sends it there. Each is titled with its tidied title (voice notes, see "Tidied") or else its first line (at most 120 characters, `captureTitle` in `src/lib/captures.ts`), the rest, the device it was made on ("Recorded from my Apple Watch", "Written on my iPhone": `captureOrigin`) and a link back to `/app/inbox?capture=<id>` as its notes, tagged `anansi`. These tasks have no `ticktick_links` row: they are the user's to triage in TickTick, and the sync never sees them. TickTick not connected: the capture stays `new` in Anansi.
- **Transcription** (`transcript_status`: `pending` → `done` | `failed`; `none` for typed text). `createVoice` stores the audio, marks it `pending` and queues it; a worker in the process transcribes one note at a time (the GPU is shared), reading the bytes back from the bucket, and a short note's words usually land within the upload's 8 s answer. The words then go through the same path as any transcript (question note, TickTick title). The gateway unreachable, timing out (60 s + 2× the audio, at most 15 min), 5xx, 429, 401/403: the note stays `pending`, `transcribe_attempts` + `transcribe_error` are kept and a sweep (every minute, for every user, started on the first request like the TickTick poller) tries again after 1, 2, 5, 15, 60 minutes, then hourly (`transcribeBackoffMs` in `src/lib/captures.ts`). Whisper refusing the audio (LiteLLM reports it as a 500 naming `whisper-server returned status 400`; any other 4xx too), e.g. an old `.m4a`: `failed`, no automatic retry, shown in the Inbox with "Try again" (`retranscribe`, also the `retranscribe_capture` tool). Not configured (dev, tests): voice notes wait and nothing else changes. **Words the user wrote win**: a phone `PATCH` or an `update` with `text` sets `transcript_source = 'user'`, and a late server result never replaces them (`takesServerTranscript`); only an explicit `retranscribe` does.
- **Never lost, never doubled.** The phone keeps every capture on disk until the server has answered it (see `ios/CLAUDE.md`), and sends the op's id as `clientId`: a repeat of a send whose answer was lost gets the capture the first one made. A phone capture for an open question deleted since is kept without the question (and goes to TickTick) rather than refused; the web and MCP are still told.
- **Silence is not sent to Whisper**, which answers silence with an invented "Thank you.": a WAV with under half a second of sound (`speechSeconds` in `src/lib/audio.ts`, 100 ms windows above about -34 dBFS) gets `''`, no words heard, and a voice note with no words stays in Anansi's Inbox with its audio (no TickTick task, no question note).
- **The dictionary** (`capture_terms`, one per user and heard phrase, case aside): what the transcriber mishears and what was meant ("tic tic" → "TickTick"). Every server transcript goes through it (`applyTerms` in `src/lib/captures.ts`: whole words, any case, the words of a phrase apart or together, longer phrases first) before it is stored as `text`; what Whisper heard is kept in `heard`. The meant words are also Whisper's `prompt` (vocabulary) and the tidy model's glossary. Edited in the Inbox (Dictionary) and with the `*_capture_dictionary*` tools; new notes only, `retranscribe` redoes an old one.
- **Tidied** by the box's chat model, the gateway's `smart` (`src/server/tidy.ts`, the same key as `stt`; the key's models are `fleet.litellmKeys.anansi` in the box's NixOS config): a voice note with words gets a `title` (at most 100 characters) and clean `notes` (filler and false starts gone, every fact kept, its own language; `tidyMessages` / `parseTidy` in `src/lib/captures.ts`) before its words are stored, so it goes on once, already titled. The tidied title and notes are what TickTick and a question note get; the transcript stays in `text` (the Inbox shows it under "Transcript", and what was heard when the dictionary changed it). A model that fails or takes more than 90 s: the note goes on with its plain words and `tidy_error` says why. Words the user writes clear the tidy: theirs are sent as written. Typed captures are not tidied. **The user's agent can do better**: `update_capture` takes `text` (the corrected transcript, then the user's), `title` and `notes` (the tidy, set by hand), each reaching the TickTick task or question note; `get_capture` gives it the audio to check against.
- **What became of the task.** The tasks are triaged in TickTick, so the Inbox shows what happened to each: `ticktick_state` is `open`, `done` (completed or won't do) or `deleted`, shown on the row (web and phone): nothing while open (it is where every capture goes), struck through with a green check when done, faded with a red bin when deleted. Each row is the words over one quiet line: the time (the rows sit under their day), text or voice with its length, the device it came from (iPhone, Apple Watch, the web, Claude), and where it went only when that is news (an open question, a failure, words on their way). Read each poller round by `checkTickTickTasks` (`services/captures.ts`), for every connection, archived captures aside: one read of each list holding an open capture's task; a task missing there is looked up by itself (`tickTickTaskState` in `src/lib/captures.ts`; at most every 5 minutes per capture, `ticktick_checked_at`): done when TickTick says so, deleted when it says open, since a trashed task is answered by id as open, and one not where it was is looked for in the user's other lists and the Inbox, so a **move to another list is followed** (`tickTickProjectId` and the list's name updated) and one completed there reads done; found nowhere, deleted. Done and deleted ones are not looked up again but turn open when they show up in a list read anyway (reopened, restored from the trash). Nothing in Anansi changes with it: the capture stays as it was until archived.
- **Voice** waits for its transcript; after 10 minutes without one it goes to TickTick as "🎙 Voice note (captured 24 Nov, 14:05)" and a transcript that arrives later renames the task. A voice note for a question waits for its words.
- **Failures** are kept in `route_error` (shown with Retry); the TickTick poller retries them every round (`retryPending`, `server/ticktick/runner.ts`), along with the voice notes that waited long enough.
- **Moving** (`update` with `questionId`, the row's "send to a question") takes it back from where it went (its note or TickTick task is deleted) and routes it afresh; `questionId: null` sends it to TickTick. Editing the text edits the note or the task too. Deleting a capture deletes its audio and leaves the note or task.
- Claude reads and triages them with `list_captures` (with `transcriptStatus`) / `get_capture` (one, by id or Inbox link, with its recording log and audio) / `capture` / `update_capture` / `delete_capture` / `retranscribe_capture`.
- On the iPhone: App Intents "Capture a thought", "Add to an open question", "Record a thought" and "Record in Anansi" (Action Button, Siri, Shortcuts), the voice note recorded as WAV and transcribed by the server; see `ios/CLAUDE.md`. **"Record a thought" records without opening the app**: an `AudioRecordingIntent` + `LiveActivityIntent` that starts the microphone in the background under a Live Activity (Lock Screen and Dynamic Island: the elapsed time and a Stop button), stopped by a second press, the Stop button or a 30-minute limit, then queued and sent exactly like a recording made in the app. A Control Center control ("Record a thought") does the same. The Live Activity and the control live in the phone's widget extension (`ios/AnansiWidgets/`, its own target and App ID). When the system will not let it start in the background (the microphone not yet allowed, Live Activities off), it opens the app's recorder instead; "Record in Anansi" always does. Nothing changes on the server: these are ordinary voice captures.

### Mentions
Three texts can name a person, and all three do it the same way: a journal day (text and highlights), the notes on a weekly sync item (and its named blocks), a task's title and description. (A note on an open question is linked the same way on write, but has no index table, so it does not show under the person's mentions.)

- **Stored form:** `@[Name](person:<id>)`. The id links; the name keeps the raw text readable and is rewritten to the person's current name on every write.
- **Every write is linked** by `linkTexts` in `services/mentions.ts` (the grammar itself, `linkMentions`, is pure and lives in `src/lib/mentions.ts`): a plain `@Name` is linked when exactly one person has that name (or nickname) and otherwise left as text; an explicit `@[Name]` must resolve or the write is refused with the reason; an unknown id is refused. Text with no `@` in it costs nothing.
- **One index table per source**, rebuilt from the linked text on each write: `journal_mentions`, `task_mentions`, `sync_item_mentions`. `mentions.forPerson` reads all three: the "Mentions" section of a person's page and the `list_person_mentions` tool.
- **A mention is not a referent.** `task_referents` ("people I'm relying on") is set only by a caller; naming someone in a task's text does not add them to it.
- **Rendering: never print such text raw.** Screens show it through `<MentionText>` (`link` off inside a button or another link) and edit it through `<MentionField>` seeded with `toEditable`: the user edits plain text with `@Name` in it, `@` offers the people, and the text goes back as typed. One-line previews use `toPlain`. The phone does the same with `Core/MentionText.swift`.
- An optimistic task patch holds the text as typed; `useUpdateTask` refetches the graph when that text has an `@` in it, since the server's copy is the linked one.

- **Picking someone** (`MentionField`): after `@`, the person whose name it is comes first and is selected, then names starting with what was typed, then names with a word that does (`rankMentions` in `src/lib/mentions.ts`). When nobody has that exact name, the last option adds them to People (category To process) and inserts the mention.

### Personal CRM (People + Self)
- People are first a **reflection surface**; each also carries a **contact card**: `nickname` (`@Nickname` links like the name, and the @ picker finds it), phones, emails, addresses, company and job title (`people.contact`, shape `contactDetailsSchema` in `src/lib/contact.ts`), and the birthday, which is the person's important date labelled "Birthday" (so Pulse sees it). Edited in PersonModal (the Contact section), by Claude (`update_person`), and synced with the iPhone's Contacts: see "Contacts sync" below. Last-contact and vCard import are still out.
- **Contacts sync (iPhone).** The phone links a person to a card in Contacts (Settings → Contacts: iOS's limited access, so Anansi sees only the cards the user shares; a card can be linked to one person; a shared card that is nobody yet can be added as a new person, To process). The link is `people.contact_link` (`{ contactId, snapshot, syncedAt }`, written only through the phone API). Each sync (`POST /api/v1/people/{id}/contact`, `people.syncContact`) sends the card as it is; `mergeContact` (pure, tested) merges it with Anansi's side against `snapshot`, field by field: changed on one side takes that side, changed on both keeps Anansi's; a first sync joins the lists (Anansi's first) and fills what Anansi lacks. The answer is written back onto the card (only the fields that differ; phones compare by digits, emails without case, labels never count). The phone syncs when it comes forward, after a link and on every Contacts change while open. "Stop syncing" (web or phone) clears the link; nothing is deleted on either side.
- The People tab has two views (`?view=board`): the directory (default) and the 4-column Relationships board (its own tab until November 2026): `to_process`, `exploring`, `long_term`, `context_bound`. Category is required at create time.
- Per-person prompts: appreciation, my needs, legacy message (catch-all for unfinished business), self-reflection.
- **Next bids** (per-person actionable items — gift, gesture, check-in, apology) with optional `dueAt`. Completed bids stay visible (struck through).
- **Important dates** — yearly recurring (birthday, anniversary, …); surfaces in Pulse within 30 days.
- **Bucket list** with optional linked people ("people I want to do this with").
- **Groups** (user-defined tags) are cross-entity: same group rows tag both people (`people_to_groups`) and tasks (`tasks_to_groups`).
- **Self page** — "living portrait", in four parts (`?tab=`: Portrait, the default, then `patterns`, `questions`, `personality`; a `ViewSwitch` in the header): prose fields on `user_self` + list buckets in `self_list_items` (energizers, drainers, just-for-me, proud, patterns by category, triggers, released, year-ahead). Empty fields = clean page, not unfinished form. Two more sections live on it, each in its own component (`OpenQuestions.tsx`, `PersonalityResults.tsx`; the shared `EditableProse` / `SectionHeader` are in `SelfParts.tsx`):
  - **Open questions** (under "My story"): life questions being lived with ("Why do I want to be a founder?"). Each is an expandable card: why it matters now, linked goals and people (chip picker), a timeline of dated notes (newest first, added inline; the text takes `@` mentions, linked on write like a journal day but **not indexed**, so a note does not show under the person's mentions), "What I know so far" (`summary`, free text at the top of an open card and under its title when closed, with how many notes came after it: `summaryUpdatedAt`, `notesSinceSummary`), and settling with an answer ("Where I landed"). Anansi never writes the summary itself: the user does, or their own agent through MCP (`get_open_question` reads one question with its notes oldest first; `set_open_question_summary` writes it; `add_open_question_note` is a new data point). Settled questions fold under "Settled · n" and can be reopened; the answer and notes stay.
  - **Personality** (just before "How I relate"): test results, mostly recorded by Claude through MCP from a PDF/screenshot. One card per test taken (MBTI, Enneagram, Big Five, CliftonStrengths, VIA, attachment, love languages, DISC, other) with a line on what it measures, the newest result drawn to suit the test (single-hue bars, a bipolar bar per MBTI axis, ranked chips for strengths, an anxiety/avoidance plane for attachment) and older ones under "History". Tests not taken are a compact list with a free version to take (`personalityTestLinks`). No in-app test runner. A hand form adds or fixes a result.
- **Values carry an interpretation**: the user's own words for what the value means to them (`values.interpretation`). Shown under the value's name on the Values tab (collapsed) and edited first in the expanded row, above the behaviours it explains; a tooltip on the Self page's value chips.

### Auth & multi-user
**`@auth/core` directly** (no `next-auth` wrapper), with one provider active at a time — Pocket ID (OIDC) where an IdP is configured, Credentials (email + password) where one isn't. JWT session strategy either way: the session token is a signed cookie (`AUTH_SECRET`), no `sessions` table. Browser-initiated flows go through the server functions in `src/server/fn/auth.fn.ts` (`signIn`, `signUp`, `signOut`, `changePassword`, `startOidcSignIn`); the first four return `{ ok: true } | { ok: false, error }`. The browser bundle contains no auth SDK.

No email-dependent flows in v1: no email confirmation, no magic links, no password reset. Adding any of those means wiring an email transport and switching the providers list in `src/server/auth/config.ts`.

#### Single sign-on (OIDC)

Configured entirely by env — the app ships one code path and picks a door at boot.

| var | example | notes |
|---|---|---|
| `OIDC_ISSUER_URL` | `https://id.toscanini.me` | discovery root; **must stay lazy** |
| `OIDC_CLIENT_ID` | `anansi` | |
| `OIDC_CLIENT_SECRET` | 40 chars | from a sops-encrypted env file |
| `OIDC_REDIRECT_URI` | `https://anansi.toscanini.me/api/auth/callback/pocket-id` | registered at the IdP; **its last path segment IS the provider id** |
| `OIDC_PROVIDER_ID` | `pocket-id` | fallback when the redirect URI is unset |
| `OIDC_PROVIDER_NAME` | `Pocket ID` | shown on the sign-in error screen |
| `OIDC_SCOPES` | `openid profile email groups` | |

`oidcEnabled` in `src/lib/env.ts` is true only when the **first four** are all present, and it is the single flag everything branches on. Deliberately not `NODE_ENV`: a half-configured IdP falls back to the password form instead of producing a broken redirect, and a dev container pointed at a real IdP behaves exactly like production.

> **The provider `id` is not a free choice — it is half of the redirect URI registered at the IdP.** Auth.js builds its callback as `${basePath}/callback/${provider.id}`, so `pocket-id` is what makes the callback land where Pocket ID is registered to send it. `config.ts` derives it from `OIDC_REDIRECT_URI`'s last path segment rather than restating the literal, so the two cannot drift. Get it wrong and the IdP answers `invalid redirect_uri`, which reads like an IdP outage rather than a typo here.

> **Discovery must stay lazy.** Passing `issuer` (not a hand-written `authorization`/`token`/`userinfo` triple) makes @auth/core fetch `/.well-known/openid-configuration` on the first authorize request. An app that reaches the IdP at module import crash-loops on a cold boot whenever the IdP comes up second.

`allowDangerousEmailAccountLinking: true` links the OIDC identity onto the **pre-existing `users` row with the same email** instead of creating a second, empty account — that is what carries an existing user's data across the cutover. It is safe *only* because Pocket ID is the sole provider on that deployment and verifies the address itself. **Adding a second provider means revisiting that line first**, and the tell that it stopped working is a second `users` row with a duplicate email.

**Starting the flow** — `startOidcSignIn` in `src/server/auth/actions.ts`. Credentials is the one provider with no external hop, so its sign-in starts and finishes in-process; OIDC cannot, so this runs Auth.js far enough (`raw` + `skipCSRFCheck`) to produce the authorize URL and hands it back for a **full-page** navigation. `/login`'s `beforeLoad` throws `redirect({ href: url })` — an absolute href, which TanStack turns into `window.location.href` rather than a router push, as it must: different origin.

> **`applyCookies` is load-bearing.** Auth.js emits the `state` and PKCE `code_verifier` cookies as part of building that URL, and the callback validates the IdP's response against them. Drop the replay and the callback fails with a state mismatch that surfaces under the IdP's name and looks like an IdP problem. They survive the redirect on both paths: Start merges the request's `set-cookie` headers into any non-2xx response (`mergeEventResponseHeaders` in start-server-core), and on a client-side navigation they land on the server function's own 200 before the navigation happens.

The callback needs **no new route** — `src/routes/api.auth.$.ts` already serves `/api/auth/callback/*`, and its `withForwardedOrigin` rewrite is exactly what makes it work behind a TLS-terminating proxy: the request reaches Nitro over plain http, and without the rewrite both the `__Secure-` cookie name and the callback origin would be wrong.

**Route behaviour under SSO:**
- `/login` redirects to the IdP from `beforeLoad`, after the existing already-signed-in check and preserving `?next=`. **Unless `?error=` is present** — @auth/core sends every failed sign-in to `pages.signIn` (= `/login`) with the error type in the query string, so without that guard an account the IdP refuses (one outside the `admins` group) loops between the two hosts forever. It renders `SignInErrorScreen` with a "try again" instead.
- `/register` redirects to `/login` — self-registration is the IdP's job, and an open register page on a publicly-exposed app is a liability. Gated at the route, not by hiding the link. `signUp` / `registerUser` stay in the codebase for dev and seeding.
- Sign-out is **unchanged and deliberately local**: `signOutSession()` clears our cookie and leaves the Pocket ID session alone (24h), which is what keeps SSO across the other apps silent. Redirecting to `end_session_endpoint` would be a global logout — a different feature, not a fix.
- The `/oauth/*` MCP surface is unaffected: it authorizes against whatever session exists, and the session cookie is byte-identical either way.

The client cannot read `oidcEnabled` for itself — `~/lib/env` is server-only, and importing it from a route would drag dotenv into the browser bundle. It crosses the wire through `fetchAuthMode` / `authModeQueryOptions` (`staleTime: Infinity`, no invalidation site: it cannot change without a restart).

**No migration was needed for any of this.** `users.email` is already unique, `users.name` already NOT NULL, and `accounts` already mirrors `AdapterAccount` — it was created for exactly this and had been empty since. `passwordHash` and `changePassword` are untouched; the column simply goes dormant under SSO.

Identity flow:
- **`src/server/auth/session.ts`** — `getServerSession()` is a port of `next-auth/lib/index.js`'s session read: it builds a Request to `createActionURL('session', …)` and calls `Auth(request, config)`, memoized per Request in a WeakMap. Chosen over hand-decoding with `@auth/core/jwt` because the JWE **salt defaults to the cookie name** and the name is `__Secure-`-prefixed under HTTPS — so a hand-rolled decode silently returns `null` in production while passing locally. Going through the session action derives the name, the prefix and the salt from the same code that wrote them, and runs the `session` callback that produces `session.user.id`.
- **`src/routes/api.auth.$.ts`** mounts `@auth/core` at `/api/auth/*`, serving only session/csrf/providers/signin/error, POST signout and the OIDC provider's signin/callback; everything else, the credentials doors included, is a 404. No UI form posts to it (credentials sign-in runs in-process behind the rate limit), but it is where the OIDC callback lands — an OAuth callback has to be a real URL the IdP can redirect a browser to, and no server function can be that. **It rewrites the request origin from `x-forwarded-{proto,host}`** — `@auth/core` reads the protocol straight off `request.url`, Next used to rebuild that from the forwarded headers, and Nitro does not. Without the rewrite, everything behind a TLS-terminating proxy reads as signed-out.
- **`basePath: '/api/auth'` must stay set explicitly.** `@auth/core` defaults to `/auth`; only `next-auth` forced `/api/auth`.
- Do **not** set `cookies`, `useSecureCookies`, `jwt.encode`/`jwt.decode`, or `session.maxAge` in the config. Each one changes the cookie name, the salt, or the key derivation, and the failure mode is a silent `null` — i.e. everyone logged out.
- `public.users.id` is `uuid` with `defaultRandom()`, generated locally. No FK to any external auth table. The `accounts` table exists (required by `@auth/drizzle-adapter`) and stays empty until an OIDC provider is configured.
- **`src/server/middleware/auth.ts`** is the replacement for tRPC's `protectedProcedure`: it resolves the session once and hands `{ userId }` to the handler as typed context.

The `/app` route's `beforeLoad` guard redirects to `/login?next=…` **in the HTTP response** — a real 307, not the `useEffect` bounce the Next version used, so there is no flash of the shell before the redirect.

Full per-user data isolation via cascade FKs. `ProfileModal` handles name/email edit, avatar upload, and password change; `changePassword` bcrypt-compares the current password before writing the new hash, preserving the "verify current first" guarantee.

### File management
Image, document, and other binary uploads on weekly-sync items; built-in inline text editor for sync notes (DB-only, no filesystem).

### TickTick
Tasks sync both ways with one TickTick list the user picks (or makes) in Profile → TickTick. **Each task is a top-level task in that list, named `{emoji} {title}` (its own emoji, else its goal's), tagged with its goal's title, and placed in the section of its Horizons column.** The sections carry Horizons' column names and order: `Backlog`, `Past due`, the month (`November 2026`), the quarter (`Q4 2026`), the year (`2026`), `Later` (`SECTIONS` + `sectionName` in `src/lib/ticktick.ts`). A section is found by the shape of its name (`isSectionName`), so when the month turns the sync renames it and sets its `sortOrder` rather than making another; missing ones are made, except `Past due` and `Later`, which (as on Horizons) are made only when a task lands in them. The API cannot delete a section (every form tried is a 404 or a 405), so an emptied Past due or Later, and the `Not Sectioned` column TickTick adds when a list is switched to kanban in its app, stay until deleted by hand; a list made or switched through the API has no `Not Sectioned`. The list is shown as a board: a new list is made in kanban view, and a picked one is switched to it when picked. Goals are not TickTick tasks: until November 2026 they were, with their tasks as subtasks, and the sync lifts those subtasks to the top and deletes the old goal tasks (the legacy `kind = 'goal'` links). Shown only when `TICKTICK_CLIENT_ID` + `TICKTICK_CLIENT_SECRET` are set (`tickTickEnabled`); the app is registered at developer.ticktick.com/manage with the redirect URL `<origin>/api/integrations/ticktick/callback` (`TICKTICK_REDIRECT_URI` pins it). API reference: `https://developer.ticktick.com/docs/openapi.md` (the docs page itself is a docsify shell).

- **Connecting** is OAuth 2 against ticktick.com: `/api/integrations/ticktick/connect?tz=` (session) sets a state cookie and leaves; `/callback` (session + that cookie) trades the code and comes back to `/app?modal=profile&ticktick=connected|denied|failed`. TickTick issues **no refresh token**: the access token is long-lived, stored encrypted (AES-256-GCM, key derived from `AUTH_SECRET`, `server/ticktick/crypto.ts`), and a 401 marks the connection `needsReauth` ("connect again"). The browser's time zone at connect time is the zone due days are read in.
- **What syncs:** title (the emoji is added going out and dropped coming back), description (TickTick `content`), completed, the due day as an all-day TickTick date, the goal (its tag: setting another goal's tag in TickTick moves the task) and the section (moving a task to another section in TickTick dates it like a drop on Horizons: Backlog clears the date, the others set the end of their period; Past due and Later are not targets and the task is put back). As days pass the sync moves tasks between sections. Mentions go out as `@Name` (`toEditable`) and are linked again on the way back. Difficulty, referents and groups stay in Anansi; TickTick's priority, reminders, checklists and other tags stay there. Updates send only the fields that change (a TickTick update leaves the others alone; tried, as were `columnId`, `dueDate: null` and `status: 0`: see the header of `server/ticktick/client.ts`).
- **It is a reconciliation, not an event log** (`server/ticktick/sync.ts`). Each run reads the list, recent completions, the user's goals and tasks, and `ticktick_links`, whose `snapshot` is the last agreed state; each field is settled by the pure three-way `mergeFields` (`src/lib/ticktick.ts`): changed on one side takes that side, changed on both keeps Anansi's. A settled run makes exactly two reads and no writes.
- **When it runs** (`server/ticktick/runner.ts`): every goal/task write in the services (`tasks.*`, `goals.create/update(title, emoji)/remove`, `backup.importAll`) calls `requestSync(userId)`, debounced 2s, so web, MCP and the phone all reach TickTick within seconds; a poller every 2 minutes brings TickTick's changes (its API has no webhooks); "Sync now" / `sync_ticktick` run it on demand. One run per user at a time (`exclusive`, which choosing a list and disconnecting also take); a poll round never overlaps the next. The poller lives in the server process and is started on the first request by a request middleware in `src/start.ts` (dynamic import inside `.server()`, so it never reaches the client bundle). The sync's own writes run inside `syncContext` and do not ask for another run.
- **Absence:** `/project/{id}/data` holds undone tasks only; completions since the last run come from `/task/completed`. A linked task still missing is looked up **once** and recorded `closed` (TickTick says done) or `gone` (anything else: **a task in TickTick's trash is still answered by id, as open and with no `deleted` flag**, so missing from the list while "open" means deleted); it is not looked up again until it shows up and goes missing again. A 404 for the list counts as the list being gone only if it is also missing from the user's lists. Creates are never retried, so a lost answer cannot make a second task.
- **Deletes:** a task deleted in Anansi, or whose goal is archived, is deleted in TickTick. A task deleted in TickTick is **completed** in Anansi and its link rests `gone`; restoring it from TickTick's trash brings it back. A repeating TickTick task completed from Anansi stays open with its next date, which Anansi takes.
- **First sync:** every *open* task of an active goal goes to TickTick (already-completed tasks are not sent). A task already in the list is ours when it carries a goal's tag or starts with exactly one goal's emoji: it joins the open task of that goal with the same title (case-insensitive, emoji aside), so connecting twice doubles nothing, or else becomes a new task (difficulty 2). Each field of a joined pair starts from whichever side has something. Everything else in the list is left alone.
- Picking another list drops the links and starts over; nothing in the old list is touched. Disconnecting deletes the connection and links, revokes the token, and deletes nothing on either side.

## Database Structure

**Conventions for every table:** `id` (text, primary key, cuid2), `createdAt` and `updatedAt` (timestamp, audit). Listed only when notable. The audit pair comes from the shared `timestamps` object in `schema.ts`, spread into each table; `updatedAt` carries `.$onUpdate(() => new Date())` so services do not restate it.

> **`$onUpdate` does not rescue an empty `.set({})`.** It is a Drizzle-level default (no DDL, no migration, and a raw `UPDATE` in psql will not fire it), and drizzle raises "No values to set" while *building* the query — before any `$onUpdate` value is applied. So patch-shaped updates whose fields are all optional (`people`, `tasks`, `connections`, `person_groups`, and the three typed patch builders in `auth` / `important-dates` / `self-list-items`) still seed `updatedAt: new Date()` by hand to guarantee a non-empty SET, and say so locally. An explicit value always wins over `$onUpdate`, which is what lets `backup.import` preserve the timestamps it is restoring. All user-scoped tables cascade-delete on `users.id`. **Exception:** `users.id` itself is a `uuid` and every `user_id` FK column is also `uuid` — no cuid2 on the user identity boundary. (The uuid is a leftover from the Supabase Auth era, kept because the column type is load-bearing across every FK; it is now generated locally.)

### users
- `id` (uuid, PK, `defaultRandom()` — generated locally on user creation; no external auth-table FK)
- `name`, `email` (UNIQUE), `passwordHash` (nullable — bcrypt-hashed by the `signUp` / `changePassword` server fns), `emailVerified` (timestamp, nullable — unused in v1; Auth.js adapter type compatibility), `image` (text, nullable — Auth.js adapter compatibility, unused), `avatarUrl` (text, nullable — `/api/files/{id}` pointer; null = `Avatar.tsx` initial fallback), `locale` (BCP-47 code, nullable), `birthDate` (date, nullable) + `lifeExpectancyYears` (int, default 80): the Life tab

### accounts (Auth.js)
- Created by `@auth/drizzle-adapter`. Empty under the Credentials provider (it doesn't write here); one row per user under OIDC, linking `provider`/`provider_account_id` to the existing `users.id`. **Two `users` rows with the same email means `allowDangerousEmailAccountLinking` didn't take.**

### files
- One row per uploaded file (avatars, person photos, sync attachments): the record half. The bytes are an object in the app's bucket at `files/<id>`, a key derived from the row (`fileKey` in `services/file-refs.ts`), so no column stores a path. Served by `/api/files/$id`, which auth-gates by session cookie + owner match.
- `id` (cuid2, PK), `ownerId` (uuid, FK → users.id, cascade), `fileName`, `mimeType`, `sizeBytes` (int), `createdAt` (until November 2026 the bytes lived in a bytea `data` column; `0004` dropped it)

### values
- `name`, `color`, `interpretation` (text, nullable: what the value means to the user, in their words), `userId`

### goals
- `title`, `description`, `emoji` (nullable), `parentId` (nullable, self-FK **ON DELETE SET NULL** — deleting a parent orphans its children rather than silently wiping a sub-tree), `positionX`, `positionY` (real, canvas position), `userId`
- `status` (enum `active|archived`, NOT NULL, default `active`). **"Deleting" a goal archives it** — `goals.remove` flips `status` to `archived`, hard-deletes its connections, and archives its tracking items, all in one tx. The row survives; every read filters on `status = 'active'`. So a goal id stays resolvable after a delete, and a hard `DELETE FROM goals` is a manual operation with no service behind it.

### tasks
- `goalId`, `title`, `description` (nullable — surfaces in Tasks tab + TaskModal; row only shows title), `emoji` (nullable, **Unicode glyph only** — `tasks.emoji` rejects URLs at the zod layer; tasks have no upload affordance), `difficulty` (1–3), `completed` (boolean), `scheduledAt` (timestamp, nullable — single deadline; null = Backlog; bucket computed at render, not stored).
- **Linked surfaces:** referent people via `task_referents`, group tags via `tasks_to_groups`. Both cascade-delete with the task.

### connections
- `source`, `target` (FK → goals.id), `weight` (real, 0–100)

### trackingItems
User-owned library for weekly syncs. Goal-link is optional — items with `goalId IS NULL` show as "Unscoped". Goal deletion sets `goalId` to NULL (not cascade), so the item survives.
- `userId` (NOT NULL, cascade), `goalId` (nullable, ON DELETE SET NULL), `title`, `description` (nullable), `order`, `status` (enum `active|archived`, default `active`), `deletedAt` (nullable — set when referenced by an existing sync at delete time)
- `photosPerWeek` (int, nullable: 1 to 12, null = any; read by the screens only) and `healthMetric` (text, nullable: a key of `HEALTH_METRICS`, checked by `healthMetricSchema`, not the database)
- `overlay` (jsonb, nullable) — the camera outline the phone draws for pictures retaken every week (face, chest, side, back). Shape and limits: `overlaySchema` in `src/lib/overlay.ts` (strokes of `[x, y]` points normalized to the 3:4 camera frame). Written only through `PUT/DELETE /api/v1/tracking-items/{id}/overlay`; carried by backups.

### apiKeys
Per-device keys for the phone app's REST API (see "Phone API"). `userId` (cascade), `name`, `prefix` (first 12 characters of the raw key, for the list), `tokenHash` (SHA-256 hex, UNIQUE — the raw `ank_…` key is shown once and never stored), `lastUsedAt` (written at most once a minute), `revokedAt`, `createdAt`.

### ticktick_connections + ticktick_links
The TickTick sync (see "TickTick" under Features).
- `ticktick_connections`: one per user (`userId` UNIQUE, cascade). `accessToken` (encrypted, `v1.<iv>.<tag>.<data>`), `projectId` / `projectName` (the list; null until picked), `captureProjectId` / `captureProjectName` (where captures go; null = the Inbox), `timeZone` (IANA, default `UTC`), `needsReauth`, `lastSyncedAt`, `lastError`.
- `ticktick_links`: `userId` (cascade), `kind` (`task`; `goal` rows are legacy and removed by the sync), `localId` (**no FK**, on purpose: the link outlives a local delete, which is how the sync knows to delete the TickTick side), `remoteId`, `snapshot` (jsonb `TickTickSnapshot`: title as TickTick shows it, content, completed, due day, goal tag, section), `remoteState` (`open` | `closed` | `gone`). UNIQUE(userId, kind, localId) and UNIQUE(userId, remoteId).

### syncTemplates + syncTemplateItems (junction)
Named bundles of tracking items. **Partial unique index** enforces "at most one default per user". The default auto-snapshots into each new weekly sync.
- `syncTemplates`: `userId`, `name`, `isDefault` (NOT NULL, default false)
- `syncTemplateItems`: `templateId` (cascade), `trackingItemId` (cascade), `orderIdx` (default 0); UNIQUE(templateId, trackingItemId)

### weeklySync + weeklySyncItems
- `weeklySync`: `userId`, `weekDate` (NOT NULL, Sunday of the week: weeks run Sunday to Saturday), `templateId` (nullable, ON DELETE SET NULL — the template snapshotted from at create time)
- `weeklySyncItems`: `weeklySyncId` (cascade), `trackingItemId` (cascade), `textContent` (nullable, inline notes — replaces old notes.txt files), `orderIdx` (NOT NULL, default 0)
- `sync_item_blocks`: `weeklySyncItemId` (cascade), `title` (short), `content` (text, NOT NULL, default '', up to 200k by zod), `orderIdx`. Indexed on `(weeklySyncItemId, orderIdx)`. Mentions in `content` are linked on write and indexed into the item's `sync_item_mentions`, which is rebuilt from the notes and every block on any write to either.

### life_chapters + life_chapter_goals + life_views + life_view_chapters
The Life tab (see "Life" under Features). Birth date and life expectancy live on `users` (`birth_date` date, `life_expectancy_years` int NOT NULL default 80).
- `life_chapters`: `userId` (cascade), `title`, `emoji` (nullable), `color` (hex, NOT NULL), `notes` (nullable), `startDay` / `endDay` (**date**, nullable: null start = birth, null end = the end of the expected life). Indexed on `userId`.
- `life_chapter_goals`: `chapterId` (cascade), `goalId` (cascade), UNIQUE pair, indexed on `goalId`.
- `life_views`: `userId` (cascade), `name`, `emoji` (nullable), `orderIdx`. `life_view_chapters`: `viewId` (cascade), `chapterId` (cascade), UNIQUE pair.

### health_days
Apple Health from the phone. `userId` (cascade), `day` (**date**, the user's calendar day), `data` (jsonb `HealthDayData`: `sleepMinutes`, `bedtime`, `wakeTime`, `steps`, `activeEnergyKcal`, `exerciseMinutes`, `workouts`, `weightKg`, `bodyFatPercent`, `restingHeartRate`, `hrvMs`, each optional; shape in `src/lib/health.ts`). UNIQUE(userId, day); a send replaces the whole day.

### attachments
Polymorphic file metadata, keyed on `(parentType, parentId)`. The parents today are `'weekly_sync_item'` and `'journal_entry'`; the schema is permissive so other entities can opt in without a migration. Nothing cascades from a parent to its attachments: whoever deletes a parent deletes its files first. The bytes are a file (`files` row + bucket object). The `fileId` FK cascades **from `files` to `attachments`**: deleting the file row removes the attachment row, never the other way round — so every delete goes through `files.deleteFiles` (bytes first, then the file row, and the cascade takes the attachment).
- `userId` (cascade), `parentType` (NOT NULL discriminator), `parentId` (NOT NULL), `fileName`, `fileType` (enum: image|document|video|audio|other), `fileId` (NOT NULL, FK → files.id, cascade), `sizeBytes` (nullable), `meta` (jsonb, nullable: `AttachmentMeta`, when and where it was taken and a caption; journal files today). Indexed on `(parentType, parentId)` and `userId`.

### goalValues (junction)
- `goalId` (FK), `valueId` (FK)

### task_mentions + sync_item_mentions
The same index as `journal_mentions`, for the other two texts that can name a person. `task_mentions`: `taskId` (cascade), `personId` (cascade), UNIQUE pair. `sync_item_mentions`: `weeklySyncItemId` (cascade), `personId` (cascade), UNIQUE pair. Both indexed on `personId`, both derived on write, never edited by hand.

### journal_entries + journal_mentions
- `journal_entries`: `userId` (cascade), `day` (**date**, the user's calendar day), `content` (text, NOT NULL, default ''), `highlights` (jsonb string array, NOT NULL, default []), `meta` (jsonb, nullable: `JournalMeta`, see "Journal"). UNIQUE(userId, day).
- `journal_mentions`: `entryId` (cascade), `personId` (cascade), `tagged` (boolean, default false); UNIQUE(entryId, personId), indexed on `personId`. The untagged rows are derived from the entry's text on every write; the tagged ones are set by `people` on a write and kept. Deleting a person drops their rows; the text keeps the name.

### people (Personal CRM)
- `userId` (cascade), `name`, `nickname` (nullable), `emoji` (nullable), `category` (enum **NOT NULL**: `to_process|exploring|long_term|context_bound`), `boardOrder`
- `contact` (jsonb, nullable: `ContactDetails`, phones, emails, addresses, organization, jobTitle) and `contact_link` (jsonb, nullable: the iPhone Contacts card it syncs with and the last agreed state; see "Contacts sync")
- Reflection prompts (all nullable text): `appreciation` (Gottman 5:1 counter-weight), `myNeeds` (unspoken needs before they become resentment), `legacyMessage` (catch-all for unfinished business — repair/release/end), `selfReflection`
- `decideBy` (timestamp, nullable — exploring-column decision deadline, default +6 months), `archivedAt` (nullable — preferred over delete; excluded from active list)

### next_bids
Per-person actionable items. Captured when noticed, not when needed. Completed bids stay visible — the trail is preserved.
- `personId` (cascade), `content`, `dueAt` (nullable, one-shot deadline; overdue badge until completion — NOT recurring), `completedAt` (nullable; null = pending)

### important_dates
Yearly-recurring per-person dates (birthday, anniversary, …). Surfaces in Pulse when next occurrence is within 30 days. Distinct from `next_bids.dueAt` (one-shot).
- `personId` (cascade), `label`, `month` (NOT NULL, 1–12), `day` (NOT NULL, 1–31), `year` (nullable — original year for "turning N" math)

### bucket_list_items + bucket_list_item_people
- `bucket_list_items`: `userId` (cascade), `content`, `description` (nullable), `completedAt` (nullable; null = pending)
- `bucket_list_item_people`: `bucketItemId` (cascade), `personId` (cascade) — "people I want to do this with"; many-to-many

### person_groups + people_to_groups + tasks_to_groups
User-defined tags spanning **both people and tasks**. The DB table name keeps `person_groups` for backwards compat; user-facing concept is just "Groups."
- `person_groups`: `userId` (cascade), `name`, `color` (hex), `orderIdx`
- `people_to_groups`: `personId` (cascade), `groupId` (cascade)
- `tasks_to_groups`: `taskId` (cascade), `groupId` (cascade)

### task_referents
Many-to-many tasks ↔ people ("people I'm relying on for this"). The first relational tie between Goals and People — deliberate, since tasks are where reflection becomes action. Rendered in GoalModal task list (chip toggles), PersonModal "Tasks I'm relying on them for", and GoalNode avatar cluster.
- `taskId` (cascade), `personId` (cascade)

### user_self (one row per user, UNIQUE on userId)
The Self page is a **living portrait**, not a tracker. Prose lives here; list buckets live in `self_list_items`. Empty fields are intentional — untouched sections must read as clean pages, not unfinished forms.
- All nullable text: `thisYearSelfDescription`, `descriptionYear` (int — auto-bumps on edit; null prompts UI to claim a year), `myStory`, `attachmentTendencies`, `loveLanguageGive`, `loveLanguageReceive`, `apologyLanguage`, `conflictStyle`, `stressResponse`, `noteToFutureSelf`

### self_list_items
One table for every list-shaped Self section. Server enforces `patternCategory` is non-null only when `kind = 'pattern'`.
- `userId` (cascade, NOT NULL), `kind` (enum: `energizer|drainer|just_for_me|proud|pattern|trigger|release|year_ahead`), `patternCategory` (enum, nullable: `relational|self_pattern|communication|body_state|choice`), `content` (max 2000 chars), `orderIdx` (NOT NULL, default 0). Indexed on `(userId, kind)`.

### open_questions + open_question_notes + open_question_goals + open_question_people
Life questions the user is living with.
- `open_questions`: `userId` (cascade), `question`, `context` (nullable, why it matters now), `status` (enum `open|settled`, default `open`), `answer` (nullable), `settledAt` (nullable; kept from the first settle on a re-settle, cleared on reopen), `orderIdx`. Indexed on `userId`.
- `open_question_notes`: `questionId` (cascade), `content` (mention-linked text). Indexed on `questionId`.
- `open_question_goals` (`questionId`, `goalId`) and `open_question_people` (`questionId`, `personId`): cascade both sides, UNIQUE pairs. Links to archived goals are hidden on read.

### captures
One per thing captured (see "Capture" under Features). `userId` (cascade), `kind` (enum `text|voice`), `text` (nullable: the typed text, or the voice note's transcript once it has one; `''` = no words heard), `fileId` (nullable, FK → files.id, set null: the audio), `durationMs`, `questionId` (nullable, FK → open_questions.id, set null), `noteId` (the note it became, no FK), `tickTickTaskId` + `tickTickProjectId` (the Inbox task it became), `status` (enum `new|routed|archived`), `routeError`, `routedAt`, `source` (enum `phone|web|mcp`), `device` (enum `iphone|watch`, phone captures only: the phone API's `device`, `iphone` when a build sends none; the Inbox shows it), `capturedAt` (the device's moment, as sent; defaults to now), `transcriptStatus` (enum `pending|done|failed|none`), `transcribeAttempts` (int, default 0), `transcribeError`, `transcribeAfter` (when the sweep may try again; null = now), `transcribedAt`, `transcriptSource` (enum `server|phone|user`, nullable), `clientId` (the phone's outbox op id: UNIQUE per user, so a send repeated after a lost answer answers the capture it already made), `heard` (what the transcriber heard, before the dictionary), `title` + `notes` (the tidied note; null when not tidied), `tidiedAt`, `tidyError`, `tickTickListName` (the list's name when the task was made, or where it was moved), `tickTickState` (enum `open|done|deleted`, null without a task) + `tickTickCheckedAt` (what became of the task in TickTick, see "Capture"), `deviceLog` (the phone's recording log that came with a voice note, `?clientLog=`: steps, app states and levels, never words; read by hand to see how a recording from the Action Button went). Indexed on `(userId, capturedAt desc)` and `transcriptStatus`.

### capture_terms
The voice notes' dictionary (see "Capture"). `userId` (cascade), `heard`, `meant`. UNIQUE(userId, lower(heard)). Carried by backups (`captureTerms`).

### personality_results
One row per test result; a retake is a new row and the newest (by `takenAt`, else `createdAt`) is the one shown.
- `userId` (cascade), `test` (text, one of `personalityTestValues`: `mbti|enneagram|big_five|clifton_strengths|via_strengths|attachment_style|love_languages|disc|other`), `takenAt` (date, nullable), `source` (nullable), `summary` (the headline: "INFJ-T", "4w5"), `details` (jsonb, the test's structured scores), `notes` (nullable). Indexed on `userId`.
- `test` and `details` are checked by the zod discriminated union in `src/lib/personality.ts` on every write (service, MCP, backup import), not by the database. Scores are 0-100; MBTI axes are the percent toward the first letter of each pair (E, S, T, J, Assertive).

### Key relationships
- Users → many goals, values, weeklySync, people, trackingItems, syncTemplates, bucketListItems, personGroups; one optional userSelf row.
- Goals → many child goals (self-FK), many tasks, optional tracking items; many-to-many goals via connections; many-to-many values via goalValues.
- Tasks → many referent people via taskReferents; many groups via tasksToGroups.
- Weekly syncs → many syncItems → optional textContent + many attachments (polymorphic, parentType='weekly_sync_item').
- Journal entries → many people via journalMentions; many attachments (polymorphic, parentType='journal_entry').

## Computed (not stored)

- **Goal importance** — Low/Medium/High thresholds above; recomputed from outgoing connection weights.
- **Task completion rate per goal**, **goal progress**, **historical sync trends**.
- **Horizon bucket per task** — computed from `scheduledAt` + current calendar in `horizon-period.ts` (`bucketForDate`, `currentMonthRange`, `endOfCurrentBucket`, `formatScheduledShort`).
- **Current week sync existence**, **per-tracking-item attachment counts**.

## Service layer

One file per domain in `src/server/services/`, one thin `.fn.ts` wrapper per file in `src/server/fn/`, one `queryOptions` factory per read in `src/lib/queries/`. The names below are the **service exports**; the server fn of the same name is a one-line delegate. Grouped by their old tRPC namespace so the mapping stays legible.

### auth
`signIn` / `signUp` / `signOut` / `changePassword` are server fns in `auth.fn.ts` returning `{ ok: true } | { ok: false, error }`; the first three are pre-auth by definition, `changePassword` runs behind `authMiddleware` and bcrypt-compares the current password first. The rest are ordinary profile reads/writes against the local users row:
- `me` — `{ id, name, email, avatarUrl, locale }` from `public.users`
- `updateProfile` (rejects email collisions)
- `uploadAvatar` (base64 → a new file, sets `users.avatarUrl` to `/api/files/{id}`; the previous avatar's file is released after the update), `removeAvatar` (clears the pointer, then releases the file)
- `setLocale` (persists the BCP-47 locale code)

`session` and `me` are deliberately **separate queries**: the cookie carries name/email but a stale `avatarUrl` and no `locale`. `sessionQueryOptions` is cookie-only, `staleTime: Infinity`, and drives the route guard; `meQueryOptions` reads the live row and drives ProfileModal, Avatar and `useLocale`.

### goals
- `getAll`, `create`, `update` — with tasks + value associations
- `arrange` (lays the graph out and stores it; answers `{ total, moved: [{ id, title, from, to }] }`), `setPositions` (several goals moved in one transaction; the undo)
- `remove` — **soft**: archives the goal, deletes its connections, archives its tracking items (see the `goals` table above). Exposed as `delete_goal` / the `deleteGoal` server fn; both return `{ success: true }`.

### values
- `getAll`, `create`, `update`, `delete` — value CRUD (with `interpretation`; a blank one is stored as null); deletion removes goal associations

### tasks
- `create({ goalId, ...fields, referentIds?, groupIds? })` — referent/group sets at create time
- `update` — replace-set semantics on `referentIds[]`/`groupIds[]` (omit to leave unchanged); accepts `scheduledAt`
- `delete`
- `setScheduled({ id, scheduledAt })` — drag-drop endpoint for Horizons; only persists the date, bucket is client-computed
- (Pulse uses `nextBids.listUpcoming` + `importantDates.list`, see below)

### connections
- `getAll`, `create`, `update`, `delete` (weight is the only mutable field)

### trackingItems
- `list({ goalId? })`, `create({ title, description?, goalId?, order? })`, `update`, `delete` (soft when referenced by a sync, hard otherwise)
- `history(id)` — the item over time: `{ item, weeks }`, the weeks that hold notes, blocks or files, oldest first, each `{ syncItemId, week (its Sunday, YYYY-MM-DD), textContent, blocks, attachments, health }` (`health` null unless the item follows a metric). Answers for archived and soft-deleted items too

### syncTemplates
- `list`, `create({ name, isDefault? })` (clears existing default in same tx if `isDefault: true`), `update`, `delete`, `setItems({ templateId, items })` (replace-set with orderIdx)

### weeklySync
- `getByWeek({ weekStart })`, `getWeeklyRetrospectiveData({ weekStart })` (hydrates everything: sync row, full library, goal-grouped items + attachments, top-level `unscopedItems[]`)
- `create({ weekDate, templateId? })` — snapshots from explicit/default template, empty otherwise
- `addItem` (idempotent), `removeItem` (drops from this sync only; library row stays; deletes its attachments' files, bytes included — attachments are polymorphic, so no FK does it), `setItemText`, `reorderItems`
- `getWeeklyRetrospectiveData` items carry `blocks`, `photosPerWeek`, `healthMetric` and `health` (the week's `weekSummary` plus its label, or null)
- `addBlock({ weeklySyncItemId, title, content? })`, `updateBlock({ id, title?, content? })`, `removeBlock({ id })`, `reorderBlocks({ weeklySyncItemId, ids })` (every block once), `blocksOf(syncItemIds)`

### life
- `settings`, `setSettings({ birthDate?, lifeExpectancyYears? })` (a birth date in the future is refused)
- `overview` (settings, chapters with `goalIds`, views with `chapterIds`, and `weeks`: per Sunday, filled sync items, journal days and pictures; what the tab draws), `list` (the same without `weeks`; `get_life`)
- `createChapter`, `updateChapter` (a field passed replaces; `goalIds` / `viewIds` replace the set; an end before the start is refused), `removeChapter`
- `createView`, `updateView` (`chapterIds` replaces the set), `removeView`, `reorderViews`
- `week({ day })`: one week's chapters, journal days, sync notes and pictures

### health
- `saveDays(input)` (the phone's payload, `healthDaysInputSchema`; upserts each day, replacing its data), `listDays({ from, to })` (at most 400 days, oldest first, days with data only), `weekFor(sunday)`, `summariesFor(sundays)` (one read, then a metric's `weekSummary` per week; what the sync and the history use)

### attachments
- `upload({ parentType: 'weekly_sync_item' | 'journal_entry', parentId, fileName, fileType, data })` — base64; stores a file (bytes to the bucket, then the `files` row), then the attachment metadata row. Metadata-insert failure discards the file, bytes included. Returns `{ url }` as a `/api/files/{id}` path.
- `find` (metadata + the file's type and size, no bytes: what `/api/v1/attachments/{id}` streams from), `read` (the same with the bytes, for MCP's `get_sync_attachment`)
- `remove({ id })` — deletes the file (bytes, then row); the FK cascade takes the attachment row. A journal day left with nothing goes with it.

### mentions
- `linkTexts(userId, texts, prefer?)` — what a writing service calls before it stores text that can name people; answers the linked texts and the people they mention, or throws BAD_REQUEST with the reason
- `indexTask` / `indexSyncItem` — replace one source's index rows; `forPerson(personId)` — `{ journal, syncNotes, tasks }`

### journal
- `get({ day })` (the entry with its `mentions` and `attachments`, or null), `list({ from?, to?, personId?, query?, limit? })` (newest day first; `personId` = the days that mention that person)
- `write({ day, content?, highlights?, meta?, people? })` — upsert; a field passed replaces, a field left out stays (`meta` null clears it; `people` replaces the tagged set, each id one of the user's people); a day written empty is deleted and null comes back. `get` / `list` answer `meta`, each mention's `tagged` and each attachment's `meta`
- `append({ day, content?, highlights? })` — a new paragraph at the end, highlights joined without repeats; what the agent uses to add to a day without reading it
- `remove({ day })` (files first, then the row), `uploadAttachment({ day, fileName, fileType, data })` (starts the day's entry when there is none)

### images
- `upload`, `uploadMultiple` — single-image / multi-image upload (used outside the weekly-sync flow)

### people
- `getAll({ includeArchived? })`, `getById`, `create`, `update` (`nickname` blank is none, `contact` replaced whole; a new `emoji` that replaces an uploaded photo releases the old photo's file), `archive`/`unarchive` (preferred), `delete` (hard, only for wrong entries; an uploaded photo's file goes with it)
- `syncContact(personId, { contactId, fields })` (the phone's sync: merge, store, answer `{ fields, syncedAt }`; a card linked to someone else is refused), `unlinkContact(personId)`, `contactFields(personId)`
- `setCategory` — drag-drop, updates only category + boardOrder
- `getTasksAsReferent` (with goal context), `getBucketListItemsAsParticipant` (read-only, shown in PersonModal)

### groups
- `getAll`, `create`, `update`, `delete` — CRUD for cross-entity groups
- `getTasks({ groupId })` — tasks in a group joined with goal context (id/title/emoji + `scheduledAt` + completion); drives the Tasks section on the group filter view

### nextBids
- `list({ personId })`, `create({ personId, content, dueAt? })`, `update({ id, content?, dueAt? })` (`dueAt: null` clears), `setCompleted({ id, completed })` (sets/clears `completedAt`; bid stays visible), `delete` (hard — only for wrong entries)
- `listUpcoming({ withinDays })` — open bids across all the user's people whose `dueAt` falls within window (default 60d); joined with person name + emoji; drives Pulse "Upcoming" alongside `importantDates.list`

### importantDates
- `list({ personId? })` (omit personId → all dates, sorted by month/day), `create`, `update`, `delete`

### self
- `get` (or null), `update` — partial upsert on prose fields; only fields you pass get written

### selfListItems
- `list` (ordered by kind then orderIdx — client groups by kind), `create({ kind, content, patternCategory? })` (server zeroes patternCategory unless `kind = 'pattern'`), `update` (same enforcement), `delete`, `reorder({ kind, ordering })` (gated on userId+kind so a forged id from another kind/user is a no-op)

### openQuestions
- `list({ status? })` (open first in order, then settled newest first; each with `notes` newest first, `goalIds`, `personIds`), `get`, `create({ question, context?, goalIds?, personIds? })`, `update` (a field passed replaces; the link sets replace whole; foreign or unknown ids are refused by name), `settle({ id, answer })`, `reopen`, `remove` (hard, notes and links with it)
- `addNote`, `updateNote`, `removeNote` — note text is linked with `linkTexts` (an unresolvable `@[Name]` is refused)

### personality
- `list({ test? })`, `record(input)` (the whole result checked against the union; a retake is a new result), `update` (a field passed replaces; the merged result is checked whole, so changing `test` needs fitting `details`), `remove`

### captures (service)
- `create({ text, questionId?, capturedAt?, source })`, `createVoice({ ..., path, mimeType, sizeBytes, transcript? })` (a streamed `audio/*` file, at most 200 MB), `setTranscript({ id, transcript })` (the user's words: source `user`), `retranscribe(id)`, `list({ status?, limit? })` (newest first, with `audioUrl` and the question's text), `get`, `update({ id, status?, questionId?, text?, title?, notes? })` (`text` alone drops the tidy; `title`/`notes` set it), `retry`, `remove` (the audio's file with it)
- `detail(id)` (`get` plus `deviceLog` and the audio's name, type and size; `get_capture`), `readAudio(id)`; `listTerms`, `saveTerm({ heard, meant })` (a heard phrase already there, case aside, gets the new meaning), `removeTerm(id)`: the dictionary
- `route(id)` (see "Capture"), `retryPending()` (the poller's share), `transcribeSoon(id)` / `transcribePending()` / `ensureTranscriber()` (the transcription worker and its sweep). Writes wait up to 8 s for the routing so the answer can say where the capture went.

### bucketList
- `list` (oldest first; rows hydrate `personIds[]`), `create`, `update` (pass `personIds` to replace link set, omit to leave unchanged), `toggleCompleted`, `delete`

### ticktick
- `status` (`{ available, connected, needsReauth, list, timeZone, lastSyncedAt, lastError, linked: { goals, tasks } }`), `listLists` (the user's writable task lists), `chooseList({ listId } | { newListName })` (a new list starts over; runs the first sync; not the captures list), `chooseCaptureList({ inbox: true } | { listId } | { newListName })` (where captures go; not the sync's list; captures already sent stay put), `syncNow` (`{ report: { toTickTick, fromTickTick, errors }, status }`), `disconnect`, `saveConnection(userId, token, timeZone)` (the OAuth callback)

### Data export
- `data.getAll` — all user data (values, goals, connections). Shares `src/lib/data/queries/load-goals.ts` with `goals.getAll` — the 6-query hydration lives there once.
- `backup.export` / `backup.import` — full user backup including people (with their nickname, contact card and Contacts link) + userSelf, open questions (notes and links; a link to a goal or person the backup lacks is dropped), personality results (checked against the union on import), value interpretations, the journal (its `meta`, and its tagged people as `people`; the named ones are read back out of the text on import), the attachments' `meta`, sync item blocks (their mentions likewise), `health_days`, captures (`captures`, and their audio in `captureFiles` under the same 10 MB rule as attachments; a capture whose question the backup lacks keeps its words), the Life tab (the birth date and life expectancy under `user`, `lifeChapters`, `lifeChapterGoals`, `lifeViews`, `lifeViewChapters`; a link to a goal, chapter or view the backup lacks is dropped), and the attachments' bytes (read from / written to the bucket). `import` re-parses its (large, untrusted) payload inside the service; that is not optional there. Its new files' bytes go to the bucket before their rows join the transaction (and are discarded if it rolls back); the replaced attachments' files lose their rows in the transaction and their bytes only after it commits. Person photos and the avatar are not in a backup and are left alone.

## File storage

Records in Postgres, bytes in the bucket. Every upload (avatar, person photo, sync or journal attachment) is a **`files`** row — owner, name, type, size — and an object in the app's private bucket on the box's Garage store at **`files/<id>`**, a key derived from the row so no column stores a path. Sync-item text notes are inline in `weekly_sync_items.text_content` (DB-only).

**The pieces.** `src/server/object-store.ts` is the platform's canonical S3 client, copied **verbatim** from daedalus (`nix/modules/garage/client/`) with its vitest test beside it: never edit it here — change the canonical copy and copy it back in. Both files are in `.prettierignore` (they carry the platform's formatting). `src/server/bucket.ts` builds the store from the five `S3_*` variables the platform injects with Object storage on (not declared in `env.ts`: the client checks them itself, all five or none), and gives an in-memory store when they are absent — `pnpm dev` and the tests keep uploads in memory, gone on restart. In production there is **no fallback**: `start.mjs`, the image's only entry point, refuses to boot without the five variables. `bucket()` deliberately does not key on `NODE_ENV`: the box runs `pnpm run ci` inside the image after the build, with `NODE_ENV=production` and no bucket, and the tests must pass there. `src/server/services/files.ts` is the only code that touches both halves:

- **Write**: the object first (always with its Content-Type), then the row. A row never names bytes that were not written; a crash in between leaves an object nothing names.
- **Delete** (`deleteFiles`): the objects first (one batched remove), then the rows. A failed removal throws before any row goes, so the caller sees it and a retry finishes the job. `files → attachments` cascades, so an attachment row goes with its file row.
- **Release** (`releaseFile`): a column that named a file (`users.avatarUrl`, `people.emoji`) no longer does — after an avatar replace/remove or a person's photo change/delete. The file is deleted unless another row still names it; this runs after the change landed, so a failure is logged, not thrown.
- **Read**: from the bucket only. A row whose object is missing is answered as not found and logged by key — never served from the old `data` column.

> **The route path must stay exactly `/api/files/$id`.** The literal string `/api/files/{id}` is persisted in `users.avatar_url` and `people.emoji`, so moving the route orphans every stored reference.

The bucket is private and unreachable from a browser or the phone; bytes leave only through the app's routes, never as a presigned URL. `/api/files/$id` (session) and `/api/v1/attachments/{id}` (API key) share `server/api/file-response.ts`: the row names the Content-Type, the object gives Content-Length and an ETag, and a single `bytes=` Range is passed on and answered 206 (a range past the end is a 416). The route is auth-gated on every request and returns 404 for "not found", "not owned by caller" and "no object" alike, so no enumeration leaks. `Cache-Control: private, max-age=300` lets the browser keep the bytes for the session without persisting them in a shared cache; the phone route keeps its `private, max-age=31536000, immutable`.

How callers reference uploaded files:
- `users.avatarUrl` holds `/api/files/{fileId}` (or null for the initials fallback). On re-upload the new file is stored first, the pointer moves, then the old file is released.
- `people.emoji` accepts either an emoji glyph or `/api/files/{fileId}` (the `Avatar.tsx` component branches on it via `isEmojiUrl`). The Zod schema validates the URL shape via `isOurStorageImageUrl`. A photo uploaded and never saved onto a person (a cancelled modal) stays behind unnamed.
- `attachments.fileId` is a NOT NULL FK on `files.id`, cascading from the file to the attachment.

**Supported types:** images (PNG/JPG/JPEG/GIF/WebP), documents (TXT/PDF/...), video, audio, other. Image MIME is sniffed via magic bytes in `image-upload.ts`; non-image extensions are clamped to a safe-extension allow-list in `_shared.safeExtension`.

**Videos and voice recordings.** Everything above travels as base64 in a request body and is capped at 10 MB. A video or a recording does not fit that, so the phone API has a second path for `fileType=video|audio`: `withMediaUpload` (`server/api/v1.ts`) streams the request body to a temporary file, `attachments.uploadMedia` hands that file to the bucket with `putFile` (multipart past 16 MB) and writes the rows, and the temporary file is removed whatever happens. The cap is `MAX_MEDIA_UPLOAD_BYTES` (1 GiB); the Content-Type must be `video/*` or `audio/*` and is stored as given; the bytes are kept exactly as they came. The web sends them the same way: the journal's upload button posts the file itself to `\/api\/journal\/$day\/media` (session cookie plus a same-origin check, `server\/api\/same-origin.ts`), since a server function would have to hold it as base64. The journal plays them with the browser's `<video>` and `<audio>` (the file route answers Range requests); a format the browser cannot decode, such as HEVC in a `.mov` outside Safari, shows the browser's own message and can still be downloaded.

**Backups and large files.** `backup.export` leaves out the bytes of any attachment over 10 MB (its row is exported). `backup.import` replaces the account's attachments with the ones the file holds, with one exception that exists for exactly those: an attachment the backup names without bytes, which this account still holds under the same id, keeps its file, and the restored row points at it again. So restoring an account from its own backup keeps its videos. Restoring into a different account cannot carry them: there the rows without bytes are skipped.

**Security:**
- The serving route requires an authenticated session AND matches `files.ownerId` against the session user. Nothing else.
- Upload services (`auth.uploadAvatar`, `people.uploadImage`, `attachments.upload`) build the `ownerId` from the `userId` that `authMiddleware` resolved server-side — no user-supplied path segments anywhere, and the object key is the server-minted id.
- Base64 envelope decoded + validated (size + image magic-bytes if `fileType === 'image'`) before anything is written.
- Attachment upload stores the file first, then the `attachments` metadata row. If the metadata insert throws, the file is discarded, bytes included (no orphan bytes).
- `isOurStorageImageUrl` rejects anything that isn't a clean `/api/files/{id}` path so user-pasted external URLs can't be smuggled through the emoji/avatar fields.

## MCP server (talk-to-Anansi via Claude)

Anansi ships a remote **Model Context Protocol** server at `POST /api/mcp` so Claude Desktop / claude.ai Connectors / Claude Code can read and write the user's goals, tasks, people, values, bids, dates, groups, bucket list, and Self entries through a tool catalog. The server **IS its own OAuth 2.1 Authorization Server** — it delegates to nothing upstream — but it uses the browser's Auth.js session as the identity input to `/oauth/authorize`. Bearer tokens are short-lived (1h access) with rotating refresh (30d).

Transport: Streamable HTTP via `@modelcontextprotocol/sdk`'s `WebStandardStreamableHTTPServerTransport` (stateless, JSON response mode). Each request creates a fresh `McpServer` + transport; the bearer is validated against `mcp_access_tokens.token_hash`, identity resolves to `McpCtx = { userId }`, and each tool calls `src/server/services/*` **directly, in-process**. No parallel business logic, no extra network hop, and — because the MCP graph never reaches the Start compiler — no server-function registration, CSRF or Seroval involved.

`src/routes/api.mcp.ts` must **never import `~/server/auth/session`**. MCP identity comes from the bearer token and nothing else; the only legitimate crossover is `/oauth/authorize`, which needs the browser session to know who is consenting.

### Endpoints

- `POST /api/mcp` — main JSON-RPC endpoint. 401 + `WWW-Authenticate: Bearer realm="anansi-mcp", resource_metadata="…"` on missing/invalid token.
- `GET /.well-known/oauth-protected-resource` — RFC 9728, served directly by `[.]well-known.oauth-protected-resource.ts`. No rewrite indirection.
- `GET /.well-known/oauth-authorization-server` — RFC 8414, same shape.
- `POST /oauth/register` — RFC 7591 Dynamic Client Registration. Public-client only (`token_endpoint_auth_method = "none"`). Rate-limited 5/min/IP.
- `GET /oauth/authorize` — the consent page. Reads the Auth.js session cookie. No session → redirect to `/login?next=<this-url-encoded>` (login/register honor `?next=`). Prior consent for the same `(user, client, scope)` → auto-mint a code + redirect to redirect_uri. Otherwise renders `ConsentScreen`.
  - All four branches (`error` | `redirect` | `consent`) resolve inside **one** server fn, `resolveAuthorize` in `oauth.fn.ts`, because a TanStack loader also runs on the client — neither `getServerSession()` nor `mintAuthCode()` can be called from the loader body. The route sets `staleTime: Infinity` + `shouldReload: false` so it cannot re-run; the codes table is single-use anyway, so a stray mint is unused rather than dangerous.
  - **The error branch renders inline and never redirects to an unverified `redirect_uri`.** That is the security property of the unknown-client case, not a UI preference.
- `POST /oauth/authorize/decision` — handles Approve/Deny. CSRF-guarded by Origin/Referer check. Approve mints a 60s single-use code bound to PKCE + redirect_uri, records consent, 303 to redirect_uri.
- `POST /oauth/token` — `authorization_code` + `refresh_token` grants. PKCE S256 only. Refresh is rotating with `SELECT … FOR UPDATE` to serialize concurrent rotations. Rate-limited 20/min/IP.
- `POST /oauth/revoke` — RFC 7009. Always returns 200.

### MCP tool catalog

`registerAllTools()` (in `src/lib/mcp/tools/index.ts`) wires **130 tools** across 21 domain files. All tool names are flat verb-first snake_case (`list_goals`, `update_person`, `set_next_bid_done`, …). Hand-written `title` + `description` drive LLM tool selection; Zod raw shapes give the SDK enough type info to both generate the inputSchema JSON Schema AND validate inputs at call-time.

Domains: `system` (4: `whoami`, `update_profile`, `set_avatar`, `remove_avatar`), `goals` (5, with `arrange_goals`), `tasks` (4), `values` (7), `people` (12, with `list_person_mentions`), `next_bids` (6), `important_dates` (4), `groups` (5), `bucket_list` (5), `self` (7), `open_questions` (9: list, create, update, settle, reopen, delete, and add/update/delete a note), `captures` (9: `list_captures`, `get_capture` (by id or Inbox link: every field, the phone's recording log, and the recording itself as audio content up to 8 MB), `capture`, `update_capture`, `delete_capture`, `retranscribe_capture`: the raw inbox of thoughts, for triage; `list_capture_dictionary`, `set_capture_dictionary_entry`, `delete_capture_dictionary_entry`: the voice notes' dictionary), `personality` (4: `list_personality_results`, `record_personality_result` with every per-test `details` shape spelled out in its description, `update_personality_result`, `delete_personality_result`), `tracking_items` (5, with `get_tracking_item_history`; create and update take `photosPerWeek` and `healthMetric`), `sync_templates` (5), `weekly_sync` (13, with `get_pulse`, the attachments and `add_sync_item_block` / `update_sync_item_block` / `delete_sync_item_block`), `journal` (8, with its attachments), `health` (1: `get_health_days`), `connections` (4), `ticktick` (2: `get_ticktick_status`, `sync_ticktick`), `life` (9: `get_life`, `set_life_settings`, `create_life_chapter` / `update_life_chapter` (ends as a loose date or an age) / `delete_life_chapter`, `create_life_view` / `update_life_view` / `delete_life_view`, `get_life_week`). The app is meant to be fully drivable from here. Left on the screens on purpose: connecting TickTick and picking its list, because connecting is a browser sign-in at ticktick.com; password and email changes, because a connector must not be able to take over the account; backup export and import, because one is the whole account with file bytes and the other replaces it. A new feature gets its tools with it.

**A week is named by a calendar day (`localDay`), never by the clock.** The server is in UTC and `week_date` holds whatever Sunday the creator's clock said: Sunday 05:00Z from a browser in New York, 00:00Z from a naive server. The unique index cannot see those as one week, so a tool computing `weekStartOf(new Date())` would start a second sync that Pulse never shows. So the tools take the user's `day`, `weekOfDay` turns it into noon UTC on its Sunday, and `weekly-sync.ts` matches by week within `WEEK_MATCH_MS` instead of by instant. That also keeps one sync for a user who opens the app on another clock. Starting a week that has a sync returns that sync.

**A journal day is named the same way**, and for the same reason. The journal tools are the ones written for a conversation rather than a form: `write_journal_entry` takes the whole day, `append_journal_entry` adds to it without a read first, and a person can be named `@[Name]` without looking up an id (see "Journal" above for what is linked and what is refused).

**Pulse is computed once**, in `lib/pulse.ts`: `Pulse.tsx` and `get_pulse` (`server/services/pulse.ts`) call the same pure functions, so a change to the attention rules reaches both.

MCP-specific gates (not in the underlying service schemas): `create_person` / `update_person` reject URL emojis (an LLM can't construct a valid `/api/files/{id}` pointer anyway); `create_goal` omits the `tasks` array (use `create_task` after the goal exists) so the LLM doesn't have to think about pre-cast task ids.

`src/lib/mcp/errors.ts` maps `AppError` → an MCP error result. **`_meta.trpc_code` keeps its name verbatim** even though tRPC is gone — it is an opaque private field that clients may already key on, and renaming it would be a gratuitous wire change.

**The catalog is pinned.** `.golden/mcp-tools.json` holds the full `tools/list` output with every `inputSchema`; the diff against it must be **exactly zero** after any change here. Enforced by `pnpm check:mcp-tools` (`scripts/check-mcp-tools.ts`), part of `pnpm ci` and so run inside the image build on every push to `main`. Re-baseline deliberately with `--update` only after reading the diff.

### Tables

All `user_id` columns are `uuid REFERENCES users(id) ON DELETE CASCADE`. Tokens stored as `token_hash` (SHA-256 hex of the raw value) — raw token never persisted.

- **mcp_oauth_clients** — DCR clients: `client_name`, `redirect_uris (text[])`, `grant_types (text[])`, `token_endpoint_auth_method` ("none"), `scope`. Id IS the public `client_id`.
- **mcp_authorization_codes** — single-use, 60s TTL, PKCE-bound: `client_id`, `user_id`, `redirect_uri`, `code_challenge`, `code_challenge_method` ("S256"), `scope`, `expires_at`, `consumed_at`. Id IS the opaque code value.
- **mcp_access_tokens** — `token_hash UNIQUE`, `user_id`, `client_id`, `scope`, `expires_at`, `revoked_at`. Hot-path indexes on `token_hash` and `user_id`.
- **mcp_refresh_tokens** — same shape + `rotated_to` (id of the replacement token for audit trail).
- **mcp_consents** — `(user_id, client_id) UNIQUE`, latest granted `scope`. Drives auto-approve on subsequent `/authorize` hits for the same client.
- **mcp_audit_log** — `event` (`register | authorize_started | consent_granted | consent_auto | authorize_denied | token_issued | token_refreshed | token_refresh_failed | token_revoked`), `user_id` (SET NULL on delete), `client_id`, `ip`, `meta` (JSON-stringified).

### File layout (under src/)

```
routes/api.mcp.ts                              # Bearer auth + transport
routes/[.]well-known.oauth-{authorization-server,protected-resource}.ts
routes/oauth.{register,token,revoke}.ts
routes/oauth.authorize.tsx                     # loader → resolveAuthorize server fn
routes/oauth.authorize.decision.ts             # Form POST → code mint
server/fn/oauth.fn.ts                          # resolveAuthorize (all four branches)
components/oauth/ConsentScreen.tsx             # Consent UI (EN-only for v1)
lib/mcp/server.ts                              # Per-request McpServer factory
lib/mcp/types.ts                               # McpCtx = { userId }
lib/mcp/errors.ts                              # AppError → MCP error result + mcpJsonResult
lib/mcp/tools/{system,goals,tasks,values,people,next_bids,important_dates,groups,bucket_list,self,captures,tracking_items,sync_templates,weekly_sync,journal,health,connections,life}.ts
lib/mcp/tools/attachment-result.ts             # an attachment as a tool result (image, text, or a note)
lib/mcp/tools/fields.ts                        # isoDate + toolInput/closedObject (zod 4 JSON Schema)
lib/mcp/oauth/{store,clients,codes,tokens,pkce,consent,metadata,scopes,audit,authorize-validation}.ts
```

`ConsentScreen.tsx` is a plain HTML form posting to `/oauth/authorize/decision`, which stays a server route with its Origin/Referer CSRF check and 303 intact. `metadata.ts`'s `resolveOrigin(req: Request)` honours `x-forwarded-{proto,host}`, so the advertised endpoints are correct behind a proxy.

### Dev wiring

Add to `.mcp.json` in any project (or Claude Desktop's config):

```json
{ "mcpServers": { "anansi": { "type": "http", "url": "http://localhost:5173/api/mcp" } } }
```

In Claude Code, run `/mcp` and pick `anansi` → it walks DCR + browser OAuth automatically. For prod, swap the URL. The MCP client caches the issued client_id and refresh token, so the browser-tab login flow runs once per device.

### Security knobs

- Access tokens: 1h. Refresh: 30d, rotating. New issuance revokes any prior `(user, client)` tokens — one active grant per pair.
- PKCE: S256 only. `plain` is rejected at the metadata level.
- Auth codes: 60s TTL, single-use (atomic `UPDATE … SET consumed_at = now() WHERE consumed_at IS NULL`), bound to PKCE challenge + redirect_uri.
- Redirect URIs: exact string match against DCR-registered list; `http://` only allowed for `localhost`/`127.0.0.1`/`[::1]`; `javascript:` / `data:` / `file:` schemes refused at registration.
- CSRF on `/oauth/authorize/decision`: Origin/Referer header check.
- Rate limits: 5/min/IP on `/oauth/register`, 20/min/IP on `/oauth/token`, 300/min/IP on `/api/mcp`.
- DCR is unauthenticated and publicly accessible — acceptable for a single-user personal app. For multi-tenant deployment, add an admin allow-list before exposing.
- Audit log captures every OAuth state change (never tool calls — too noisy). Token hashes / raw codes are never logged.

## Phone API (/api/v1)

The iPhone app (`ios/`) has its own small REST API instead of driving MCP. Every route file is `src/routes/api.v1.*.ts` and wraps **each** handler in `withApiKey` (`src/server/api/v1.ts`), which rate-limits per IP (600/min, before the key check), resolves `Authorization: Bearer ank_…` through `src/server/services/api-keys.ts`, and turns `AppError`/`ZodError` into `{ "error": { code, message } }` with the matching status. Handlers call the service layer in-process, like the MCP tools; no business rule lives in a route. `surface.test.ts` lists every route as `apikey` and checks one `withApiKey(` per handler.

Keys: created and revoked by the signed-in user in Profile → Devices (`src/server/fn/api-keys.fn.ts`, `DevicesSection.tsx`). A new key is shown once, as text and as a QR code (rendered by `uqr`) of `anansi://connect?server=<origin>&key=<key>`, which the app (or the iPhone camera) opens to connect. At most 20 live keys per user; no expiry; no scopes.

| Route | Methods | Service |
| --- | --- | --- |
| `/api/v1/me` | GET | `auth.me` (id, name, email) |
| `/api/v1/pulse?day=YYYY-MM-DD` | GET | `pulse.get` |
| `/api/v1/weeks/{day}` | GET, POST `{templateId?}` | `weeklySync.getWeeklyRetrospectiveData` / `create` (by `weekOfDay`) |
| `/api/v1/syncs/{id}/items` | POST `{trackingItemId}` | `weeklySync.addItem` |
| `/api/v1/syncs/{id}/order` | PUT `{ids}` | `weeklySync.reorderItems` |
| `/api/v1/sync-items/{id}` | PATCH `{textContent}`, DELETE | `setItemText` / `removeItem` |
| `/api/v1/sync-items/{id}/attachments` | POST (body = the file; `?fileName=&fileType=`; `fileType=video\|audio` is streamed, up to 1 GiB) | `attachments.upload` / `uploadMedia` |
| `/api/v1/attachments/{id}` | GET (the bytes, streamed from the bucket, immutable; one Range honoured), DELETE | `attachments.find` + `file-response.ts` / `remove` |
| `/api/v1/tracking-items` | GET, POST | `trackingItems.list` / `create` |
| `/api/v1/tracking-items/{id}` | PATCH, DELETE | `update` / `remove` |
| `/api/v1/tracking-items/{id}/overlay` | PUT `{overlay}`, DELETE | `setOverlay` |
| `/api/v1/tracking-items/{id}/latest-picture?exclude=` | GET | `latestPicture` (newest image of any week, or null) |
| `/api/v1/tracking-items/{id}/history` | GET | `history` (every week that recorded something, oldest first) |
| `/api/v1/templates` | GET, POST | `syncTemplates.list` / `create` |
| `/api/v1/templates/{id}/items` | PUT `{trackingItemIds}` | `syncTemplates.setItems` |
| `/api/v1/goals` | GET | `goals.list` (id, title, emoji) |
| `/api/v1/goals/board` | GET | `loadGoalsForUser` + `computeGoalProgress` (`src/lib/computation/goal-progress.ts`, the web's engine): each goal with its tasks, own and total progress, importance, values and life chapters |
| `/api/v1/tasks/{id}` | PATCH `{completed}` | `tasks.update` (the phone only ticks tasks) |
| `/api/v1/life` | GET, PUT `{birthDate?, lifeExpectancyYears?}` | `life.overview` / `setSettings` (PUT answers the overview) |
| `/api/v1/life/weeks/{day}` | GET | `life.week` (pictures read at `/api/v1/attachments/{id}`) |
| `/api/v1/life/chapters` | POST | `life.createChapter` |
| `/api/v1/life/chapters/{id}` | PATCH, DELETE | `life.updateChapter` / `removeChapter` |
| `/api/v1/journal?from=&to=&personId=&q=&limit=` | GET | `journal.list` |
| `/api/v1/journal/{day}` | GET (the entry or `null`), PUT `{content?, highlights?}`, DELETE | `journal.get` / `write` / `remove` |
| `/api/v1/journal/{day}/attachments` | POST (body = the file; `?fileName=&fileType=`; `fileType=video\|audio` is streamed, up to 1 GiB) | `journal.uploadAttachment` / `uploadMedia` (read and deleted at `/api/v1/attachments/{id}`) |
| `/api/v1/people` | GET, POST `{name, nickname?}` | `people.list`, cut to id, name, nickname, emoji, `contactId` (the mention picker, Settings → Contacts) / `people.create` (To process) |
| `/api/v1/people/{id}/contact` | POST `{contactId, fields}`, DELETE | `people.syncContact` (answers the merged card) / `unlinkContact` |
| `/api/v1/health/days` | PUT `{days: [{day, ...totals}]}` (1 to 400 days) | `health.saveDays` (each day replaces what the server had) |
| `/api/v1/captures?limit=` | GET (newest first, default 50), POST `{text, questionId?, capturedAt?, clientId?, device?}` | `captures.list` / `create` (answers the capture, routed if that finished within 8 s) |
| `/api/v1/captures/voice?questionId=&capturedAt=&durationMs=&clientId=&clientLog=&device=&transcript=` | POST (body = the audio, `audio/wav` from current builds, any `audio/*` accepted, streamed, up to 200 MB; transcribed on the server, `transcript=` only from old builds) | `captures.createVoice` |
| `/api/v1/captures/{id}` | PATCH `{transcript}` (the user's correction, never overwritten by the server; empty = no words) | `captures.setTranscript` |
| `/api/v1/open-questions` | GET (open ones: id, question, `summary`'s first line) | `openQuestions.list`, for the phone's question picker |

## Landing page

`src/routes/index.tsx` is one argument in five parts: hero with the hand-built Pulse window (`components/landing/AppDemo.tsx`), the web (`Web.tsx`, the Ananse Ntontan mark drawn large with real record kinds and the threads the schema links), Claude as a transcript of real MCP tool calls (`Transcript.tsx`), an FAQ, and the inverted coda. The header comment of each file says what it must stay in step with.

Copy rules, short form: every claim true today and checked against code or the legal pages (anansi is free, with no plans or pricing anywhere; nothing is encrypted at rest); never write a number the app has not computed; never invent quotes or users; no em or en dashes in user-visible strings (the separator is `·`); no exclamation marks, no hype words; the FAQ answers cost, access and privacy plainly and never talks about who runs the server or where. Keep `en.json` and `es.json` in step.

## i18n

EN + ES via i18next. **Translation bundles are code-split per language** — they
were ~55 KB gzipped of eagerly-loaded JSON on every page including the marketing
landing, to display one of the two. Now one locale loads per visit (~18 KB gz).

The load is invisible to the build and loud at runtime, because i18next answers a
missing bundle with the raw key path rather than an error. Three rules keep that
from ever reaching a user:

1. **Never call `i18n.changeLanguage` directly — call `switchLocale(locale)`** from
   `src/i18n/resources.ts`. It loads the chunk first. Switching first renders
   `landing.nav.web` until the fetch lands.
2. **Both render entries await the bundle before rendering.** The server does it in
   `__root`'s loader; the client does it in `src/client.tsx` before `hydrateRoot`
   (the root loader does *not* re-run on hydration, so the client entry is the only
   place that can). **`src/client.tsx` exists for that one await** — delete it and
   hydration paints key paths over correct HTML.
3. **`i18n.init()` is async, and `addResourceBundle` before it settles is silently
   discarded.** `ensureLocaleLoaded` awaits the exported `i18nReady` for this reason.

**The server clones the i18next instance per request** (`Provider.tsx`). i18next's
default export is a module singleton and `changeLanguage` mutates it, so on a
shared server one request's language leaked into the next — a visitor with no
cookie was served `lang="en"` wrapped around Spanish body text. `cloneInstance`
shares the resource store (bundles still load once) and gives each render its own
language. **The client keeps the singleton**: it is what `useTranslation()` hands
to `useLocale` / `LocaleQueryParam`, so cloning there disconnects the picker.

Locale precedence is `?locale=` → cookie → i18next detector (localStorage, then
navigator). The first two are resolved **server-side** in the root loader, so a
shared `/?locale=es` link is server-rendered Spanish. The shell marks that with
`data-locale-explicit` on `<html>`; `src/client.tsx` reads it to know whether it
may apply a stored localStorage preference, which must not override a link the
visitor just followed.

Adding a language: see the checklist at the top of `src/i18n/constants.ts`. The
`loaders` map in `resources.ts` is typed by `Locale`, so step 2 fails the build
until step 3 is done.

Verify with `node scripts/check-i18n.mjs <base-url>` — asserts the rendered
language, zero key paths in the DOM, zero hydration errors, and **exactly one
locale bundle on the wire**. Run it against `pnpm dev` and the built server;
the client entry differs between them.

## SSR shell preferences (theme, sidebar)

Two cookies exist purely so the **server** can render the first paint correctly.
Both store the *resolved* value, not the preference, because the inputs they
depend on — `prefers-color-scheme`, `window.innerWidth` — do not exist on the
server. Storing the answer is what makes it renderable; storing the question
would not help.

| cookie | holds | written by |
|---|---|---|
| `anansi:theme-resolved` | `light` / `dark` | `applyTheme` in `src/lib/theme.ts`, on every resolution change |
| `anansi:sidebar` | `<0\|1>:<width>` | the effect in `AppShell`, on every effective-geometry change |

`getShellPrefs` (`src/server/fn/shell.fn.ts`) reads both plus the locale in **one**
server fn — a route loader runs on the client too, so `getRequestHeader` cannot be
called from a loader body, and two fns would mean two sequential round trips.

The preference itself still lives in `localStorage` (`anansi:theme` holds
`light|dark|system`). The cookie is the render hint; the localStorage key is the
user's choice. They are deliberately different keys holding different things.

Residual: a first-ever visit, or the first load after the OS theme changed while
the user was away, still paints one default frame before the client corrects it
and writes a fresh cookie. A blocking inline `<script>` would close that too, but
that is exactly what was removed from the Next layout — React 19 warns about any
`<script>` in the rendered tree.

> **Never read `localStorage` or `window.*` in a `useState` initializer.** That is
> what made the sidebar jump and the theme flash: the server cannot run it, so SSR
> renders one thing and the client immediately renders another. Seed from a cookie
> the server also saw, and reconcile the genuinely client-only part (viewport
> width) in an effect. `Math.random()` in an initializer is the same bug — it cost
> a hydration mismatch in `GoalModal` the moment the modal became deep-linkable,
> which is why `pickDefaultEmoji` is seeded rather than random.

Verify with `node scripts/check-shell.mjs <base-url>`, which asserts what the
server sent by reading the raw HTML — a check that runs after the page settles
would pass either way, since the client always converges.

## Page layout

Every tab is built from the same few pieces in `src/components/goals/ui.tsx`, so the app reads as one thing. Use them for a new tab rather than hand-rolling a header.

- **`Page`**: the tab's scroll container, one gutter (`px-5 md:px-10`) and one width: `text` (`max-w-4xl`, the default, for reading pages), `page` (`max-w-6xl`, two columns: Pulse), `full` (boards). Boards that manage their own scroll (Tasks board, People board, Objectives) wrap a `ScreenHeader` in `px-5 md:px-10` instead.
- **`ScreenHeader`**: a 30px display title (a `.brand-em` accent inside is the house style), one quiet italic line, actions on the right (stacked under the title on a phone), and `below` for a search field or filters. No eyebrow (the sidebar already says where you are) and no border. A tab's view switch reaches it through `HeaderAccessory` (Tasks and People do this), so it sits with the actions.
- **`Section`**: a small uppercase label with an optional count and action, then content.
- **Lists are rows, not cards.** Rows are separated by `divide-y` hairlines and highlight on hover (`hover:bg-[var(--vellum)]/60`, with `-mx-2 px-2` so the highlight bleeds past the text). Secondary actions (edit, delete, history) appear on hover on desktop (`md:opacity-0 md:group-hover:opacity-100`) and stay visible on touch. Cards are for board columns and the goal graph.
- **Empty fields are quiet.** An empty note is one italic "Add a note…" line, an empty picture strip a small dashed button; no placeholder boxes.
- **Modals dim with `--scrim`**, never `--ink` (which is light in dark mode).
- **Check a change by looking at it**: light and dark, 1440px and 390px. A Playwright script with the system Chromium (`env -u LD_LIBRARY_PATH`, `executablePath` from `nix shell nixpkgs#chromium`) against `vite dev` on a copy of the data is how the November 2026 pass was done. Restart `vite dev` after adding translation keys: its server keeps the old bundles and every page then reports a hydration mismatch.

## Styling (Tailwind v4)

`src/styles/globals.css` is the single entry: `@import 'tailwindcss'`, then the `@source` directives, then the React Flow stylesheet, then ~70 oklch design tokens with `color-mix()`, the `[data-theme="dark"]` overrides and a small `@layer base`. There is no `tailwind.config.ts`, no `postcss.config.cjs`, no autoprefixer (lightningcss handles prefixing), and no `theme.extend` / `@apply` / `theme()` anywhere. Dark mode is a `[data-theme]` attribute, **not** Tailwind's `dark:` variant — there are zero real `dark:` usages in the codebase.

> **The `@source '../components'` and `@source '../routes'` directives are not optional.** v4 discovers classes by scanning outward from the CSS file's own directory, and `globals.css` lives in `src/styles/` while every class lives in a sibling. Delete them and nearly every utility silently vanishes *while the build still succeeds and the pages still render* — just unstyled.

Two v4 preflight changes are restored in the `@layer base` block rather than at ~190 call sites: `cursor: pointer` on non-disabled buttons (v3 preflight had it, v4 dropped it), and `::placeholder { color: var(--ink-4) }` (v3 used gray-400, v4 uses currentColor@50%; `--ink-4` is what this design system actually defines for placeholders). Also renamed during the v4 port: `flex-shrink-0` → `shrink-0` (the old name emits nothing in v4), `backdrop-blur-sm` → `backdrop-blur-xs` (the scale shifted, so the old name now means 2× the blur), `outline-none` → `outline-hidden` (v4's `outline-none` is `outline-style: none`; `outline-hidden` preserves v3's forced-colors-friendly transparent outline).

## Package registry

Every dependency resolves through the self-hosted **Verdaccio** at `https://verdaccio.toscanini.me/`. It is declared once, as `registry:` in `pnpm-workspace.yaml`, so local dev and the box's image build share a single gate — no environment can opt out, and there is **no fallback to npmjs anywhere**. A gate that silently routes around itself is not a gate.

What it provides: one chokepoint every app's dependencies flow through, private packages served alongside public ones, and independence from npmjs outages, unpublishes and yanked versions.

> **It is a cache, not a filter.** Verdaccio proxies npmjs transparently and vets nothing — a malicious package passes straight through. It becomes a security control only once configured as one (publish auth, package allow-lists). The protection against a *tampered mirror* is the lockfile, not the proxy: pnpm verifies every tarball against the integrity hash pinned in `pnpm-lock.yaml`, so even a fully compromised Verdaccio cannot swap the contents of a locked dependency. This repo's actual supply-chain defenses remain the cooldown below, `allowBuilds`, and `--frozen-lockfile`.

The lockfile is **registry-agnostic** — lockfile v9 records integrity hashes and no tarball URLs — so pointing at a different registry needs no lockfile change and produces a byte-identical install or fails on the hash.

**Failure mode to recognise.** When Verdaccio's uplink to npmjs is down it keeps answering `GET /`, `/-/ping` and every already-cached package with `200`, while returning `500 {"error":"uplink is offline"}` for anything it must fetch, and sometimes a hard `404` for a package npmjs serves fine. So the proxy looks healthy from a browser while installs collapse — only a real install of an uncached package is an honest probe. Persistent 404s can be a poisoned negative cache entry; delete that package's directory from Verdaccio's storage so it refetches.

Emergency override, for an outage where a build must ship anyway — deliberately manual, nothing automatic reaches for it:

```bash
pnpm install --config.registry=https://registry.npmjs.org/   # one command, locally
```

**`--config.registry` is the only spelling that works.** pnpm silently ignores
`npm_config_registry` / `NPM_CONFIG_REGISTRY`, so setting either resolves from
npmjs while looking correct — the same class of silent-fallback bug as the
`viteReact({ babel })` note above. There is no override for the box's build:
the gate is `pnpm-workspace.yaml`, which the build reads from the repo, so an
emergency that must ship goes through a commit like everything else.

## Supply-chain cooldown

`pnpm-workspace.yaml` sets `minimumReleaseAge: 10080` — no package version published in the last 7 days may be used. It is enforced **at every install, including `--frozen-lockfile`**, which re-verifies all lockfile entries; a lockfile written with the cooldown off will fail the box's image build even though nothing is being resolved.

The cooldown reads publish dates from the registry's packument, so it depends on Verdaccio proxying the `time` field through intact — it does (verified). A proxy that stripped `time` would break every install.

Adding a dependency:

```bash
# comment out minimumReleaseAge in pnpm-workspace.yaml
pnpm add <pkg>
# restore minimumReleaseAge
pnpm install --frozen-lockfile   # ← the step that catches a too-young TRANSITIVE dep
```

That last command is the one that matters, and it fails more often than the `pnpm add` does. When it names a transitive dependency, pin it under `overrides:` in `pnpm-workspace.yaml` with a comment saying when the pin can be deleted — and note that the policy check runs *before* resolution, so landing the pin needs one more install with the cooldown commented out. `pnpm dlx` from this repo needs `--config.minimum-release-age=0`.

## Post-change verification (required for every non-trivial change)

After any meaningful change — schema, route, component, refactor — run the whole set and **fix every warning and error before declaring the work done**.

```bash
pnpm format           # Prettier, formats in place
pnpm lint             # ESLint — must end with zero warnings AND zero errors
pnpm typecheck        # tsr generate && tsc --noEmit
pnpm check:mcp-tools  # MCP catalog vs .golden/mcp-tools.json — must be zero diff
pnpm test             # node's runner (via tsx) for our tests, then vitest for src/server/object-store.test.ts alone
pnpm build            # vite build (client + SSR + nitro)
```

`pnpm ci` is five of those six in their check form — `format:check`, `lint`,
`typecheck`, `test`, `check:mcp-tools` — plus `check:bundle`, and the box runs exactly
that inside the image build on every push to `main`, after the build step. A
failure there fails the build, so nothing ships past them.
`check:mcp-tools` needs no server, database or token — it builds the MCP server
in-process and drives a real client over an in-memory transport, so it is seconds.

**`check-fonts.mjs` and `check-i18n.mjs` are not automated today.** They lived
only in the deleted GitHub Actions workflow, and nothing runs them now: both
need a booted server and a Playwright chromium, and the image build has neither.
They still guard failures that are invisible to a build — a wrong
font family silently renders the app in `Georgia`, a missing i18n bundle
silently renders raw key paths, both at HTTP 200 — so run them by hand against
a built server (neither needs a database; boot against a deliberately
unreachable `DATABASE_URL`) after touching fonts or translations.

`check-shell.mjs` is not automated either, and never was: it signs in and loads
`/app`, so it needs a real Postgres and a seeded user. Run it locally against
`pnpm dev` or a built server.

Rules:
- Zero is the only acceptable count. Don't ship "just one warning" — they compound and get ignored.
- Fix the root cause rather than disabling a rule. `eslint-disable` comments need a one-line justification and should be rare.
- **Do not run `pnpm typecheck` while `pnpm dev` is running.** Both generate `routeTree.gen.ts`; racing them puts the dev server into an endless reload loop that looks like an app bug.

> **A green `pnpm build` is not evidence that the app runs.** Three separate defects during the migration passed `vite build` and failed on the first real request: `import 'server-only'` (500 on every SSR pass), a mis-registered server-function id (`Invalid server function ID`, only at call time), and a dnd-kit hydration mismatch. **Exercise changes in `pnpm dev` from a real browser**, and include *client-side* navigation — a hard reload runs loaders on the server where a server fn is a direct call, so only client-side navigation tests the RPC path.

`.golden/` holds the pre-migration oracle and is the reference for anything that must not drift: the `tools/list` JSON (130 tools since the Life tab), both `.well-known` documents, the MCP 401 response (which doubles as the security-header baseline), and 29 screenshots. `.golden/README.md` documents the diff procedure, the one deliberate re-baseline (zod 4), and its known false positives (`objectives-*` always differ — React Flow animates its dashed edges).

## Infrastructure

- **`start.mjs`** is the container entry: apply Drizzle migrations, then `import('./.output/server/index.mjs')` (Nitro's bundle listens on import and reads `PORT`/`HOST`). It preflights `DATABASE_URL`, `AUTH_SECRET` and the bucket's five `S3_*` variables and exits 1 if any is missing. **`MIGRATE_ONLY=1` short-circuits before the server starts and exits 0** — that is a hard external contract, used as a NixOS `ExecStartPre`. Do not split this into a separate migration container.
- **`railpack.json`** is the WHOLE build definition — there is no Dockerfile. `provider: node` + `.tool-versions` pick the toolchain; `steps.build` extends Railpack's own build step; `deploy.inputs` is the complete list of what the runtime image contains — the mise runtime, `/app/.output` (which carries the S3 SDK inside Nitro's server bundle), `start.mjs`, the Drizzle migrations, and the bare `node_modules/drizzle-orm` + `node_modules/postgres` that `start.mjs` imports. Nothing else ships: an image that needs another file needs another `deploy.inputs` entry, not a copy step. Rolling a build definition back is `git revert` of the commit that changed it.
  - The registry is **not** named here either: `pnpm-workspace.yaml` is in the build context and pins `registry:`, so the box's build inherits the same gate as local dev. See "Package registry" for the emergency override and for why `--config.registry` is the only spelling pnpm honours.
  - There is **no `HEALTHCHECK`** in a Railpack image, so nothing container-side round-trips `SELECT 1` any more. `/api/healthz` still exists and is what gatus probes from outside; a green systemd unit has never meant a live container here.
- **`railpack.json`'s `exclude`** is the build-context filter, in `.dockerignore` syntax with `!` negation — Railpack read `.dockerignore` and merged it into this same field, so folding the file in changed nothing except leaving exactly one list. Two entries carry real history: the `*.png` exclusion is written `/*.png`, anchored to the context root, because a bare `*.png` matches at every depth and would silently drop `public/icon.png` and `public/apple-icon.png`, breaking the favicon with no error anywhere; and **`.golden/` is deliberately NOT excluded** — `pnpm ci` runs `check:mcp-tools`, which reads `.golden/mcp-tool-names.tsv` as its oracle, and the checks run against this same context. Excluding something the build or the checks need breaks them; excluding something only the image does not need buys nothing, because `deploy.inputs` already decides that.
- **Security headers** — the six headers that used to be `next.config.js`'s `headers()` now live in `src/lib/security-headers.ts` and are applied by a global **request** middleware in `src/start.ts`. Request middleware wraps every request Start handles — pages, server functions, server routes, redirects, 404s — which is what `source: '/:path*'` meant. Nitro `routeRules` would only exist in the built output and silently vanish under `vite dev`. (The one gap: a server function that *throws* produces Start's own 500 outside this middleware, so that response has no headers.)
- **Build** — the box builds this repo; there are no `.github/workflows` files and no `REGISTRY_PASSWORD` secret. On every push to `main` daedalus's GitHub App builds the image with rootless BuildKit + Railpack from `railpack.json`, running `pnpm ci` (format:check → lint → typecheck → test → check:mcp-tools → check:bundle) inside that build, and pushes `sha-<sha>` and `latest` to the box's own zot registry (`registry.toscanini.me/anansi`). `app-anansi-deploy.timer` sees the new digest and restarts the container — live in ~2 minutes, and nothing leaves the network. The result shows up on GitHub as a check run named `daedalus` plus a Deployment.
  - The build reads no env vars: `src/lib/env.ts` validates when the server first imports it, which `vite build` never does, so `railpack.json` declares no `secrets` and the build needs no placeholders. All that matters is a runnable image listening on 3000.
  - Dependencies resolve through the self-hosted **Verdaccio** and there is **no fallback to npmjs** — see "Package registry" below. Verdaccio being unreachable fails the build, by design.
  - To verify a change to the build definition: `pnpm ci` locally for the checks, and for a **real** image without shipping it, set the app's publish mode to *Candidate* in daedalus and press *Build now* — same Railpack build, pushed as `candidate-<sha>`, deployed nowhere.

## Database migrations

Drizzle migrations live in `src/lib/data/db/migrations/`. `0000_perpetual_scream.sql` is the squashed 23-migration history; `0001`–`0022` came after it (`0003_files_data_nullable` and `0004_drop_files_data` retired `files.data` when the bytes moved to the bucket; `0007_ticktick` added the TickTick tables; `0008_weeks_start_sunday` is data only, see "Weekly retrospectives"; `0009_self_knowledge` added `values.interpretation`, the open-question tables and `personality_results`; `0010_tracking_photos_blocks_health` added `tracking_items.photos_per_week` and `.health_metric`, `sync_item_blocks` and `health_days`; `0011_open_question_summary` added `open_questions.summary` and `.summary_updated_at`; `0012_captures` added `captures`; `0013_capture_transcripts` added the server-transcription columns, marking old voice notes with words `done`/`phone` and those without `pending`; `0014_capture_list` added `ticktick_connections.capture_project_id` and `.capture_project_name`; `0015_capture_client_id` added `captures.client_id` and its unique index; `0016_capture_device_log` added `captures.device_log`; `0017_capture_tidy_terms` added `captures.heard`, `.title`, `.notes`, `.tidied_at`, `.tidy_error` and `.ticktick_list_name` (filled for the captures already sent) and the `capture_terms` table; `0018_capture_device` added `captures.device`, setting `iphone` on every phone capture before it; `0019_life` added `users.birth_date` and `.life_expectancy_years` and the four Life tables; `0020_capture_ticktick_state` added `captures.ticktick_state` (set `open` for every capture already in TickTick) and `.ticktick_checked_at`; `0021_journal_meta` added `journal_entries.meta`, `attachments.meta` and `journal_mentions.tagged`; `0022_people_contact` added `people.nickname`, `.contact` and `.contact_link`).

1. **One migration per PR.** Schema changes land as a single consolidated file, not a chain of fixups. Reviewers shouldn't replay your iteration history; squashing after the fact is a merge-conflict magnet.
2. **If you change schema during a PR and the previous migration isn't committed yet, roll it back before regenerating:**
   - Manually reverse in Postgres (`DROP TABLE`, `ALTER TABLE DROP COLUMN`, …) and delete the row from `drizzle.__drizzle_migrations` (match on `hash`, not `id`).
   - Delete the uncommitted `.sql` + `meta/NNNN_snapshot.json` and remove the matching `entries[]` item from `meta/_journal.json`.
   - Edit `schema.ts`, then `pnpm db:generate` to produce a single fresh migration.
   - `pnpm db:migrate` to apply.
   - **Do not** use `pnpm db:push` during this workflow — it's interactive and touches unrelated foreign keys.

## Maintenance

**This file is the single source of truth.** Update it on the same commit as any change to: schema, service/endpoint surface, file structure, features, tech stack, auth, file storage, routing, or major UI restructuring. Out-of-date docs are worse than no docs — a future agent will trust the wrong fact and break something.


---

_Single source of truth for Anansi's architecture, features, and implementation._
