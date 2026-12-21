/**
 * The requests public/boot.js starts before the app has loaded.
 *
 * Each can be taken once: the first caller gets the promise, later callers get
 * `null` and fetch for themselves. That matters after signing out and back in,
 * or when the early request was made before signing in — it answered for a
 * visitor who was not yet anyone, so callers must check `ok` and ask again.
 */
type Early = { session?: Promise<Response>; boot?: Promise<Response> }

export function takeEarly(key: keyof Early): Promise<Response> | null {
  const early = (window as unknown as { __jntEarly?: Early }).__jntEarly
  const p = early?.[key]
  if (!p) return null
  delete early[key]
  return p
}

/**
 * The early answer for `key` when there is a usable one (2xx), else a fresh
 * `fetch(url)`. A failed or refused early request is never passed on: a 401
 * from before signing in must not sign the user straight back out.
 */
export async function earlyOr(key: keyof Early, url: string, init: RequestInit): Promise<Response> {
  const p = takeEarly(key)
  const res = p ? await p.catch(() => null) : null
  return res?.ok ? res : fetch(url, init)
}
