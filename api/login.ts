/**
 * POST /api/login — the only place a password is ever checked.
 *
 * The browser sends `{ username, password }` over HTTPS and gets back a session
 * cookie or a refusal. It never receives the hash, the salt, the signing key, or
 * any hint about which half of the pair was wrong.
 */
import {
  issueSession, readAgentAccounts, readEnv, safeEqual, sessionCookie, verifyPassword, SESSION_TTL_S,
} from './_lib/auth.js'
import type { Role } from './_lib/auth.js'
import { AGENT_SET } from './_lib/agents.js'
import {
  BAD_CREDENTIALS, clientKey, json, lockedFor, noteFailure, noteSuccess, originAllowed,
} from './_lib/guard.js'
import { adapt } from './_lib/adapt.js'

/**
 * Every login answer takes at least this long.
 *
 * Without it the shape of the response time is a side channel: a wrong username
 * returns immediately, a wrong password returns after scrypt has run. Padding
 * both to the same floor means the two are indistinguishable from outside, and
 * it costs a real user a quarter of a second once per shift.
 */
const FLOOR_MS = 250

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms))

async function settle<T>(started: number, value: T): Promise<T> {
  const left = FLOOR_MS - (Date.now() - started)
  if (left > 0) await sleep(left)
  return value
}

async function login(req: Request): Promise<Response> {
  const started = Date.now()

  if (req.method !== 'POST') {
    return json({ error: 'Metode tidak diizinkan.' }, 405, { Allow: 'POST' })
  }
  if (!originAllowed(req)) {
    return json({ error: 'Permintaan ditolak.' }, 403)
  }

  const env = readEnv()
  if (!env.ok) {
    /* Logged for whoever deployed it; the caller is told nothing useful. */
    console.error('[login] missing configuration:', env.missing.join(', '))
    return json({ error: 'Server belum dikonfigurasi.' }, 503)
  }

  const who = clientKey(req)
  const locked = lockedFor(who)
  if (locked > 0) {
    const mins = Math.ceil(locked / 60000)
    return json(
      { error: `Terlalu banyak percobaan. Coba lagi dalam ${mins} menit.` },
      429,
      { 'Retry-After': String(Math.ceil(locked / 1000)) },
    )
  }

  let username = ''
  let password = ''
  try {
    const body = (await req.json()) as { username?: unknown; password?: unknown }
    if (typeof body.username === 'string') username = body.username
    if (typeof body.password === 'string') password = body.password
  } catch {
    return json({ error: 'Permintaan tidak valid.' }, 400)
  }

  /* Bound the work before doing any. scrypt hashes whatever it is handed, so an
     unbounded field is an invitation to send a megabyte and watch the server
     spend a second on it. */
  if (!username || !password || username.length > 128 || password.length > 512) {
    noteFailure(who)
    return settle(started, json({ error: BAD_CREDENTIALS }, 401))
  }

  /*
   * Which account the username names: the HQ account (sees every agent) or one
   * of the agent accounts (sees only its own — the data route filters on the
   * session's `a`). Agent usernames ignore case; the HQ one is exact, as before.
   *
   * Every comparison runs and exactly one scrypt runs, whoever is asking — an
   * unknown username is checked against the HQ hash and then refused — so the
   * response time says nothing about which usernames exist.
   */
  const name = username.trim()
  let match: { user: string; hash: string; role: Role; agent: string | null } | null = null
  if (safeEqual(name, env.env.username)) {
    match = { user: env.env.username, hash: env.env.passwordHash, role: 'team', agent: null }
  }
  for (const a of readAgentAccounts(AGENT_SET, env.env.username)) {
    if (safeEqual(name.toLowerCase(), a.user.toLowerCase()) && !match) {
      match = { user: a.user, hash: a.hash, role: 'agent', agent: a.agent }
    }
  }
  const passOk = await verifyPassword(password, match?.hash ?? env.env.passwordHash)

  if (!match || !passOk) {
    noteFailure(who)
    return settle(started, json({ error: BAD_CREDENTIALS }, 401))
  }

  noteSuccess(who)

  const token = issueSession({ u: match.user, r: match.role, a: match.agent }, env.env.secret)

  return settle(started, json(
    { user: match.user, role: match.role, agent: match.agent, expiresIn: SESSION_TTL_S },
    200,
    { 'Set-Cookie': sessionCookie(token, SESSION_TTL_S) },
  ))
}

/* Both export shapes, both calling conventions — see api/_lib/adapt.ts. */
export const POST = adapt(login)
export default POST
