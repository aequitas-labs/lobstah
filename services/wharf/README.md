# Wharf — phase 0

An optional coordination authority, separate from telemetry. One person's account
is one SQLite Durable Object; R2 holds evidence files. Briefs, messages, reports
and explicitly uploaded evidence go to the chosen wharf. Checkouts, harness
credentials and local env are not automatically uploaded. Local files remain the default.
This service has not been deployed. GitHub admission and boat approval APIs are
implemented; the hosted glass UI follows in the next slice. There is no billing
or second runtime. Clients hold hibernatable sockets, and one alarm per account
runs only while something is due (see Sockets and the alarm).

## Local development and tests

Use Node 24 and pnpm. `pnpm --filter @lobstah/wharf test` runs in the
Workers runtime with local SQLite and R2. Test credentials are test-only fixtures.
For local HTTP development, supply secrets in ignored `services/wharf/.dev.vars`,
apply the schema with `wrangler d1 migrations apply lobstah-wharf-auth --local --env local`
and run `pnpm --filter @lobstah/wharf exec wrangler dev --env local --local`: the
glass is `http://localhost:8787`, the API `http://127.0.0.1:8787`.
Never use real credentials in tests or pass secrets in process arguments.

## Deploying

Deployed by the maintainers from their own machine; no CI job deploys the wharf.
`wrangler.jsonc` holds the deployment's shape, including the Cloudflare account,
and no id of this deployment: its D1 `database_id` is a placeholder, and the
GitHub client ID is a variable on the Worker. This machine's real database id
lives in `services/wharf/wrangler.local.jsonc`, which git ignores (copy
`wrangler.local.example.jsonc`). Run wrangler for the deployment through
`pnpm --filter @lobstah/wharf run wrangler <command>`, which merges that file
in (with no `--`: pnpm hands it on, and wrangler reads the rest as one unknown
command), and deploy with `pnpm --filter @lobstah/wharf run deploy`. Both refuse to run
without the local file or with a placeholder in it, and the deploy refuses when
the live Worker has no `GITHUB_CLIENT_ID`. Neither prints an id.

Workers Logs are on for the Worker's own log lines; request logs stay off. Each
Slack Web API call logs one JSON line with its method, whether it succeeded, and
Slack's error code or the exception name, for example
`{"slack":"chat.update","ok":false,"outcome":"refused","error":"channel_not_found"}`.
A delivery that fails before it reaches Slack logs `"slack":"delivery"` with its
card number, or `"slack":"repost"` for a request thread's update. An install
without `reactions:write` logs `reactions.add` refused with `missing_scope`. No line holds a token or message text. Read them in the dashboard's
Workers Logs, or live with `pnpm --filter @lobstah/wharf run wrangler tail`.

| Name | Kind | Value or source |
| --- | --- | --- |
| `GLASS_ORIGIN` | var | `https://glass.lobstah.dev`: the browser, cookie sessions |
| `API_ORIGIN` | var | `https://api.lobstah.dev`: boats and agents, bearer tokens only |
| `GITHUB_CLIENT_ID` | Worker var, not in `wrangler.jsonc` | the GitHub OAuth app's public client ID, set once on the Worker (dashboard, or `wrangler secret put`); `keep_vars` keeps it across deploys |
| `GITHUB_ALLOWLIST` | var | JSON array of numeric GitHub account IDs as strings (`gh api user --jq .id`) |
| `MAX_*`, `REQUESTS_PER_MINUTE` | var | abuse caps, below |
| `AUTH_SECRET` | secret | random, at least 32 characters: Better Auth signing and the encryption of stored GitHub tokens |
| `TOKEN_SECRET` | secret | random, separate: signs retryable dispatch capabilities. Rotating it stops old claim responses from being rebuilt; issued token hashes stay valid until their leases end |
| `GITHUB_CLIENT_SECRET` | secret | the GitHub OAuth app's client secret |
| `SLACK_CLIENT_ID` | Worker var, not in `wrangler.jsonc` | the private Slack app's public client ID, set once with `pnpm run deploy -- --var SLACK_CLIENT_ID:<id>` (or in the dashboard); `keep_vars` keeps it across deploys. Unset, the glass offers no Slack link |
| `SLACK_CLIENT_SECRET` | secret, optional | the Slack app's client secret. With the client ID, a person can link their own Slack from the boat list |
| `SLACK_SIGNING_SECRET` | secret, optional | the Slack app's signing secret. Unset, the API host answers no Slack call |
| `FCM_SERVICE_ACCOUNT` | secret, optional | the Firebase service account JSON that may send FCM messages. Unset, Android phones get no decision notifications |
| `APNS_AUTH_KEY`, `APNS_KEY_ID`, `APNS_TEAM_ID` | secrets, optional | the APNs auth key (`.p8` contents), its key ID and the Apple Team ID. Unset, iPhones get no decision notifications |
| `APNS_TOPIC` | secret, optional | the iOS bundle ID the notifications go to |
| `APNS_HOST` | secret, optional | `api.sandbox.push.apple.com` for development builds; unset sends to `api.push.apple.com` |
| `REVIEW_CREDENTIAL_VERIFIER` | secret, optional | the PBKDF2 verifier `scripts/review-credential.mjs` prints for the App Review password. Unset, App Review sign-in is refused and every review session ends |
| `ACCOUNTS` | Durable Object | SQLite class `Account`, migration `v1`, made by the first deploy |
| `AUTH_DB` | D1 | `lobstah-wharf-auth`, schema in `migrations/`; its id is in the git-ignored `wrangler.local.jsonc` |
| `FILES` | R2 | `lobstah-wharf-files`, evidence files |

The two origins must differ. The Worker answers only those two hosts; the
first deploy makes their DNS records. Admission matches only the numeric IDs in
`GITHUB_ALLOWLIST`, never a login or email: a sign-in from anyone else is
refused before a person is stored, and every session and device redemption
checks again. Each random auth user ID owns exactly one account; there is no
team or account selector.

The GitHub OAuth app (an OAuth app, not a GitHub App) is registered under the
`aequitas-labs` organization: Settings → Developer settings → OAuth Apps → New
OAuth App, with homepage `https://glass.lobstah.dev` and authorization callback
`https://glass.lobstah.dev/api/auth/callback/github`. Leave device flow off; the
wharf runs its own. Sign-in asks GitHub for `read:user` and `user:email`.
Local development needs a second OAuth app whose callback is
`http://localhost:8787/api/auth/callback/github`.

The Slack app is optional and private to one workspace: at api.slack.com,
create an app, keep distribution off, and under OAuth & Permissions add the
redirect URL `https://glass.lobstah.dev/api/slack/oauth` and the bot scopes
`chat:write`, `im:write`, `im:history` and `reactions:write`. Turn on App Home's
Messages tab. Put its client ID in `SLACK_CLIENT_ID` and its client secret in
`SLACK_CLIENT_SECRET`. Each person then links their own Slack from the boat
list; the install stores the workspace's bot token sealed under `AUTH_SECRET`,
and links no one but the person who connected. An app installed before
`reactions:write` keeps working without the star on each message; adding the
scope means installing again, which **Connect Slack** does.

A link is to the person's whole wharf; there are no grounds to choose. Every
boat and every grounds on it sends its standing cards to the linked person's
DM, one message per card. Each card's context line names its grounds and its
boat, as in `Decision · home · chriss-macbook-pro`: the boat that stated it,
the boat that claimed a wharf job, or `wharf` for the wharf's own cards. A
link made when links had a grounds list keeps working after migration
`0004_slack_link_wharf.sql`, in the same DM, with no new install.

Under the link, **Send to Slack** lists five groups of cards: decisions and
questions, permissions, PRs and reviews, jobs and reports, and notices
(traps and boats too). All are on until you turn some off and **Save**. A
group that is off sends nothing more, and a card of it still waiting to go
out is dropped; its messages already in Slack stay as they are. Turning a
group back on sends its standing cards, editing the messages it already
has. A request's receipt and its **Updated** and **Dispatch started**
messages always come.

For asking for work from Slack, also set Event Subscriptions' Request URL to
`https://api.lobstah.dev/slack/events` with the bot event `message.im`, set
Interactivity's Request URL to `https://api.lobstah.dev/slack/interactions`,
and put the app's signing secret in `SLACK_SIGNING_SECRET`. Each call is
checked against that secret before anything is read. Each message a linked
person sends the app gets a ⭐ at once. A top-level message in their DM with
the app becomes a work request for the helm, with a receipt in its thread
that says where it went and links to the glass; replies in that thread add
to it. The conversation is in the glass, and Slack never shows what the helm
says. When the request's glass thread changes (the helm writes, adds a card
or resolves it, or you reply in Slack), the thread gets a new message,
**Updated**, with **Open in glass**. When the helm starts a dispatch for it,
the message is **Dispatch started**, linking that dispatch.
A person has one helm at a time, and a request goes to it. The helm holds
the account's helm seat (below), and decides which grounds and boat run the
work. Nothing asks you which grounds.

- **A Mac's helm.** On a mirror boat, `lobstah man helm` takes the seat for
  its session over the boat's credential, and the daemon renews it on the
  boat's socket while that helm is live. A request goes over that socket and
  opens a helm thread on the boat, on the grounds the helm signed on for.
  The receipt says **Sent to home · chriss-macbook-pro**. What you add in the
  Slack thread joins that helm thread.
- **The wharf's helm.** A helm signed on to a wharf grounds (`lobstah wharf
  login --grounds <name> --helm`) holds the seat on the wharf. A request
  waits there for it, on that grounds.
- **No helm.** With no helm on the seat, or a Mac's helm whose socket is
  away, the receipt says **Queued — the helm will pick this up when it’s
  back**. The request waits up to 7 days, then goes to whichever helm takes
  the seat next, on a Mac or the wharf. A Mac that sleeps loses the seat
  within two minutes, so later requests queue.

A second helm, on another Mac, the same Mac or the wharf, is refused and
told which session and boat hold the seat. Signing on with `--take` takes it
over: later requests go to the new helm, a Mac's helm that lost it stands
down, and requests the first helm already took stay in its glass threads.

A mirror boat's standing cards reach Slack too, with their buttons, and your
answer is applied on the boat. If the boat stays offline for 7 days, its
cards close in Slack, leave the hosted glass's deck, and are deleted. They
come back when the boat does.

A boat's review card with a drafted round says what it will post (the
verdict, the number of comments and the first lines of the body) and offers
**Submit review**, plus **Approve** when the draft approves. Each asks first
in Slack's confirm dialog, "Submit this review to GitHub? It posts Approve on
PR #42 as you.", and sends nothing until you press **Submit**. The boat posts
the draft as you, with `by: slack` in the review log, at most once, and only
while the PR's head is still the draft's; otherwise it answers "The PR changed
since this draft. Open it in the glass." **Approve anyway** over findings is
in the glass only.

Work in `services/wharf`. R2 must be enabled on the account in the dashboard
first. Secrets go in on standard input, never as arguments:

```bash
npx wrangler whoami
npx wrangler r2 bucket create lobstah-wharf-files
npx wrangler d1 create lobstah-wharf-auth          # put its id in wrangler.local.jsonc
cp wrangler.local.example.jsonc wrangler.local.jsonc
pnpm run wrangler d1 migrations apply lobstah-wharf-auth --remote
openssl rand -base64 48 | npx wrangler secret put AUTH_SECRET
openssl rand -base64 48 | npx wrangler secret put TOKEN_SECRET
npx wrangler secret put GITHUB_CLIENT_SECRET
npx wrangler secret put SLACK_CLIENT_SECRET   # only with a Slack app
npx wrangler secret put SLACK_SIGNING_SECRET  # only with a Slack app
npx wrangler secret put GITHUB_CLIENT_ID           # or a variable in the dashboard; once
pnpm run wrangler deploy --dry-run
pnpm run deploy
```

`secret put` creates the Worker, asking first at a terminal, when it does not
exist yet. Later deploys need only `pnpm run deploy`: the local file stays on
the deploying machine, and the Worker keeps its variables and secrets. Coordination uses each
account's SQLite Durable Object; core does not import this service or Better Auth.

To deploy main from any checkout, run `scripts/deploy-from-main.sh` (or post it as a
run card with `--cwd` set to the checkout, or `LOBSTAH_REPO` set to it). It checks the live version and pending migrations, applies them, deploys,
checks health and prints the rollback. `--set-var SLACK_CLIENT_ID` also sets that var
from stdin.

### What it costs

`node scripts/wharf-usage.mjs --account <cloudflare account id> [--since YYYY-MM-DD]
[--until YYYY-MM-DD] [--json]` prints one row per UTC day for the account's Durable
Objects: billed requests, active seconds, GB-s of duration, SQLite rows written and
inbound socket messages, from Cloudflare's GraphQL Analytics API. It is read-only. It
takes the account from `CLOUDFLARE_ACCOUNT_ID` too, and the token from
`CLOUDFLARE_API_TOKEN` (Analytics read) or else `wrangler auth token`. The range
defaults to the last seven days; `--namespace <id>` keeps one namespace. Requests are
the measure that matters: an object that hibernates between messages bills almost no
duration. On 11 Nov 2026, polling with a hosted glass open four hours billed 32,060
requests; on sockets the same day should bill under 1,000.

### Boats

Sign in at `https://glass.lobstah.dev` first. The CLI names the account, and the
account is the random ID of the signed-in person: open
`https://glass.lobstah.dev/api/auth/get-session` in that browser and copy
`user.id`. Then name the wharf in `~/.lobstah/config.toml` on each boat:

```toml
[wharves.lobstah]
url = "https://api.lobstah.dev"
account = "<user.id from get-session>"
tokenEnv = "LOBSTAH_WHARF_TOKEN"
```

`tokenEnv` names an override variable; leave it unset to use the saved login.
A person's answer to one of this boat's cards from Slack or the hosted glass
reaches the boat as a verified receipt, applied only to the exact card state
answered and only once. Allow once and Allow always from the wharf write the
same grant a click in the local glass would; `remoteAnswers = false` in this
block keeps Allow and review posts to the local glass only, while No, decision
answers and seen still arrive.

A repo belongs to one grounds, and with no `[grounds.*]` configured every repo
sits in the implicit `home` grounds. Configuring any grounds replaces it, so
list every repo you still want steered. A configured `home` is a new grounds:
the implicit one's helm seat, goals and todo stay behind. Choose one:

- Move the whole fleet to the wharf: one grounds that lists every repo.

  ```toml
  [grounds.home]
  repos = ["<every configured repo>"]
  wharf = "lobstah"
  ```

- Move some repos: a local grounds for the rest and a wharf grounds for the
  moved ones, each repo in exactly one.

  ```toml
  [grounds.home]
  repos = ["<repos that stay local>"]

  [grounds.away]
  repos = ["<repos steered from the phone>"]
  wharf = "lobstah"
  ```

The examples below use `away`; with the first option, use `home`. On the
machine that holds the helm:

```bash
lobstah wharf login --grounds away --helm
lobstah wharf whoami --grounds away
lobstah man helm --grounds away --session <id>
```

`login` prints a URL and code; open it on the phone or any signed-in browser,
check the boat name and access, and approve. Boats that only fish log in
without `--helm` (or with `--work-only`) and sign on with
`lobstah soak --grounds away --repo <repo> --wait`.

### Sign-in, login and limits

Better Auth is pinned to **1.7.6**, published 2026-09-24, more than two weeks before
this choice. Its GitHub provider, native D1 store and device-code state machine
are tested in the Workers runtime with a stubbed provider, including the committed
migration. The custom grant uses the library's one-time consumption/expiry/polling
checks but issues only a boat capability, never a person session, to the CLI.
Browser cookies are secure, HttpOnly and host-only on the glass. The API rejects
cookies, takes bearer tokens, refuses redirects and accepts exactly the configured
glass origin. No unrelated Better Auth mutation endpoints are exposed.
The configured plugins are bearer and device authorization only: no Magic Link
or OAuth Proxy. The September 30 advisories for 1.7.6 require those absent
plugins; their routes are also refused by the HTTP allowlist. The device client/
scope approval fix predates this pin. Recheck upstream advisories before deployment;
this narrow configuration is not a claim that every 1.7.6 plugin is safe.

App Review signs in without GitHub at `POST /api/auth/review/sign-in`, with the
password whose verifier is in `REVIEW_CREDENTIAL_VERIFIER`. Five tries per client
per 10 minutes. Each success makes a new `review-<uuid>` person whose own account
holds a demo boat, a waiting decision, a finished dispatch with its report and a
running dispatch, all written through the boat's ordinary commands. That person
can reach only its own account. A review session lasts only while the verifier it
was made under is current, so rotating or deleting the secret ends every one.

A mirror boat enrols by wharf, not by grounds: `lobstah wharf login --wharf <name> --mirror`
asks for mirror and read only, and `[glass] mirror = "<name>"` starts the daemon's
mirror (see Mirror boats). `lobstah wharf whoami --wharf <name>` names the boat and
whether its mirror is fresh.

`lobstah wharf login --grounds <grounds> [--name <boat>] [--helm|--work-only]`
prints a browser approval URL/code and stores only that wharf's boat credential
under `~/.lobstah/credentials/`, with owner-only file permissions where supported.
Normal login requests work plus read; the browser approves as requested, lowers
access, or refuses. The default boat name is the cleaned short system name (or
hostname), never a random name. `--name` overrides it; re-login keeps the existing
name unless overridden. Account-local collisions gain a numeric suffix shown
before approval. A collision arising after approval refuses redemption rather
than silently changing the approved name. Boat names stay within the wharf account
and are not telemetry. Re-login proves the current boat credential before changing
its name/access and preserves its stable ID; a fresh request cannot steal an
existing name. No separate enrol command, person token store or admin request.
`login --credential-file <file>` (or `-` for stdin) imports an existing boat token
after checking it; it does not change access. `wharf logout` removes the local
credential only; invalidate it with revoke on the signed-in boat list. Explicit
token environment variables still take precedence; unset a legacy variable to
use the saved login. Job subprocesses get only their dispatch token and do not
fall back to stored boats. The glass UI/approval page follows next; these APIs
are currently exercised by local tests.

Limits are configurable non-secret vars: 120 authenticated requests/minute/account,
100 MiB account storage (the account's SQLite database and its stored files), and 25 MiB/file. Limits are abuse caps,
not paid tiers. JSON bodies are bounded at 64 KiB. Rate limits are per-account
minute windows, not IP identities, counted in the account object's memory: a
counter written to SQLite on every request spent the Durable Objects free tier
(100,000 rows written a day). An evicted object starts its minute again. Store/R2 failure returns an unavailable error; clients
must retain results and must not infer success or claim locally during an outage.

## Permission layers

Person credentials carry the `admin` steering layer, never `work`: boats fish,
people steer and administer. Worker sign-on, claim and renew refuse a person
credential with an enrolment instruction. GitHub-backed browser sessions replace
the temporary operator-provisioned PATs without expanding their work authority.

Boat credentials carry a steering layer (`read < helm < admin`) and independent
`work` and `mirror` permissions, chosen on issue or rotation:

| Permission | Allows |
| --- | --- |
| read | Account job state, messages, events, boats and evidence downloads; acknowledging a document or a job's status as seen (its one write) |
| work | This boat's worker sign-on, claims and renewals |
| helm | Read plus dispatch, message, cancel and exclusive helm lease operations |
| admin | Helm plus approved boat enrollment, revoke boats, delete account |
| mirror | Put this boat's glass snapshot, and take and answer the calls the hosted glass relays to it (see Mirror boats). Never work, steering or another boat's calls |

Omission defaults to `work` plus `read`. The public operator `POST boats` route
is removed; only the approved device grant drives the private issuer.
An `admin` grant requires explicit confirmation in the model and is never requested
by CLI login. The signed-in glass
lists boats and permits revocation only, plus confirmed account deletion on that
same page. Boat name and access change only through login on that boat, approved
as requested, with less access, or refused. There are no grant/rename/edit controls
or separate boat-removal route, and no CLI admin commands. The CLI
acts only as its current boat; `wharf whoami` shows its own name and grants, even
for a work-only boat. A machine's login will store only its boat credential, never
a person session. Normal device approval requests work plus read; `--helm` requests
work plus helm, and `--work-only` requests only work. Admin is not requestable from
the CLI. Credential import is via stdin/file, not a process argument.
Only the highest steering layer is stored, not its implied permissions. Replacing
`helm` with no steering layer removes read access too; explicitly selecting `read`
is a downgrade. `work` never implies read or steering authority.

Checks precede idempotency replay, so removing a permission immediately fences
new requests and retries. A helm seat is bound to both the credential principal
and session; knowing its session id cannot inherit it. A boat with helm still
needs explicit takeover of another live seat. Boats cannot select another boat
on sign-on/claim/renew. Agent tokens retain their one dispatch/epoch authority;
revocation or removal of work prevents lease extension but preserves reporting
until the original deadline. No local-files authorization changes.

## Authority and protocol

All routes are under `/v1/accounts/<account>/`, authenticated with a bearer token.
All mutations require `Idempotency-Key` (1–128 identifier characters). Reusing a
key with a different request fails. Keys are scoped to authenticated principals.
A key replays its first result for 24 hours; after that the same key runs as a new
request. Each mutation drops at most one record past that window.
Helm mutations require a live helm lease and `X-Lobstah-Helm: <session>`; credential
administration requires `admin`. A different live helm needs explicit takeover.

| Scope | Route | Operation |
| --- | --- | --- |
| Person/helm boat | POST helm/take, helm/renew, helm/release | Exclusive, fenced helm session |
| Mirror boat | POST helm/take with `mirror: true` | Its Mac's helm holds the seat; it gets Slack requests and steers nothing on the wharf |
| Person admin | GET boats; POST boats/:id/revoke | List metadata, revoke |
| Boat | POST workers/sign-on, workers/renew | Bind a logical worker to this boat |
| Boat | POST claims | Atomically claim eligible dispatch; receive agent token |
| Helm | POST/GET dispatches; GET dispatches/:id | Enqueue/follow-up, bounded list/read |
| Helm | POST dispatches/:id/cancel | Cancel, fence the worker |
| Signed-in person | POST dispatches/:id/cancel | Owner emergency stop, fences epoch without taking a helm seat |
| Agent | POST dispatches/:id/heartbeat, report | Renew live lease; six report verbs with evidence |
| Agent | POST dispatches/:id/recovery | Preserve stale result; never finalise replacement |
| Helm | POST dispatches/:id/messages | Send an instruction |
| Agent | GET dispatches/:id/messages; POST dispatches/:id/messages/:message/receipt | Read without side effects, then explicitly receipt |
| Agent | POST dispatches/:id/files | Bounded binary upload; X-File-Name header |
| Helm/agent | GET dispatches/:id/files/:file | Authorized download, attachment and nosniff |
| Person admin | DELETE account root | Delete rows/files and auth identity; same-key retry receipt and tombstone |
| Helm | GET events?after=:cursor | Up to 100 wharf-ordered events; returned opaque cursor |
| Read | GET glass, workers, dispatches/:id/detail | Boat/trap metadata, jobs, status history, messages and file metadata |
| Leased helm | POST documents; POST documents/:id/files, publish, withdraw | Author decisions and Markdown reports with scoped uploads |
| Work boat | POST documents (kind `review`); POST documents/:id/files, publish of its own review | Publish and republish the review requests it found: round state and the link that opens the PR in the repo's review tool (where the draft waits as the person's pending review). No helm seat, and no event (every event wakes a helm wait). Another boat's create of the same round's id is a 409 |
| Read | GET documents, documents/:id, documents/:id/files/:file | Published documents and their own uploaded bytes. `GET documents` leaves reviews out (older boats know no such kind); `GET glass` lists them |
| Signed-in person | POST documents/:id/answer | Record one card answer and ordered event; no helm-seat change |
| Read boat / signed-in person | POST documents/:id/ack | Mark a published document seen: `ack { at, by }`, the first one stands; no event, no helm seat |
| Read boat / signed-in person | POST dispatches/:id/ack | Mark the job's current status seen (`{ "at": <that status's time> }`); a newer report stands unacknowledged; no event |
| Signed-in person | POST requests | Queue a bounded message or trap-start request for the helm |
| Read / leased helm | GET requests; POST requests/:id/receipt, execute | Explicit receipt then execute a live message request |
| Addressed work boat | GET requests/starts; POST requests/:id/start | Read only its helm-authorized trap starts; consume once or record repo refusal before expiry |
| Signed-in person | POST requests (kind `review-dismiss`, `review-mute`, or `review-unmute`) | Dismiss one round (deleting its pending draft), or mute/unmute future review rounds for its PR; authorized at once and addressed to the boat that published the review, no helm and no event. Sending a review happens in the review tool |
| Addressed work boat | GET requests/reviews; POST requests/:id/start | Read the review requests addressed to it; mark each done or refused before expiry. The boat acts on GitHub with its own token |
| Mirror boat | PUT mirror/snapshot | Replace this boat's latest glass snapshot: gzip, at most 2 MB, never carrying the page token. A boat with its socket open sends it as a `snapshot` frame instead |
| Mirror boat | POST mirror/calls/:id/take, answer | Take a pushed call, then answer it with the local glass's status, type and body; a boat with its socket open answers with an `answer` frame instead. `GET mirror/calls` is 410: calls are pushed, never polled |
| Mirror boat | GET mirror/files/:file | A file the person attached to a relayed answer for this boat |
| Signed-in person | GET mirror; POST mirror/calls; POST mirror/files | The hosted glass's side: see Mirror boats. `GET mirror/calls/:id` is 410: a call is never polled |
| Signed-in person | POST mirror/relay; GET mirror/read?boat=&path= | One call, held open until the boat answers (no polling), or 202 after 20 seconds. Posting the same id again waits on the same call. `read` is a relayed read in one GET, for an image's `src`. A tab with its socket open relays on the socket instead |

Boat credentials are named, revocable, hashed at rest and shown once. A lost
issuance response is retried for metadata only; approve another login to receive a new
secret. Work-only boats cannot read dispatch content, enqueue, cancel, manage
credentials, take helm or delete accounts. Coding agents receive only the token returned by a
claim, not their boat credential or a person session. Agent tokens cannot claim.

Claims last 90 seconds and carry a monotonically increasing dispatch epoch.
Renew before expiry. Revocation rejects the next boat request and prevents
agent lease extension, but lets the current agent report until its original
deadline. Addressed work never falls back to a different worker. Each worker can
hold one open catch. Pauses protect ownership until their deadline (default one
day), but do not make an expired execution token valid. Expired work is unknown,
not done; a replacement epoch fences old reports, not external Git pushes.
Recoveries are stored separately for helm reconciliation.

Event cursors are opaque, account-generation scoped and ordered by SQLite sequence,
not client clocks. Requests finish immediately; the DO can sleep idle.

### Sockets and the alarm

`GET wake` upgrades a bearer connection with `read` (or a boat with `work`
only); the glass uses its
cookie-only `/api/glass/wake` instead. A client must ask for subprotocol
`lobstah.2` (`packages/core/src/wharf-socket.ts`); any other upgrade gets 426
with the minimum lobstah version, so an old CLI says to update instead of
polling quietly. Sockets are accepted with the hibernation API and tagged
`boat`/`boat:<id>`, `glass`/`person` and `session:<id>`. A socket's attachment
keeps its credential's name and hash, never the secret. There are at most 256
per account.

- Keepalive: the client sends the text `ping` every 30 seconds. The runtime
  answers `pong` itself (`setWebSocketAutoResponse`), without waking the object.
- `{"t":"resume","after":<cursor>}` replays every event after the cursor, in
  `event` messages of at most 100, then `hello` with the newest cursor. A drop,
  an eviction or a deploy loses nothing: the client resumes from its cursor.
- `{"t":"command","id","method","path","body","session"}` runs one command as
  its HTTP route would, under the socket's credential, answered by
  `{"t":"result","id","status","value"}`. The id is its idempotency key, as
  `Idempotency-Key` on HTTP. Claims and enrolment stay HTTP: they mint
  credentials.
- Every event is pushed to every socket as `{"t":"event","events","cursor"}`
  after its command commits. Each push rechecks the socket's credential first:
  a revoked boat or an expired person session is closed with 1008 and gets
  nothing more. Account deletion closes all sockets. A boat with `work` but no
  `read` gets each event's kind, job and time, never its note or boat name:
  enough to know there is work to claim.
- A person's answer to a boat's card raises no event (every event wakes a
  helm's wait). The card's boat is sent `{"t":"nudge","read":"cards/answers"}`
  instead, and reads its answers then.

A wharf-grounds boat keeps one socket per account (`apps/cli/src/wharf-channel.ts`)
and reads over HTTP only what an event says changed: `GET dispatches` after an
event about a job, `GET documents` after a decision or report, `requests/starts`
after `trap-start-authorized`, a job's messages after `message`, and
`cards/answers` after a nudge. It claims after `queued`, `lease-lost` or
`servable`, and checks a held claim after its job is cancelled or lost. Worker
renewals (every 30 seconds, inside the 90-second lease) and its card
restatements go on the socket as commands. A reopened socket makes every read
due once, since it may have missed a push; while the socket is down each read
falls back to every 30 seconds. An idle boat on an open socket sends no HTTP
request: its hourly usage read (`_boat`, which a boat may read on its socket, and
`glass`) goes on the socket too. A mirror boat restates its local grounds'
cards and reads their answers the same way, on its mirror socket, with the
`read` its mirror credential already holds. A mirror boat's cards it has not
restated for 7 days end as `expired`; an hour later they are deleted with their
answers and Slack delivery, and its snapshot is listed without its standing
items. A wharf grounds' cards never lapse.

The account keeps one alarm, at the earliest time something comes due with no
request: an active lease or a paused report's hold ends, a worker goes stale
while untargeted work waits, a live mirror call or an open request expires, a
card answer no boat took expires, a mirror boat's cards lapse, or a Slack delivery's retry comes round. The
alarm runs the same expiry the commands run, pushes the events it makes,
delivers Slack, and sets the next one. With nothing due there is no alarm, so
an idle account costs nothing. Native tests evict the DO with a connected
socket, then resume it, ping it while it hibernates, and run the alarm.
Report evidence is data, not hosted executable HTML. No GitHub polling or worker
execution is moved into this service; a review is staged, dismissed, muted or unmuted by the boat that published it and sent from the review tool, or posted by its boat when a person confirms it in Slack, never by the wharf.

Files are immutable by idempotency key and dispatch- or document-scoped, including report
Markdown and images. Downloads force octet-stream, attachment disposition,
nosniff and a sandbox CSP; no cookies, public file URLs or executable report pages.
Reading messages does not mark them received. `done` refuses unreceived messages.

The signed-in person never takes the helm seat merely by using the glass. Card
answers are durable events. Send and trap-start actions queue account-local human
requests for the live helm to read and explicitly receipt. Without a helm, they
show `waitingForHelm`; queued/received/authorized requests expire visibly after ten minutes
on the next poll and cannot execute late. Only owner cancellation directly acts
on a job without a seat: it fences the claim epoch and records the person actor.
The helm explicitly authorizes a trap start after receipt; only the addressed
boat consumes that authorization. With `[soak].acceptWharfStarts = true` (default
off), its daemon prepares a configured repo worktree and launches only the repo's
configured Claude/Codex profile, using the existing terminal adapter (macOS).
An unknown repo is refused visibly. A consumed request means accepted for launch,
not proof that the harness signed on; launch errors reach the daemon log and must
be retried as a new human request. The wharf itself never launches a process.
No new server timers or polling loops.

All hosted traps, including manual `soak --grounds <grounds> --repo <repo>
--session <id>` and `man throw --new --repo <repo>`, use one boat-local daemon
broker. Missing daemon is an explicit error, never a boat-token fallback. A
single-use ticket binds the trap, repo, grounds and start request, and expires.
The loopback interface returns only the trap's session capability and current
dispatch token; no credential lookup, generic proxy or arbitrary launch action.
The launcher removes wharf credentials from the coding agent's environment.
Manual sessions identify their exact harness ancestor; launched sessions use a
fixed lifetime wrapper. Renewal requires both that process and a heartbeat under
30 seconds old; a dead session receives no further renewals and its claim expires.
Tickets and session capabilities are daemon-instance-local: after a daemon restart,
stow/re-soak to bind again, retaining the worktree and allowing the old lease to
expire normally. The broker does not delete branches or worktrees.

`man ask --title ... --option ... [--detail file.md] [--attach file]`,
`man file report.md [--attach file]`, worker `report ... --report file.md
[--attach file]`, and `man tend` now use the selected wharf grounds. Authoring
uses the existing helm session flag; workers upload with their dispatch token.
The CLI sends file bytes and basenames, never local paths. Use `--request-key`
to retry a multi-step upload/publish with stable bounded keys.

Account deletion serialises with uploads, rejects new requests, deletes every
account-prefixed R2 object and clears coordination rows. A retry resumes cleanup
after an R2 error. Only a minimal hashed deletion-key receipt/tombstone remains
for the same retry; the person's sessions, GitHub identity and pending device
codes are removed too. Old boat and dispatch credentials cannot recreate that
account. There is no cross-account cleanup or automatic timer.

## Mirror boats

A mirror boat keeps its fleet on its own local grounds and shows it on the
hosted glass. It enrols with `mirror` and `read` only (the device request's
`mirror: true`; approval keeps it as asked or refuses it), or with `attention`
too, which approval may also drop, so it takes no work and holds no helm. The boat stays the authority: the wharf keeps a copy of
each boat's latest snapshot and calls in transit, never a second record.

- **Snapshots.** `PUT mirror/snapshot` replaces the boat's one R2 object. The
  wharf unpacks it once (at most 16 MB), refuses one that carries the page
  token, and keeps its digest as the ETag. The glass's `GET /api/glass/mirror`
  lists every unrevoked mirror boat's latest snapshot with its boat, name, put
  time and ETag. `?known=<boat>:<etag>,…` answers the boats the page already
  holds as `unchanged`. Revoking a boat drops its snapshot and calls.
- **Calls.** `POST /api/glass/mirror/calls` relays one read (`read: "<path>"`)
  or one write (`write: { kind, payload }`) to one boat. Reads are the local
  glass's own reads and writes are its `POST /requests` kinds, from
  `MIRROR_READ_PATHS` and `MIRROR_WRITE_KINDS` in
  `packages/core/src/backend-model.ts`. Focus is never relayed. The boat checks
  the same lists again before it runs a call. A new call is pushed whole to
  that boat's socket (`{"t":"call","call"}`), and a boat that resumes gets
  every call still queued for it; the boat runs it against its local glass
  over loopback and answers with a binary `answer` frame (the call's id, the
  status and type, then the body), which takes and answers it in one. A boat
  without its socket takes and answers over HTTP. A glass tab sends its call on its
  socket (`{"t":"call","id","boat","read"|"write","files"}`), is answered
  `result` 202 once the call stands, and gets the boat's answer pushed as a
  binary `answer` frame: the boat's status, type and body (up to 1 MiB; a
  larger read comes with `large` and is read once over `mirror/read`). Without
  its socket, a tab uses `POST /api/glass/mirror/relay`, which the account
  holds open until the answer comes. No call is polled:
  `GET /api/glass/mirror/calls/:id` answers 410. An expired call (ten minutes
  unanswered) is never delivered again.
- **The helm seat and Slack requests.** A Mac's helm takes the seat with
  `POST helm/take` `{ "session", "grounds", "mirror": true, "take"? }` under the
  boat's mirror grant, over HTTP at sign-on and then as a socket `command`
  each minute to renew it. Taking it again with the same session renews the
  lease without an event. A seat another helm holds answers 409 with
  `holder: { session, boat }`. While a Mac holds the seat and its socket is
  open, a Slack request becomes a `helm-request` write call to that boat,
  on the seat's grounds; requests that waited for a helm go to it when it
  takes the seat or its socket resumes. The boat still sends its local
  grounds on each connect (`{"t":"grounds","grounds":[…]}`); routing no
  longer reads them. Only the wharf makes a `helm-request` call: a person's
  call may not name that kind. The
  boat's answer says `queued` or `delivered`, and names the helm thread the
  request opened there (`thread`). The Slack message's Open in glass then
  goes to `#thread/<id>`, which the hosted glass reads from that boat. Later
  changes arrive on `POST mirror/requests/:id`, from that boat only:
  `{ "state": "delivered" }`, or `{ "updated": <seq>, "dispatches": [<id>…] }`
  when the helm thread changed. `seq` is the thread's update count, so an
  update heard twice posts once; a dispatch id not heard before posts
  **Dispatch started** instead of **Updated**. The boat never sends what the
  helm said, and the wharf keeps no message text for it. A `{ "reply": … }`
  from an older boat counts as an update, and its text is dropped.
- **Files.** A file attached to a relayed answer goes to
  `POST /api/glass/mirror/files` (`X-File-Name`, `X-Mirror-Boat`) and waits ten
  minutes for its boat's `GET mirror/files/:file`.
- **Watching.** A glass tab with its socket open is watching, for as long as
  it stays connected. Each mirror boat hears `{"t":"watch","on":true}` when the
  first tab connects and `{"t":"watch","on":false}` when the last one closes,
  and the current state on every resume. A watched boat reads its local glass
  every two seconds and sends a snapshot when it changed; an unwatched one
  sends nothing to the wharf at all (it still reads every 30 seconds, on
  loopback, for its walking list). A tab hidden for a minute closes its socket.
- **Pushed snapshots.** Each snapshot a boat sends is pushed to every open
  glass tab as a binary `snapshot` frame (`boat`, `name`, `at`, `etag`, then the
  gzip the boat put). The tab shows it with no request, and polls on no timer
  while its socket is open. A snapshot sent on the boat's socket is stored (its
  row and its R2 object, which `GET mirror` and a reopened tab read) at most
  once a minute; the pushes between go out unstored. A put over HTTP is always
  stored.
- **Attention lists.** Each mirror boat also sends the items its pet walks,
  without ages, on its socket when they change (`{"t":"attention","attention":
  [...]}`, at most 500 items and 256 KB), and again after a reconnect. An
  unchanged list keeps its time. A changed one is pushed, as every other
  unrevoked mirror boat's list (`{"t":"attention","boats":[...]}`), to the
  sockets of the other boats granted `attention`, never to the boat that sent
  it; a boat granted `attention` (asked for with the device request's
  `attention: true`, beside `mirror: true`) also gets the lists on every
  resume. `GET` and `PUT mirror/attention` are 410. `POST mirror/attention/acks` (`{ boat, key, stateHash }`)
  queues one `attention-ack` call for the boat that owns the item, as a hosted
  glass click does; a boat may not use it for its own items. The grant reads
  only these lists: no snapshot, brief, log, setting or file of another boat.
  Revoking a boat drops its list.
- **The hosted glass.** An account with a mirror boat runs the glass on the
  mirror backend (`packages/glass-ui/ui/backends/mirror.ts`): every boat's
  snapshot merged into one fleet, with the wharf's own grounds beside them
  when it holds any of their work. With one boat the glass renders exactly
  what that boat's local glass renders (`apps/cli/test/glass-parity.test.ts`).
  With several, every row carries its boat's name on its repo or grounds, and
  each read or write goes to that row's boat. A boat whose snapshot is over two
  minutes old shows its age in the header, and its rows are read-only. ↗ Open is
  never relayed: the page probes each boat's glass on loopback
  (`/api/mirror/probe`, answered only for this glass's origin), and shows
  ↗ Open only on the trap rows of the boat that answers.
- **Limits.** Mirror routes keep no idempotency records (a put replaces, a take
  or an answer succeeds once) and have their own per-minute budget, four times
  the account's, so a polling glass never starves coordination.

## Opt-in CLI routing

Configure named wharves and choose one per grounds; omission keeps local files.
Credentials are looked up per wharf, never stored in this TOML:

```toml
[wharves.dev]
url = "http://127.0.0.1:8787"
account = "person"
tokenEnv = "LOBSTAH_DEV_TOKEN"

[grounds.desk]
repos = ["local-repo"]

[grounds.away]
repos = ["remote-repo"]
wharf = "dev"
```

Remote HTTPS is required except for loopback development. The chosen grounds'
repos must also exist in the normal repo configuration. Multiple wharves can be
used simultaneously; no command silently fails over to local state.

On the boat, use `lobstah wharf login --grounds away --helm` and approve in the
signed-in browser (or import an existing boat credential from a file). Take the
helm using `lobstah man helm --grounds away --session <id>`, then dispatch/send/
cancel with the same grounds/session. To fish instead, log in with work access
and use
`lobstah soak --grounds away --worker <id> --repo remote-repo --wait`.
The claimed brief includes the epoch, expiry and dispatch capability.

The trusted launcher must hand **only** that capability to the agent. The core's
`agentEnvironment` removes every named wharf's credentials and installs the
selected dispatch token plus `LOBSTAH_GROUNDS`. Phase 0 exposes claim/renew for a
trusted launcher; it does not move local harness execution or Git worktrees to
the service. Renew with `wharf renew --worker <id>` while execution is alive;
the agent can use `wharf heartbeat <dispatch>` and its post-tool hook.

Agents report with the existing six-verb `report` command. `inbox` reads without
acknowledging; `wharf receipt <dispatch> <message-id>` acknowledges explicitly.
Upload evidence using `wharf upload <dispatch> <file>`, then `report ... --file-id
<id> --pr <url>`. `man wait --after <opaque-cursor>` resumes its socket after
the cursor and ends on the first events pushed to it; it renews its helm lease on
the socket every minute and reads `GET events` only while the socket is down.
Keep the returned cursor for the next wait. Use
`--request-key <id>` to retry a mutation without writing twice. Expired results
go through `wharf recover <dispatch> <report.json>`, not a new final report.

The daemon refreshes independent observational wharf caches on what its socket
hears.
Glass and tend show local and remote work together, labelled by grounds/wharf;
the pet reads the same attention feed. A wharf dispatch that needs a decision, is
blocked, or landed is an attention item carrying its `grounds`, its `wharf`, and
`glass`: the hosted glass at that job (`<glass origin>/#job/<id>`). So is a
decision or a report filed on the wharf (`man ask`, `man file`), with
`#decision/<id>` or `#report/<id>`. A click on its
pet opens that link; items of local grounds carry none and open the local glass.
The boat learns the glass origin from the `X-Lobstah-Glass` header on the wharf's
authenticated API answers and keeps the last one named; it accepts only an exact
HTTPS origin (HTTP on loopback). Until a wharf names its glass, the click is
unchanged.

The same refresh reads `GET documents` (a boat needs `read`, as for jobs) after
a decision or report event (a one-shot command at most every thirty seconds), and keeps per document only its id, kind, title, time, job
whether it is answered, and its ack: never its Markdown, options or files. A decision
stands until the wharf shows it answered or withdrawn, and hides the raw question
of the job it is about. A report stands until it is acknowledged, and walks only
with `report` in `attentionKinds`, as a local report does.

An acknowledgement of a wharf item is recorded on the wharf, so every boat and the
hosted glass agree. `lobstah attention ack <key>` (a pet click runs it) calls
`documents/<id>/ack` or `dispatches/<id>/ack` with the boat's credential, writes
no local ack file, and shows the ack in the boat's cache at once. `by` is
`boat:<name>` or `person`. The ack is display only: it sends no event, wakes no
helm and answers nothing. A work-only boat and a dispatch token are refused. A job
ack names the status time it saw and is refused once the job has reported again,
so the new status stands. An acknowledgement on a wharf stands: `attention unack`
refuses for a wharf item. Acks of local items remain this boat's files.
An unreachable wharf shows unknown state
without blocking local work. Wharf grounds reject unsupported local operations
(pools, cull, harness attach, PR watches) rather than mutating local authority.

## Repository identity and availability

Dispatch and worker sign-on require `repoRemote`, a canonical remote identity
derived by the CLI from the configured checkout's `origin`. The local `repo`
key remains a nickname, not a matching key. HTTPS, SSH and scp forms normalize
to `host/owner/name` (nested namespaces are allowed); host case is folded,
GitHub path case is folded, and other hosts retain path case. Credentials,
query strings and local paths are not accepted. A checkout without a usable
origin refuses before the CLI sends a dispatch or signs on its worker.

Claims match that identity even for addressed work. List and status include
an `unservable` reason when queued work has no eligible fresh worker on an
unrevoked boat. The event cursor records one `unservable` event per transition,
with the remote and reason, rather than repeating it on every poll. Fresh
sign-on clears it; a worker going stale is observed by the account's alarm, or
the next request, whichever comes first.

## Stable boats and sticky targets

Boat IDs are account-scoped identities, not credential IDs. Names use letters,
digits, `-` or `_`, at most 64 characters, normalized to lowercase and unique
per account. `wharf login` creates a boat or rotates its current
credential after approval: its ID, worker repos and addressed work remain intact, while the
previous credential fails on its next request. Retries reveal no credential.

`dispatch --boat <name>` resolves the name through `GET boats` and sends the
optional `boat` ID. Claims require both the remote repo and target boat to
match; a trap address may additionally narrow the target. Neither address
falls back. Revocation leaves queued work on that boat and labels it unservable.
Status and events label the current name, including after a rename.

The signed-in boat list's revoke action invalidates the credential and is the
only boat-removal action. Stable IDs and sticky addressed work remain recorded;
revocation never silently reassigns that work. Renaming or changing access requires
approved login from the boat; no public grant-editing or rename API exists.

## Browser glass

The hosted glass is the local glass: the same UI from `packages/glass-ui`, running
on the wharf backend (`ui/backends/wharf.ts`), which reads these `/api/glass` routes
and shows what the wharf records in the local glass's own views. Its tabs are the
ones the wharf fills (On deck, Dispatches, Traps, Reviews, Reports) and Boats, the
account page; PRs, grants, TODOs, notices, stats and settings stay local.
`services/wharf/glass` holds only the host's own parts: sign-in, sign-out, the
wake hint, Boats, the human requests list and boat approval.

`pnpm --filter @lobstah/wharf build` bundles that UI into the Worker; it declares
`@lobstah/core` and `@lobstah/glass-ui` as workspace dependencies, so `pnpm -r
build` builds them first. The configured glass host serves `/`, `/device` and a
report's own page, `/report/<id>`; no separately hosted assets or hardcoded domain
are needed.
Sign in with invited GitHub credentials, then use `/device` to inspect a CLI
approval code and approve the displayed boat with the same or lower access, or
refuse it. No boat or dispatch token is issued to the page.

The browser uses same-origin, cookie-only `/api/glass` routes. Account identity
comes from that cookie, never a URL selector. Writes require the exact configured
Origin and an idempotency key. These routes cannot take/renew the helm seat,
author documents, directly send a worker message or grant/edit a boat. Message
and trap-start requests wait for the leased helm, with a visible ten-minute
expiry; answers emit decision-answer events. Owner cancellation fences a job
immediately without touching the helm seat. Revoke and account deletion require
separate in-page confirmations on the boat list.

The glass host also serves `/manifest.webmanifest` and PNG icons under `/icons/`
(the lobster with its star, from `docs/assets`; one maskable), so a browser can
install the glass as an app. Both are public and carry no account data. There is
no service worker: nothing is cached or available offline.

The URL hash is the page's place, as in the local glass: a tab (`#dispatches`;
`#jobs` still opens it), a decision (`#decision/<id>`), or a dispatch or trap
opened over its tab (`#job/<id>`, `#trap/<id>`, the links boats hand out). A
report opens on its own page (`#report/<id>` goes to `/report/<id>`). Sign-in
returns to the same link. An id that is not listed for the signed-in account
opens nothing and reads nothing.

Opening a decision or a report acknowledges it once, for every boat and the glass;
looking at a job does not. The views show what the wharf records: a report read,
a decision's answer.

Snapshots poll every fifteen seconds. Missing check-ins or a failed feed are
unknown, not completion. Remote sessions show their boat and a validated command
to copy, never a pretend focus-window action. Markdown is rendered as elements;
raw HTML stays text. Inline raster images resolve only through the document's
own uploaded attachments; SVG/HTML files remain downloads with `nosniff`.
