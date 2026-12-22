import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import type { CSSProperties, ReactNode } from 'react'
import {
  CATEGORY_ZH, DP_ONLY_LABELS, KPI_SECTIONS, PALETTE, STATUS_COLOR, agentFull, agentZh, averageRows,
  dayKey, dayName, explain, fmtDate, fmtDateFull, iconFor, exportPng, isDisplaySheet, isIgnoredSheet, isoDay, kpiSeries,
  parseWorkbook, pct, readSheetNames, readWorkbookSheets, resolveDpDate, statusOf, targetFor,
} from './lib/jnt'
import type { Explanation, Kpi, Model } from './lib/jnt'
import { LineChart, Sparkline } from './components/Charts'
import type { AxisLabel } from './components/Charts'
import BtnIcon from './components/BtnIcon'
import DisplaySection from './components/DisplaySection'
import type { DisplayHeadline } from './components/DisplaySection'
import DpSection from './components/DpSection'
import RmSection from './components/RmSection'
import JntLogo from './components/JntLogo'
import Sidebar, { NavButton } from './components/Sidebar'
import type { IconName, NavGroup, NavItem } from './components/Sidebar'
import Zh from './components/Zh'
import { attachDpInfo, displayTabs, parseDisplaySheet } from './lib/display'
import type { DisplayId, DisplayReport, DisplayTab } from './lib/display'
import { attachRetur, parseRmSheet, rmTabs } from './lib/rm'
import type { RmPeriod, RmReport } from './lib/rm'
import { earlyOr } from './lib/prefetch'
import type { Identity } from './lib/session'
import type { Theme } from './lib/theme'
import './dashboard.css'

/* ------------------------------------------------------------- navigation */

/**
 * The two reports this page holds, and the shape the rail is built from.
 *
 * A list rather than two buttons in the markup: the next report is an entry
 * here and nothing else. The groups are already named for what is coming —
 * "Performa Operasional" has room under it, and a second group can be added
 * without touching `Sidebar`.
 */
const VIEW_AGEN = 'agen'
const VIEW_DP = 'dp'
/**
 * The three per-DP "Display" reports, each a sub-entry under Data per DP/CP.
 * The id is the report's own, prefixed, so the rail and the page cannot
 * disagree about which report an entry means.
 */
const VIEW_DX = 'dx-'
/** Pencapaian RM — the per-regional-manager cards, from the "RM Pencapaian" tabs. */
const VIEW_RM = 'rm'

type View = typeof VIEW_AGEN | typeof VIEW_DP | typeof VIEW_RM | `${typeof VIEW_DX}${DisplayId}`

const DX_ICON: Record<DisplayId, IconName> = {
  absensi: 'users', ttd730: 'clock', ritase: 'check', retur: 'undo', tptw: 'truck', otpu: 'box',
  empu: 'clipboard', emretur: 'scan',
}

/** Below this the rail goes off-canvas and the hamburger appears. */
const DRAWER_BP = 900

/* ------------------------------------------------------- protected workbook */

/**
 * The report no longer travels with the code.
 *
 * It used to: an `import.meta.glob` over `src/` turned any spreadsheet found
 * there into a Vite asset, and the dashboard fetched it on startup. That worked,
 * and it also meant the numbers had a public URL. Anyone who loaded the site
 * could open the Network tab, copy the `.xlsx` link and take the whole regional
 * report, and no login rendered on this side could have stopped them — a gate
 * drawn in JavaScript is a gate the visitor's own browser is free to ignore.
 *
 * So the workbook moved to `/data` at the repo root, outside everything Vite
 * compiles, and is served by `/api/report` — which reads the session cookie
 * before it opens the file. The change from the dashboard's point of view is one
 * URL. The change from an outsider's point of view is that there is nothing at
 * the end of the wire without a session.
 *
 * A 401 here means the session died while the tab was open. That is reported
 * upward rather than shown as a parse error, so the user gets the login screen
 * instead of "file tersebut tidak dapat dibaca".
 */
const REPORT_URL = '/api/report'

/** `X-Report-Filename`, percent-decoded, or a sensible stand-in. */
/**
 * `X-Report-Sheets`: the tab names, as the server read them from the zip
 * directory. `null` when absent or unreadable — the caller then reads the names
 * from the workbook itself, which costs a pass over the whole file.
 */
function reportSheets(res: Response): string[] | null {
  const raw = res.headers.get('X-Report-Sheets')
  if (!raw) return null
  try {
    const v: unknown = JSON.parse(decodeURIComponent(raw))
    return Array.isArray(v) && v.length && v.every((x) => typeof x === 'string') ? v : null
  } catch {
    return null
  }
}

/**
 * Pass a value on after a short pause — long enough for a "Memuat" panel to
 * paint before a read that holds the main thread for a moment.
 */
/** `name`'s download from `cache`, started now if it is not there; dropped
 *  again if it fails, so the next ask retries rather than repeating the error. */
function cachedTab(
  cache: Map<string, Promise<ArrayBuffer>>, name: string,
  run: (names: string[]) => Promise<ArrayBuffer>,
): Promise<ArrayBuffer> {
  let p = cache.get(name)
  if (!p) {
    const made = run([name])
    cache.set(name, made)
    made.catch(() => { if (cache.get(name) === made) cache.delete(name) })
    p = made
  }
  return p
}

/**
 * Display pages whose headline cards follow an agent-level summary tab, by KPI
 * id on the page then the Data Agen label — see `dxHeadline`.
 */
const HEADLINE_SRC: Partial<Record<DisplayId, Record<string, string>>> = {
  otpu: { otpu: 'OTPU TIKTOK', otfpu: 'OTFPU TIKTOK' },
  ttd730: { '0730': '07:30 KELUAR GUDANG', '1200': 'TTD PAKET JAM 12:00' },
  empu: { penggunaan: 'PENGGUNAAN E-MANIFEST PU', foto: 'FOTO SUCCESS PICKUP', pofp: 'TINGKAT KELULUSAN POFP GAGAL PICKUP' },
  emretur: { app: 'PENGGUNAAN APP RETUR', scan: 'SCAN E-MANIFEST RETUR' },
}

const afterPaint = <T,>(v: T): Promise<T> => new Promise((r) => setTimeout(() => r(v), 50))

function reportName(res: Response): string {
  const raw = res.headers.get('X-Report-Filename')
  if (!raw) return 'laporan.xlsx'
  try {
    return decodeURIComponent(raw)
  } catch {
    return raw
  }
}

/* --------------------------------------------------------------- helpers */

/** Animated hover panel explaining why a KPI is green or red. */
function TipBox({ ex, placement }: { ex: Explanation; placement: 'below' | 'left' }) {
  return (
    <div className={`tipbox tip-${placement}`} role="tooltip">
      <strong className={`tiptitle ${ex.tone}`}>
        {ex.tone === 'ok' ? '✓ ' : ex.tone === 'bad' ? '⚠ ' : ''}{ex.title}
      </strong>
      {ex.lines.map((l, i) => <span className="tipline" key={i}>{l}</span>)}
    </div>
  )
}

function Delta({ diff, lowerBetter }: { diff: number | null; lowerBetter: boolean }) {
  if (diff == null) return <span className="flat">—</span>
  const flat = Math.abs(diff) < 0.005
  const good = lowerBetter ? diff < 0 : diff > 0
  const cls = flat ? 'flat' : good ? 'up' : 'down'
  const arrow = flat ? '▬ ' : diff > 0 ? '▲ ' : '▼ '
  return <span className={cls}>{arrow}{diff > 0 ? '+' : ''}{diff.toFixed(2)}</span>
}

/* ------------------------------------------------------------- component */

export default function Dashboard({
  who, onSignedOut, theme, onToggleTheme,
}: {
  /** who the server says is signed in — see App.tsx */
  who: Identity
  /** called when the session ends, by the button or by a 401 from the API */
  onSignedOut: () => void
  /** the colour scheme, and the switch for it — see lib/theme.ts */
  theme: Theme
  onToggleTheme: () => void
}) {
  const [model, setModel] = useState<Model | null>(null)
  /* The Display tabs — a separate parse, so a workbook without them still makes
     a whole dashboard and simply offers no sub-entries. */
  const [dxTabs, setDxTabs] = useState<DisplayTab[]>([])
  /* Each Display tab once read: absent while not yet read, `null` when the read
     failed. Read on first visit to the page — see the effect below. */
  const [dxRead, setDxRead] = useState<Partial<Record<DisplayId, DisplayReport | null>>>({})
  /*
   * The bytes the Display and RM tabs are read from, for those later reads.
   *
   * On startup the server sends only what the first screen needs (`?part=boot`,
   * an eighth of the file). Each Display or RM page then fetches its own tabs
   * (`getTabs` below); this is the fallback when that fails — every Display and
   * RM tab at once (`?part=extra`), fetched once and shared. For an uploaded
   * file, or a server that sent everything, it is the same bytes as the first.
   */
  const extraRef = useRef<Promise<ArrayBuffer> | null>(null)
  /* how to get them — set with each loaded file */
  const extraFetch = useRef<(() => Promise<ArrayBuffer>) | null>(null)
  /* How to get some of those tabs alone (`?part=tabs:…`), when the server split
     the file. Unset for an uploaded file, which is all in memory already. */
  const tabsFetch = useRef<((names: string[]) => Promise<ArrayBuffer>) | null>(null)
  /** The Display and RM tabs' bytes: fetched once, shared, retried after a failure. */
  const getExtra = useCallback((): Promise<ArrayBuffer> => {
    if (extraRef.current) return extraRef.current
    const run = extraFetch.current
    if (!run) return Promise.reject(new Error('Belum ada laporan.'))
    const p = run()
    extraRef.current = p
    p.catch(() => { if (extraRef.current === p) extraRef.current = null })
    return p
  }, [])
  /**
   * The bytes holding `names`. A page asks for its own tabs only: one Display
   * tab is a few hundred kilobytes, where the whole set of them is several
   * megabytes and, worse, tens of megabytes to unpack — SheetJS unpacks every
   * tab of whatever it is given, even to read one. Falls back to the whole set
   * if the small download fails.
   *
   * A single Display tab comes from `tabCache` — downloaded in the background
   * by the effect below, or now if the page is opened before its turn.
   */
  const getTabs = useCallback((names: string[]): Promise<ArrayBuffer> => {
    const run = tabsFetch.current
    if (!run || !names.length) return getExtra()
    if (names.length > 1) return run(names).catch(() => getExtra())
    return cachedTab(tabCache.current, names[0], run).catch(() => getExtra())
  }, [getExtra])
  /* Each Display tab's own download, by sheet name. Emptied with each loaded
     file; a failed download leaves it so the next ask tries again. */
  const tabCache = useRef(new Map<string, Promise<ArrayBuffer>>())
  /*
   * Download the Display tabs in the background, one after another in rail
   * order, once the first screen has settled — so a page opened a little later
   * is read from memory, without a wait for the network. One at a time so a
   * page opened meanwhile is never queued behind all the others: its own
   * download starts at once (`getTabs`). The same bytes in all as the single
   * background download this replaced, and none of it is read until its page
   * is opened.
   */
  useEffect(() => {
    const run = tabsFetch.current
    if (!run || !dxTabs.length) return
    const cache = tabCache.current
    let dead = false
    const timer = setTimeout(async () => {
      for (const t of dxTabs) {
        /* a newer file arrived meanwhile: its tabs are not these */
        if (dead || tabsFetch.current !== run) return
        await cachedTab(cache, t.sheet, run).catch(() => {})
      }
    }, 1500)
    return () => { dead = true; clearTimeout(timer) }
  }, [dxTabs])
  /* The RM Pencapaian tabs, by period, known from the sheet names — and the
     sheet Retur is computed from. Read together the first time the page is
     opened: absent while not yet read, `null` when nothing could be read. */
  const [rmSheets, setRmSheets] = useState<{ tabs: Partial<Record<RmPeriod, string>>; retur: string | null }>(
    { tabs: {}, retur: null })
  const [rmRead, setRmRead] = useState<Partial<Record<RmPeriod, RmReport>> | null | undefined>(undefined)
  /* The Display tabs again, for the drop points in an RM's detail pop-out — read
     the first time a pop-out asks for them, not when the page opens: most visits
     look at the cards and never open one. */
  const [rmDp, setRmDp] = useState<Partial<Record<DisplayId, DisplayReport>> | null | undefined>(undefined)
  const [rmDpWanted, setRmDpWanted] = useState(false)
  const needRmDp = useCallback(() => setRmDpWanted(true), [])
  const hasRm = Object.keys(rmSheets.tabs).length > 0
  /* The Supervisor column on the Display pages. Held here rather than in each
     page so the choice carries from one Display page to the next. Off by
     default, as on the DP/CP table. */
  const [dxShowSpv, setDxShowSpv] = useState(false)
  /* The agent name on the same pages — on by default, as it always was. */
  const [dxShowAgent, setDxShowAgent] = useState(true)
  /* All of a Display sheet's columns, or only the important ones — short first. */
  const [dxFull, setDxFull] = useState(false)
  /* The toolbar picture is locked while it is being taken — a second press used
     to start a second capture and save the same file twice. */
  const [pngBusy, setPngBusy] = useState(false)
  const [fileName, setFileName] = useState('')
  const [err, setErr] = useState('')
  const [agentKey, setAgentKey] = useState('TOTAL')
  /* An agent account ("TANGERANG"): the server sends it only that agent's
     rows, and the page stays on that agent — no "SEMUA AGEN", no switching.
     null for the HQ account, which sees every agent. */
  const lockedAgent = who.role === 'agent' && who.agent ? who.agent.toUpperCase() : null
  const [dateIdx, setDateIdx] = useState(0)
  const [hot, setHot] = useState(false)
  // true while the report is in flight, so the drop zone does not flash up for a
  // moment before the data it was asking for arrives anyway
  const [booting, setBooting] = useState(true)
  const [tick, force] = useState(0)      // Kpi objects are edited in place

  /* ------------------------------------------------------------- the rail */

  const [viewWanted, setView] = useState<View>(VIEW_AGEN)
  /* A Display page whose tab is missing from a newly loaded file falls back to
     the DP/CP page it lives under, rather than to a page with nothing behind it. */
  const dxTab = viewWanted.startsWith(VIEW_DX)
    ? dxTabs.find((t) => `${VIEW_DX}${t.id}` === viewWanted) ?? null
    : null
  const dxReport = dxTab ? dxRead[dxTab.id] ?? null : null
  const view: View = viewWanted.startsWith(VIEW_DX) && !dxTab ? VIEW_DP
    : viewWanted === VIEW_RM && !hasRm ? VIEW_AGEN
      : viewWanted
  const onRm = view === VIEW_RM
  /** desktop: icons only. Two separate states — see the note in Sidebar.tsx. */
  const [mini, setMini] = useState(false)
  const [drawerOpen, setDrawerOpen] = useState(false)

  /**
   * Widening past the breakpoint puts the rail back in the layout, and a drawer
   * flag left set would then show it permanently open with a scrim over the page
   * and no obvious way out — the scrim's click target is the thing covering the
   * button you would reach for.
   *
   * Only the one direction is handled. Narrowing does not need to force the
   * drawer shut: it starts shut, and `mini` is simply ignored below the
   * breakpoint rather than meaning something different there.
   */
  useEffect(() => {
    if (!drawerOpen) return
    const mq = window.matchMedia(`(min-width:${DRAWER_BP + 1}px)`)
    const sync = () => { if (mq.matches) setDrawerOpen(false) }
    sync()
    mq.addEventListener('change', sync)
    return () => mq.removeEventListener('change', sync)
  }, [drawerOpen])

  const closeDrawer = useCallback(() => setDrawerOpen(false), [])

  /** Choosing a destination on a phone also puts the drawer away. */
  const pickView = useCallback((id: string) => {
    setView(id as View)
    setDrawerOpen(false)
    /* An error belongs to the page it happened on. Carried over, a failed PNG
       on the DP/CP list sat above the other page as if it had failed. */
    setErr('')
    /* Back to the top: the two reports are different documents, and arriving at
       the second one scrolled halfway down because the first one was, is
       disorienting in the way that reads as a broken link. */
    window.scrollTo({ top: 0, behavior: 'auto' })
  }, [])

  const fileRef = useRef<HTMLInputElement>(null)
  const wrapRef = useRef<HTMLDivElement>(null)
  const rerender = () => force((n) => n + 1)

  /* ------------------------------------------------------------ loading */

  /** One path in for both sources — an upload and the served report differ only
   *  in how the bytes arrive, never in how they are read. */
  const loadBuffer = useCallback((
    buf: ArrayBuffer, name: string,
    /** the tab names, when the server sent them — saves a read of the file */
    knownNames?: string[] | null,
    /** where the Display and RM tabs are; the same bytes when omitted */
    extra?: () => Promise<ArrayBuffer>,
    /** where some of them are alone, when the server can send them that way */
    tabs?: (names: string[]) => Promise<ArrayBuffer>,
  ) => {
    try {
      /*
       * The names first, so the tabs this dashboard does not show (see
       * `isIgnoredSheet`) are left out before paying to read any of them. They
       * come from the server's header when it sent one; reading them from the
       * file costs a pass over all of it.
       *
       * The Display and RM tabs are not read here at all — only listed, so the
       * rail can offer them. Each is read the first time its page is opened.
       */
      const names = knownNames ?? readSheetNames(buf)
      const wb = readWorkbookSheets(buf, names.filter((n) => !isIgnoredSheet(n) && !isDisplaySheet(n)))
      const mdl = parseWorkbook(wb)
      extraRef.current = null
      extraFetch.current = extra ?? (() => Promise.resolve(buf))
      tabsFetch.current = tabs ?? null
      tabCache.current.clear()
      setModel(mdl)
      setDxTabs(displayTabs(names))
      setDxRead({})
      setRmSheets({ tabs: rmTabs(names), retur: displayTabs(names).find((t) => t.id === 'retur')?.sheet ?? null })
      setRmRead(undefined)
      setRmDp(undefined)
      setRmDpWanted(false)
      setFileName(name)
      /* an agent login opens on its own agent — the only one its copy of the
         report holds (the server removed the rest) — never on "SEMUA AGEN" */
      setAgentKey(lockedAgent
        ? (mdl.rows.find((r) => r.label.toUpperCase() === lockedAgent)?.key ?? mdl.rows[0]?.key ?? 'TOTAL')
        : 'TOTAL')
      setDateIdx(Math.max(0, mdl.dates.length - 1))
      setErr('')
    } catch (ex) {
      extraRef.current = null
      extraFetch.current = null
      tabsFetch.current = null
      tabCache.current.clear()
      setModel(null)
      setDxTabs([])
      setDxRead({})
      setRmSheets({ tabs: {}, retur: null })
      setRmRead(undefined)
      setRmDp(undefined)
      setRmDpWanted(false)
      setErr((ex as Error).message)
    }
  }, [lockedAgent])

  /**
   * Read a Display tab the first time its page is opened.
   *
   * With `styles` on: which of its columns are hidden is how the table decides
   * what to show, and SheetJS only reports that when it reads the column styles
   * too. The read blocks the page for a moment, so it waits a beat first to let
   * the "Memuat" panel paint. A broken tab lands as `null` and says so on its
   * own page — it must not take the rest of the dashboard down with it.
   */
  useEffect(() => {
    if (!dxTab || !model || dxRead[dxTab.id] !== undefined) return
    const tab = dxTab
    const dps = model.dps
    let dead = false
    getTabs([tab.sheet]).then(afterPaint).then((buf) => {
      if (dead) return
      let rep: DisplayReport | null = null
      try {
        const wb = readWorkbookSheets(buf, [tab.sheet], true)
        rep = parseDisplaySheet(tab.id, tab.sheet, wb.Sheets[tab.sheet])
        if (rep) rep = attachDpInfo([rep], dps)[0]
      } catch { rep = null }
      setDxRead((prev) => ({ ...prev, [tab.id]: rep }))
    }, () => { if (!dead) setDxRead((prev) => ({ ...prev, [tab.id]: null })) })
    return () => { dead = true }
  }, [dxTab, dxRead, model, getTabs])

  /**
   * Read the RM tabs the first time Pencapaian RM is opened — all three periods
   * at once, since the page switches between them in place, and Display Retur
   * alongside, which is where each RM's Retur comes from. Same pause as above so
   * the "Memuat" panel paints first.
   */
  useEffect(() => {
    if (!onRm || rmRead !== undefined) return
    const { tabs, retur } = rmSheets
    const names = [...Object.values(tabs), ...(retur ? [retur] : [])] as string[]
    let dead = false
    getTabs(names).then(afterPaint).then((buf) => {
      if (dead) return
      let out: Partial<Record<RmPeriod, RmReport>> | null = null
      try {
        const wb = readWorkbookSheets(buf, names)
        let ret: DisplayReport | null = null
        try { ret = retur ? parseDisplaySheet('retur', retur, wb.Sheets[retur]) : null } catch { ret = null }
        for (const [p, sheet] of Object.entries(tabs) as [RmPeriod, string][]) {
          const rep = parseRmSheet(p, sheet, wb.Sheets[sheet])
          if (rep) (out ??= {})[p] = attachRetur(rep, ret)
        }
      } catch { out = null }
      setRmRead(out)
    }, () => { if (!dead) setRmRead(null) })
    return () => { dead = true }
  }, [onRm, rmRead, rmSheets, getTabs])

  /* The four Display tabs for the pop-out's DP list. Without column styles —
     the pop-out reads figures, not which columns the sheet hides. */
  useEffect(() => {
    if (!rmDpWanted || rmDp !== undefined) return
    const tabs = dxTabs
    let dead = false
    /* Tab by tab, so the downloads the background has already made are used
       as they are; one that fails leaves only its own tab out. */
    Promise.all(tabs.map((t) => getTabs([t.sheet]).catch(() => null))).then(afterPaint).then((bufs) => {
      if (dead) return
      let out: Partial<Record<DisplayId, DisplayReport>> | null = null
      tabs.forEach((t, i) => {
        const buf = bufs[i]
        if (!buf) return
        let rep: DisplayReport | null
        try { rep = parseDisplaySheet(t.id, t.sheet, readWorkbookSheets(buf, [t.sheet]).Sheets[t.sheet]) } catch { rep = null }
        if (rep) (out ??= {})[t.id] = rep
      })
      setRmDp(out)
    })
    return () => { dead = true }
  }, [rmDpWanted, rmDp, dxTabs, getTabs])

  const handleFile = useCallback((f: File | undefined | null) => {
    if (!f) return
    const reader = new FileReader()
    reader.onload = (e) => loadBuffer(e.target!.result as ArrayBuffer, f.name)
    reader.onerror = () => setErr('Browser menolak membuka file ini.')
    reader.readAsArrayBuffer(f)
  }, [loadBuffer])

  /* Fetch the protected report once on startup. `cancelled` guards the unmount:
     without it a fast navigate-away lands a setState on a dead component. */
  useEffect(() => {
    let cancelled = false

    /* One part of the report. A 401 means the session expired while the tab sat
       open: the user goes back to the login screen rather than being shown a
       read error about a file they are no longer allowed to read. */
    const fetchPart = async (part: string) => {
      const url = `${REPORT_URL}?part=${encodeURIComponent(part)}`
      const init: RequestInit = { credentials: 'same-origin' }
      /* the first part is usually on its way already — public/boot.js */
      const res = await (part === 'boot' ? earlyOr('boot', url, init) : fetch(url, init))
      if (res.status === 401) {
        if (!cancelled) onSignedOut()
        throw new Error('Sesi berakhir.')
      }
      if (!res.ok) {
        const why = await res.json().catch(() => null) as { error?: string } | null
        throw new Error(why?.error || `${res.status} ${res.statusText}`)
      }
      return res
    }

    ;(async () => {
      try {
        let res: Response
        try {
          res = await fetchPart('boot')
        } catch (ex) {
          if ((ex as Error).message === 'Sesi berakhir.') return
          throw ex
        }

        const buf = await res.arrayBuffer()
        /* Only a server that really split the file needs asking for the rest;
           one that sent everything (an older deploy, or a file it could not
           split safely) has already delivered it. */
        const split = res.headers.get('X-Report-Part') === 'boot'
        const extra = split
          ? () => fetchPart('extra').then((r) => r.arrayBuffer())
          : undefined
        /* A server that does not know `tabs:` sends `daily` — every tab, so the
           page still gets what it asked for, only more slowly. */
        const tabs = split
          ? (names: string[]) => fetchPart(`tabs:${JSON.stringify(names)}`).then((r) => r.arrayBuffer())
          : undefined
        if (cancelled) return
        loadBuffer(buf, reportName(res), reportSheets(res), extra, tabs)
        /* Nothing more is fetched until a Display or RM page is opened: each
           then downloads its own tabs, which arrive faster than the whole set
           could be unpacked even if it were already here. */
      } catch (ex) {
        if (!cancelled) setErr(`Laporan di server tidak dapat dibaca: ${(ex as Error).message}`)
      } finally {
        if (!cancelled) setBooting(false)
      }
    })()

    return () => { cancelled = true }
  }, [loadBuffer, onSignedOut])

  /**
   * End the session on the server, not just in this tab.
   *
   * Clearing local state alone would leave the cookie alive: closing the tab and
   * reopening it would walk straight back in, which is not what anyone means by
   * signing out on a shared machine. The local state is dropped either way — if
   * the network call fails the user still gets the login screen, and the cookie
   * expires on its own within the shift.
   */
  const signOut = useCallback(async () => {
    try {
      await fetch('/api/logout', { method: 'POST', credentials: 'same-origin' })
    } catch {
      /* offline, or the server is down — fall through and clear locally */
    }
    onSignedOut()
  }, [onSignedOut])

  const picker = (
    <input
      ref={fileRef} type="file" hidden accept=".xlsx,.xls,.xlsm,.csv"
      onChange={(e) => { handleFile(e.target.files?.[0]); e.target.value = '' }}
    />
  )

  /* ------------------------------------------------------- derived data */

  const current = useMemo(() => {
    if (!model) return null
    if (agentKey !== 'TOTAL') {
      const hit = model.rows.find((r) => r.key === agentKey)
      if (hit) return { rec: hit, label: hit.label, sub: hit.code || model.region, count: 1 }
    }
    if (model.totalRow) {
      return {
        rec: model.totalRow, label: 'SEMUA AGEN (TOTAL)',
        sub: `${model.rows.length} agen`, count: model.rows.length,
      }
    }
    return {
      rec: averageRows(model.rows, 'RATA-RATA', model.region),
      label: 'SEMUA AGEN (RATA-RATA)',
      sub: `${model.rows.length} agen`,
      count: model.rows.length,
    }
  }, [model, agentKey])

  // `tick` is the invalidation signal — Kpi objects are edited in place.
  const allKpis = useMemo(() => model?.kpis.filter((k) => k.enabled) ?? [], [model, tick])
  /* the Data Agen page: everything but the DP-only categories (TTD RITASE 2,
     whose card OTPU took); the DP page gets `allKpis` */
  const kpis = useMemo(() => allKpis.filter((k) => !DP_ONLY_LABELS.includes(k.label)), [allKpis])

  /*
   * Some pages' headline cards follow the agent-level summary tabs — the same
   * figures as the Data Agen cards — rather than the sum of their Display rows:
   *
   *   OTPU    "Pencapaian OTPU", which the workbook does not keep in step with
   *           Display OTPU (BEKASI 89.60% against 93.79% on 26 November)
   *   0730    "06.30, 07.30, & 12.00", a few hundredths off Display 730 & 1200
   *           for JAKARTA and TANGERANG
   *   E-Manifest  the two "Pencapaian E-Manifest" tabs, worked out by the HQ
   *           rules (POFP counts are capped against failed pickups the
   *           Display tab does not carry, so its rows cannot give the figure)
   *
   * The table, rankings and RM figures below the cards stay on the DP/CP rows.
   * Nothing is overridden when the tab is missing or has no figure for the day.
   */
  const dxHeadline = useMemo(() => {
    const src = dxReport ? HEADLINE_SRC[dxReport.id] : undefined
    if (!model || !current || !src || !dxReport?.date) return undefined
    /* all agents: only the tab's own Total row, never an average of agents */
    if (agentKey === 'TOTAL' && current.rec !== model.totalRow) return undefined
    const day = dxReport.date
    const key = dayKey(day, 0)
    const prevKey = dayKey(new Date(day.getFullYear(), day.getMonth(), day.getDate() - 1), 0)
    const out: Record<string, DisplayHeadline> = {}
    for (const [id, label] of Object.entries(src)) {
      const k = model.kpis.find((x) => x.label === label)
      if (!k) continue
      const at = (dk: string) => {
        const c = k.byDateKey[dk]
        return c == null ? null : current.rec.vals[c] ?? null
      }
      const v = at(key)
      if (v == null) continue
      out[id] = {
        day: v, prev: at(prevKey),
        month: k.monthlyCol ? current.rec.vals[k.monthlyCol] ?? null : null,
        sheet: k.sheets[0] ?? '',
      }
    }
    return Object.keys(out).length ? out : undefined
  }, [model, current, dxReport, agentKey])

  /* The same summary tabs' figure for every agent on the report's day, by KPI
     id then agent name — for the page's per-agent chart, so a bar says what
     the agent's card says (SURABAYA's POFP is 100% on Pencapaian E-Manifest
     PU, 74.08% added up from its Display rows on 21 December). */
  const dxAgentDay = useMemo(() => {
    const src = dxReport ? HEADLINE_SRC[dxReport.id] : undefined
    if (!model || !src || !dxReport?.date) return undefined
    const key = dayKey(dxReport.date, 0)
    const out: Record<string, Record<string, number>> = {}
    for (const [id, label] of Object.entries(src)) {
      const k = model.kpis.find((x) => x.label === label)
      const c = k?.byDateKey[key]
      if (!c) continue
      const by: Record<string, number> = {}
      for (const r of model.rows) {
        const v = r.vals[c]
        if (v != null) by[r.label.trim().toUpperCase()] = v
      }
      if (Object.keys(by).length) out[id] = by
    }
    return Object.keys(out).length ? out : undefined
  }, [model, dxReport])

  /**
   * The toolbar's picture, of whichever report the rail is pointing at.
   *
   * One button, two scopes — and the scope is the whole fix. It used to pass
   * `shoot-main` unconditionally, whose one job was to hide `.dpsection` so the
   * agent shot stopped above the drop-point list. That made sense when both
   * reports were on one page. Once they became separate views the class was
   * still applied on the DP/CP page, where `.dpsection` is not a section further
   * down — it is the entire contents. The button hid everything it was meant to
   * photograph and produced a picture of the header, or nothing at all.
   *
   * `shoot-dp` drops the table instead, because the table has its own button in
   * its own panel header: it is wider than the rest of the page and can run to
   * hundreds of rows, and one image holding both is unreadable at any scale.
   */
  const savePng = async () => {
    if (!wrapRef.current || pngBusy) return
    const d = model?.dates[dateIdx]
    const stamp = d?.date ? isoDay(d.date) : 'export'
    /*
     * Which picture this button takes, per destination.
     *
     * The rule is the same in both cases: photograph the page, minus whatever
     * on it has an export button of its own. The DP/CP list is wider than the
     * page and can run to hundreds of rows — one image holding a summary *and*
     * that list is unreadable at any scale, so the summary shot leaves it out
     * and its own button takes it full width.
     */
    /* The agent in the file name when the picture is of one agent, so ten
       agents' pictures saved into one folder do not overwrite each other. The
       RM page has its own region filter, so there only an agent login (whose
       page is locked to its region) is named. */
    const who = (onRm ? lockedAgent ?? '' : agentKey !== 'TOTAL' ? current?.label ?? '' : '')
      .replace(/[^A-Za-z0-9]+/g, '').toUpperCase()
    const tag = who ? `${who}-` : ''
    const pick = view === VIEW_AGEN
      ? { stem: `jnt-agen-${tag}${stamp}`, cls: 'shoot-main' }
      : onRm
        ? { stem: `jnt-pencapaian-rm-${tag}${stamp}`, cls: 'shoot-rm' }
      : dxReport
        ? { stem: `jnt-dp-${dxReport.id}-${tag}${dxReport.date ? isoDay(dxReport.date) : 'laporan'}`, cls: 'shoot-dp' }
        : { stem: `jnt-dp-cp-${tag}${stamp}`, cls: 'shoot-dp' }
    setPngBusy(true)
    setErr('')
    try {
      await exportPng(wrapRef.current, `${pick.stem}.png`, pick.cls)
    } catch (ex) {
      setErr((ex as Error).message)
    } finally {
      setPngBusy(false)
    }
  }

  /* -------------------------------------------------------- empty state */

  if (booting) {
    return (
      <div className="wrap">
        <TopBar meta="Memuat laporan dari server…" />
        <div className="dropzone"><h2>Memuat data… <Zh>正在加载</Zh></h2></div>
      </div>
    )
  }

  if (!model || !current) {
    return (
      <div className="wrap">
        <TopBar meta={`Masuk sebagai ${who.user} — laporan server belum dapat dibaca.`} />
        {err && <div className="err"><b>File tersebut tidak dapat dibaca.</b><br />{err}</div>}
        <div
          className={`dropzone${hot ? ' hot' : ''}`}
          onDragOver={(e) => { e.preventDefault(); setHot(true) }}
          onDragLeave={() => setHot(false)}
          onDrop={(e) => { e.preventDefault(); setHot(false); handleFile(e.dataTransfer.files?.[0]) }}
        >
          <h2>Letakkan laporan Excel J&amp;T Anda di sini <Zh>请拖入报表文件</Zh></h2>
          <p>
            File dibaca <b>sepenuhnya di browser Anda</b> — tidak ada yang diunggah, dikirim, atau
            disimpan. Tutup tab ini dan datanya hilang.<br />
            <b>Semua sheet dibaca dan digabungkan otomatis</b>, sehingga workbook yang memisahkan
            kategori ke beberapa tab (Pickup &amp; Retur, 6.30/7.30/12.00, R-2/TPTW/TTD …) tetap
            menghasilkan satu dashboard gabungan per agen. Tab per agen (AG12, AG13 …) dibaca
            terpisah sebagai data DP/CP.
          </p>
          <button className="btn primary" onClick={() => fileRef.current?.click()}>Pilih file…</button>
          {picker}
          {/* Why the upload screen is showing at all. Without this the failure is
              silent and indistinguishable from "the feature was never built" —
              which is exactly how it looked on the first deploy. */}
          <div className="lock">
            Didukung: .xlsx · .xlsm · .xls · .csv
            <br />
            <b>Server tidak memiliki laporan yang dapat dibaca.</b> Agar dashboard langsung
            terbuka tanpa unggah, taruh file Excel di folder <b>data/</b> pada repo
            (bukan di dalam <code>src/</code>) lalu <b>commit dan push</b> — build hanya
            melihat file yang ada di repo, bukan yang ada di komputer Anda.
          </div>
          <div className="lock">
            File yang Anda pilih di sini dibaca <b>hanya di browser ini</b> dan tidak
            dikirim ke mana pun.
          </div>
        </div>
      </div>
    )
  }

  /* ------------------------------------------------------------- render */

  const dates = model.dates
  const di = Math.max(0, Math.min(dateIdx, dates.length - 1))
  const dToday = dates[di]
  const dPrev = di > 0 ? dates[di - 1] : null
  const todayLabel = dToday.date ? fmtDateFull(dToday.date) : `Hari ${di + 1}`

  const axisLabels: AxisLabel[] = dates.map((d, i) =>
    d.date ? { top: fmtDate(d.date), sub: dayName(d.date) } : { top: `Hari ${i + 1}` })
  const prevAxisLabel = dPrev ? (dPrev.date ? fmtDate(dPrev.date) : `hari ${di}`) : 'hari sebelumnya'

  const trendKpis = kpis.filter((k) => k.inTrend)


  /* The DP tabs carry fewer days than the agent tabs, so the section shows the
     closest day it actually has rather than going blank — see `resolveDpDate`. */
  const dpDay = resolveDpDate(model.dpDates, dToday)

  const okSheets = model.sheets.filter((s) => s.ok && s.kind === 'agent')
  const dpSheets = model.sheets.filter((s) => s.ok && s.kind === 'dp')
  const badSheets = model.sheets.filter((s) => !s.ok)

  /*
   * The rail's contents.
   *
   * The counts are in the hints rather than in a badge on the right: "10 agen"
   * and "1.666 titik" say what the destination *is*, and a bare number in a pill
   * beside a label says only that there is a number. The DP entry is offered
   * whether or not today has drop-point data — hiding a destination on a day the
   * file happens to be short is how you get someone convinced the feature was
   * removed. It says so on arrival instead.
   */
  const nav: NavGroup[] = [
    {
      id: 'performa',
      label: 'Performa Operasional',
      items: [
        {
          id: VIEW_AGEN, label: 'Data Agen', zh: '代理区数据', icon: 'grid',
          hint: `${model.rows.length} agen · ${kpis.length} indikator`,
        },
        {
          id: VIEW_DP, label: 'Data per DP/CP', zh: '网点数据', icon: 'pin',
          hint: model.dps.length
            ? `${model.dps.length.toLocaleString('id-ID')} titik`
            : 'belum ada data',
        },
        /* Indented under Data per DP/CP: the same drop points, one category
           each, in more depth. Offered only for the tabs the file carries. */
        ...dxTabs.map((t): NavItem => {
          /* The site count is known only once the tab has been read. */
          const r = dxRead[t.id]
          return {
            id: `${VIEW_DX}${t.id}`, label: t.label, zh: t.zh, icon: DX_ICON[t.id], sub: true,
            hint: r
              ? `${r.rows.length.toLocaleString('id-ID')} titik · ${r.kpis.map((k) => k.label).join(' & ')}`
              : t.kpiLabels.join(' & '),
          }
        }),
      ],
    },
    /* Offered only when the file carries the RM tabs. */
    ...(hasRm ? [{
      id: 'rm',
      label: 'Regional Manager',
      items: [{
        id: VIEW_RM, label: 'Pencapaian RM', zh: 'RM达成率', icon: 'award' as IconName,
        hint: rmRead
          ? (() => {
            const r = Object.values(rmRead)[0]
            return r ? `${r.rows.length} RM · ${r.indicators.length} indikator` : 'Harian · Mingguan · Bulanan'
          })()
          : 'Harian · Mingguan · Bulanan',
      }],
    }] : []),
  ]

  const onAgen = view === VIEW_AGEN

  /* The report itself, bound to a name rather than returned inline — the shell
     around it is three elements and putting them at the top would push 300 lines
     of document one indent to the right for no reading benefit. */
  const report = (
    <div className="wrap" ref={wrapRef}>
      <TopBar
        onMenu={() => setDrawerOpen(true)}
        meta={
          <>
            {/* Who this is for, stated on the page rather than left to whoever
                remembers. It sits inside the top bar, so it is also carried into
                every PNG and PDF export — a screenshot that leaves the dashboard
                takes its own handling instruction with it. */}
            {lockedAgent
              ? <span className="hqtag">Khusus Agen {lockedAgent}<Zh>{`${agentZh(lockedAgent)} 代理区专用`}</Zh></span>
              : <span className="hqtag">Khusus Tim Internal HQ<Zh>仅限总部内部团队</Zh></span>}
            <br />
            Wilayah: <b>{model.region}</b> &nbsp;|&nbsp; Agen: <b>{current.label}<Zh>{agentZh(current.label)}</Zh></b>
            &nbsp;|&nbsp; Tanggal: <b>{todayLabel}</b>
            &nbsp;|&nbsp; Sumber: <b>{fileName}</b> ({okSheets.length} sheet)
          </>
        }
      />

      {/* -------- toolbar -------- */}
      <div className="toolbar">
        {/* No upload button here any more. The report comes from the server now,
            and a control that swaps it for a local file only invited someone to
            look at yesterday's copy and believe it was live. The drop zone on
            the empty state keeps the ability, where it is a recovery path rather
            than a standing offer. */}
        {/* The Display reports are a one-day snapshot with their own date on the
            band, so the day picker would describe a scope that is not on screen. */}
        {!dxTab && !onRm && (
        <Field label="Tanggal laporan · 报表日期">
          <select value={di} onChange={(e) => setDateIdx(Number(e.target.value))}>
            {dates.map((d, i) => (
              <option key={d.key} value={i}>
                {d.date ? `${fmtDateFull(d.date)} (${dayName(d.date)})` : `Hari ${i + 1}`}
                {i === dates.length - 1 ? ' — terbaru' : ''}
              </option>
            ))}
          </select>
        </Field>
        )}
        {/* The RM page has its own regional filter — RMs are not agents. */}
        {!onRm && (
        <Field label={`Agen · 代理区 — ${model.region}`}>
          <select
            className="agentsel" value={agentKey} onChange={(e) => setAgentKey(e.target.value)}
            disabled={!!lockedAgent} title={lockedAgent ? 'Akun ini hanya dapat melihat agennya sendiri' : undefined}
          >
            {!lockedAgent && <option value="TOTAL">SEMUA AGEN ({model.rows.length})</option>}
            {/* a plain string, not <Zh> — an <option> renders text only */}
            {model.rows.map((r) => (
              <option key={r.key} value={r.key}>
                {agentFull(r.label)}{r.code ? ` · ${r.code}` : ''}
              </option>
            ))}
          </select>
        </Field>
        )}
        {/*
          The right-hand end, grouped rather than left as four loose flex items
          after a `.spacer`.

          Loose, they wrapped one at a time: opening the rail takes 300px off the
          bar, "Cetak / PDF" no longer fitted by about forty pixels, and it alone
          dropped to a second line — left-aligned under the date picker, nowhere
          near the button it belongs beside. The spacer made it worse rather than
          better, since a `flex:1` item on a wrapped line grows to fill the row it
          landed on.

          As one group the chip and both buttons move together and stay
          right-aligned, whether they share the fields' line or take their own.
        */}
        <div className="toolbar-end">
          <span className="filechip">
            {model.region} · {model.rows.length} agen · {kpis.length} Indikator · {dates.length} hari
            {model.dps.length > 0 && ` · ${model.dps.length} DP/CP dari ${dpSheets.length} tab agen`}
          </span>
          {/* Named for what it will contain. Two buttons on the DP/CP page read
              "Simpan PNG" and take different pictures, so each has to say which. */}
          <button
            className={`btn act act-png${pngBusy ? ' is-busy' : ''}`}
            onClick={savePng}
            disabled={pngBusy}
            title="Simpan halaman ini sebagai gambar PNG"
          >
            <BtnIcon name={pngBusy ? 'spin' : 'image'} />
            <span>
              {pngBusy ? 'Menyimpan…' : view !== VIEW_AGEN && !onRm ? 'Simpan PNG · Ringkasan' : 'Simpan PNG'}
            </span>
          </button>
          {/* "Cetak / PDF" used to sit here. The print stylesheet it drove is
              still in dashboard.css and still correct — the browser's own
              Ctrl+P uses it — so this only takes away the button, not the
              ability. */}
        </div>
        {/* Sign-out has moved to the foot of the rail. It was here because the
            top bar is inside the PNG export and nobody wants a "LogOut" button
            baked into the picture they send to the region — the rail is outside
            that export too, and it is where the account it ends is named. */}
      </div>

      {/* Dismissable, and cleared by the next export or page change — it used to
          stay up for the rest of the session once anything had failed. */}
      {err && (
        <div className="err errbar" role="alert">
          <span className="errmsg">{err}</span>
          <button className="errclose" onClick={() => setErr('')} aria-label="Tutup pesan" title="Tutup pesan">
            <BtnIcon name="close" />
          </button>
        </div>
      )}

      {badSheets.length > 0 && (
        <div className="warnbox">
          {badSheets.length} sheet dilewati:{' '}
          {badSheets.map((s) => `“${s.name}” (${s.reason})`).join(' · ')}
        </div>
      )}

      {/*
        Part A, and now only when the rail is pointing at it.

        The band stays even though the rail already says which report is open.
        They are not the same statement: the rail says where you are in the app,
        the band says what this document is — and the band is the one that
        survives into the PNG and the PDF, where there is no rail at all.
      */}
      {onAgen && (<>
      <div className="partband">
        <span className="partnum">A</span>
        <span className="parttext">
          <span className="parttitle">Data Agen<Zh>代理区数据</Zh></span>
          <span className="partsub">
            Performa tingkat agen — {model.region} · {model.rows.length} agen · {dates.length} hari
          </span>
        </span>
      </div>

      {/* -------- KPI cards, one block per section -------- */}
      {(() => {
        const card = (k: Kpi) => {
          const ki = model.kpis.indexOf(k)
          const series = kpiSeries(k, current.rec, dates)
          const v = series[di]
          const p = dPrev ? series[di - 1] : null
          const tgt = targetFor(k, current.rec)
          const st = statusOf(k, v, tgt)
          const color = STATUS_COLOR[st]
          const mtd = k.monthlyCol ? current.rec.vals[k.monthlyCol] ?? null : null
          const ex = explain(k, v, p, tgt, prevAxisLabel)

          return (
            <div className={`kcard tip st-${st}`} key={k.key} style={{ borderTopColor: color }}>
              <span className="dot" style={{ background: color }} />
              <div className="kname">{k.label}<Zh>{CATEGORY_ZH[k.label] ?? ''}</Zh></div>
              <div className="krow">
                <span className="kicon">{iconFor(k.label)}</span>
                <span className="kval" style={{ color: st === 'na' ? '#8A94A6' : color }}>{pct(v)}</span>
              </div>
              <div className="ktgt">Target {k.lowerBetter ? '≤ ' : '≥ '}{pct(tgt)}</div>
              <div className="kmtd">{mtd != null ? `Pencapaian Bulan Ini: ${pct(mtd)}` : ' '}</div>
              <div className="kcmp">
                <span>Hari Sebelumnya {pct(p)}</span>
                <Delta diff={v != null && p != null ? v - p : null} lowerBetter={k.lowerBetter} />
              </div>
              <Sparkline values={series} color={PALETTE[ki % PALETTE.length]} />
              <TipBox ex={ex} placement="below" />
            </div>
          )
        }

        /* Anything the file carries that no section claims still gets shown —
           an unfamiliar column must never vanish just because it is unfamiliar. */
        const claimed = new Set(KPI_SECTIONS.flatMap((s) => s.labels))
        const extras = kpis.filter((k) => !claimed.has(k.label))

        /* The sections the file has cards for, numbered as they are listed;
           those sharing a `row` are gathered to sit side by side. */
        const shown = KPI_SECTIONS
          .map((sec, i) => ({ sec, num: i + 1, mine: kpis.filter((k) => sec.labels.includes(k.label)) }))
          .filter((s) => s.mine.length)
        const rows: (typeof shown)[] = []
        for (const s of shown) {
          const last = rows[rows.length - 1]
          if (last && s.sec.row && last[0].sec.row === s.sec.row) last.push(s)
          else rows.push([s])
        }
        const renderSection = ({ sec, num, mine }: (typeof shown)[number], side = false) => (
          <section
            className="kpisec" key={sec.id}
            style={side ? ({ '--n': mine.length } as CSSProperties) : undefined}
          >
            <h2 className="sechead">
              <span className="secnum">{num}</span>
              <span className="sectext">{sec.label}<Zh>{sec.zh}</Zh></span>
              <span className="seccount">{mine.length} Indikator</span>
            </h2>
            <div className="cards">{mine.map(card)}</div>
          </section>
        )

        return (
          <>
            {rows.map((row) => row.length === 1 ? renderSection(row[0]) : (
              /* Side by side: a grid column per card, each section spanning its
                 own count, so every card is as wide as in an undivided row. */
              <div className="secside" key={row[0].sec.row}>
                <div className="secsidegrid" style={{ '--n': row.reduce((n, s) => n + s.mine.length, 0) } as CSSProperties}>
                  {row.map((s) => renderSection(s, true))}
                </div>
              </div>
            ))}
            {extras.length > 0 && (
              <section className="kpisec">
                <h2 className="sechead">
                  <span className="secnum">+</span>
                  <span className="sectext">Lainnya<Zh>其他</Zh></span>
                  <span className="seccount">{extras.length} Indikator</span>
                </h2>
                <div className="cards">{extras.map(card)}</div>
              </section>
            )}
          </>
        )
      })()}

      {/* -------- trend, full width -------- */}
      <div className="row-trend">
        <Panel title={<>Tren Operasional ({dates.length} Hari) <Zh>运营趋势</Zh></>}>
          <div className="legend">
            {kpis.map((k) => (
              <button key={k.key} className={k.inTrend ? '' : 'off'}
                      onClick={() => { k.inTrend = !k.inTrend; rerender() }}>
                <span className="sw" style={{ background: PALETTE[model.kpis.indexOf(k) % PALETTE.length] }} />
                {k.label}
              </button>
            ))}
          </div>
          <LineChart
            labels={axisLabels}
            series={trendKpis.map((k) => ({
              name: k.label,
              color: PALETTE[model.kpis.indexOf(k) % PALETTE.length],
              values: kpiSeries(k, current.rec, dates),
            }))}
          />
        </Panel>
      </div>

      </>)}

      {/* Part B. It carries its own band and its own export buttons — see
          DpSection — so there is nothing to add around it here. */}
      {view === VIEW_DP && dpDay && (
        <DpSection
          model={model} kpis={allKpis} agentKey={agentKey}
          agentLabel={current.label} day={dpDay} wanted={dToday} onError={setErr}
        />
      )}

      {/* Parts B1–B3: the Display reports. Keyed by report so switching between
          them starts each with its own filters rather than the last one's. */}
      {dxTab && !dxReport && (
        dxRead[dxTab.id] === undefined
          ? <div className="dropzone"><h2>Memuat {dxTab.label}… <Zh>正在加载</Zh></h2></div>
          : (
            <div className="dropzone">
              <h2>{dxTab.label} tidak dapat dibaca <Zh>无法读取</Zh></h2>
              <p>Periksa sheet <b>{dxTab.sheet}</b> di file laporan.</p>
            </div>
          )
      )}
      {dxTab && dxReport && (
        <DisplaySection
          key={dxReport.id} report={dxReport}
          part={`B${dxTabs.indexOf(dxTab) + 1}`}
          agentKey={agentKey} agentLabel={current.label} onError={setErr}
          onPickAgent={(a) => {
            const hit = a && model.rows.find((r) => r.label.trim().toUpperCase() === a.toUpperCase())
            if (!a) setAgentKey('TOTAL')
            else if (hit) setAgentKey(hit.key)
          }}
          showSpv={dxShowSpv} onShowSpv={setDxShowSpv}
          showAgent={dxShowAgent} onShowAgent={setDxShowAgent}
          full={dxFull} onFull={setDxFull}
          headline={dxHeadline}
          agentDay={dxAgentDay}
        />
      )}

      {/* Part C: Pencapaian RM. */}
      {onRm && rmRead === undefined && (
        <div className="dropzone"><h2>Memuat Pencapaian RM… <Zh>正在加载</Zh></h2></div>
      )}
      {onRm && rmRead === null && (
        <div className="dropzone">
          <h2>Pencapaian RM tidak dapat dibaca <Zh>无法读取</Zh></h2>
          <p>Periksa sheet <b>{Object.values(rmSheets.tabs).join(', ')}</b> di file laporan.</p>
        </div>
      )}
      {onRm && rmRead && <RmSection reports={rmRead} part="C" dpTabs={rmDp} onNeedDps={needRmDp} />}

      {/* The destination exists in the rail whether or not the file has anything
          behind it, so the empty case has to be answered here rather than by an
          entry that quietly disappears. It names the tab the data should have
          come from, because that is the thing to go and check. */}
      {view === VIEW_DP && !dpDay && (
        <div className="dropzone">
          <h2>Belum ada data DP / CP <Zh>暂无网点数据</Zh></h2>
          <p>
            Laporan ini tidak memuat tab data drop point. Tambahkan sheet
            {' '}<b>ALL DP DATA</b> (atau tab per agen <b>AG12</b>, <b>AG13</b> …) ke file di
            folder <b>data/</b>, lalu muat ulang halaman ini.
          </p>
        </div>
      )}

      {/* Rewritten with the "Hapus data" button: the old wording pointed at a
          control that no longer exists, and the claim itself has changed — the
          report now arrives from the server for this session rather than being
          read from a file the browser already had. */}
      <div className="note">
        Laporan diambil dari server hanya untuk sesi yang sudah masuk, lalu diproses di memori
        browser — tidak ada yang ditulis ke disk. Menutup atau menyegarkan halaman menghapus semuanya.
      </div>
    </div>
  )

  return (
    <div className={`app${mini ? ' mini' : ''}${drawerOpen ? ' navopen' : ''}`}>
      <Sidebar
        groups={nav} active={view} onSelect={pickView}
        mini={mini} onToggleMini={() => setMini(!mini)}
        drawerOpen={drawerOpen} onCloseDrawer={closeDrawer}
        onSignOut={signOut} user={who.user}
        theme={theme} onToggleTheme={onToggleTheme}
      />
      <div className="main">{report}</div>
    </div>
  )
}

/* ------------------------------------------------------------ sub-views */

/**
 * The J&T Express wordmark, drawn inline as SVG.
 *
 * Inline rather than an <img>: it stays sharp at every zoom level, it survives
 * the html2canvas snapshot and the print sheet without a CORS or missing-file
 * risk, and the viewBox is cropped tight to the letters so the red plate has no
 * dead margin around it.
 */
function TopBar({ meta, right, onMenu }: {
  meta: ReactNode
  right?: ReactNode
  /** opens the drawer; omitted on the states that render without a rail */
  onMenu?: () => void
}) {
  return (
    <div className="topbar">
      {/* The hamburger leads, before the mark — it is the first thing a thumb
          reaches for and the only route into the rail on a phone. Hidden above
          the breakpoint, where the rail is simply there. */}
      {onMenu && <NavButton onClick={onMenu} />}
      {/* `plain` by name, not by luck: src/assets holds two J&T files and the
          other one has a red field baked in. The plate is dropped to match (see
          `.logo.plain`) — red lettering on a red plate is invisible, so the
          artwork and the surface behind it are one decision, not two. */}
      <div className="logo plain"><JntLogo variant="plain" /></div>
      <div className="titleblock">
        <h1>DASHBOARD PERFORMA AGEN HARIAN <Zh>每日代理区绩效看板</Zh></h1>
        <div className="meta">{meta}</div>
      </div>
      {right}
    </div>
  )
}

function Field({ label, children }: { label: string; children: ReactNode }) {
  return <div className="field"><label>{label}</label>{children}</div>
}

function Panel({
  title, children, red, flush, className, right,
}: {
  /** ReactNode rather than string, so a title can carry its `<Zh>` gloss */
  title: ReactNode; children: ReactNode
  red?: boolean; flush?: boolean; className?: string
  /** control rendered at the right end of the header, e.g. a KPI switcher */
  right?: ReactNode
}) {
  return (
    <div className={`panel${red ? ' red' : ''}${className ? ' ' + className : ''}`}>
      <h3><span className="ptitle">{title}</span>{right}</h3>
      <div className="body" style={flush ? { padding: 0 } : undefined}>{children}</div>
    </div>
  )
}
