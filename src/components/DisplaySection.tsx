/**
 * One "Display" report — Absensi Tepat Waktu, 0730 & TTD 1200, TTD All Ritase,
 * Retur, TPTW, or OTPU TikTok — at drop-point level.
 *
 * Built from the same furniture as the DP/CP page (`.dphead`, `.dpstats`,
 * `.dpfilters`, `.dpgrid`), so the three sub-pages read as parts of that page
 * rather than as a new app bolted onto it, and every capture and print rule
 * already written for the DP/CP table applies here unchanged.
 *
 * Every headline figure is recomputed from the DP rows in scope — see
 * `ratioOf`. The TOTAL row the workbook carries is not used: in the current file
 * it sums a fixed range rather than every row (the Ritase tab's TOTAL is Jakarta
 * alone), so it disagrees with its own table.
 */
import { useLayoutEffect, useMemo, useRef, useState } from 'react'
import { agentZh, exemptOnDisplay, exportPng, isoDay, isRankable } from '../lib/jnt'
import { fmtDayLong, isActive, ratioOf } from '../lib/display'
import type { DisplayCol, DisplayId, DisplayKpi, DisplayReport, DisplayRow } from '../lib/display'
import { searchNote } from '../lib/tableExport'
import type { ExportCol, ExportTable, ExportTone, ExportValue } from '../lib/tableExport'
import { HBarChart } from './Charts'
import type { HBar } from './Charts'
import BtnIcon from './BtnIcon'
import ExportButtons from './ExportButtons'
import RowSheet, { BreakName } from './RowSheet'
import { isOwnTap, isPhoneView } from '../lib/phone'
import type { SheetGroup } from './RowSheet'
import MultiSelect from './MultiSelect'
import type { MsOption } from './MultiSelect'
import SearchBox from './SearchBox'
import { exactKeysOf, matcherOf, useSearchTerms } from '../lib/searchTerms'
import type { Findable } from '../lib/searchTerms'
import Zh from './Zh'

const TOP_N = 5
/** Reports that drop the best-five panel and show the worst ten instead, split
 *  five and five across the two panels. */
const WORST_ONLY: ReadonlySet<DisplayId> = new Set<DisplayId>(['absensi', 'ritase', 'retur', 'tptw', 'otpu', 'empu', 'emretur'])
/** Reports with one worst card per headline figure instead of best / worst —
 *  0730 on the left, 1200 on the right. */
const WORST_PER_KPI: ReadonlySet<DisplayId> = new Set<DisplayId>(['ttd730'])
const WORST_N = 10
/**
 * Fewest due on the day for a site to be ranked best / worst. Absensi counts
 * sprinters (a site has tens); the others count parcels (a site has thousands),
 * where a handful due is a site barely running, not a result to rank. Raised
 * from 50 to 200 parcels on 11 November 2026: below that a few misses still
 * swing the rate enough to put a barely-running site in the worst five.
 */
const RANK_MIN_DUE: Record<DisplayId, number> = {
  absensi: 5, ttd730: 200, ritase: 200, retur: 200, tptw: 200, otpu: 200, empu: 200,
  /* returns signed for: a median site has about a hundred, not thousands */
  emretur: 50,
}
const PAGE = 40

/**
 * How a row stands on the headline figure. `idle` — nothing was due that day,
 * so every figure on the row is 0. Those rows are folded away by default; see
 * `showZero`. `exempt` — the site is taken off this figure by decision (see
 * `KPI_EXEMPT`): its number is shown but not judged, counted or ranked.
 */
type RowStatus = 'ok' | 'bad' | 'idle' | 'exempt'

const STATUS_LABEL: Record<RowStatus, string> = {
  ok: 'Sesuai target', bad: 'Di bawah target', idle: 'Bernilai 0', exempt: 'Tidak dinilai',
}
const STATUS_ZH: Record<RowStatus, string> = { ok: '达标', bad: '未达标', idle: '无数据', exempt: '不考核' }
const STATUS_BADGE: Record<RowStatus, string> = {
  ok: 'stbadge stable', bad: 'stbadge urgent', idle: 'stbadge none', exempt: 'stbadge none',
}
/** what the search reaches */
const findRow = (r: DisplayRow): Findable => ({
  name: r.dp, code: r.code, other: `${r.rm} ${r.spv} ${r.agent}`,
})
/** worst first, so a status sort puts the work on top */
const STATUS_RANK: Record<RowStatus, number> = { bad: 0, ok: 1, exempt: 2, idle: 3 }

const COL_DP = '__dp__'
const COL_AGENT = '__agent__'
const COL_RM = '__rm__'
const COL_SPV = '__spv__'
const COL_STATUS = '__status__'

type SortDir = 'asc' | 'desc'

/** A line of the table body: an RM heading, or a drop point under it. */
type Item =
  | { kind: 'sep'; rm: string; agent: string; rows: DisplayRow[]; zeros: number }
  | { kind: 'row'; row: DisplayRow }

const fmtInt = (v: number | null) => (v == null ? '—' : Math.round(v).toLocaleString('id-ID'))
const fmtPct = (v: number | null) => (v == null ? '—' : v.toFixed(2).replace('.', ','))
const fmtPp = (v: number | null) =>
  v == null ? '—' : `${v > 0 ? '▲ +' : v < 0 ? '▼ ' : '▬ '}${v.toFixed(2).replace('.', ',')}`
const deltaCls = (v: number | null) =>
  v == null || Math.abs(v) < 0.005 ? 'flat' : v > 0 ? 'up' : 'down'

/**
 * One headline figure's worst drop points: the worst five on load, the worst
 * ten behind "More". `bars` holds all ten, already numbered.
 */
function WorstCard({ label, bars, target, lowerBetter, note }: {
  label: string
  bars: HBar[]
  target: number
  lowerBetter: boolean
  note: string
}) {
  const [more, setMore] = useState(false)
  const n = more ? WORST_N : TOP_N
  return (
    <div className="panel">
      <h3>
        <span className="ptitle">
          {n} DP / CP Terburuk <Zh>{more ? '后十名网点' : '后五名网点'}</Zh> · {label}
        </span>
        {bars.length > TOP_N && (
          <button
            type="button" className="btn tiny act act-clear" onClick={() => setMore(!more)}
            aria-expanded={more}
          >
            <BtnIcon name={more ? 'collapse' : 'list'} />
            <span>{more ? 'Less' : 'More'}</span>
          </button>
        )}
      </h3>
      <div className="body">
        <HBarChart bars={bars.slice(0, n)} targetLine={target} lowerBetter={lowerBetter} />
        {note && <div className="chartnote">{note}</div>}
      </div>
    </div>
  )
}

/**
 * A headline card's figures taken from an agent-level summary tab instead of
 * being added up from the DP/CP rows. The OTPU page's two cards follow the
 * "Pencapaian OTPU" tab, which does not agree with the sum of "Display OTPU";
 * everything below the cards (table, rankings, per-agent chart) stays on the
 * DP/CP rows.
 */
export interface DisplayHeadline {
  day: number
  prev: number | null
  month: number | null
  /** the tab the figures come from */
  sheet: string
}

export default function DisplaySection({
  report, part, agentKey, agentLabel, onPickAgent, onError, showSpv, onShowSpv, showAgent, onShowAgent,
  full, onFull, headline, agentDay,
}: {
  report: DisplayReport
  /** the badge on the band — "B1", "B2", "B3" */
  part: string
  /** '' / 'TOTAL' means every agent */
  agentKey: string
  agentLabel: string
  /** a column of the per-agent chart was clicked: that agent's name, or null for every agent */
  onPickAgent: (agent: string | null) => void
  onError: (msg: string) => void
  /** the Supervisor column — held by the dashboard so it carries across pages */
  showSpv: boolean
  onShowSpv: (on: boolean) => void
  /** the Agen column and the agent name beside each row, same arrangement */
  showAgent: boolean
  onShowAgent: (on: boolean) => void
  /** every column of the sheet ("Lengkap") instead of the important ones ("Ringkas"), same arrangement */
  full: boolean
  onFull: (on: boolean) => void
  /** by KPI id: cards whose day, H-1 and month come from a summary tab */
  headline?: Record<string, DisplayHeadline>
  /** by KPI id, then agent name in capitals: that tab's figure for the day,
   *  which the per-agent chart shows in place of the sum of the agent's rows */
  agentDay?: Record<string, Record<string, number>>
}) {
  const allAgents = !agentKey || agentKey === 'TOTAL'
  /* The agent names in the table: only in the all-agents view — one agent's
     page would repeat the same name down every row — and only while ticked. */
  const agentCol = allAgents && showAgent

  /* ------------------------------------------------------------- scope */

  const scoped = useMemo(() => {
    if (allAgents) return report.rows
    const want = agentLabel.trim().toUpperCase()
    return report.rows.filter((r) => r.agent.toUpperCase() === want)
  }, [report, allAgents, agentLabel])

  /* The 0730 & 1200 tab has two headline figures, TPTW three; the one picked here
     drives the status column, the rankings and the per-RM figure. */
  /* A figure without a target (OTFPU) is shown but never picked — there is
     nothing to judge a site against. */
  const pickable = report.kpis.some((k) => !k.info) ? report.kpis.filter((k) => !k.info) : report.kpis
  const [kpiId, setKpiId] = useState(pickable[0].id)
  const kpi: DisplayKpi = pickable.find((k) => k.id === kpiId) ?? pickable[0]

  /* Retur is a rate to keep under its target: lower is better, the target is
     a ceiling, and a rise on yesterday is bad news. */
  const low = report.lowerBetter
  const GE = low ? '≤' : '≥'
  const meets = (v: number, t: number) => (low ? v <= t + 1e-9 : v >= t - 1e-9)
  const dCls = (v: number | null) => {
    const c = deltaCls(v)
    return low && c !== 'flat' ? (c === 'up' ? 'down' : 'up') : c
  }

  /* A figure with its own Target column (TPTW: Retur, Normal, Keseluruhan) is
     judged on that one; otherwise the tab's single target. */
  const kpiTarget = (k: DisplayKpi) => k.target ?? report.target ?? 90
  const targetOf = (r: DisplayRow, k: DisplayKpi = kpi) =>
    (k.targetCol ? r.vals[k.targetCol] : null) ?? k.target ?? r.target ?? report.target ?? 90
  /* A column under a figure's own section is judged on that figure's target,
     whichever figure is picked: TPTW Retur's is 90, the other two are 98. */
  const sectionKpis = new Map<string, DisplayKpi>()
  for (const k of report.kpis) {
    const group = report.cols.find((c) => c.id === k.day)?.group
    if (group && k.target != null) sectionKpis.set(group, k)
  }
  const colTarget = (r: DisplayRow, c: DisplayCol) => targetOf(r, sectionKpis.get(c.group) ?? kpi)
  /** Taken off this figure by decision — see `KPI_EXEMPT`. */
  const exemptOf = (r: DisplayRow, k: DisplayKpi = kpi) => exemptOnDisplay(r, report.id, k.id)
  /* A column belonging to an exempt figure is shown but not coloured. The owner
     is the KPI that names the column (day, H-1, H-2, week, month), else the
     KPI of its section; a column neither claims is never exempt. Not the picked
     KPI: 07:30's cells stay judged whichever figure the switcher is on. */
  const colOwner = useMemo(() => {
    const m = new Map<string, DisplayKpi>()
    for (const k of report.kpis) {
      for (const id of [k.day, k.prev, k.prev2, k.month, k.week, k.weekPrev]) if (id) m.set(id, k)
    }
    return m
  }, [report])
  const colExempt = (r: DisplayRow, c: DisplayCol) => {
    const k = colOwner.get(c.id) ?? sectionKpis.get(c.group)
    return k ? exemptOf(r, k) : undefined
  }
  const statusOf = (r: DisplayRow): RowStatus => {
    if (!isActive(r, kpi)) return 'idle'
    const v = r.vals[kpi.day]
    if (v == null) return 'idle'
    if (exemptOf(r)) return 'exempt'
    return meets(v, targetOf(r)) ? 'ok' : 'bad'
  }

  /* ------------------------------------------------------------ filters */

  const search = useSearchTerms()
  const exactKeys = useMemo(() => exactKeysOf(scoped, findRow), [scoped])
  const match = matcherOf(search.all, exactKeys, findRow)
  const [agentOff, setAgentOff] = useState<ReadonlySet<string>>(() => new Set())
  const [rmOff, setRmOff] = useState<ReadonlySet<string>>(() => new Set())
  const [stOff, setStOff] = useState<ReadonlySet<string>>(() => new Set())
  /**
   * The all-zero rows, folded away unless asked for.
   *
   * A site with nothing due that day reads 0 in every column, and a list where a
   * sixth of the rows are zeros buries the ones that need looking at. They are
   * not dropped silently: each RM heading says how many it is holding back and
   * has its own tick to show them, and the bar above has one tick for the lot.
   */
  const [showZero, setShowZero] = useState(false)
  const [zeroRms, setZeroRms] = useState<ReadonlySet<string>>(() => new Set())
  /* Always grouped by RM: the list is read one regional manager at a time. The
     sort orders the drop points inside each RM — by default the day's
     attendance percentage (Persentase Absensi), best first — lowest first for
     a lower-is-better report like Retur. */
  const defaultKey = report.cols.some((c) => c.id === 'd_pabs') ? 'd_pabs' : kpi.day
  const defaultDir: SortDir = low ? 'asc' : 'desc'
  const [sortKey, setSortKey] = useState<string>(defaultKey)
  const [sortDir, setSortDir] = useState<SortDir>(defaultDir)
  const [showAll, setShowAll] = useState(false)

  /* A new agent for the page, from the dropdown or the chart: the table's own
     Agen and RM ticks belonged to the last one. Left in place they would keep
     hiding rows — the Agen filter is not even on screen in a one-agent view. */
  const [filtersFor, setFiltersFor] = useState(agentKey)
  if (filtersFor !== agentKey) {
    setFiltersFor(agentKey)
    setAgentOff(new Set())
    setRmOff(new Set())
    setShowAll(false)
  }

  const agentList = useMemo(() => [...new Set(scoped.map((r) => r.agent))], [scoped])

  const filterOpts = useMemo(() => {
    const count = (pick: (r: DisplayRow) => string) => {
      const m = new Map<string, number>()
      for (const r of scoped) m.set(pick(r), (m.get(pick(r)) ?? 0) + 1)
      return m
    }
    const agents = count((r) => r.agent)
    /* Only the RMs of the agents still ticked — pick one agent and the RM list
       is that agent's RMs. */
    const rms = new Map<string, number>()
    for (const r of scoped) {
      if (agentOff.has(r.agent)) continue
      const k = r.rm || '—'
      rms.set(k, (rms.get(k) ?? 0) + 1)
    }
    const st = new Map<RowStatus, number>()
    for (const r of scoped) st.set(statusOf(r), (st.get(statusOf(r)) ?? 0) + 1)
    return {
      agent: [...agents].map(([v, n]): MsOption => ({ value: v, label: v, zh: agentZh(v), n })),
      rm: [...rms].sort((a, b) => a[0].localeCompare(b[0])).map(([v, n]): MsOption => ({ value: v, label: v, n })),
      /* The zero rows have their own tick, so they are not a status to filter. */
      status: (['bad', 'ok'] as RowStatus[]).map((s): MsOption => ({
        value: s, label: STATUS_LABEL[s], zh: STATUS_ZH[s], n: st.get(s) ?? 0, badge: STATUS_BADGE[s],
      })),
      counts: st,
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, kpi, agentOff])

  /* The sheet's own visible columns, as the sheet shows them — see
     `parseDisplaySheet`. A merged header is a band over its columns; a column
     with a header of its own has an empty band above it. The short view drops
     the raw counts; the table, the phone panel and the exports all follow. */
  const briefCols = useMemo(() => report.cols.filter((c) => !c.detail), [report])
  const visCols = full ? report.cols : briefCols
  const canFold = briefCols.length < report.cols.length
  const bands = useMemo(() => {
    const out: { id: string; label: string; zh: string; span: number }[] = []
    for (const c of visCols) {
      const last = out[out.length - 1]
      if (last && c.group && last.id === c.group) last.span++
      else {
        const g = report.groups.find((x) => x.id === c.group)
        out.push({ id: c.group || c.id, label: g?.label ?? '', zh: g?.zh ?? '', span: 1 })
      }
    }
    return out
  }, [visCols, report])
  /* a rule down the left of every band, so each merged header reads as a block */
  const seamIds = useMemo(() => {
    const s = new Set<string>()
    visCols.forEach((c, i) => {
      if (i > 0 && (c.group !== visCols[i - 1].group || !c.group)) s.add(c.id)
    })
    return s
  }, [visCols])

  /* The Agen column exists only in the all-agents view, the Supervisor column
     only while it is switched on, and the raw counts only in the full view; a
     sort on one that is off screen falls back to the default order without
     forgetting what was asked for. */
  const sortGone = (sortKey === COL_AGENT && !agentCol) || (sortKey === COL_SPV && !showSpv)
    || (!full && report.cols.some((c) => c.detail && c.id === sortKey))
  const liveSort = sortGone ? defaultKey : sortKey
  const liveDir: SortDir = sortGone ? defaultDir : sortDir

  /** Every row the filters keep, zeros included, in table order. */
  const base = useMemo(() => {
    const out = scoped.filter((r) => {
      if (agentOff.has(r.agent)) return false
      if (rmOff.has(r.rm || '—')) return false
      if (stOff.has(statusOf(r))) return false
      if (search.all.length && !match(r)) return false
      return true
    })
    const colKind = new Map(report.cols.map((c) => [c.id, c]))
    /* The RM groups: by name, or by agent then name when the Agen column is the
       sort; an RM header click turns the group order around. Rows without an RM
       go last. */
    const groupCmp = (a: DisplayRow, b: DisplayRow) => {
      if (!a.rm !== !b.rm) return a.rm ? -1 : 1
      const gdir = liveSort === COL_RM || liveSort === COL_AGENT ? (liveDir === 'asc' ? 1 : -1) : 1
      if (liveSort === COL_AGENT) {
        const d = a.agent.localeCompare(b.agent)
        if (d) return gdir * d
      }
      return (liveSort === COL_AGENT ? 1 : gdir) * a.rm.localeCompare(b.rm)
    }
    /* Inside a group. An RM or Agen sort orders the groups only, so the rows
       under each keep the default order. */
    const rowKey = liveSort === COL_RM || liveSort === COL_AGENT ? defaultKey : liveSort
    const dir = (rowKey === liveSort ? liveDir : defaultDir) === 'asc' ? 1 : -1
    const rowCmp = (a: DisplayRow, b: DisplayRow) => {
      if (rowKey === COL_DP) return dir * a.dp.localeCompare(b.dp)
      if (rowKey === COL_SPV) {
        /* sites with no named supervisor sink, both ways round */
        if (!a.spv !== !b.spv) return a.spv ? -1 : 1
        return dir * a.spv.localeCompare(b.spv) || a.dp.localeCompare(b.dp)
      }
      if (rowKey === COL_STATUS) {
        const d = STATUS_RANK[statusOf(a)] - STATUS_RANK[statusOf(b)]
        if (d) return dir * d
      }
      const key = rowKey === COL_STATUS ? kpi.day : rowKey
      const c = colKind.get(key)
      /* A zero row's 0,00% is "nothing was due", not the worst score in the
         region — so its percentages sink, whichever way the column turns. */
      const val = (r: DisplayRow) =>
        c && c.kind !== 'int' && !isActive(r, kpi) ? null : r.vals[key] ?? null
      const av = val(a), bv = val(b)
      if (av == null && bv == null) return a.dp.localeCompare(b.dp)
      if (av == null) return 1
      if (bv == null) return -1
      return dir * (av - bv) || a.dp.localeCompare(b.dp)
    }
    return [...out].sort((a, b) => groupCmp(a, b) || rowCmp(a, b))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoped, search.q, search.terms, agentOff, rmOff, stOff, liveSort, liveDir, kpi, report, defaultKey])

  /* A zero row asked for by its own name or code is shown: a pasted list that
     came back with sites missing would read as "not in the file". */
  const folds = (r: DisplayRow) => statusOf(r) === 'idle' && match(r) !== 'exact'
  const zeroShown = (r: DisplayRow) => showZero || zeroRms.has(r.rm || '—') || !folds(r)
  /** What the table, its title and the exports hold. */
  const filtered = useMemo(
    () => base.filter(zeroShown),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [base, showZero, zeroRms, kpi],
  )
  const zeroTotal = base.filter(folds).length

  /**
   * The body, in order. In RM order every RM opens with a heading — including
   * an RM whose sites are all zeros and so all folded away, because its heading
   * is where the tick to show them lives.
   */
  const items = useMemo((): Item[] => {
    const out: Item[] = []
    let cur: Extract<Item, { kind: 'sep' }> | null = null
    for (const r of base) {
      const rm = r.rm || '—'
      if (!cur || cur.rm !== rm) {
        cur = { kind: 'sep', rm, agent: r.agent, rows: [], zeros: 0 }
        out.push(cur)
      }
      cur.rows.push(r)
      if (folds(r)) cur.zeros++
      if (zeroShown(r)) out.push({ kind: 'row', row: r })
    }
    return out
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [base, filtered])

  /* Forty drop points, and the headings that come with them. */
  const shownItems = useMemo(() => {
    if (showAll) return items
    const out: Item[] = []
    let n = 0
    for (const it of items) {
      if (it.kind === 'row' && n >= PAGE) break
      if (it.kind === 'row') n++
      out.push(it)
    }
    /* a heading with nothing under it at the cut is noise, not a promise */
    while (out.length && out[out.length - 1].kind === 'sep' && n >= PAGE) out.pop()
    return out
  }, [items, showAll])

  const anyFilter = search.all.length > 0 || agentOff.size > 0 || rmOff.size > 0 || stOff.size > 0
  const resetFilters = () => {
    search.clear(); setAgentOff(new Set()); setRmOff(new Set()); setStOff(new Set())
  }
  const toggleZeroRm = (rm: string) => setZeroRms((prev) => {
    const next = new Set(prev)
    if (next.has(rm)) next.delete(rm)
    else next.add(rm)
    return next
  })

  /* The table's own Agen filter left on a single agent: its title and the
     exports are named for that agent. */
  const focusAgent = agentList.length > 1 && agentOff.size === agentList.length - 1
    ? agentList.find((a) => !agentOff.has(a)) ?? null
    : null
  const tableRef = useRef<HTMLDivElement>(null)
  /* The chart picks the agent for the whole page, through the same state as the
     dropdown at the top, so the cards, the rankings and the table all follow. */
  const pageAgent = allAgents ? null : scoped[0]?.agent ?? null
  const pickAgent = (a: string) => onPickAgent(pageAgent === a ? null : a)

  const sortOn = (key: string) => {
    if (sortKey === key && !sortGone) setSortDir(sortDir === 'asc' ? 'desc' : 'asc')
    else {
      setSortKey(key)
      setSortDir(key === COL_DP || key === COL_AGENT || key === COL_RM || key === COL_SPV || key === COL_STATUS ? 'asc' : 'desc')
    }
  }
  const arrow = (key: string) => (liveSort === key ? (liveDir === 'asc' ? ' ▲' : ' ▼') : '')

  /* ----------------------------------------------------------- sticky band */

  const secRowRef = useRef<HTMLTableRowElement>(null)
  /* Same measurement as the DP/CP table — the category row sticks under the band
     at the band's real height, see DpSection. */
  useLayoutEffect(() => {
    const row = secRowRef.current
    const table = row?.closest('table') as HTMLElement | null
    if (!row || !table) return
    const apply = () => {
      table.style.setProperty('--secrow-h', `${Math.max(0, Math.floor(row.getBoundingClientRect().height))}px`)
    }
    apply()
    const ro = new ResizeObserver(apply)
    ro.observe(row)
    return () => ro.disconnect()
  }, [bands, agentCol])

  /* ------------------------------------------------------------ summaries */

  const summary = (k: DisplayKpi) => {
    const h = headline?.[k.id]
    const day = h ? h.day : ratioOf(scoped, k.dayRatio)
    const prev = h ? h.prev : ratioOf(scoped, k.prevRatio)
    /* the summary tab has no weekly figure, so Mingguan stays on the DP/CP rows */
    const week = ratioOf(scoped, k.weekRatio)
    const weekPrev = ratioOf(scoped, k.weekPrevRatio)
    return {
      day, prev,
      delta: day != null && prev != null ? day - prev : null,
      month: h ? h.month : ratioOf(scoped, k.monthRatio),
      week,
      weekDelta: week != null && weekPrev != null ? week - weekPrev : null,
    }
  }
  const headlineSheet = Object.values(headline ?? {})[0]?.sheet

  const target = kpiTarget(kpi)
  const dueOf = (r: DisplayRow) => r.vals[kpi.dayRatio[1]] ?? 0
  const active = useMemo(() => scoped.filter((r) => isActive(r, kpi) && r.vals[kpi.day] != null), [scoped, kpi])
  /*
   * Who may appear in the best / worst five, beyond having something due:
   *
   *   - Tutup and Pickup sites are out, the same rule as the DP section
   *     (`isRankable`): a pickup-only site's 0,00% on a delivery figure is not
   *     a delivery result. On a pickup figure (OTPU) it is the other way round:
   *     Tutup and Delivery sites are out.
   *   - Sites with fewer than RANK_MIN_DUE due are out: a few missed parcels
   *     read 0,00% and would otherwise own the worst five.
   *
   * The table still shows and scores them; only the rankings skip them.
   */
  const canRank = (r: DisplayRow, k: DisplayKpi = kpi) => !exemptOf(r, k)
    && (report.pickup ? r.service !== 'delivery' && r.service !== 'closed' : isRankable(r.service))
  const notRankedKinds = report.pickup ? 'Tutup, Delivery' : 'Tutup, Pickup'
  const minDueOf = (k: DisplayKpi) => k.minDue ?? RANK_MIN_DUE[report.id]
  const minDue = minDueOf(kpi)
  const rankable = useMemo(
    () => active.filter((r) => canRank(r) && dueOf(r) >= minDue),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [active, kpi, minDue],
  )
  /* the exempt sites are said apart in the note, not lumped in with Tutup/Pickup */
  const exemptN = active.filter((r) => exemptOf(r)).length
  const unranked = active.length - rankable.length - exemptN

  const bar = (r: DisplayRow): HBar => ({
    name: r.dp,
    sub: allAgents ? `${r.agent}${r.rm ? ` · ${r.rm}` : ''}` : r.rm,
    value: r.vals[kpi.day] ?? 0,
  })
  /* Ties are common at the ends — on a bad day dozens of sites sit at 0,00% —
     and sheet order would pick whichever came last. The site with more due
     (the ratio's denominator) is the bigger result either way, so it ranks
     further out: first among the best, first among the worst. */
  const byScore = (a: DisplayRow, b: DisplayRow) => (low ? -1 : 1) * ((b.vals[kpi.day] ?? 0) - (a.vals[kpi.day] ?? 0))
  const topBars = useMemo(
    () => [...rankable].sort((a, b) => byScore(a, b) || dueOf(b) - dueOf(a)).slice(0, TOP_N),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rankable, kpi, low],
  ).map(bar)
  const worstOnly = WORST_ONLY.has(report.id)
  const worstBars = useMemo(
    () => [...rankable].sort((a, b) => byScore(b, a) || dueOf(b) - dueOf(a)).slice(0, worstOnly ? WORST_N : TOP_N),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [rankable, kpi, low, worstOnly],
  ).map((r, i) => {
    const b = bar(r)
    return worstOnly ? { ...b, rank: i + 1 } : b
  })
  /* both halves of the worst ten on one axis, so they line up */
  const worstScale = worstBars.map((b) => b.value)

  /* The same worst ranking, once per headline figure — each card ranks on its
     own figure, whichever one the KPI switcher above has picked. */
  const perKpi = WORST_PER_KPI.has(report.id)
  const worstByKpi = useMemo(() => {
    if (!perKpi) return []
    return report.kpis.map((k) => {
      const due = (r: DisplayRow) => r.vals[k.dayRatio[1]] ?? 0
      const score = (r: DisplayRow) => r.vals[k.day] ?? 0
      const kMin = minDueOf(k)
      const act = scoped.filter((r) => isActive(r, k) && r.vals[k.day] != null)
      const rk = act.filter((r) => canRank(r, k) && due(r) >= kMin)
      const bars = [...rk]
        .sort((a, b) => (low ? -1 : 1) * (score(a) - score(b)) || due(b) - due(a))
        .slice(0, WORST_N)
        .map((r, i): HBar => ({ ...bar(r), value: score(r), rank: i + 1 }))
      const idle = scoped.length - act.length
      const exempt = act.filter((r) => exemptOf(r, k)).length
      const unranked = act.length - rk.length - exempt
      const note = idle || unranked || exempt
        ? `${[
          idle ? `${idle} DP/CP bernilai 0` : '',
          unranked ? `${unranked} DP/CP ${notRankedKinds}, atau kurang dari ${kMin} paket` : '',
          exempt ? `${exempt} DP/CP tidak dinilai` : '',
        ].filter(Boolean).join(', ')} tidak ikut diperingkat.`
        : ''
      return { k, bars, note }
    })
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [perKpi, report, scoped, minDue, low, allAgents])

  /* Every agent, whichever one the page is on: the chart is also how to switch. */
  const byAgent = useMemo(() => {
    const groups = new Map<string, DisplayRow[]>()
    for (const r of report.rows) {
      const g = groups.get(r.agent)
      if (g) g.push(r)
      else groups.set(r.agent, [r])
    }
    const out: AgentBar[] = []
    const fixed = agentDay?.[kpi.id]
    for (const [a, rows] of groups) {
      const value = fixed?.[a.trim().toUpperCase()] ?? ratioOf(rows, kpi.dayRatio)
      if (value == null) continue
      out.push({
        agent: a, value, sites: rows.length,
        below: rows.filter((r) => statusOf(r) === 'bad').length,
      })
    }
    return out.sort((a, b) => (low ? a.value - b.value : b.value - a.value))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [report, kpi, agentDay])

  /* ------------------------------------------------------------- exports */

  const dayLabel = fmtDayLong(report.date)
  const scope = allAgents ? `SEMUA AGEN · ${new Set(report.rows.map((r) => r.agent)).size} agen` : agentLabel

  const fileStem = () => {
    const who = (focusAgent ?? (allAgents ? 'Semua Agen' : agentLabel)).replace(/[\\/:*?"<>|]+/g, ' ').trim()
    return `${report.label.replace(/[\\/:*?"<>|&]+/g, ' ').replace(/\s+/g, ' ')} ${who} ${report.date ? isoDay(report.date) : ''}`.trim()
  }

  const [pngBusy, setPngBusy] = useState(false)
  const savePng = async () => {
    if (!tableRef.current || pngBusy) return
    setPngBusy(true)
    onError('')
    try {
      await exportPng(tableRef.current, `${fileStem()}.png`, 'shoot-table')
    } catch (ex) {
      onError((ex as Error).message)
    } finally {
      setPngBusy(false)
    }
  }

  const cellTone = (r: DisplayRow, c: DisplayCol, v: number): ExportTone => {
    if (c.plain) return ''
    if (c.kind === 'delta') return v > 0.005 ? 'ok' : v < -0.005 ? 'bad' : ''
    if (!c.scored) return ''
    if (!isActive(r, kpi) || colExempt(r, c)) return 'mute'
    return meets(v, colTarget(r, c)) ? 'ok' : 'bad'
  }

  const buildExport = (): ExportTable => {
    /* the site code column only when the sheet has one (from 28 September) */
    const hasCode = report.rows.some((r) => r.code)
    const cols: ExportCol[] = [{ head: 'DP / CP', width: 30 }]
    if (hasCode) cols.push({ head: 'Kode DP', width: 12 })
    if (agentCol) cols.push({ head: 'Agen', width: 14 })
    cols.push({ head: 'RM', width: 24 })
    if (showSpv) cols.push({ head: 'Supervisor', width: 24 })
    for (const c of visCols) {
      const g = report.groups.find((x) => x.id === c.group)
      cols.push({ head: c.label, group: g?.label, kind: c.kind, width: c.kind === 'int' ? 13 : 14 })
    }
    cols.push({ head: 'Status', width: 16 })
    const tone: Record<RowStatus, ExportTone> = { ok: 'ok', bad: 'bad', idle: 'mute', exempt: 'mute' }
    const rows = filtered.map((r): ExportValue[] => {
      const row: ExportValue[] = [r.dp]
      if (hasCode) row.push(r.code || null)
      if (agentCol) row.push(r.agent)
      row.push(r.rm || null)
      if (showSpv) row.push(r.spv || null)
      for (const c of visCols) {
        const v = r.vals[c.id]
        row.push(v == null ? null : { v, tone: cellTone(r, c, v) })
      }
      const s = statusOf(r)
      row.push({ v: STATUS_LABEL[s], tone: tone[s] })
      return row
    })
    return {
      title: report.title,
      meta: [
        `Agen: ${focusAgent ?? (allAgents ? 'Semua agen' : agentLabel)} · ${dayLabel} · Target ${GE} ${fmtPct(target)}%`,
        `${filtered.length} dari ${scoped.length} DP / CP${searchNote(search.all)} · status dinilai pada ${kpi.label}`,
      ],
      stem: fileStem(),
      cols,
      rows,
      note: 'Hijau = sesuai target, merah = di bawah target, abu-abu = bernilai 0 (tidak ada yang seharusnya dihitung hari itu) atau tidak dinilai. '
        + 'Kolom perbandingan dalam poin persentase.',
    }
  }

  /* --------------------------------------------------------------- render */

  const colCount = 2 + (agentCol ? 1 : 0) + (showSpv ? 1 : 0) + 1 + visCols.length
  const multi = pickable.length > 1
  const counts = filterOpts.counts
  const rankNote = counts.get('idle') || unranked || exemptN ? (
    <div className="chartnote">
      {[
        counts.get('idle') ? `${counts.get('idle')} DP/CP bernilai 0` : '',
        unranked ? `${unranked} DP/CP ${notRankedKinds}, atau kurang dari ${minDue} ${report.id === 'absensi' ? 'orang' : 'paket'}` : '',
        exemptN ? `${exemptN} DP/CP tidak dinilai` : '',
      ].filter(Boolean).join(', ')} tidak ikut diperingkat.
    </div>
  ) : null
  const rowCount = items.filter((it) => it.kind === 'row').length
  const shownRows = shownItems.filter((it) => it.kind === 'row').length

  /* phone: the whole row in a panel, grouped under the sheet's own bands — see RowSheet */
  const [sheetKey, setSheetKey] = useState<string | null>(null)
  const sheetRow = sheetKey ? report.rows.find((r) => r.key === sheetKey) ?? null : null
  const sheetGroups = (r: DisplayRow): SheetGroup[] => {
    const live = isActive(r, kpi)
    const groups: SheetGroup[] = []
    for (const c of visCols) {
      const title = report.groups.find((g) => g.id === c.group)?.label ?? ''
      let g = groups.find((x) => x.title === title)
      if (!g) groups.push(g = { title, items: [] })
      const v = r.vals[c.id]
      const label = c.label || c.id
      if (v == null) { g.items.push({ label, value: '—', tone: 'off' }); continue }
      if (c.kind === 'int') { g.items.push({ label, value: fmtInt(v) }); continue }
      if (c.kind === 'delta') {
        const tone = !live || c.plain ? '' : dCls(v) === 'up' ? 'ok' : dCls(v) === 'down' ? 'bad' : ''
        g.items.push({ label, value: live ? `${fmtPp(v)} pp` : '—', tone })
        continue
      }
      const t = colTarget(r, c)
      const ex = c.scored ? colExempt(r, c) : undefined
      g.items.push({
        label, value: `${fmtPct(v)}%`,
        tone: !c.scored ? '' : !live || ex ? 'off' : meets(v, t) ? 'ok' : 'bad',
        hint: ex ? ex.why : c.scored ? `Target ${GE} ${fmtPct(t)}%` : undefined,
      })
    }
    return groups
  }

  return (
    <div className="dpsection dxsection">
      <div className="dphead">
        <span className="partnum">{part}</span>
        <span className="dptitles">
          <h2>{report.title} <Zh>{report.zh}</Zh></h2>
          <span className="partsub">
            Rincian per drop point &amp; collection point — {scope}
            <Zh>{allAgents ? '' : agentZh(agentLabel)}</Zh> · {dayLabel} · Target {GE} {fmtPct(target)}%
          </span>
        </span>
        <span className="dpday">
          <em>sumber: sheet “{report.sheet}”</em>
          {headlineSheet && <> · kartu ringkasan dari sheet “{headlineSheet}”</>}
        </span>
      </div>

      {/* The headline figures. With two of them the cards double as the switch
          for which one the rest of the page is judged on. */}
      <div className={`dxcards${multi ? ' multi' : ''}`}>
        {report.kpis.map((k) => {
          const s = summary(k)
          const kt = kpiTarget(k)
          const ok = s.day != null && meets(s.day, kt)
          /* no target: the figure and its trend, in neutral colours */
          const info = !!k.info
          const tone = (v: number | null) => (info ? 'flat' : dCls(v))
          const cls = `dxcard ${s.day == null || info ? 'na' : ok ? 'ok' : 'bad'}${multi && k.id === kpi.id ? ' on' : ''}`
          const body = (
            <>
              <span className="dxc-lab">{k.label}<Zh>{k.zh}</Zh></span>
              <span className="dxc-main">
                <span className="dxc-val">{s.day == null ? '—' : `${fmtPct(s.day)}%`}</span>
                <span className={`dxc-delta ${tone(s.delta)}`} title="Dibanding hari sebelumnya, poin persentase">
                  {fmtPp(s.delta)}
                </span>
              </span>
              <span className="dxc-tgt">{info ? 'Tanpa target' : `Target ${GE} ${fmtPct(kt)}%`} · {dayLabel}</span>
              <span className="dxc-foot">
                <span><em>H-1</em>{s.prev == null ? '—' : `${fmtPct(s.prev)}%`}</span>
                <span><em>Bulanan</em>{s.month == null ? '—' : `${fmtPct(s.month)}%`}</span>
                {k.weekRatio && (
                  <span title={headline?.[k.id] ? `Mingguan dihitung dari baris DP/CP sheet “${report.sheet}” — sheet “${headline[k.id].sheet}” tidak punya angka mingguan` : undefined}>
                    <em>Mingguan</em>{s.week == null ? '—' : `${fmtPct(s.week)}%`}
                    {s.weekDelta != null && <i className={tone(s.weekDelta)}> {fmtPp(s.weekDelta)}</i>}
                  </span>
                )}
              </span>
            </>
          )
          return multi && !info ? (
            <button
              key={k.id} type="button" className={cls} onClick={() => setKpiId(k.id)}
              aria-pressed={k.id === kpi.id}
              title="Status, peringkat, dan urutan tabel dinilai pada indikator ini"
            >{body}</button>
          ) : <div key={k.id} className={cls}>{body}</div>
        })}
      </div>

      <div className="dpstats">
        <Stat n={scoped.length} lab="Total DP / CP" zh="网点总数" />
        <Stat n={counts.get('ok') ?? 0} lab="Sesuai target" zh="达标" tone="good"
              hint={`${kpi.label} ${GE} target pada ${dayLabel}.`} />
        <Stat n={counts.get('bad') ?? 0} lab="Di bawah target" zh="未达标" tone="bad"
              hint={`${kpi.label} di bawah target pada ${dayLabel}.`} />
        <Stat n={counts.get('idle') ?? 0} lab="Bernilai 0" zh="无数据" tone="mute"
              hint="Tidak ada yang seharusnya dihitung hari itu — disembunyikan di tabel kecuali dicentang, dan tidak diperingkat." />
      </div>

      {byAgent.length > 1 && (
        <div className={`panel agpanel${allAgents ? '' : ' one'}`}>
          <h3>
            <span className="ptitle">{kpi.label} per Agen <Zh>各代理区</Zh> · {dayLabel}</span>
            {!allAgents
              ? (
                <button className="btn tiny act act-clear" onClick={() => onPickAgent(null)}>
                  <BtnIcon name="list" />
                  <span>Tampilkan semua agen</span>
                </button>
              )
              : <span className="aghint">Klik agen untuk melihat datanya</span>}
          </h3>
          <div className="body">
            <AgentColumns bars={byAgent} target={target} lowerBetter={low} focus={pageAgent} onPick={pickAgent} />
          </div>
        </div>
      )}

      {perKpi ? (
        <div className="row-dp">
          {worstByKpi.map(({ k, bars, note }) => (
            <WorstCard key={k.id} label={k.label} bars={bars} target={kpiTarget(k)} lowerBetter={low} note={note} />
          ))}
        </div>
      ) : worstOnly ? (
        /* One card for the worst ten: 1–5 and 6–10 side by side inside it. */
        <div className="panel worstcard">
          <h3><span className="ptitle">{WORST_N} DP / CP Terburuk <Zh>后十名网点</Zh> · {kpi.label}</span></h3>
          <div className="body">
            <div className="worstsplit">
              <div className="worstcol">
                <div className="worstcap">Peringkat 1–{TOP_N}</div>
                <HBarChart bars={worstBars.slice(0, TOP_N)} targetLine={target} lowerBetter={low} scaleValues={worstScale} />
              </div>
              {worstBars.length > TOP_N && (
                <div className="worstcol">
                  <div className="worstcap">Peringkat {TOP_N + 1}–{WORST_N}</div>
                  <HBarChart bars={worstBars.slice(TOP_N)} targetLine={target} lowerBetter={low} scaleValues={worstScale} />
                </div>
              )}
            </div>
            {rankNote}
          </div>
        </div>
      ) : (
      <div className="row-dp">
        <div className="panel">
          <h3><span className="ptitle">{TOP_N} DP / CP Terbaik <Zh>前五名网点</Zh> · {kpi.label}</span></h3>
          <div className="body"><HBarChart bars={topBars} targetLine={target} lowerBetter={low} /></div>
        </div>
        <div className="panel">
          <h3><span className="ptitle">{TOP_N} DP / CP Terburuk <Zh>后五名网点</Zh> · {kpi.label}</span></h3>
          <div className="body">
            <HBarChart bars={worstBars} targetLine={target} lowerBetter={low} />
            {rankNote}
          </div>
        </div>
      </div>
      )}

      <div className="panel dptable" ref={tableRef}>
        <h3>
          <span className="ptitle">
            Daftar DP / CP <Zh>网点清单</Zh>{focusAgent && <> · {focusAgent}<Zh>{agentZh(focusAgent)}</Zh></>}
            {' '}— {filtered.length} dari {scoped.length} · {dayLabel}
          </span>
          <button
            className={`btn tiny act act-png${pngBusy ? ' is-busy' : ''}`}
            onClick={savePng} disabled={pngBusy}
            title="Simpan tabel ini sebagai gambar PNG, persis seperti di layar"
          >
            <BtnIcon name={pngBusy ? 'spin' : 'image'} />
            <span>{pngBusy ? 'Menyimpan…' : 'Simpan PNG · Tabel'}</span>
          </button>
          <ExportButtons build={buildExport} onError={onError} />
        </h3>

        <div className="dpfilters">
          <SearchBox search={search} />
          {allAgents && (
            <MultiSelect name="Agen" zh="代理区" allLabel="Semua agen"
                         options={filterOpts.agent} off={agentOff}
                         onChange={(next) => { setAgentOff(next); setRmOff(new Set()) }} />
          )}
          <MultiSelect name="RM" zh="区域经理" allLabel="Semua RM"
                       options={filterOpts.rm} off={rmOff} onChange={setRmOff} />
          <MultiSelect name="Status" zh="状态" allLabel="Semua status"
                       options={filterOpts.status} off={stOff} onChange={setStOff} />
          {multi && (
            <div className="seg" role="group" aria-label="Indikator untuk status">
              {pickable.map((k) => (
                <button key={k.id} className={k.id === kpi.id ? 'on' : ''} onClick={() => setKpiId(k.id)}>
                  {k.label}
                </button>
              ))}
            </div>
          )}
          {canFold && (
            <div className="seg" role="group" aria-label="Kolom yang ditampilkan">
              <button
                className={full ? '' : 'on'} aria-pressed={!full} onClick={() => onFull(false)}
                title="Hanya kolom penting: persentase harian, mingguan, bulanan, dan perbandingannya"
              >
                Ringkas ({briefCols.length} kolom)
              </button>
              <button
                className={full ? 'on' : ''} aria-pressed={full} onClick={() => onFull(true)}
                title="Semua kolom di sheet, termasuk jumlah harian, mingguan, dan bulanan"
              >
                Lengkap ({report.cols.length} kolom)
              </button>
            </div>
          )}
          {allAgents && (
            <label className={`zerotoggle${showAgent ? ' on' : ''}`} title="Tampilkan nama agen tiap DP/CP">
              <input type="checkbox" checked={showAgent} onChange={(e) => onShowAgent(e.target.checked)} />
              Tampilkan Agen
            </label>
          )}
          <label className={`zerotoggle${showSpv ? ' on' : ''}`} title="Tampilkan nama supervisor (SPV) tiap DP/CP">
            <input type="checkbox" checked={showSpv} onChange={(e) => onShowSpv(e.target.checked)} />
            Tampilkan Supervisor
          </label>
          <label className={`zerotoggle${showZero ? ' on' : ''}`} title="DP/CP yang tidak punya apa pun untuk dihitung hari itu">
            <input type="checkbox" checked={showZero} onChange={(e) => setShowZero(e.target.checked)} />
            Tampilkan DP/CP bernilai 0 <b>{zeroTotal}</b>
          </label>
          {anyFilter && (
            <button className="btn tiny act act-clear" onClick={resetFilters}>
              <BtnIcon name="clear" />
              <span>Reset filter</span>
            </button>
          )}
        </div>

        <div className="body" style={{ padding: 0 }}>
          <div className="dptaphint">👆 Ketuk baris untuk melihat {canFold && !full ? 'angka penting' : 'semua angka'} DP/CP itu</div>
          <div className="dpscroll">
            <table className="dpgrid dxgrid">
              <thead>
                <tr className="secrow" ref={secRowRef}>
                  <th className="sticky" />
                  {agentCol && <th className="agentcol" />}
                  <th className="rmcol" />
                  {showSpv && <th className="spvcol" />}
                  {bands.map((b, i) => (
                    <th
                      key={b.id} colSpan={b.span}
                      className={`${b.label ? 'secband dxband' : ''}${i > 0 ? ' seam' : ''}`}
                    >
                      {b.label && <span className="dxbandlab">{b.label}{b.zh && <Zh>{b.zh}</Zh>}</span>}
                    </th>
                  ))}
                  <th className="seam" />
                </tr>
                <tr className="catrow">
                  <th className="sticky" onClick={() => sortOn(COL_DP)}>DP / CP{arrow(COL_DP)}<Zh>网点</Zh></th>
                  {agentCol && (
                    <th className="agentcol" onClick={() => sortOn(COL_AGENT)}>Agen{arrow(COL_AGENT)}<Zh>代理区</Zh></th>
                  )}
                  <th className="rmcol" onClick={() => sortOn(COL_RM)}>RM{arrow(COL_RM)}<Zh>区域经理</Zh></th>
                  {showSpv && (
                    <th className="spvcol" onClick={() => sortOn(COL_SPV)}>Supervisor{arrow(COL_SPV)}<Zh>主管</Zh></th>
                  )}
                  {visCols.map((c) => (
                    <th
                      key={c.id}
                      className={`num cat${seamIds.has(c.id) ? ' seam' : ''}${c.dated ? ' dxdate' : ''}${c.id === kpi.day ? ' dxkey' : ''}`}
                      onClick={() => sortOn(c.id)}
                      title={c.kind === 'delta' ? `${c.label} — poin persentase` : c.label}
                    >
                      {c.label}{arrow(c.id)}{c.zh && <Zh>{c.zh}</Zh>}
                    </th>
                  ))}
                  <th className="seam" onClick={() => sortOn(COL_STATUS)}>Status{arrow(COL_STATUS)}<Zh>状态</Zh></th>
                </tr>
              </thead>
              <tbody>
                {shownItems.map((it) => {
                  if (it.kind === 'sep') {
                    const live = it.rows.filter((x) => statusOf(x) !== 'idle')
                    const pct = ratioOf(it.rows, kpi.dayRatio)
                    const bad = live.filter((x) => statusOf(x) === 'bad').length
                    const open = showZero || zeroRms.has(it.rm)
                    return (
                      <tr className="rmsep" key={`sep|${it.agent}|${it.rm}`}>
                        <td colSpan={colCount}>
                          <span className="rmsep-in">
                            <b>{it.rm === '—' ? 'Tanpa RM' : it.rm}</b>
                            {agentCol && <span>{it.agent}</span>}
                            <span>{live.length} DP/CP</span>
                            {pct != null && (
                              <span className={meets(pct, target) ? 'up' : 'down'}>{kpi.label} {fmtPct(pct)}%</span>
                            )}
                            {bad > 0 && <span className="down">{bad} di bawah target</span>}
                            {it.zeros > 0 && (
                              <label className={`rmzero${open ? ' on' : ''}`}>
                                <input
                                  type="checkbox" checked={open} disabled={showZero}
                                  onChange={() => toggleZeroRm(it.rm)}
                                />
                                {open ? 'Sembunyikan' : 'Tampilkan'} {it.zeros} DP/CP bernilai 0
                              </label>
                            )}
                          </span>
                        </td>
                      </tr>
                    )
                  }
                  const r = it.row
                  const st = statusOf(r)
                  const live = isActive(r, kpi)
                  return (
                      <tr
                        key={r.key} className={st === 'idle' ? 'k-closed' : ''}
                        onClick={(e) => { if (isPhoneView() && !isOwnTap(e)) setSheetKey(r.key) }}
                      >
                        <td className="sticky dpcell" title={r.code ? `${r.dp} · ${r.code}` : r.dp}>
                          <span className="dpname dpid">
                            <span className="dptext"><BreakName name={r.dp} /></span>
                            {/* the site's own code, as on the DP/CP page — unless
                                the name already is the code */}
                            {r.code && r.code.toUpperCase() !== r.dp.toUpperCase() && (
                              <span className="dpcode">{r.code}</span>
                            )}
                          </span>
                          <span className="dpagent">{[agentCol ? r.agent : '', r.rm, showSpv ? r.spv : ''].filter(Boolean).join(' · ')}</span>
                        </td>
                        {agentCol && <td className="muted agentcol">{r.agent}<Zh>{agentZh(r.agent)}</Zh></td>}
                        <td className="rmcol" title={r.rm || undefined}>{r.rm || <span className="muted">—</span>}</td>
                        {showSpv && (
                          <td className="spvcol" title={r.spv || undefined}>{r.spv || <span className="muted">—</span>}</td>
                        )}
                        {visCols.map((c) => {
                          const seam = seamIds.has(c.id) ? ' seam' : ''
                          const v = r.vals[c.id]
                          if (v == null) return <td key={c.id} className={`num muted${seam}`}>—</td>
                          if (c.kind === 'int') return <td key={c.id} className={`num${seam}`}>{fmtInt(v)}</td>
                          if (c.kind === 'delta') {
                            return (
                              <td key={c.id} className={`num${seam}`}>
                                {live ? <span className={c.plain ? 'flat' : dCls(v)}>{fmtPp(v)}</span> : <span className="muted">—</span>}
                              </td>
                            )
                          }
                          const t = colTarget(r, c)
                          const ex = c.scored ? colExempt(r, c) : undefined
                          const cls = !c.scored ? '' : !live || ex ? ' hm off' : meets(v, t) ? ' hm ok' : ' hm bad'
                          return (
                            <td key={c.id} className={`num${cls}${seam}`} title={ex ? `${c.label} · ${ex.why}` : `${c.label} · target ${GE} ${fmtPct(t)}%`}>
                              {fmtPct(v)}
                            </td>
                          )
                        })}
                        <td className="seam">
                          <span className={STATUS_BADGE[st]} title={st === 'exempt' ? `${kpi.label}: ${fmtPct(r.vals[kpi.day] ?? null)}% · ${exemptOf(r)?.why}` : `${kpi.label}: ${fmtPct(r.vals[kpi.day] ?? null)}% · target ${GE} ${fmtPct(targetOf(r))}%`}>
                            {STATUS_LABEL[st]}
                          </span>
                        </td>
                      </tr>
                  )
                })}
                {!shownItems.length && (
                  <tr><td colSpan={colCount} className="ctr muted" style={{ padding: 24 }}>
                    Tidak ada yang cocok dengan filter ini.
                  </td></tr>
                )}
              </tbody>
            </table>
          </div>

          {rowCount > PAGE && (
            <div className="dpmore">
              <button
                className="btn act act-more" aria-expanded={showAll}
                onClick={() => {
                  const collapsing = showAll
                  setShowAll(!showAll)
                  if (collapsing) tableRef.current?.scrollIntoView({ block: 'start' })
                }}
              >
                <span>{showAll ? `Tampilkan ${PAGE} pertama` : `Tampilkan semua ${rowCount} (${rowCount - shownRows} lagi)`}</span>
                <BtnIcon name={showAll ? 'collapse' : 'list'} />
              </button>
            </div>
          )}
        </div>
      </div>

      <div className="note">
        Data dari sheet <i>{report.sheet}</i>, {dayLabel}. Persentase ringkasan, per agen, per RM, dan
        {' '}per filter <b>dihitung ulang dari baris DP/CP</b> (jumlah pembilang ÷ jumlah penyebut),
        bukan diambil dari baris TOTAL di file. <b>Status</b> dinilai pada <b>{kpi.label}</b> hari itu
        {' '}terhadap target tiap DP/CP. DP/CP <b>bernilai 0</b> — yang tidak punya apa pun untuk
        {' '}dihitung hari itu — disembunyikan; centang di baris RM atau di atas tabel untuk
        {' '}menampilkannya. Kolom <b>Perbandingan</b> dalam poin persentase.
      </div>

      {sheetRow && (
        <RowSheet
          title={sheetRow.dp}
          code={sheetRow.code && sheetRow.code.toUpperCase() !== sheetRow.dp.toUpperCase() ? sheetRow.code : undefined}
          sub={[
            sheetRow.agent,
            sheetRow.rm ? `RM · ${sheetRow.rm}` : '',
            sheetRow.spv ? `SPV · ${sheetRow.spv}` : '',
            dayLabel,
          ]}
          badges={(
            <span className={STATUS_BADGE[statusOf(sheetRow)]}>
              {STATUS_LABEL[statusOf(sheetRow)]} · {kpi.label}
            </span>
          )}
          groups={sheetGroups(sheetRow)}
          onClose={() => setSheetKey(null)}
        />
      )}
    </div>
  )
}

/* ------------------------------------------------------------ agent chart */

interface AgentBar { agent: string; value: number; sites: number; below: number }

/**
 * One column per agent, tallest first, against the target line.
 *
 * Columns rather than the horizontal bar list the DP rankings use: ten agents
 * fit across the panel at a third of the height, and "who is under the line" is
 * read at a glance along one edge. Every column is a button — clicking it scopes
 * the whole page to that agent, clicking it again (or "Tampilkan semua agen")
 * brings every agent back.
 *
 * The scale starts a little below the lowest figure rather than at zero: every
 * agent sits in the 90s, and from zero the ten columns would be ten identical
 * slabs with the differences in the last few pixels.
 */
function AgentColumns({ bars, target, lowerBetter, focus, onPick }: {
  bars: AgentBar[]
  target: number
  lowerBetter: boolean
  focus: string | null
  onPick: (agent: string) => void
}) {
  /* a lower-is-better rate (Retur, a few percent) scales from zero up to
     a little over its worst figure instead */
  const lo = lowerBetter ? 0 : Math.max(0, Math.floor(Math.min(target, ...bars.map((b) => b.value)) - 3))
  const hi = lowerBetter ? Math.max(target, ...bars.map((b) => b.value)) * 1.15 : 100
  const y = (v: number) => Math.max(2, Math.min(100, ((v - lo) / (hi - lo)) * 100))
  return (
    <div className="agchart" style={{ ['--ag-n' as string]: bars.length }}>
      <div className="agtarget" style={{ ['--ag-t' as string]: y(target) }}>
        <span>{lowerBetter ? '≤' : '≥'} {fmtPct(target)}%</span>
      </div>
      {bars.map((b) => {
        const ok = (lowerBetter ? b.value <= target : b.value >= target)
        const on = focus === b.agent
        return (
          <button
            key={b.agent} type="button"
            className={`agcol${ok ? ' ok' : ' bad'}${on ? ' on' : ''}${focus && !on ? ' dim' : ''}`}
            onClick={() => onPick(b.agent)}
            aria-pressed={on}
            title={`${b.agent}: ${fmtPct(b.value)}% · ${b.sites} DP/CP · ${b.below} di bawah target — klik untuk ${on ? 'kembali ke semua agen' : 'melihat datanya'}`}
          >
            <span className="agplot">
              <span className="agfill" style={{ height: `${y(b.value)}%` }}>
                <span className="agval">{fmtPct(b.value)}</span>
              </span>
            </span>
            <span className="agname">{b.agent}</span>
            <span className="agsub">{b.sites} DP · {b.below > 0 ? <em>{b.below} ↓</em> : '✓'}</span>
          </button>
        )
      })}
    </div>
  )
}

function Stat({ n, lab, zh, tone = '', hint }: {
  n: number; lab: string; zh: string; tone?: string; hint?: string
}) {
  return (
    <div className={`dpstat ${tone}`} title={hint}>
      <span className="n">{n.toLocaleString('id-ID')}</span>
      <span className="l">{lab}<Zh>{zh}</Zh></span>
    </div>
  )
}
