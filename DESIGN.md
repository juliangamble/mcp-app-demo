# Design: In-Chat Account Sign-Up for "CD Financial Group" (MCP Apps on Claude)

> **Internal demo.** CD Financial Group is a fictional brand. No real financial product, no real money, no real personal data.

## 1. Summary

A user in **Claude web** (with the demo connector enabled) asks to see what CD Financial Group offers for their cash. Claude shows an interactive panel **inside the chat**. The panel holds **factual product information** and an **"Open a CD Cash Account"** sign-up form. The user signs up, verifies their phone (fake SMS), confirms their identity (mock check, always passes) and "deposits" money by PayID (simulated). Later in the conversation they can **check their balance**.

**Privacy principle:** the user's personal details go **straight from the in-chat form to CD Financial Group's server**. Claude never receives them. The only thing Claude is told is **that sign-up succeeded**.

The demo is built in **TypeScript** as an **MCP App**: an MCP server whose tools come with an interactive HTML UI that Claude renders inline.

## 2. Background: what this is called

| Name | What it is |
|---|---|
| **ChatGPT Apps / Apps SDK** (OpenAI, Oct 2025) | The version shown in the Expedia and Booking.com demos. Built on MCP plus OpenAI-specific UI extensions. |
| **MCP Apps** (`io.modelcontextprotocol/ui` extension) | The **standards-based** successor, developed jointly by Anthropic, OpenAI and the MCP community. Supported by **Claude (web/desktop)**, ChatGPT and other MCP hosts. |

**Decision:** MCP Apps on Claude web. Section 15 covers what ChatGPT would need.

> Verify API names against the current spec and SDK before building: https://github.com/modelcontextprotocol/ext-apps

## 3. Goals and non-goals

**Goals**
- The full journey inside Claude web: **ask → read product facts → sign up → verify phone → ID check → PayID deposit → confirmation → check balance later**.
- **Zero personal data through Claude**. Claude is told only "sign-up completed successfully".
- **No financial advice:** factual information only. Users choose for themselves (section 6).
- **Locked to the demo:** only someone holding the secret connector URL can use it, and it isn't discoverable by the public (section 11).
- As little security friction as possible for the presenter.
- Runs locally behind a tunnel, with a documented path to Cloudflare Workers.

**Non-goals**
- Real KYC/AML, real payments, real SMS, interest calculation (phase 2), regulatory compliance.
- A public listing in any app directory.
- Resembling any real brand.

## 4. User journey

```
User: "What does CD Financial Group offer for my cash?"
  │
  ▼
Claude calls  show_cd_products()            → Claude receives: factual product text only
  │   UI (ui://cdfg/app): product facts + general-information notice
  │                        [Open a CD Cash Account]
  ▼
Sign-up form (in the iframe; submits DIRECTLY to the CD Financial API)
  │  1. Details   name, email, password, mobile
  │       └─ email already registered → "Sign in instead" (view switches to sign-in)
  │  2. Verify mobile   "Demo code: 482913" shown on screen, auto-filled after ~2 s,
  │                     [Skip] link always visible
  │  3. Identity   licence state, licence number, card number + consent
  │                     → "Checking your identity…" spinner (~1.5 s) → ✓ Verified (always)
  │  4. Deposit   amount (AUD) → PayID instructions → [I've sent it]
  │                     → "Waiting for payment…" (~3 s) → ✓ Received
  │  5. Done   account number, balance, "Explore products" (facts)
  ▼
UI tells Claude only: "Sign-up completed successfully."
  ▼
Claude: "You're all set. Anything else I can help with?"

Later — User: "What's my CD balance?"
  ▼
Claude calls  check_cd_balance()            → Claude receives: "Balance panel shown."
  │   UI: sign-in (email + password, direct to API) → balance shown in the iframe only
```

## 5. Architecture

Two logically separate services. Locally they run in one Node process behind one tunnel.

```
┌──────────────────── Claude (web) ───────────────────────┐
│  Conversation                                           │
│   ┌──────────── sandboxed iframe ─────────────────┐     │
│   │  CD Financial UI (HTML/JS bundle)             │─────┼──── HTTPS (fetch, CORS) ───┐
│   │  @modelcontextprotocol/ext-apps  App          │     │   personal data goes       │
│   └──────────────▲────────────────────────────────┘     │   ONLY on this path        │
│                  │ postMessage: tool results,           │                            │
│                  │ "sign-up completed successfully"     │                            │
│        Claude MCP client                                │                            │
└──────────────────┼──────────────────────────────────────┘                            │
                   │ MCP (Streamable HTTP) — no personal data                          │
┌──────────────────▼────────────────────┐       ┌──────────────────────────────────────▼──┐
│  MCP server   /mcp/<secret>           │       │  CD Financial API   /api/*              │
│   tools: show_cd_products             │ mints │   POST /api/signup/start                │
│          start_cd_signup              │──────►│   POST /api/otp/verify                  │
│          check_cd_balance             │ token │   POST /api/identity                    │
│   resource: ui://cdfg/app             │       │   POST /api/deposit/payid/confirm       │
│   (static product facts)              │       │   POST /api/signin                      │
└───────────────────────────────────────┘       │   GET  /api/balance                     │
                                                │   /admin  (list accounts, reset demo)   │
                                                │   storage: SQLite (local) / D1 (Workers)│
                                                └─────────────────────────────────────────┘
```

### 5.1 How MCP Apps works (the parts this design relies on)
1. A tool declares a UI by pointing to a `ui://` resource (`_meta.ui.resourceUri`).
2. The resource is one HTML document (`text/html;profile=mcp-app`), rendered by Claude in a **sandboxed iframe**.
3. The UI talks to Claude over JSON-RPC via `postMessage`: it receives tool results, can call tools, and can **update the model's context**.
4. The UI declares a **CSP** on the **resource** (`_meta.ui.csp` in the `resources/read` content item; hosts ignore CSP on the tool). Its `connectDomains` list is what allows the iframe to `fetch` the CD Financial API directly. **This design depends on Claude honouring it** (milestone 0).
5. The resource can optionally request a **dedicated sandbox origin** (`_meta.ui.domain`, host-specific format; for Claude, e.g. `{hash}.claudemcpcontent.com`). A stable origin makes the API's CORS allow-list (`ALLOWED_ORIGINS`) predictable.
6. Tools set `_meta.ui.visibility`: `["model","app"]` (default) or `["app"]` for app-only. App-only tools still appear in the server's `tools/list`, and the **host** is responsible for hiding them from the model.

### 5.2 Keeping personal data out of Claude
- **Form input** stays inside the cross-origin iframe. The host can't read it, and it is sent straight to `/api/*` by `fetch`.
- **Tool inputs** from Claude carry no personal data (the tools take no parameters, or only a view name).
- **Tool results** to Claude contain only static product facts or fixed status text.
- **API session token:** each tool call mints a short-lived random token (10 min, not personal) and passes it to the UI, in the result's `_meta`. The spike confirmed that Claude's model sees only the text `content`, not `_meta` or `structuredContent`, while the UI receives all three. The UI must present it to call `/api/*`.
- **Model context update:** exactly one fixed string, `"Sign-up completed successfully."`. No name, account number or amount.
- **Balance** is fetched by the iframe directly and shown only in the iframe. Claude is told only `"Balance panel shown."`
- **Reminder in the UI:** "Please enter your details only in this form, not in the chat."

**Fallback if Claude blocks the iframe's direct `fetch`:** the panel shows a button that opens the sign-up form as a **CD-hosted page in a new browser tab** (via the host's open-link request). Data still goes straight to CD, but the user leaves the chat window.

### 5.3 Verified in Claude web (spike, 2026-12-07)
| Question | Result |
|---|---|
| Does Claude reach the server? | Yes, from US IP addresses with user agent `Claude-User`. Geo-blocking must leave the demo host open (14.1). |
| Can the panel `fetch` the CD API directly? | Yes, with the API's origin in `connectDomains`. The request comes from the user's browser. |
| Panel origin | `https://{hash}.claudemcpcontent.com`, **different in every conversation** (2026-12-10; ext-apps: the default sandbox origin is "typically per-conversation"). So `ALLOWED_ORIGINS` is `https://*.claudemcpcontent.com`, and the API token, not the origin, authorises each call. |
| What does the model see of a tool result? | Only the text `content`. `structuredContent` and `_meta` reach the panel but not the model. |
| Does `updateModelContext` reach the model? | Yes, Claude refers to it on its next turn. |
| Does Claude stay neutral on products? | In testing, yes: it listed the facts side by side with a general-information note. |
| Does Claude cache the panel HTML? | Yes, by resource URI. So the URI carries a build ID: `ui://cdfg/app-<build>`, a hash of the panel HTML and `PUBLIC_URL`. The panel shows the same ID in its footer. |
| Two panels in one chat? | Work, each in its own iframe (tested 2026-12-09). |
| Full sign-up in the panel? | Works (2026-12-10): details, code, identity and PayID deposit went straight to the API; afterwards Claude knew only "Sign-up completed successfully." It showed a "Check the app on screen" step before replying; what that step can read is still to be checked (§5.2). |

## 6. Products without giving advice

Australian law treats a recommendation, or an opinion that could influence a decision, as financial product advice, and that requires an AFS licence. The demo therefore gives **factual information only**:

- **The sign-up is for a CD Cash Account** (a platform cash account). It is the entry point, and users "put their cash in" first. Investment products are presented afterwards as **facts to explore**, not as suggestions.
- **Product facts** use the same fields for every product, in a fixed order: name, type, rate (indicative), fees, minimum amount, access/term, and links to the (fictional) PDS and TMD.
- **No ranking, no "best for you", no questions about personal circumstances**, and no comparison verdicts. The UI never highlights one product above another.
- **Notice on every product view:** "This is factual information only and is not financial advice. It doesn't take your objectives, financial situation or needs into account. Read the PDS and TMD before deciding. *Internal demo, not real products.*"
- **Tool descriptions and tool result text tell Claude** to present the information neutrally and not to recommend a product. Claude's own replies can't be fully controlled, which is acceptable for an internal demo and noted as a risk for any real use.

**Demo products** (fictional, static):

| Product | Type | Indicative rate | Fees | Minimum | Access |
|---|---|---|---|---|---|
| CD Cash Account | Cash account (sign-up product) | 4.10% p.a. variable | Nil | $0 | At call |
| CD Term Deposit 12m | Term deposit | 4.50% p.a. fixed | Nil | $5,000 | 12 months, 31 days' notice to break |
| CD Diversified Growth Fund | Managed fund | n/a (market-linked) | 0.65% p.a. | $1,000 | Daily unit pricing |

## 7. MCP tools

| Tool | Visible to | Input | What Claude receives | UI view |
|---|---|---|---|---|
| `show_cd_products` | model + app | none | product facts (text) + "factual information only" note | Products |
| `start_cd_signup` | model + app | none | `"Sign-up form shown."` | Sign-up |
| `check_cd_balance` | model + app | none | `"Balance panel shown."` | Sign-in → Balance |

All three use the same UI resource, `ui://cdfg/app-<build>` (the build ID changes with every panel build, so Claude never serves a cached old panel). The panel picks the view from the tool name. Every result's `_meta` carries data for the panel only: the API base and a fresh API token.

**API tokens.** Each tool call mints a random 256-bit `tool` token (10 minutes), returned in `_meta.cdfg.token`, which the model never sees. The panel sends it as `Authorization: Bearer …` straight to `/api`. Starting sign-up returns a `signup` token (30 minutes) bound to the new account; the verify, identity and deposit steps take the account from it, never from the request body, and it can't read the balance. Finishing sign-up or signing in returns a `session` token (30 minutes) bound to the account. Only SHA-256 hashes of tokens are stored, tokens are never logged, and every `/api` route except `/health` and `/panel-event` requires one. Missing, unknown and expired tokens all get the same `401`; other origins get `403` before any token check.

The server writes the API base URL and the build ID into the panel HTML when serving it. While loading, the panel reports fixed lifecycle events (no user data) to `POST /api/panel-event` for diagnostics; whether to keep this for the demo is TASKS 10.0.

## 8. Sign-up details

### 8.1 Fields and validation

| Step | Field | Validation (client + server, shared zod schema) | Storage |
|---|---|---|---|
| Details | Full name | 2–100 chars | plain |
| | Email | valid format, normalised. **Duplicate → offer sign in** | plain, unique |
| | Password | ≥ 12 chars, strength meter | PBKDF2-SHA256 hash + salt (WebCrypto) |
| | Mobile | Australian mobile: `04xx xxx xxx` or `+61 4xx xxx xxx` → stored as E.164 | plain |
| Verify | SMS code | 6 digits. **Demo:** shown on screen, auto-filled after ~2 s, Skip allowed | `phone_verified` flag (true only for a correct code; Skip leaves it false) |
| Identity | Licence state/territory | NSW, VIC, QLD, WA, SA, TAS, ACT, NT | plain |
| | Licence number | alphanumeric, 4–10 chars (lenient, since formats vary by state) | AES-GCM encrypted, last 3 kept for display |
| | Card number | alphanumeric, 6–10 chars (lenient, since length varies by state) | AES-GCM encrypted |
| | Consent | "I consent to CD checking my identity" (required) | timestamp + version |
| Deposit | Amount | AUD, $1–$1,000,000, 2 dp | integer cents |

The identity check **always passes**, after a short spinner so the step is visible in the demo.

### 8.2 Duplicate email → sign in
`POST /api/signup/start` returns `409 email_exists`. The UI replaces the form with a **sign-in view**, with the email pre-filled. After signing in it goes to the balance view, or resumes at the first incomplete step (verify / identity / deposit) if the earlier sign-up was abandoned.

`POST /api/signin` (tool token; body `{ email, password }`):
- A finished account gets a **session** token. An abandoned sign-up gets a **signup** token and its step instead, plus a fresh demo code if the step is verify, so it can resume.
- Any failure is `400 signin_failed`, the same for an unknown email and a wrong password, with one generic message. An unknown email is still checked against a decoy password hash, so the response time doesn't reveal which emails are registered. (Not 401: the panel reads 401 as an expired token.)
- Attempts are limited by the per-IP rate limit (TASKS 10.3); there's no per-account lockout in the demo.

### 8.3 PayID deposit (simulated)
1. The user enters an amount.
2. The UI shows **PayID:** `deposits@cdfinancial.example`, **Reference:** `CD-48213` (the account number), and the amount. *(The PayID is a non-resolvable demo address, labelled "Demo, do not send money".)*
3. The user taps **[I've sent it]**. The UI shows "Waiting for payment…" for about 3 seconds, then **✓ Received**.
4. The server records the deposit as `received`, and the balance equals the deposit.

There are **no card fields anywhere**, so the browser never offers to save card details.

**Other deposit options (not built):**

| Option | Notes |
|---|---|
| **PayTo** | User approves a payment agreement in their banking app. Good for recurring deposits. Needs a PayTo-enabled payments provider. |
| **BPAY** | Biller code + reference. Familiar, but slow (next business day). |
| **Direct debit** | BSB + account number with a DDR authority. Slow, and dishonour risk. |
| **Card via hosted checkout** (e.g. Stripe test mode) | Card entered on the provider's hosted page in a new tab, never in the iframe. Fast, but card fees, and it leaves the chat. |
| **Real PayID/Osko via a bank API** | Unique PayID per customer with automatic reconciliation. Needs a banking partner. |

### 8.4 Fake SMS: other options (not built)

| Option | Notes |
|---|---|
| **On-screen demo code, auto-fill, Skip** (chosen) | Looks real, never blocks the demo. |
| Real SMS (e.g. Twilio, MessageMedia, AWS SNS) | Real proof of phone ownership. Costs money, needs a sender ID, and can be slow or fail. |
| WebOTP API | Browser auto-reads the SMS code. Mobile Chrome only, and unlikely to work inside a sandboxed iframe. |
| Email verification link | Verifies email rather than phone. Leaves the chat. |
| Verify later | Let the account open now and verify the phone before the first withdrawal. Least friction. |

### 8.5 Password: other options (not built)

| Option | Notes |
|---|---|
| **Typed in the chat form** (chosen) | Simplest. The password goes iframe → CD API directly. |
| Passkeys (WebAuthn) | Phishing-resistant, no password. WebAuthn inside a sandboxed iframe needs explicit host permission, which Claude probably doesn't grant. |
| Magic link / email OTP | No password. Leaves the chat to open email. |
| Set password later | Open the account in chat and email a "set your password" link. |
| OAuth account linking via the connector | The user signs in on CD's own site when adding the connector, so Claude holds only a token. Strongest, but more setup. |

## 9. Check balance

`check_cd_balance` opens the UI on a sign-in view (email + password → `POST /api/signin` → session token held **in memory only** in the iframe). Then `GET /api/balance` shows account number, name and balance. If the same iframe has just completed sign-up, it skips sign-in.

`GET /api/balance` needs a **session** token (a signup token for a half-finished sign-up gets 403) and returns `{ accountId, fullName, balanceCents }` with `Cache-Control: no-store`; `404 account_gone` after a demo reset.

The balance equals the deposit amount. **Interest is phase 2** (section 17).

## 10. Admin page

`GET /admin` is protected by HTTP Basic auth (password from the `ADMIN_PASSWORD` env var).

- A table of accounts: account number, name, email, mobile (verified ✓), licence state + `•••123`, balance, created time.
- **[Reset demo]** button (with confirm) → `POST /admin/reset` deletes all accounts, deposits, sessions and OTPs.
- Auto-refreshes every 5 seconds, so it can stay open on a second screen while presenting.
- Shown with the CD logo and an "INTERNAL DEMO" banner.

## 11. Locking it down (minimum friction)

| Layer | Mechanism | Presenter effort |
|---|---|---|
| Discovery | Not listed in any directory. It only exists in the presenter's Claude account as a custom connector | none |
| MCP endpoint | **Secret path** `/mcp/<MCP_SECRET>` (32+ random chars). Other paths return 404 | paste the URL once |
| CD API | Every call needs an **API session token** minted by an MCP tool call (10-min TTL). **CORS** allows only the Claude sandbox origin(s) found in milestone 0 | none |
| Admin | HTTP Basic auth | type the password once |
| Abuse | Per-IP rate limit on `/api/*`, request size limits, `noindex` headers, no product data unless the token is valid | none |
| Data | Made-up data only, and the reset button clears everything | none |

A possible later upgrade is OAuth on the connector, so only the presenter's sign-in works (see 8.5).

**Claude sandbox origin (spike, 2026-12-07):** `https://6b69bad704cb6748cf39345414ac3235.claudemcpcontent.com`, recorded with a test connector URL. Claude gives each MCP App iframe an origin of the form `https://{hash}.claudemcpcontent.com`. The hash differs between conversations, not just between connector URLs (corrected 2026-12-10: a new chat on the same connector got a new origin). So `ALLOWED_ORIGINS` is the wildcard `https://*.claudemcpcontent.com` (one subdomain label, https only). That still refuses every other website; what authorises a call is the API token from the tool result.

## 12. Data model

```sql
accounts(id TEXT PK,            -- "CD-48213"
         full_name, email UNIQUE, mobile_e164, phone_verified INT,
         password_hash, password_salt,
         licence_state, licence_number_enc, licence_last3, licence_card_enc,
         identity_status,        -- 'unchecked'|'verified'
         signup_step,            -- 'verify'|'identity'|'deposit'|'complete' (created after details)
         created_at)
deposits(id TEXT PK, account_id FK, amount_cents INT, method 'payid',
         reference, status, created_at)
consents(account_id FK, kind, version, accepted_at)
api_tokens(token PK, kind 'tool'|'session', account_id NULL, expires_at)
otps(account_id FK, code, expires_at)   -- one live code per account
```

Times are milliseconds since the epoch; emails are unique ignoring case. The `Store` interface (in `cd-api`) is async so the same routes work on SQLite (Node's built-in `node:sqlite`, in `packages/node`), D1 (Workers, later) and memory (tests). One shared contract test suite runs against every implementation. Schema changes are numbered migrations tracked with `PRAGMA user_version`.

## 13. Repository layout

```
mcp-app-demo/
├── assets/logo.svg                # original placeholder logo (internal demo)
├── packages/
│   ├── shared/                    # zod schemas, types, product facts, constants
│   ├── mcp-server/src/            # tools + ui:// resource (runtime-agnostic)
│   ├── cd-api/src/                # /api/* routes, /admin, services, stores
│   │   ├── services/              # otp, identity (mock), payid (mock), crypto
│   │   └── store/                 # Store interface, MemoryStore, shared contract tests
│   ├── ui/src/views/              # products, signup steps, signin, balance, done
│   ├── node/                      # local entry: one process, /mcp/<secret> + /api + /admin; SqliteStore (node:sqlite)
│   └── worker/                    # Cloudflare Workers entry + wrangler.toml; D1Store
├── DESIGN.md
└── README.md
```

**Stack:** Node 24 LTS (`.nvmrc`), TypeScript, `pnpm` workspaces, `@modelcontextprotocol/ext-apps` (2.x) with the **v2 MCP SDK split packages** `@modelcontextprotocol/server`, `/node`, `/client` (the old `@modelcontextprotocol/sdk` 1.x is not compatible with ext-apps 2.x), `zod` 4, `hono` (HTTP routing that runs on both Node and Workers), `zod`, Vite + Preact + `vite-plugin-singlefile` for the UI, WebCrypto for hashing and encryption, `vitest`.

**Config (env):** `PUBLIC_URL`, `MCP_SECRET`, `ADMIN_PASSWORD`, `ENCRYPTION_KEY`, `ALLOWED_ORIGINS`.

## 14. Running and hosting

### 14.1 Local + named tunnel (the demo)
1. `pnpm install && pnpm build`
2. `cloudflared tunnel --config ~/.cloudflared/cdfg-demo.yml run cdfg-demo` → stable URL `PUBLIC_URL` (a subdomain on a Cloudflare-managed domain; the real value lives in `.env`) (quick `trycloudflare.com` tunnels proved unreliable: DNS failures and `429` rate limits).
3. Start with `PUBLIC_URL` set (in `.env`) and run `pnpm start`. `PUBLIC_URL` goes into the UI's CSP `connectDomains` and the API's CORS settings.
4. Claude web → **Settings → Connectors → Add custom connector** → `<tunnel url>/mcp/<MCP_SECRET>`.
5. Open `<tunnel url>/admin` on a second screen.
6. In a chat with the connector enabled: *"What does CD Financial Group offer for my cash?"*

**Connector reachability (resolved):** Claude connects from Anthropic's cloud (US IPs, user agent `Claude-User`), so anything at the Cloudflare edge for the domain (bot protection, Access policies, IP or country rules) can block it even when the URL works from a browser. During the spike, the connector got a `403` on the named-tunnel domain. The cause was a zone-wide WAF custom rule blocking non-Australian traffic. The fix excludes the demo hostname from that rule (`http.host ne "<demo host>"`), so the other services on the domain keep the geo-block. Any future geo-blocking rule must also leave out the demo hostname, or Claude (and ChatGPT) can't connect.

**Tunnel limitations:** the laptop must stay on. A brief `530` can appear while the tunnel connects. (The named tunnel already gives a stable URL, so the connector is added once.) Free tunnels add latency, may show interstitials and have rate limits.

### 14.2 Cloudflare Workers (later)
- **Needs:** a Cloudflare account (free plan is fine), the `worker/` entry using the same Hono app and MCP tools, **D1** for storage (`D1Store`), secrets via `wrangler secret put`, the UI bundled in as a string, and `wrangler deploy`. Native modules are avoided throughout (WebCrypto, no `better-sqlite3` in the Worker build).
- **Solves:** the URL changing (stable `*.workers.dev` or custom domain), needing the laptop on, tunnel interstitials and limits, and latency.
- **Doesn't solve:** access control (the secret path and tokens still do that job). Debugging is harder (`wrangler dev`), and every change needs a deploy.
- **Data location:** see 16.2. Fine for made-up data.

## 15. Making it work on ChatGPT
- **Protocol:** ChatGPT supports MCP Apps, so the same server and UI should render. Test whether it honours `connectDomains` for the direct-to-API `fetch`, and its sandbox origin for CORS.
- **Connecting:** enable **Developer mode** in ChatGPT settings, then add the server as a custom app by URL. Availability depends on the ChatGPT plan.
- **Public listing:** this requires OpenAI's review. OpenAI's app guidelines restrict collecting sensitive data in apps, such as **passwords and government identifiers** (a licence number is one). Even with direct-to-company submission, a listed app would likely need those fields on CD's own site, or OAuth account linking. *(Verify against the current guidelines.)*
- **Auth:** per-user auth would use OAuth 2.1 with dynamic client registration, the same MCP auth spec as Claude.

## 16. Privacy and storage in Australia (for future real users)

### 16.1 Demo
Made-up data only. The API is hosted on the presenter's laptop (in Australia) via the tunnel, or on Cloudflare later. Reset clears everything.

### 16.2 What real users would require
- **Privacy Act 1988 / Australian Privacy Principles:** a collection notice at the form (APP 5), and use only for stated purposes (APP 6). **APP 8:** disclosing personal information to an overseas recipient makes CD accountable for how that recipient handles it. This is the reason personal data must not go through Claude, whose servers are outside Australia. **APP 11:** reasonable security, and destruction or de-identification when the data is no longer needed.
- **Notifiable Data Breaches scheme:** assess and notify the OAIC and affected individuals of eligible breaches.
- **AML/CTF Act:** real customer identification (KYC), screening, and keeping identification records for at least 7 years.
- **Identity checks:** use the **Document Verification Service (DVS)** via an accredited gateway. Licence card numbers are required for DVS licence checks.
- **Hosting in Australia:** run the API and database in an Australian region (e.g. AWS `ap-southeast-2` Sydney, Azure Australia East, GCP `australia-southeast1`), with backups and logs also in Australia.
- **Cloudflare specifically:** Workers run at whichever edge serves the request, and a D1 location hint (`oc`, Oceania) is a hint, not a guarantee. Keeping processing and storage in Australia would need Cloudflare's Data Localization Suite / Regional Services (Enterprise; check Australian region availability), or hosting the API in an Australian cloud region instead.
- **Third parties:** SMS, ID-check and payment providers must also keep data in Australia, or be covered under APP 8.
- **Encryption:** use managed keys (KMS/HSM) rather than an env var, and field-level encryption for licence data.
- **Financial services:** an AFS licence (and an ADI or partner arrangement for deposits), PDS/TMD and design-and-distribution obligations, and complaints handling (AFCA).

## 17. Phase 2 and later
- **Interest accrual** on the CD Cash Account (daily accrual, monthly credit), shown in the balance view.
- More post-sign-up tools: transactions, move money into a term deposit (still user-initiated, no advice).
- OAuth on the connector.
- Cloudflare Workers deployment.
- Real logo from the brand owner (replacing `assets/logo.svg`).

## 18. Connector options

| Option | Who can use it | Notes |
|---|---|---|
| **Custom connector on the presenter's personal Claude account** (chosen) | the presenter only | Added in Settings → Connectors. Check that the plan supports custom connectors. |
| Organisation connector (Claude Team / Enterprise) | members the org admin enables it for | An admin adds it once for the org. Good for letting colleagues run the demo. |
| Claude Desktop | the presenter | Same remote connector. A local server is also possible, but the iframe still needs to reach the CD API. |
| Anthropic connector directory | anyone | Requires review, and conflicts with "demo only". **Not wanted.** |

## 19. Milestones
0. **Spike (go/no-go): ✅ GO (2026-12-07).** Connector, iframe rendering, direct `fetch` via `connectDomains`, `_meta` hidden from the model, and the model-context update all work in Claude web. The named-tunnel domain's 403 was a geo-blocking WAF rule, now fixed (14.1).
   Original plan: first confirm Claude's connector can reach the server through the tunnel (see the connector reachability issue in 14.1). Then a minimal MCP App in Claude web whose iframe `fetch`es a tunnel URL declared in `connectDomains`. Record the iframe's origin (for CORS) and confirm that the `_meta` token is not visible to the model. If the `fetch` is blocked, switch to the new-tab fallback (5.2).
1. **Skeleton:** pnpm monorepo, Hono app with `/mcp/<secret>`, `show_cd_products` text-only, connected via tunnel.
2. **UI shell:** `ui://cdfg/app` with logo, demo banner, products view and general-information notice.
3. **Sign-up:** details → OTP → identity → PayID → done, with direct API calls, validation and the SQLite store.
4. **Duplicate email + sign-in + check balance.**
5. **Admin page + reset.**
6. **Privacy pass:** confirm Claude's context holds only the fixed strings. Rate limits, CORS lock-down.
7. *(Later)* Workers + D1, interest (phase 2).

## 20. Defaults chosen (change if wanted)
- The sign-up product is the **CD Cash Account**. The term deposit and fund are facts to explore.
- Rates and fees in section 6 are invented placeholders.
- Deposit limits are $1–$1,000,000. The demo SMS code auto-fills after about 2 s. The identity spinner runs about 1.5 s and the PayID wait about 3 s.
- Sign-in sessions live only in the iframe's memory (no cookies or localStorage), so each new panel asks for sign-in again.
