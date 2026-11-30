# Login & security — setup and reasoning

The dashboard is behind a login. This document is what you need to switch it on,
what it actually protects, and what it does not.

---

## 1. Generate the secrets

On your own machine, in the project folder:

```bash
npm run secrets
```

It asks for a password twice, hidden, and prints three values. **The password is
never written to a file, never sent anywhere, and never shown on screen.** Only
its scrypt hash leaves the tool, and a hash cannot be turned back into the
password — not by an attacker, and not by you. If it is lost, run the tool again
and replace the variable.

No password? `npm run secrets -- --generate` invents a strong one and shows it
once. Put it straight into the team password manager.

---

## 2. Put them in Vercel

Project → **Settings** → **Environment Variables**. Add all three to
**Production**, **Preview** and **Development**:

| Variable | What it is |
|---|---|
| `AUTH_USERNAME` | the team account name, e.g. `team` |
| `AUTH_PASSWORD_HASH` | the `scrypt$…` line from step 1 |
| `SESSION_SECRET` | the long random string from step 1 — signs session cookies |

Then **Redeploy**. Environment variables are read at request time, but a deploy
is the cleanest way to be sure.

If any of the three is missing the API refuses every request with a 503 rather
than letting anyone in. A broken deploy is safer than an open one.

---

## 3. Move the workbook

```
my-app/
  data/
    Dashboard Data 06 Agustus 2026 (Value) Updated.xlsx   ← move it here
  src/
    Data/                                                  ← delete the folder
```

Commit and push the file. `/api/report` serves the newest spreadsheet in `data/`,
and only to a signed-in session.

Until you move it the server still finds it in `src/Data/` — that fallback exists
so pulling this change does not blank your dashboard, not because the old
location is fine.

---

## 4. Check the repository is private

`https://github.com/dennishuang03-hub/Dashboard` → Settings → General → Danger
Zone → **Change repository visibility → Private**.

This matters more than everything above. The workbook is committed to Git, so a
public repo publishes the report regardless of how good the login is. The
dashboard cannot protect a file that GitHub is also serving.

---

## What this actually protects

**The data is served by the server, not shipped to the browser.** That is the
whole design. Before, the workbook was a Vite asset with a public URL: anyone who
loaded the page could open the Network tab and download the regional report, and
any login drawn in React would have been decoration — the visitor's browser runs
that code and can be told to skip it.

Now `/api/report` reads the session cookie before it opens the file. Editing the
JavaScript still lets someone render an empty dashboard. It does not produce
data, because the data was never sent.

The specific measures:

- **scrypt** password hashing (N=32768, r=8) — about 100 ms and 34 MB per guess.
  A ten-million-word list costs roughly eleven CPU-days *per server instance*.
  The stored value is a hash; a leak of the environment variables does not hand
  anyone the password.
- **Constant-time comparison** on username, password digest and cookie
  signature, so response timing leaks nothing about how close a guess was.
- **One error message** for every login failure, so the form cannot be used to
  discover which usernames exist.
- **A response-time floor** on `/api/login`, so a wrong username and a wrong
  password take the same time.
- **HMAC-SHA256 signed sessions.** The cookie says who you are; the signature
  makes it un-editable without `SESSION_SECRET`. Deliberately not a JWT — that
  format's `alg` header is a well-known source of authentication bypasses, and
  this app needs exactly one algorithm.
- **HttpOnly + Secure + SameSite=Strict** cookie. JavaScript cannot read it, so
  an XSS bug cannot steal the session; it never travels over plain HTTP; and it
  is never sent on a request another site started, which is what makes CSRF a
  non-event here. This is also why the token is *not* in `localStorage` — that
  is precisely a token any injected script can read.
- **An Origin check** on every POST, as a second lock on the same door.
- **8-hour sessions.** A shift, not a month.
- **Security headers** in `vercel.json`: a content-security policy, HSTS,
  `X-Frame-Options: DENY` (no clickjacking), `nosniff`, `no-referrer`.
- **`no-store` on every API response**, so Vercel's shared CDN never holds a copy
  of one person's answer and serves it to the next request.

## What it does not protect against

Worth being straight about.

- **A shared password.** The HQ account is one password, and everyone who has
  it sees everything. When someone leaves the team, rotate it (step 1 and 2
  again). Agent accounts are shared within each agent the same way.
- **Brute force from many IPs.** The rate limiter lives in each serverless
  instance's memory, so it is neither shared nor durable — an attacker who
  reconnects enough will meet a fresh instance. scrypt's cost is the real
  defence, together with a long password. If you want a hard limit, add Vercel
  KV or Upstash Redis and move the counter there.
- **A public GitHub repo.** See step 4.
- **Someone already signed in on an unlocked machine.** No software fixes this.
- **Phishing.** A convincing fake login page collects passwords no matter how
  the real one is built.

---

## Agent accounts (one per agent)

Besides the HQ account above, each of the ten agents can have its own login. An
agent login sees **only its own agent**: its own Data Agen figures, its own
DP/CP, its own rows in every submenu, and its own RMs on Pencapaian RM — no
other agent, no Jawa-Bali totals, no comparison between agents.

### Create them

```bash
npm run secrets -- --agents
```

It makes a username and a strong password for every agent (`tangerang`,
`bekasi`, … `jakarta`), shows each password **once**, and prints one value to
paste into Vercel:

| Variable | What it is |
|---|---|
| `AUTH_AGENT_ACCOUNTS` | the `[{"user":…,"hash":…,"agent":…}, …]` line it prints |

Add it under Production, Preview and Development, then **Redeploy**. Send each
agent their own username and password. The HQ variables (`AUTH_USERNAME`,
`AUTH_PASSWORD_HASH`, `SESSION_SECRET`) stay as they are.

### Reset one agent's password

```bash
npm run secrets -- --agents BEKASI
```

It prints a new password and one `{"user":"bekasi",…}` entry. In Vercel, edit
`AUTH_AGENT_ACCOUNTS`, replace the old `"user":"bekasi"` entry with the new
one, and Redeploy.

### Remove an agent's access

Delete its entry from `AUTH_AGENT_ACCOUNTS` and Redeploy. Anyone signed in with
it is signed out on their next click — the server checks the account still
exists on every request, not only at login.

### How it works

The filtering happens **on the server** (`api/_lib/agentScope.ts`). For an agent
session, `/api/report` builds a copy of the workbook with every other agent's
rows and every total row removed, and sends only that. Hiding the rest in the
browser would not be a restriction — the numbers would still have been sent,
and anyone can open the browser's Network tab. A tab the server cannot filter
(no Agent / Regional column) is left out of the agent's copy entirely.

To preview an agent's view locally: `DEV_AGENT=BEKASI npm run dev`.

---

## Local development

### Working on the dashboard — `npm run dev`

`src/devConfig.ts` has one line in it:

```ts
export const SKIP_LOGIN = true
```

`true` skips the login screen entirely; `false` shows it. The dev server stands
in for `/api/report` and serves the workbook straight from `data/`, so you get a
working dashboard with no Vercel and no sign-in.

**You do not need to switch it back before deploying.** `import.meta.env.DEV` is
`false` in a production build, so the flag folds to `false` at compile time and
the branch is removed from the bundle — it is not read in production. And even if
it were, skipping the login only changes what the browser *draws*: the numbers
come from `/api/report`, which checks the session cookie on the server. A
bypassed screen in production shows an empty dashboard, not your data.

The dev stand-in lives in `devApi()` in `vite.config.ts`. It cannot ship —
`apply: 'serve'` keeps Vite from loading it during a build, and the config file
is never bundled into the client.

### Working on the login itself — `vercel dev`

The stand-in deliberately accepts any password, because a fake check running on
your own machine tests nothing. To exercise the real thing:

```bash
npm i -g vercel     # once
vercel link         # once, connects this folder to the project
vercel env pull     # writes .env.local — it is gitignored
vercel dev          # UI + the real functions together
```

Note that `AUTH_PASSWORD_HASH` and `SESSION_SECRET` are marked **Sensitive** in
Vercel, so `vercel env pull` will not retrieve them. Add them to `.env.local` by
hand — the file is gitignored.
