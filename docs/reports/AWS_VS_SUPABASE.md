# Tira backend: AWS vs Supabase

**Cost-benefit analysis, and whether Tira and Audio Buddy can share one database**

Prepared November 14, 2026 · Prices checked the same day on supabase.com/pricing, aws.amazon.com/dynamodb/pricing and
aws.amazon.com/cognito/pricing (US East). Lambda, API Gateway and data-transfer prices are AWS's standard published rates.
All figures are **estimates**; check the AWS Pricing Calculator before committing budget.

---

## 1. Summary

| Question | Short answer |
|---|---|
| **What's cheaper today?** | Both cost almost nothing below 10,000 monthly users. Supabase is a flat **$25/month**; AWS is **~$1–$15/month**. |
| **What's cheaper at scale?** | **AWS, if Tira verifies Google sign-in itself** (no Cognito): about **$700–$1,350/month at 1M users** vs **~$3,150** on Supabase. **AWS with Cognito is the most expensive** (~$5,300) because Cognito charges per user. |
| **Where does the money go?** | At scale, **user authentication**, not the database. Supabase charges $0.00325 per user above 100k; Cognito $0.0046–0.0055 per user above 10k. |
| **Can Tira and Audio Buddy share one database?** | **Yes**, but it needs (1) **Alexa account linking** so an Alexa user and a Google user are recognised as the same person, and (2) Tira saving **one record per appointment/list** like Audio Buddy, instead of whole-table blobs. |
| **Recommendation** | **Keep Supabase now.** It's built, it works, and it's cheapest to run under ~100k users once engineering time is counted. **Move to AWS** when either (a) one shared account across Alexa and phone becomes a product goal, or (b) Tira passes roughly **300k monthly users**, where AWS saves **$20k+/year**. |

---

## 2. What each option means for Tira

### Option S: Supabase (current)

```
Tira app ──HTTPS──► Supabase  (Auth: Google sign-in, MAU-priced)
                    Postgres: profiles, user_data   (row-level security, auto REST API)
```

Nothing new to build. Already live with Google sign-in, sync, account deletion.

### Option A: AWS

```
Tira app ──HTTPS──► API Gateway (HTTP API) ──► Lambda (Node 22) ──► DynamoDB
                         ▲                         │
                         └── Google ID token ──────┘  verified in Lambda (A1)  or  Cognito user pool (A2)
```

- **A1, verify Google tokens in Lambda:** the app sends the Google ID token; Lambda checks Google's signature and uses the
  Google account ID as the user ID. **No per-user auth fee**, but the team owns token checking, account deletion and
  sessions.
- **A2, Amazon Cognito (Lite):** managed sign-in with Google as identity provider. Less custom code; **$0.0055 per monthly
  user** above the 10,000 free (then $0.0046 above about 100k). Cognito is also the standard way to do **Alexa account
  linking** (§6).

---

## 3. Usage assumptions (per active user, per month)

Based on how Tira saves today (see `src/tira/cloud.js`):

| Activity | Assumption | Tira today (one JSON blob per table) | Item-level (one record per appointment/item) |
|---|---|---|---|
| Changes saved | 10 per day → **300/month** | 1.5 tables × ~3 KB per save → **4.5 write units** | 1 item ≤ 1 KB → **1 write unit** |
| App opens (download data) | **20/month** | 4 rows ≤ 4 KB → 2 read units | ~3 read units |
| API requests | 300 saves + 20 opens | **320** | **320** |
| Data downloaded | 20 × ~12 KB | 240 KB | 240 KB |
| Data stored | appointments, lists, profile | ~20 KB | ~20 KB |

DynamoDB bills writes per started 1 KB and reads per started 4 KB, so **blob saves cost ~4.5× more writes** than item-level
saves.

### Unit prices used

| Service | Price (US East) |
|---|---|
| DynamoDB on-demand writes | $0.625 per million write units |
| DynamoDB on-demand reads | $0.125 per million read units |
| DynamoDB storage | $0.25 per GB-month (first 25 GB free) |
| API Gateway HTTP API | $1.00 per million requests |
| Lambda | $0.20 per million requests + $0.0000166667 per GB-second (1M requests + 400k GB-s free each month) |
| Data transfer out | $0.09 per GB (first 100 GB/month free) |
| Cognito Lite | 10,000 MAU free; $0.0055 per MAU for the next 90,000; $0.0046 beyond |
| Supabase Pro | $25/month: 100,000 MAU, 8 GB disk, 250 GB egress, $10 compute credit (covers Micro) |
| Supabase overage | $0.00325 per MAU · $0.125 per GB disk · $0.09 per GB egress |
| Supabase compute | Micro $10 · Small $15 · Medium $60 · Large $110 · XL $210 · 2XL $410 (per month) |

### AWS cost per active user (excluding authentication)

| | Blob saves (today's design) | Item-level saves |
|---|---|---|
| DynamoDB writes | $0.00084 | $0.00019 |
| DynamoDB reads | $0.000005 | $0.000005 |
| API Gateway | $0.00032 | $0.00032 |
| Lambda (256 MB, ~80 ms) | $0.00017 | $0.00017 |
| **Total per user/month** | **≈ $0.0013** | **≈ $0.0007** |

---

## 4. Monthly cost at different scales

*Monthly active users = people who open Tira at least once that month. AWS figures ignore the free tier except where it
clearly covers everything; real bills at small scale will be lower.*

| Monthly active users | **Supabase** | **AWS A1** (own Google check), blob saves | **AWS A1**, item-level saves | **AWS A2** (Cognito), item-level saves |
|---|---|---|---|---|
| **1,000** | $0 (Free: pauses after 7 idle days, no backups) · **$25** recommended (Pro) | ~$1 (mostly free tier) | <$1 | <$1 (within 10k free) |
| **10,000** | **$25** | ~$13 | ~$7 | ~$7 (within 10k free) |
| **100,000** | **~$75** ($25 + Medium compute $60 − $10 credit; 100k MAU included) | ~$135 | ~$70 | ~$565 ($70 + Cognito $495) |
| **1,000,000** | **~$3,150** ($25 + 900k MAU × $0.00325 = $2,925 + XL compute $200 + extra disk ~$2) | ~$1,350 (incl. ~$13 transfer) | ~$700 | ~$5,330 ($700 + Cognito $4,635) |

### What the table shows

1. **Under 10k users, cost is irrelevant.** Pick whatever is fastest to build and run. That's Supabase, already built.
2. **At 100k users, Supabase and AWS A1 cost about the same** ($70–$135/month). Cognito adds ~$500/month.
3. **At 1M users, authentication dominates.** Supabase's per-user charge ($2,925) is 93% of its bill; Cognito's
   ($4,635) is 87% of A2's. **A1 avoids both**, saving ~$1,800–$2,450/month (**$22k–$29k/year**) over Supabase.
4. **Item-level saves halve AWS's cost** and are required anyway for sharing data with Alexa (§6).

### Other costs to budget

| Item | Supabase | AWS |
|---|---|---|
| Backups | Daily backups on Pro (7 days); point-in-time recovery is a paid add-on | PITR $0.20/GB-month (~$4/month at 1M users) |
| Logs | Included (plan-limited retention) | CloudWatch ~$0.50/GB ingested. Can reach tens of $/month at 1M users if logging is verbose. |
| HIPAA (appointments may count as health data) | Team plan ($599/mo) + HIPAA add-on | DynamoDB, Lambda, API Gateway and Cognito are HIPAA-eligible under AWS's standard BAA, at no plan premium |
| Engineering to migrate | None | ~2–3 weeks for Tira on AWS; +2–3 weeks to share data with Audio Buddy (§7) |

---

## 5. Pros and cons

### AWS (DynamoDB + Lambda + API Gateway)

**Pros**
- **Pay per request.** Cost scales from almost zero to millions of users without plan jumps or instance resizing.
- **Already where Audio Buddy lives.** Same account, region, tables, deployment (CDK) and monitoring.
- **Low latency for Alexa:** Lambda → DynamoDB in the same region is a few milliseconds.
- **Tira is already shaped for it:** the engine's store uses the same function names as Audio Buddy's DynamoDB client
  (`saveAppointment`, `getAppointments`, …), so a remote store is a drop-in swap.
- **Compliance:** HIPAA-eligible services under the standard AWS BAA; fine-grained IAM; point-in-time recovery.
- **No inactivity pausing, no single database server to outgrow.**

**Cons**
- **More to build and own:** an API (Lambda + API Gateway), auth plumbing, account deletion, IAM policies.
- **NoSQL design:** queries must be planned up front (keys and indexes). No ad-hoc SQL for reporting; analytics needs an
  export (e.g. to S3/Athena).
- **More moving parts:** API Gateway, Lambda, DynamoDB, IAM, CloudWatch, CDK, and Cognito if used.
- **Cognito is expensive per user** at scale, and its sign-in customisation is limited.
- **Harder for non-engineers:** the AWS console is less friendly than Supabase's dashboard for "show me our customers".
- **Vendor lock-in** (DynamoDB APIs are AWS-only).

### Supabase (Postgres + Auth)

**Pros**
- **Done and working:** Google sign-in, row-level security, sync and account deletion are live.
- **All-in-one:** auth, database, auto-generated API and a readable dashboard (Table Editor shows every customer).
- **SQL:** easy reporting ("how many users added an appointment this week?").
- **Predictable price** up to 100k users ($25–$75/month).
- **Open source:** self-hosting is a possible exit.

**Cons**
- **Per-user charge above 100k MAU** becomes the main cost at scale.
- **Separate from Audio Buddy's AWS stack:** two clouds, two consoles, two sets of credentials.
- **One Postgres server:** heavy growth means paying for bigger compute (vertical scaling).
- **HIPAA only on Team/Enterprise** with an add-on.
- **Some networks block `*.supabase.co`:** we hit this on a campus Wi-Fi during testing (DNS returned "non-existent
  domain"). AWS endpoints are rarely blocked.

---

## 6. Can Tira and Audio Buddy share one database?

**Yes, technically.** Both products already run the same engine and the same data operations. Two things block sharing
today:

### Blocker 1: different identities for the same person

| Product | User ID today | Problem |
|---|---|---|
| Audio Buddy | Alexa user ID (`amzn1.ask.account…`) | Per skill installation; changes if the skill is disabled and re-enabled; no name or email |
| Tira | Supabase user UUID (from Google) | Unknown to Alexa |

**Fix: Alexa account linking.** In the Alexa app, the user taps "Link account" and signs in with Google through the team's
sign-in page (OAuth 2.0 authorization-code grant). Alexa then sends an access token with every request; the Lambda maps it
to the same user ID Tira uses.

- **On AWS:** a Cognito user pool with Google as identity provider is a standard, documented Alexa account-linking
  setup. Tira signs in with the same pool, so both share one user ID.
- **On Supabase:** Alexa needs Supabase to act as an OAuth authorization server for the skill. Use Supabase's OAuth server
  feature if it fits Alexa's requirements (verify current availability), or build a small authorization endpoint.
  Workable, but less standard than Cognito.

### Blocker 2: different data shapes and conflict handling

| | Audio Buddy | Tira today |
|---|---|---|
| Shape | One DynamoDB item per appointment / list, indexed by date | One JSON blob per table per user |
| Conflicts | Each write touches one item | Whole table overwrites; last writer wins |

If Alexa adds an appointment while Tira's phone is offline, Tira's next blob upload would **erase** Alexa's addition. To
share data, Tira must save **per item** with an `updatedAt` timestamp, and record deletions as tombstones, so an offline
phone can't bring deleted items back. Tira's store interface already matches Audio Buddy's item-level API, so this is a
contained change to `src/engine/store` and `src/tira/cloud.js`.

### Smaller differences

- **Reminders:** Alexa reminders live on the Echo; Tira's are phone notifications. When Tira syncs an appointment created
  on Alexa, it should schedule a phone notification too (and vice versa via the Alexa Reminders API, if permitted).
- **Rides:** Audio Buddy uses Twilio; Tira opens the dialer. Saved transport contacts can be shared; the call method stays
  per device.

### Sharing options compared

| Option | What changes | Effort | Verdict |
|---|---|---|---|
| **A. One AWS backend** | Tira moves to API Gateway + Lambda + Audio Buddy's DynamoDB tables; Cognito (Google) for both apps; Alexa account linking | ~4–6 weeks (+ Alexa re-certification) | **Recommended if sharing is a goal.** Audio Buddy's data and code stay put; one cloud. |
| **B. One Supabase backend** | Audio Buddy's Lambda talks to Supabase Postgres; DynamoDB data migrated to tables; OAuth for Alexa linking | ~4–6 weeks | Possible; adds a cross-cloud call on every Alexa turn and a data migration. |
| **C. Keep both, sync between them** | Background job copies data between DynamoDB and Supabase | ~2–3 weeks, then ongoing upkeep | **Not recommended:** two sources of truth, conflict bugs, double cost. |

---

## 7. Recommendation and roadmap

| When | Do this | Monthly cost |
|---|---|---|
| **Now (launch, < 50k users)** | Stay on **Supabase Pro**. Switch Tira's sync to **item-level records** at some point; it removes the overwrite risk even without Alexa. | ~$25 |
| **If one account across Alexa + phone is wanted** | Choose **Option A (AWS)**: Cognito with Google, Alexa account linking, Tira on API Gateway + Lambda + the existing DynamoDB tables. | ~$7 at 10k, ~$565 at 100k (Cognito is the price of shared identity) |
| **If Tira passes ~300k users without needing Alexa sharing** | Move to **AWS A1** (verify Google tokens in Lambda, no Cognito). | ~$200 at 300k vs ~$800 on Supabase |
| **If appointment data must be HIPAA-compliant** | AWS is the cheaper path (BAA on standard services). Supabase requires the Team plan + add-on. | — |

**Bottom line:** Supabase is the right choice for launching Tira. AWS becomes the better choice when either a **shared
Alexa + phone account** or **very large scale** is on the table, and Tira's code is already structured to make that move
straightforward.

---

### Appendix: how the 1M-user figures were calculated

- **Supabase:** $25 (Pro) + (1,000,000 − 100,000) × $0.00325 = $2,925 + XL compute $210 − $10 credit = $200 +
  disk (20 GB − 8 GB included) × $0.125 ≈ $2 + egress 240 GB (within 250 GB) = **≈ $3,152**.
- **AWS A1, item-level:** 1M × $0.00068 = $680 + data transfer (240 GB − 100 GB free) × $0.09 ≈ $13 = **≈ $693**;
  storage 20 GB is within the 25 GB free tier.
- **AWS A1, blob:** 1M × $0.00134 = $1,340 + $13 = **≈ $1,353**.
- **Cognito Lite:** (100,000 − 10,000 free) × $0.0055 = $495 + 900,000 × $0.0046 = $4,140 → **$4,635**.
