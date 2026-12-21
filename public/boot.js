/*
 * The first thing the page runs, before the app's own JavaScript has even
 * downloaded. A separate file, not a <script> block in index.html, because the
 * site's Content-Security-Policy (vercel.json) allows scripts from this origin
 * only: an inline block is refused there, which is what used to happen to the
 * theme line below.
 *
 * 1. The remembered theme, set before the first paint so a light-mode reader
 *    never sees a black page flash first. Dark is the default and the fallback:
 *    anything unreadable here (private mode, blocked storage) stays dark. The
 *    key is `THEME_KEY` in src/lib/theme.ts — keep the two in step.
 *
 * 2. The two requests every visit starts with — "who am I" and the first part
 *    of the report — started now, side by side, rather than one after the other
 *    once the app has loaded. The app picks them up (src/lib/prefetch.ts) and
 *    asks again if they failed. Nothing is sent that the app would not send
 *    itself a moment later: a visitor who is not signed in gets a 401 for the
 *    report, which the app ignores.
 */
(function () {
  try {
    var t = localStorage.getItem('jnt-theme') === 'light' ? 'light' : 'dark'
    document.documentElement.setAttribute('data-theme', t)
    document.documentElement.style.colorScheme = t
  } catch (e) { /* default dark */ }

  try {
    if (!window.fetch) return
    var o = { credentials: 'same-origin' }
    var keep = function (p) { p.catch(function () {}); return p }
    window.__jntEarly = {
      session: keep(fetch('/api/session', o)),
      boot: keep(fetch('/api/report?part=boot', o)),
    }
  } catch (e) { /* the app fetches them itself */ }
})()
