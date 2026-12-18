# Groupdesk

A shared inbox for mail sent to a Google Group. Gmail pushes changes to
Pub/Sub, this app turns them into tickets, and agents reply from the portal
with threading that lands correctly in the requester's inbox.

![The ticket list](docs/screenshots/tickets.png)

It was built for a school's tech team, so a few defaults lean that way (reply
targets count school hours), but nothing depends on it being a school.

- Tickets from group mail, with forwards and group-rewritten senders resolved
  to the real requester
- Rich replies sent as the group, threaded by headers and by a `[TICKET: #1234]`
  subject tag
- Assignment (multiple agents), teams, tags, priorities P0–P3, stars, notes with
  @mentions, merge, spam blocking, saved views
- Reply-target (SLA) tracking, reports, weekly digest email, satisfaction survey
- Templates with variables, keyboard shortcuts, live refresh, collision detection

## Stack

| Piece | Choice |
| --- | --- |
| Framework | Next.js 16 App Router, React 19, TypeScript |
| Database | Neon Postgres via Drizzle (`drizzle-orm/neon-serverless`, pooled URL) |
| Styling | Tailwind v4, shadcn-style components in `src/components/ui` |
| Hosting | Cloudflare Workers via [OpenNext](https://opennext.js.org/cloudflare) (`wrangler.jsonc`, `worker.ts`) |
| Attachments | Cloudflare R2 (`ATTACHMENTS` binding) |
| Login | Any OpenID Connect provider (`src/lib/oidc.ts`); session checked in `src/proxy.ts` |
| Mail | `@googleapis/gmail`, `postal-mime` to parse, `mimetext` to compose |

## Using it

![A ticket: the email thread with an internal note and activity, and the side panel with status, assignees and the requester's other tickets](docs/screenshots/ticket.png)

### Ticket statuses

| Status | Meaning | How it gets there |
| --- | --- | --- |
| **Open** | Waiting on us | New mail, or the requester writes back on any other status |
| **Pending** | Waiting on the requester | Replying to an open ticket |
| **Solved** | Done | By hand, or auto-solved after `AUTO_SOLVE_DAYS` pending with no reply |
| **Closed** | Not a request (notifications, spam, merged tickets) | By hand, by merging or marking as spam, or new mail from a blocked sender. Never on a timer; left out of reports |

A reply from the requester reopens the ticket whatever its status, as long as
it's the newest email on it. Older mail that arrives late (from a catch-up or
backfill) never changes the status.

### Agents and admins

There are two roles. **Agents** work tickets, write templates and can mark
senders as spam. **Admins** also manage agents, teams and tags, unblock
senders, refresh directory photos, and see reports. Only the admin whose
address is `GMAIL_MAILBOX` can connect or reconnect Gmail.

Add people at **Admin → Agents**. They sign in with your identity provider,
so they need an account there too. Anyone who signs in without being an active
agent is refused. Deactivating an agent keeps their name on past tickets.

### Keyboard shortcuts

Press `?` anywhere for the full list.

| Where | Keys |
| --- | --- |
| Anywhere | `/` search · `⇧C` new message · `g` then `u` / `m` / `n` / `s` / `a` for Unsolved, Mine, Unassigned, Starred, All |
| Ticket list | `j` / `k` move · `Enter` open · `s` star · `i` assign to me · `x` select (`⇧X` range), then `a` `p` `c` `t` `m` to assign, prioritise, change status, tag or move team |
| Ticket | `r` reply · `n` note · `⌘Enter` send · `e` solve · `a` `p` `c` `t` `m` as above · `j` / `k` next and previous ticket · `u` or `Esc` back |

## How mail becomes a ticket

```mermaid
flowchart TD
  gmail["Gmail<br/>(connected mailbox)"] -->|users.watch| topic["Pub/Sub topic"]
  topic -->|"push (OIDC)"| push
  subgraph push["POST /api/gmail/push"]
    direction TB
    verify["Verify the OIDC token"] --> lock["SELECT … FOR UPDATE on gmail_sync"]
    lock --> history["history.list from OUR stored cursor"]
    history --> fetch["messages.get(format: raw) → postal-mime"]
    fetch --> ingest["ingest → tickets / messages / events"]
  end
```

Two things make this safe to retry:

- **Idempotence.** `messages.gmail_message_id` is unique, so a redelivered push
  is a no-op. The handler returns 500 on failure specifically so Pub/Sub retries.
- **Our cursor, not theirs.** The `historyId` in the notification is treated as
  a signal only. We always resume from `gmail_sync.last_history_id`, so a
  notification that arrives out of order or gets dropped costs nothing.

If `history.list` returns 404 the stored cursor has aged out (Gmail keeps about
a week). The sync falls back to `messages.list` with `newer_than:7d` and
re-anchors on the mailbox's current `historyId`. Dedupe makes that cheap.

`/api/cron/gmail-reconcile` runs the identical sync on a timer. Pushes give
speed; the cron gives the guarantee that a dropped push costs minutes rather
than a lost ticket.

## Setup

### Requirements

- Node.js 20.9 or newer, and pnpm 11 (`corepack enable` gets you the version
  pinned in `package.json`)
- A Google Workspace domain where you can create a Google Group and an
  Internal OAuth app
- A Google Cloud project (Gmail API, Pub/Sub)
- A Neon Postgres database
- A Cloudflare account for hosting (Workers), cron (Cron Triggers) and
  attachment storage (R2)
- An OpenID Connect identity provider for sign-in (Google, Microsoft Entra ID,
  Okta, Auth0, Keycloak or your own)

You need a Google Workspace domain with a Google Group for requesters to write
to, and one mailbox in that domain that receives the group's mail. Every
variable mentioned below is described in `.env.example`.

### 1. Google Cloud

1. Create a project and enable the **Gmail API**, **Cloud Pub/Sub API** and
   **People API** (the last one is for directory profile photos).
2. OAuth consent screen: **Internal**. An External app left in Testing has its
   refresh tokens expire after 7 days. The app asks for `gmail.readonly`,
   `gmail.send` and `directory.readonly`.
3. Create a **Web application** OAuth client with these redirect URIs, and put
   its ID and secret in `GOOGLE_CLIENT_ID` / `GOOGLE_CLIENT_SECRET`:
   - `https://<your domain>/api/admin/gmail/callback`
   - `http://localhost:3000/api/admin/gmail/callback`
4. Create a Pub/Sub topic (`GMAIL_PUBSUB_TOPIC`, e.g.
   `projects/<project>/topics/gmail-tickets`) and grant
   `gmail-api-push@system.gserviceaccount.com` the **Pub/Sub Publisher** role
   on it.
5. Create a service account for push authentication (`GMAIL_PUSH_SA_EMAIL`).
   It needs no roles of its own.
6. Create a **push** subscription on the topic: endpoint
   `https://<your domain>/api/gmail/push`, authentication on, using that
   service account, audience equal to `GMAIL_PUSH_AUDIENCE` (defaults to the
   endpoint URL). A dead-letter topic is a good idea.

### 2. Gmail

Every email that arrives in the mailbox you'll connect (`GMAIL_MAILBOX`)
becomes a ticket, wherever Gmail files it. Mail the mailbox sends itself,
drafts, spam and trash are left out. The watch covers the whole mailbox, so
use a mailbox dedicated to the help desk rather than someone's personal one.

To send replies as the group, add `GROUP_EMAIL` as a verified alias in that
mailbox: Gmail Settings → Accounts → "Send mail as". `/admin/gmail` shows
whether it is. Until then Gmail sends from the mailbox itself.

### 3. Run it locally

#### Without any accounts: `pnpm dev:local`

`pnpm dev:local` runs the whole app, mail included, with no database, Google
or Cloudflare account. It starts a throwaway Postgres
([embedded-postgres](https://github.com/leinelissen/embedded-postgres)),
migrates and seeds it, starts a fake Google (`scripts/fake-google.ts`), and runs
`next dev` signed in as `admin@example.org` (or `SEED_ADMIN_EMAIL`).
Everything is discarded when it stops.

The fake Google implements the OAuth flow, the Gmail API calls the app makes
and the directory lookup. Its **mail viewer** at http://localhost:54340 lets
you act as anyone:

1. Open `/admin/gmail` → **Connect Gmail** → **Allow**. (Sign in as another
   address to see the app refuse it.) Then **Renew watch**.
2. In the viewer, pick a requester and send mail to `help@example.org`, with
   attachments if you like. It lands in the mailbox and the app syncs at
   once, as if a Pub/Sub push had arrived.
3. Reply from the portal; the reply shows up in the requester's inbox in the
   viewer. Reply from there to test threading, and so on.
4. Notices (assignment, @mentions, replies on your ticket), satisfaction
   surveys, digests and alerts all arrive in the recipient's inbox in the
   viewer. Survey links open the app.
5. The viewer's header switches the "Send mail as" alias between verified,
   pending and missing, and turns on Google Groups' DMARC rewrite
   (`From: "Name via help"`), to test sender detection.
6. Its sidebar runs the scheduled jobs: watch renewal, catch-up sync, the
   daily auto-solve and a forced weekly digest.

For scripts, `POST http://localhost:54340/_fake/send` takes JSON
(`from`, `fromName`, `to`, `cc`, `subject`, `text`, `html`, `inReplyTo`,
`references`, `attachments: [{filename, contentType, base64}]`, and `date` to
backdate mail for a backfill test), and `GET /_fake/messages?for=<address>`
lists what that address received.

Not covered: the Pub/Sub push endpoint itself (`/api/gmail/push`), which only
accepts tokens signed by Google. Set `LOCAL_REAL_GOOGLE=1` with real Google
values in `.env.local` to use real Google with the throwaway database instead.

#### Against real services

```bash
pnpm install
cp .env.example .env.local
```

Fill in the Google and Gmail values above, plus at minimum:

- `DATABASE_URL`: a Neon **pooled** connection string (host contains `-pooler`)
- `TOKEN_ENC_KEY` and `CRON_SECRET`: generate them with the commands in `.env.example`
- `DEV_BYPASS_EMAIL`: your address; stands in for sign-in locally
- `SEED_ADMIN_EMAIL`: same address, for the seed script

```bash
pnpm db:migrate      # creates the schema and the ticket-number sequence
pnpm db:seed         # adds starter teams and tags; creates the admin if
                     # SEED_ADMIN_EMAIL is set
pnpm db:verify       # prints the tables, enums, constraints and row counts
pnpm dev
```

`db:seed` is safe to re-run: every insert is `on conflict do nothing`.

Then visit `/admin/gmail` and press **Connect Gmail**, signed in as
`GMAIL_MAILBOX`. From there:

1. `pnpm gmail:sync` runs the ingest pipeline against real group mail without
   any watch or push involved. Run it repeatedly and read the tickets it
   creates. `pnpm test:ingest` covers the header parsing offline.
2. `pnpm gmail:watch` (or the button on `/admin/gmail`) registers the watch.
   Pushes need a public URL, so this part is easiest to check once deployed.
3. `pnpm gmail:backfill` (or the Backfill card) imports past group mail. Those
   tickets are marked `imported` and left out of reports by default.

### 4. Deploy (Cloudflare Workers)

The app runs as a single Worker built with the OpenNext adapter. Attachments
go to R2 and the scheduled jobs run as Cron Triggers.

1. Sign in and create the attachment bucket (once):

   ```bash
   pnpm wrangler login
   pnpm wrangler r2 bucket create groupdesk-attachments
   ```

   To use another Worker or bucket name, change `name`, the
   `WORKER_SELF_REFERENCE` service and `bucket_name` in `wrangler.jsonc`.
2. Set the runtime variables as Worker secrets, one per variable from
   `.env.example` (everything except the `NEXT_PUBLIC_*` and local-only ones):

   ```bash
   pnpm wrangler secret put DATABASE_URL
   pnpm wrangler secret put APP_URL        # the public URL, e.g. https://batcave.college-prep.org
   # ...GOOGLE_*, GMAIL_*, GROUP_EMAIL, TOKEN_ENC_KEY, CRON_SECRET, OIDC_*, SESSION_SECRET, alerts
   ```

   Or use `pnpm wrangler secret bulk .env.production` to load a whole file
   (never commit it).
3. `NEXT_PUBLIC_*` values are baked in at build time, so put them in `.env`
   or `.env.production` on the machine that runs the build, or in the build
   variables if you deploy with Workers Builds. Rebuild after changing them.
4. Deploy:

   ```bash
   pnpm cf:deploy  # db:migrate, then opennextjs-cloudflare build + deploy
   ```

   `db:migrate` reads `DATABASE_URL` from `.env.local`/`.env`, so schema
   changes ship with the deploy. `pnpm cf:preview` builds and runs the Worker
   locally in workerd (put local secrets in `.dev.vars`).
5. Set `APP_URL` to the Worker's public URL (or attach a custom domain in the
   Cloudflare dashboard and use that), and keep `GMAIL_PUSH_AUDIENCE`
   identical to the push subscription's audience.
6. Register the app with your identity provider, with the redirect URI
   `https://<your domain>/api/auth/callback`, and set `OIDC_ISSUER`,
   `OIDC_CLIENT_ID`, `OIDC_CLIENT_SECRET` and `SESSION_SECRET`.

**Limits.** Workers have no `maxDuration`. The long admin jobs (backfill,
people sync) are CPU-bound in bursts, so on the Workers Paid plan uncomment
`limits.cpu_ms` in `wrangler.jsonc`. The free plan caps CPU time per request
and may cut those jobs short.

### Custom domain

Production is served at `https://batcave.college-prep.org`. That domain's DNS
is at GoDaddy, not Cloudflare, so it reaches the Worker through **Cloudflare
for SaaS** on a second domain that is on Cloudflare (`cpscampus.org`):

- **cpscampus.org (Cloudflare):** a proxied `AAAA origin → 100::` record,
  set as the fallback origin under **SSL/TLS → Custom Hostnames**, with
  `batcave.college-prep.org` added there as a custom hostname.
- **college-prep.org (GoDaddy):** `CNAME batcave → origin.cpscampus.org`,
  plus the TXT record Cloudflare shows for the custom hostname.
- **wrangler.jsonc:** a route for `batcave.college-prep.org/*` on the
  `cpscampus.org` zone. `workers_dev` stays on so links in emails sent before
  the move keep working.
- **APP_URL** is `https://batcave.college-prep.org`. The Google OAuth client
  lists `/api/auth/callback` and `/api/admin/gmail/callback` on that domain
  as redirect URIs, and the Pub/Sub push subscription posts to
  `/api/gmail/push` on it, with the same URL as its audience.

## Replies, photos and search

- **Sender.** Replies go out as `Agent Name <GROUP_EMAIL>` with the subject
  `[TICKET: #1234] Original subject`, signed with `NEXT_PUBLIC_TEAM_NAME`.
  `NEXT_PUBLIC_TICKET_TAG` sets the word in the tag.
- **Threading.** Incoming mail whose subject carries the tag joins that ticket
  even without In-Reply-To/References.
- **Profile photos** come from the Google Workspace directory (People API,
  `directory.readonly`), cached in `people` for a week; anyone outside the
  directory gets initials. A ticket tagged **VIP** shows a crown next to the
  requester's name.
- **Templates** live at `/templates`, shared by the whole team. Type `/` in any
  reply to insert one; `{{first_name}}`, `{{ticket_number}}`, `{{agent_name}}`
  and friends are filled in, with `{{first_name|there}}` as a fallback form.
- **Reports** (`/admin/reports`, admins) leave out tickets marked `imported`
  (created by the backfill) unless asked to include them.
- **Reply targets (SLA)** are in school hours, Mon–Fri 8am–4pm in
  `NEXT_PUBLIC_TIME_ZONE` (`NEXT_PUBLIC_SCHOOL_HOURS="08:00-16:00"` to change):
  P0 2h, P1 4h, P2 or none 1 school day, P3 2 school days, counted from the
  requester's first unanswered email on an open ticket. Holidays aren't modelled.
- **Notifications** email an agent when they're assigned, when a requester
  replies on their ticket, or when they're @mentioned in a note. Each agent
  can switch them off from the avatar menu. Subjects carry `[<app name> notice]`;
  replies to them are ignored.
- **Satisfaction survey.** Solving a ticket emails the requester a 👍/👎 link.
  Admins turn this on or off under **Admin → Settings** (`CSAT_DISABLED=1`
  turns it off regardless); it can always be sent from the ticket's ⋯ menu.
- **Merge** (ticket ⋯ menu) moves one ticket's emails, notes, tags and
  assignees into another; the old number redirects. To merge several at once,
  select them in the list and choose **Merge** (`⇧M`) in the bulk bar, then
  pick the ticket to keep. **Mark as spam** closes it
  and blocks the sender (new mail from them arrives closed); unblock at
  `/admin/spam`. **Delete ticket** (admins only) permanently removes the
  ticket with its emails, notes, activity and attachment files; the emails
  stay in Gmail, so a backfill that covers them would import them again.
- **Signatures**: each agent writes their own HTML signature under
  Settings (avatar menu), with a live preview; admins can also set one from
  the Agents page. Replies end with it; with none set, they end with
  the default name-and-team block. Scripts and forms are
  stripped. "Insert image" (or paste/drop into the box) uploads a logo to R2
  under `signatures/`; replies carry it as an inline attachment, so
  recipients see it without loading remote images.
- **Themes**: each agent picks their own from the avatar menu (Simple,
  Simple Dark or Campfire); it's saved to their account. To add a theme, list
  it in `src/lib/themes.ts` and give it a `[data-theme="…"]` colour block in
  `src/app/globals.css`. A theme can also show artwork along the bottom of the
  portal: put the image in `public/themes/` and style `.theme-footer` for it,
  as Campfire does.
- **Saved views**: filters and sort live in the URL; "Save view" stores the
  current one in your sidebar.
- **Search** is fuzzy (`pg_trgm`, enabled by migration 0001): typo-tolerant on
  subject and requester, plus exact text in message bodies and `#1234`.

![Reports: volume, response and resolve times, reply-target and satisfaction rates, by team](docs/screenshots/reports.png)

![Templates: the shared library, with variables to insert](docs/screenshots/templates.png)

## Task Manager

The **Tickets / Tasks** switch in the header opens the Task Manager at
`/tasks`. Its sidebar has three filters (**My Tasks**, **All Tasks**,
**Unassigned**) and your **Projects**.

- **Tasks** have a title, description, assignee (any agent) and due date.
  Click one to open it in the side panel; every field saves as you change it.
  Tasks can have **subtasks** (one level), each with its own assignee and
  due date.
- **My Tasks** lists everything assigned to you, in every project, grouped
  into Overdue, Today, Next 7 days, Later and No due date. A task added there
  is assigned to you and belongs to no project.
- **All Tasks** lists every task you can see (subtasks show as progress on
  their parent); **Unassigned** narrows that to tasks nobody has taken yet.
  Both have the same due-date groups and a Completed tab.
- **Filters**: every list has a filter bar (assignee, project, due date,
  search, include subtasks). Changes live in the URL; **Save as filter**
  keeps the combination under **Filters** in your sidebar, with its open
  count. On a saved filter, change the bar and **Update** it, or **Save as
  new**; rename it from its title, and rename, reorder or delete it from the
  ⋯ menu beside it in the sidebar. Saved filters are per agent
  (`task_filters`), and only ever show tasks you can see.
- **Projects** have a title, description and **members**. Only members can
  see a project and its tasks, and only members can be assigned its tasks.
  Whoever creates a project is its first member, and a project always keeps
  at least one. Within a project, tasks can be grouped into **sections**,
  which can be renamed, reordered and deleted (deleting one keeps its tasks).
- A task in no project is visible to the agent who created it and the agent
  it's assigned to.

The rules live in `src/lib/tasks.ts` (reads) and `src/lib/actions/tasks.ts`
(writes); admins have no extra access to projects they aren't members of.

## Crons and catch-up

`wrangler.jsonc` declares Cron Triggers, and `worker.ts` maps each one to its
`/api/cron/*` route, called in-process with `CRON_SECRET`. `/api/cron/gmail-watch`
(watch renewal) runs daily and `/api/cron/gmail-reconcile` (catch-up sync)
runs every 10 minutes. The portal's 5-second poll also runs the same sync
whenever nothing has synced for 5 minutes, so dropped pushes are picked up
quickly while anyone has the portal open.

To fire a trigger by hand, run `pnpm wrangler tail` and call the route with
`Authorization: Bearer $CRON_SECRET`, or press the trigger in the dashboard.

Two more scheduled jobs:

- `/api/cron/daily` auto-solves tickets left **pending** (waiting on the
  requester) with no reply for `AUTO_SOLVE_DAYS` (default 7). A reply from
  the requester moves a pending ticket back to open, so only true silence
  counts. Closed is for non-requests (notifications, spam) and is never set
  automatically; reports leave closed tickets out.
- `/api/cron/digest` and `/api/cron/digest-winter` email every active agent
  their weekly digest at 4pm Friday in `NEXT_PUBLIC_TIME_ZONE`. Cron Triggers
  are UTC with no DST, so both fire and only the one landing at 4pm local sends.
  The schedules in `wrangler.jsonc` (and `worker.ts`) are set for US Pacific;
  move them for another zone. Replies to the digest are ignored by ingest. Admins can send
  themselves a preview from `/admin/reports`.

When a watch renewal, catch-up sync or digest fails, the app sends an alert to
`SLACK_WEBHOOK_URL` and/or `ALERT_EMAIL_TO` if either is set. Otherwise the
failure only shows up in the server log.

## Security notes

- **Email HTML is untrusted.** Message bodies render inside an iframe with an
  empty `sandbox` attribute: no scripts, no same-origin, no forms. See
  `src/components/message-body.tsx`.
- **Refresh tokens are encrypted at rest** with AES-256-GCM under
  `TOKEN_ENC_KEY` (`src/lib/crypto.ts`), not stored in plaintext.
- **Two independent gates.** Your identity provider decides who can sign in;
  the `agents` table decides who the app will act for. Deactivating an agent
  takes effect on their next request.
- **Sign-in** uses the authorization code flow with PKCE, a nonce and a
  one-time state, and verifies the ID token against the provider's published
  keys. The app then keeps its own signed, HTTP-only session cookie for 12
  hours.
- **One mailbox.** Only `GMAIL_MAILBOX` can be connected, and only that agent
  (as an admin) can manage the connection.

To report a vulnerability, please use GitHub's private vulnerability reporting
on this repository rather than a public issue.

## Data model

All tables are defined in `src/db/schema.ts`. The migrations in `drizzle/`
are generated from it with `pnpm db:generate`.

| Table | Holds |
| --- | --- |
| `tickets` | Number (from a sequence), subject, requester, status, priority, team, Gmail thread, and whether it came from the backfill |
| `messages` | Every email in and out, plus internal notes, with Gmail and RFC 822 ids for threading; `gmail_message_id` is unique |
| `attachments` | Files in R2 (`blob_url` holds the object key), with Content-IDs so inline images render in place |
| `events` | The activity log on each ticket: status, assignment, tags, merges, survey results |
| `agents`, `teams`, `agent_teams` | Who can sign in, their role, and team membership |
| `tags`, `ticket_tags`, `ticket_assignees`, `ticket_stars` | Tags, multiple assignees, and per-agent stars |
| `templates`, `saved_views` | Shared reply templates and per-agent saved filters |
| `csat_surveys` | One row per survey email; its token is the requester's only credential |
| `people` | Cached names and photos from the directory, refreshed weekly |
| `ticket_presence` | Who has a ticket open or is typing (unlogged, disposable) |
| `blocked_senders` | Senders marked as spam |
| `gmail_sync` | The connected mailbox, encrypted refresh token, watch expiry and history cursor |
| `signature_images` | Images agents put in their signatures, stored in R2 under `signatures/` |
| `projects`, `project_members`, `project_sections`, `tasks` | The Task Manager: projects and who can see them, their sections, and tasks (with `parent_id` for subtasks) |
| `task_filters` | Each agent's saved task filters: a name and the filter's query string |

## Layout

```
src/
  proxy.ts                  sign-in gate (Next 16's middleware convention)
  app/
    (portal)/               tickets list, ticket page, admin pages
    api/auth/*              OIDC sign-in, callback and sign-out
    api/gmail/push          Pub/Sub push handler
    api/cron/*              watch renewal, reconcile, auto-solve, digest
    api/admin/gmail/*       OAuth connect and callback
    api/tickets/updates     poll target for live refresh
    csat/[token]            requester-facing satisfaction survey
  db/                       schema + lazy Neon client
  lib/
    gmail/{client,sync,ingest,send,backfill}.ts
    actions/{tickets,admin,templates,views}.ts
    auth.ts session.ts oidc.ts crypto.ts queries.ts alerts.ts env.ts
  components/               ui/, thread, composer, sidebar, admin forms
scripts/                    migrate, seed, gmail:watch, gmail:sync, test:ingest
```

## Commands

```bash
pnpm dev            # local dev
pnpm dev:local      # full local app: throwaway Postgres + fake Google with a mail viewer
pnpm test           # typecheck + lint + offline ingest checks
pnpm db:generate    # new migration after editing src/db/schema.ts
pnpm db:migrate
pnpm db:verify      # read-only: what actually exists in the database
pnpm gmail:sync     # run the ingest pipeline by hand
pnpm gmail:watch    # start or renew the Gmail watch
pnpm gmail:backfill # import past group mail
pnpm cf:preview     # build for Cloudflare and run the Worker locally
pnpm cf:deploy      # migrate, build and deploy to Cloudflare Workers
pnpm cf-typegen     # regenerate binding types after editing wrangler.jsonc
```

## Troubleshooting

Start at `/admin/gmail`. It shows whether the mailbox is connected, when the
watch expires, the last push and sync, the last error, and which address
replies go out from.

- **No new tickets.** Check that the watch hasn't expired, and that "Last
  push received" moves when mail arrives. If it
  doesn't and the Pub/Sub subscription shows deliveries failing with 401,
  the subscription's audience doesn't match `GMAIL_PUSH_AUDIENCE`, or its
  service account isn't `GMAIL_PUSH_SA_EMAIL`.
- **Gmail disconnects after a week.** The OAuth consent screen is External in
  Testing mode, whose refresh tokens expire after 7 days. Make it Internal and
  reconnect.
- **Replies come from the mailbox, not the group.** `GROUP_EMAIL` isn't a
  verified "Send mail as" alias in that mailbox yet. `/admin/gmail` says which.
- **"Not an agent here" after signing in.** The person has an account with
  your identity provider but isn't an active agent. Add them at Admin → Agents.
- **The identity provider rejects the redirect.** The redirect URI registered
  there must be exactly `$APP_URL/api/auth/callback`.
- **A changed `NEXT_PUBLIC_*` value doesn't show up.** These are baked in at
  build time, so redeploy.
- **Missed mail.** `pnpm gmail:sync` (or "Sync now" on `/admin/gmail`) runs the
  catch-up by hand. Syncing is idempotent, so it's always safe to run.

## Automatic deploys (GitHub Actions)

- **Checks** (`.github/workflows/ci.yml`) runs `pnpm test` on every pull
  request. It needs no secrets.
- **Deploy** (`.github/workflows/deploy.yml`) runs on every push to `main`
  (and from the Actions tab): the checks, then `pnpm cf:deploy`, which
  migrates Neon and deploys the Worker. Deploys queue rather than overlap.

So the live site always matches `main`: work on a branch, open a pull
request, and merging it deploys. Nobody needs to deploy from their own
machine, so nobody needs the production secrets locally.

One-time setup, in the repository's **Settings → Secrets and variables →
Actions**:

| Kind | Name | Value |
| --- | --- | --- |
| Secret | `CLOUDFLARE_API_TOKEN` | A token from Cloudflare (My Profile → API Tokens → Create Token → "Edit Cloudflare Workers" template), limited to this account |
| Secret | `DATABASE_URL` | The Neon connection string (the one in `.env.neon`) |
| Variable | `CLOUDFLARE_ACCOUNT_ID` | The Cloudflare account ID (`pnpm exec wrangler whoami`) |

The app's runtime secrets (Google, session keys and so on) stay in
Cloudflare and aren't needed here. If two branches both add a migration,
regenerate the later one after merging so the numbers don't clash.

## Contributing

Issues and pull requests are welcome. Run `pnpm test` (typecheck, lint and the
offline ingest checks) before sending a change. For schema changes, edit
`src/db/schema.ts` and commit the migration `pnpm db:generate` produces.

## License

[MIT](LICENSE)
