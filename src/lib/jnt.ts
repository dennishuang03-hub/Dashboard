/**
 * J&T Daily Agent Performance — Excel parser & KPI model.
 *
 * Framework-free. Everything happens in memory; nothing is persisted.
 *
 * The real report splits KPI categories across SHEETS. Every sheet repeats the
 * same identity columns and adds its own KPI groups, e.g.
 *
 *   sheet "Pickup & Retur Non Ecom"
 *   ┌──────┬────────┬─────────────┬───────────────────────────────────────────────┐
 *   │ Area │ Agent  │ Kode Agent  │            Kualitas Non Platform              │
 *   │      │        │             ├──────────────────────┬────────────────────────┤
 *   │      │        │             │ Pickup Non-Ecommerce │ Retur COD Non-Ecommerce│
 *   │      │        │             ├──────┬────────┬──────┼──────┬────────┬────────┤
 *   │      │        │             │Target│26/07/26│ …    │Target│26/07/26│  …     │
 *   ├──────┼────────┼─────────────┼──────┼────────┼──────┼──────┼────────┼────────┤
 *   │ Jawa │TANGERANG│ AGENT12    │ 85%  │ 90.00% │ …    │ 85%  │ 90.00% │  …     │
 *   └──────┴────────┴─────────────┴──────┴────────┴──────┴──────┴────────┴────────┘
 *
 * `parseWorkbook` parses every readable sheet and merges them into ONE model,
 * matching agents by Kode Agent (falling back to the agent name). Column ids are
 * namespaced per sheet (`"2:14"`) so indices never collide.
 *
 * Drop-point readings live on their own tabs and are parsed separately (see
 * `parseDpSheet`). Two layouts are in circulation and both are read the same way,
 * because neither the parser nor the dashboard cares which one a file uses:
 *
 *   one tab per agent  — `AG12`, `AG13`, … `AG40`; the agent is the tab
 *   one tab for all    — `ALL DP DATA`; the agent is a column on every row
 *
 * The only thing that has to hold is that each row can name its own agent, by
 * its Kode Agent column or by the tab it sits on.
 */
import * as XLSX from 'xlsx'
import { setCapturing } from './capture'
import { HIDDEN_DPS, NOT_JUDGED, TARGETS } from '../dashboardSettings'

/* ------------------------------------------------------------------ types */

export type Cell = { v: unknown; z: string; t?: string } | null
export type SubKind = 'date' | 'monthly' | 'target' | 'value'
/** `${sheetIndex}:${columnIndex}` — unique across the whole workbook. */
export type ColId = string

export interface DateSlot {
  key: string
  date: Date | null
  seq: number
}

export interface Kpi {
  key: string
  group: string
  /** original header text, may contain CJK */
  name: string
  /** short, editable display label */
  label: string
  /** sheets this KPI was found on */
  sheets: string[]
  dateCols: { id: ColId; date: Date | null }[]
  monthlyCol: ColId | null
  /** per-agent target column, when the sheet has one */
  targetCol: ColId | null
  byDateKey: Record<string, ColId>
  lowerBetter: boolean
  /** fallback target when there is no target column */
  target: number
  /** manual override; wins over the file's own Target column */
  targetOverride: number | null
  enabled: boolean
  inTrend: boolean
}

export interface AgentRow {
  /** merge key — Kode Agent when available, else the normalised name */
  key: string
  name: string
  label: string
  code: string
  area: string
  vals: Record<ColId, number>
}

export interface SheetInfo {
  name: string
  ok: boolean
  reason?: string
  kpiCount: number
  agentCount: number
  /**
   * 'agent'  one row per agent
   * 'dp'     one row per drop point / collection point, with readings
   * 'lookup' no readings at all — a reference table naming each site's business
   *          model, merged into the DP rows rather than shown on its own
   */
  kind: 'agent' | 'dp' | 'lookup'
}

/* ------------------------------------------------------- drop point level */

/**
 * One KPI's readings for one drop point.
 *
 * DP sheets are keyed by the *canonical* KPI label rather than by `ColId`,
 * because the drop-point tabs and the agent tabs spell the same category
 * differently (`快递员出勤准点率 / Tingkat Ketepatan Waktu Kehadiran Spirnter`
 * vs `06:30 ABSENSI`). Resolving both to `shortLabel()` is what lets a DP row
 * and an agent row talk about the same thing.
 */
export interface DpKpiVals {
  byDate: Record<string, number>
  mtd: number | null
  target: number | null
}

/**
 * How much of the operation a drop point actually runs, as **stated by the
 * workbook's own "Jenis Layanan" column** — never inferred.
 *
 * It used to be inferred, from the readings: all-zero meant closed, zero on
 * 06:30 and 07:30 meant pickup-only, zero on TPTW meant delivery-only. Every one
 * of those rules was a guess about why a number was zero, and each of them was
 * wrong on real days — a site whose sprinters simply all missed the 06:30 mark
 * was labelled "no sprinter based here" and then quietly dropped out of both
 * ranking charts for it. The file knows the answer; it should not be re-derived
 * from its side effects.
 *
 * `''` is "the workbook did not say" — a blank cell, an unrecognised word, or a
 * file with no such column. It is a real state and is shown as one, because a
 * confident wrong label is worse than a visibly missing one.
 */
export type DpKind = 'both' | 'delivery' | 'pickup' | 'closed' | ''

/**
 * Who runs the site: a partner-owned franchise, or J&T's own agent network.
 * `''` when the workbook's "Model Bisnis" column is absent or blank — older
 * files simply do not carry it, and an unknown model must not be guessed.
 */
export type BizModel = 'franchise' | 'agent' | ''

export interface DpRow {
  /** unique across the workbook: `${agentKey}::${name}` */
  key: string
  name: string
  label: string
  agentKey: string
  agentLabel: string
  agentCode: string
  /** the file prefixes collection points with `CP_`; everything else is a drop point */
  isCp: boolean
  /** from the workbook's "商业模式 Model Bisnis" column; `''` when not stated */
  bizModel: BizModel
  /**
   * From the workbook's "Jenis Layanan" column on the readings tab — Pickup
   * Delivery / Pickup / Delivery / Tutup. `''` when the file did not say.
   */
  service: DpKind
  /**
   * The supervisor responsible for this site, from the `Fr&Ag` reference tab.
   * `''` when that tab is absent or has no row for this site.
   */
  supervisor: string
  /**
   * The regional manager over this site, from the `Fr&Ag` tab’s
   * 区域经理 Regional Manager (RM) column. `''` when that tab is absent, has no
   * row for this site, or leaves the cell blank — the same three states the
   * supervisor has, and not told apart for the same reason: the file does not
   * distinguish them either.
   */
  regionalManager: string
  /**
   * The site’s own code — `JKT08L` — from the `Fr&Ag` tab’s 网点代码 Kode DP
   * column. `''` when that tab is absent or states none for this site. The
   * readings tabs do not carry it, so the reference join is the only source.
   */
  dpCode: string
  sheet: string
  /** canonical KPI label → readings */
  vals: Record<string, DpKpiVals>
}

export interface Model {
  kpis: Kpi[]
  rows: AgentRow[]
  /** the single region this dashboard covers, e.g. "Jawa & Bali" */
  region: string
  dates: DateSlot[]
  totalRow: AgentRow | null
  sheets: SheetInfo[]
  /** every drop point / collection point found in the per-agent tabs */
  dps: DpRow[]
  /** the days the DP tabs carry — usually a subset of `dates` */
  dpDates: DateSlot[]
}

/** This dashboard covers the Jawa & Bali region only. */
export const REGION_RE = /jawa|java|bali/i
export const REGION_LABEL = 'Jawa & Bali'

/**
 * Tabs the workbook carries that belong to another report, not this dashboard.
 *
 * The On Time Pick Up tabs are shown on a separate site. They are recognised by
 * name so they can be left out before any cells are read — without that they
 * fall through to `parseOneSheet`, fail, and are reported as broken sheets in a
 * file that is perfectly fine. The server applies the same test in
 * `api/_lib/xlsxsplit.ts` and never sends them; change one and change the other.
 */
const IGNORED_SHEET_RE = /^\s*otpu\s*[-_ ]*(agen|seller)/i
/* The RM Pencapaian tabs (per regional manager) are read by `lib/rm.ts` for the
   Pencapaian RM page, not by this parser. Named so they are skipped here rather
   than read as drop-point tabs — "RM Pencapaian Harian" is shaped enough like one to be merged into the DP/CP list as 101 extra rows. */
const UNUSED_SHEET_RE = /^\s*rm\s+pencapaian\b/i
/*
 * Working tabs, not report tabs.
 *
 *   "Helper RM 0730"  the workings behind the RM Pencapaian Mingguan figure —
 *                     read by `lib/rm.ts` for the per-DP weekly 07:30, never here.
 *                     Read here it became an agent called "46266" and three
 *                     extra "07:30 KELUAR GUDANG" cards.
 *   "06.30"           a single-category drop-point tab (a time and nothing else).
 *                     Every site it lists is already in "Display ALL DP", so
 *                     reading it too would list each site twice; in the
 *                     28 September file it is also blank — every value "-".
 *
 * The time-only pattern is anchored at both ends, so the summary tab
 * "06.30, 07.30, & 12.00" is not caught by it. Same tests as the server's in
 * `api/_lib/xlsxsplit.ts`, which leaves these tabs out of the download.
 */
const WORKING_SHEET_RE = /^\s*helper\b|^\s*\d{1,2}[.:]\d{2}\s*$/i
export const isIgnoredSheet = (name: string): boolean =>
  IGNORED_SHEET_RE.test(name) || UNUSED_SHEET_RE.test(name) || WORKING_SHEET_RE.test(name)

/**
 * The combined drop-point readings tab — "ALL DP DATA" until 28 September 2026,
 * "Display ALL DP" from then on. It is the one "Display …" tab that is *data*
 * for this parser rather than a report for `lib/display.ts`, so it is excepted
 * by name from `isDisplaySheet` below.
 */
export const isAllDpSheet = (name: string): boolean => /^\s*(display\s+)?all\s+dp\b/i.test(name)

/**
 * The per-DP "Display" tabs, which `lib/display.ts` reads into reports of their
 * own. `parseWorkbook` skips them: left to fall through, "Display 730 & 1200"
 * is merged into the DP/CP list as 1,707 extra sites. Same test as
 * `displayIdOf` there, kept here so this file does not import that one.
 */
export const isDisplaySheet = (name: string): boolean =>
  /^\s*display\b/i.test(name) && !isAllDpSheet(name)

export type Status = 'ok' | 'warn' | 'bad' | 'na'

/* -------------------------------------------------------------- constants */

export const PALETTE = [
  '#E2231A', '#F5A623', '#2E86DE', '#00A650', '#8E44AD',
  '#16A085', '#D35400', '#C2185B', '#5D6D7E', '#0B7285',
]
export const STATUS_COLOR: Record<Status, string> = {
  ok: '#00A650', warn: '#F5A623', bad: '#E2231A', na: '#C6CCD8',
}

const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec']
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat']

/* ---------------------------------------------------------------- format */

/**
 * Day-precision key. Sheets may store the same day as a real date cell in one tab
 * and as text in another; normalising to Y-M-D makes them line up instead of
 * producing two separate columns on the axis.
 */
export const dayKey = (d: Date | null, seq: number): string =>
  d ? `d${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}` : `seq${seq}`

/**
 * `2026-07-28`, built from the date's *local* parts.
 *
 * `toISOString()` converts to UTC first, and every date in this model is local
 * midnight — so in Jakarta (UTC+7) it became 17:00 the previous day and each
 * exported filename came out dated one day early.
 */
export const isoDay = (d: Date) =>
  `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`

export const fmtDate = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]}`
export const fmtDateFull = (d: Date) => `${d.getDate()} ${MONTHS[d.getMonth()]} ${d.getFullYear()}`
export const dayName = (d: Date) => DAYS[d.getDay()]
export const pct = (v: number | null | undefined, dp = 2) =>
  v == null || Number.isNaN(v) ? '—' : `${v.toFixed(dp)}%`

/** Strip CJK so labels stay readable in a latin UI. */
const CJK = /[⺀-鿿豈-﫿︰-﹏＀-￯]/g
export function latin(s: unknown): string {
  const raw = String(s ?? '')
  const out = raw.replace(CJK, ' ').replace(/\s+/g, ' ').trim()
  return out || raw.trim()
}

export function txt(cell: Cell): string {
  if (!cell || cell.v == null) return ''
  if (cell.v instanceof Date) return fmtDateFull(cell.v)
  return String(cell.v).replace(/[\r\n]+/g, ' ').replace(/\s+/g, ' ').trim()
}

/* ------------------------------------------------------- cell conversions */

/** Cell → number, honouring Excel percent number-formats. */
export function cellNum(cell: Cell): number | null {
  if (!cell || cell.v == null) return null
  const v = cell.v
  if (v instanceof Date) return null
  if (typeof v === 'number') {
    if (!Number.isFinite(v)) return null
    return String(cell.z || '').includes('%') ? v * 100 : v
  }
  if (typeof v === 'string') {
    const s = v.trim()
    if (!s) return null
    if (/^[-–—_.‐-―－]{1,6}$/.test(s)) return null           // "—", "--", "－－"
    if (/^#+$/.test(s)) return null                          // "#####" (column too narrow)
    if (/^(n\/?a|na|null|nil|kosong)$/i.test(s)) return null
    let cleaned = s.replace(/%/g, '').replace(/\s/g, '')
    if (/,\d{1,2}$/.test(cleaned) && !cleaned.includes('.')) {
      cleaned = cleaned.replace(/\./g, '').replace(',', '.')  // 1.234,56 → 1234.56
    } else {
      cleaned = cleaned.replace(/,/g, '')
    }
    const n = parseFloat(cleaned)
    return Number.isNaN(n) ? null : n                        // "91.40%" → 91.4
  }
  return null
}

const MONTH_KEYS = [
  'jan', 'feb|peb', 'mar', 'apr', 'may|mei', 'jun', 'jul',
  'aug|agu|ags', 'sep', 'oct|okt', 'nov', 'dec|des',
]
function monthIndex(name: string): number {
  const n = name.toLowerCase()
  for (let i = 0; i < MONTH_KEYS.length; i++) {
    for (const k of MONTH_KEYS[i].split('|')) if (n.startsWith(k)) return i
  }
  return -1
}

/**
 * Excel serial → local midnight, with no dependence on the machine's timezone.
 * `(serial - 25569) * 86_400_000` is UTC midnight of the target day; reading it
 * back with UTC getters and rebuilding locally keeps the calendar date exact.
 */
function serialToDate(n: number): Date {
  const u = new Date(Math.round((Math.floor(n) - 25569) * 86400000))
  return new Date(u.getUTCFullYear(), u.getUTCMonth(), u.getUTCDate())
}

/**
 * Snap a Date to its calendar day.
 *
 * SheetJS builds dates from a 1899-12-30 baseline and corrects for the timezone
 * offset difference between then and now. In zones whose historical offset had an
 * odd minute component (Jakarta was +07:07 in 1899) the result lands a few minutes
 * *before* midnight, so `getDate()` returns the previous day. Adding 12 hours
 * before reading the parts absorbs drift in either direction.
 */
function snapDay(d: Date): Date {
  const x = new Date(d.getTime() + 12 * 3600 * 1000)
  return new Date(x.getFullYear(), x.getMonth(), x.getDate())
}

/** Cell → Date, if it plausibly is one. */
/**
 * `loose` relaxes the number-format check and is passed ONLY for header cells.
 * A bare serial in a header row is always a date — readings are percentages, so
 * nothing in the data can reach the 20000-80000 window. In the data area the
 * format check stays on, so a genuine reading of 46231 is never read as a day.
 */
export function cellDate(cell: Cell, loose = false): Date | null {
  if (!cell || cell.v == null) return null
  if (cell.v instanceof Date) return snapDay(cell.v)
  const v = cell.v
  if (typeof v === 'number') {
    const z = String(cell.z || '').toLowerCase()
    const formatted = z.includes('y') || z.includes('d') || z.includes('m')
    if (v > 20000 && v < 80000 && (formatted || loose)) {
      const d = serialToDate(v)
      return Number.isNaN(d.getTime()) ? null : d
    }
    return null
  }
  const s = String(v).trim()
  let m = s.match(/^(\d{4})[/\-.](\d{1,2})[/\-.](\d{1,2})$/)        // 2026/7/24
  if (m) return new Date(+m[1], +m[2] - 1, +m[3])
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})[/\-.](\d{2,4})$/)          // 26/07/2026
  if (m) {
    const yy = +m[3] < 100 ? 2000 + +m[3] : +m[3]
    return new Date(yy, +m[2] - 1, +m[1])                           // dd/mm (ID locale)
  }
  m = s.match(/^(\d{1,2})[/\-.](\d{1,2})$/)                         // 7/24
  if (m) {
    const y = new Date().getFullYear()
    const p = +m[1], q = +m[2]
    return q > 12 ? new Date(y, p - 1, q) : new Date(y, q - 1, p)
  }
  m = s.match(/^(\d{1,2})\s*[-\s/]\s*([a-z]{3,9})\.?(?:\s*(\d{2,4}))?$/i)   // 24-Jul / 24 Juli 2026
  if (m) {
    const mi = monthIndex(m[2])
    if (mi >= 0) {
      const yy = m[3] ? (+m[3] < 100 ? 2000 + +m[3] : +m[3]) : new Date().getFullYear()
      return new Date(yy, mi, +m[1])
    }
  }
  return null
}

/* ------------------------------------------------------------ KPI naming */

/**
 * Group-aware, because "Persentase TTD" means different things under
 * "Ritase Pertama" (the 12:00 signature) and "Operasional Harian" (full day).
 */
const ALIASES: [RegExp, string][] = [
  [/ritase\s*kedua|\bkedua\b|二派|ritase\s*2|\br-?2\b/i, 'TTD RITASE 2'],
  [/1200|12\s*[:.]\s*00|jam\s*12/i, 'TTD PAKET JAM 12:00'],
  [/retur|退件|return/i, 'RETUR COD NON-ECOMMERCE'],
  [/tptw|交件准点/i, 'TPTW KESELURUHAN'],
  [/kehadiran|absensi|出勤|sprinter|attendance/i, '06:30 ABSENSI'],
  [/keluar\s*gudang|出仓|0730|07\s*[:.]\s*30/i, '07:30 KELUAR GUDANG'],
  [/pickup|揽收|otpu|penjemputan/i, 'PICKUP NON-ECOMMERCE'],
  [/operasional|operational|全天签收|full\s*day|seharian/i, 'PERSENTASE TTD'],
  [/ritase\s*pertama|一派|ritase\s*1/i, 'TTD PAKET JAM 12:00'],
  [/签收|\bttd\b/i, 'TTD'],
]

/**
 * The "Pencapaian OTPU" tab (from 26 November 2026): TikTok platform pickups,
 * three figures under one band, "Penilaian Kualitas Pickup Platform (OTPU &
 * OTFPU)". Matched on the column's own name, before `ALIASES`, for two reasons:
 * the band names all three (so the group text cannot tell them apart), and
 * "pickup" / "揽收" in `ALIASES` would otherwise file all three as PICKUP
 * NON-ECOMMERCE. Anything naming itself non-platform / non-ecommerce is left to
 * `ALIASES`.
 */
const PLATFORM_ALIASES: [RegExp, string][] = [
  [/otpu\s*\+\s*otfpu|成功\s*\+\s*失败/i, 'OTPU + OTFPU'],
  [/otfpu|揽收失败/i, 'OTFPU TIKTOK'],
  [/otpu|揽收成功/i, 'OTPU TIKTOK'],
]
const NON_PLATFORM_RE = /non[\s-]*(platform|e-?commerce)|非平台/i

/**
 * The two E-Manifest tabs (from 20 December 2026): "Pencapaian E-Manifest PU"
 * (three figures) and "Pencapaian E-Manifest Retur" (two). Their headers say
 * "Pickup", "揽收", "Retur" and "揽收失败", so left to the rules above they were
 * filed as PICKUP NON-ECOMMERCE, RETUR COD NON-ECOMMERCE and OTFPU TIKTOK — two
 * extra Pickup cards and two extra Retur cards on Data Agen, each showing an
 * E-Manifest figure under the wrong name. A column under an E-Manifest band is
 * named from this list or not at all.
 *
 * Order matters: the APP figure's Mandarin is "…APP使用率", which the last rule
 * would also take.
 */
const EMANIFEST_RE = /e-?manifest|交接单|电子清单/i
const EMANIFEST_ALIASES: [RegExp, string][] = [
  [/pofp/i, 'TINGKAT KELULUSAN POFP GAGAL PICKUP'],
  [/foto|照片/i, 'FOTO SUCCESS PICKUP'],
  [/scan|扫描|cakupan/i, 'SCAN E-MANIFEST RETUR'],
  [/\bapp\b/i, 'PENGGUNAAN APP RETUR'],
  [/penggunaan|使用率/i, 'PENGGUNAAN E-MANIFEST PU'],
]

export interface KpiSection {
  id: string
  label: string
  zh: string
  /** canonical labels, in the order they should appear inside the section */
  labels: string[]
  /** labels shown in this section on the Data per DP/CP page only, ahead of `labels` */
  dpOnly?: string[]
  /** sections with the same `row` sit side by side in one row on the Data
   *  Agen page, each with its own band, instead of one under the other */
  row?: string
}

/**
 * The eight categories in two halves.
 *
 * The first four are all *punctuality* — did the courier clock in, leave the
 * warehouse, sign by noon, hand over on time. Every one is a clock reading, and
 * a site failing them is failing at the same thing four times over.
 *
 * The second four are *completion and quality* — how much of the day's volume
 * was signed for, and how the non-platform work went. A site can be flawless on
 * one half and poor on the other, which is exactly why they are worth separating:
 * eight cards in an undifferentiated row made that pattern invisible.
 */
export const KPI_SECTIONS: KpiSection[] = [
  {
    id: 'ketepatan',
    label: 'Ketepatan Waktu',
    zh: '准点率',
    labels: [
      '06:30 ABSENSI',
      '07:30 KELUAR GUDANG',
      'TTD PAKET JAM 12:00',
      'TPTW KESELURUHAN',
    ],
  },
  {
    id: 'penyelesaian',
    label: 'Penyelesaian & Kualitas',
    zh: '签收与质量',
    dpOnly: ['TTD RITASE 2'],
    labels: [
      /* OTPU took TTD RITASE 2's card on 27 November 2026 — see DP_ONLY_LABELS */
      'OTPU TIKTOK',
      'PERSENTASE TTD',
      'PICKUP NON-ECOMMERCE',
      'RETUR COD NON-ECOMMERCE',
    ],
  },
  /*
   * From the two "Pencapaian E-Manifest" tabs, 20 December 2026: one section
   * per tab, because their card names alone do not say which cards are about
   * pickups and which about returns. Three cards and two fit one row, so the
   * two sit side by side (`row`) rather than leaving most of a row empty twice.
   */
  {
    id: 'empu',
    label: 'E-Manifest Pickup',
    zh: '揽收电子交接单',
    row: 'emanifest',
    labels: [
      'PENGGUNAAN E-MANIFEST PU',
      'FOTO SUCCESS PICKUP',
      'TINGKAT KELULUSAN POFP GAGAL PICKUP',
    ],
  },
  {
    id: 'emretur',
    label: 'E-Manifest Retur',
    zh: '退件电子交接单',
    row: 'emanifest',
    labels: [
      'PENGGUNAAN APP RETUR',
      'SCAN E-MANIFEST RETUR',
    ],
  },
]

/**
 * Categories the Data per DP/CP page still shows but the Data Agen page does
 * not. TTD RITASE 2 lost its Data Agen card to OTPU; the DP tab (Display ALL
 * DP) still carries it per site, and that page keeps it as an unscored column.
 */
export const DP_ONLY_LABELS: readonly string[] = KPI_SECTIONS.flatMap((s) => s.dpOnly ?? [])

/**
 * Categories reported per agent only. OTPU comes from the "Pencapaian OTPU"
 * summary tab; Display ALL DP has no OTPU column, so the DP page has nothing
 * to show or score for it. (Per-site OTPU is on the Display OTPU page.)
 */
export const AGENT_ONLY_LABELS: readonly string[] = [
  'OTPU TIKTOK',
  /* E-Manifest: per site on its two Display pages, not in Display ALL DP */
  'PENGGUNAAN E-MANIFEST PU', 'FOTO SUCCESS PICKUP', 'TINGKAT KELULUSAN POFP GAGAL PICKUP',
  'PENGGUNAAN APP RETUR', 'SCAN E-MANIFEST RETUR',
]

/**
 * The categories that actually exist in the report, in display order. Anything
 * a file contains that isn't on this list is still parsed but stays hidden, so
 * an extra column in a future workbook can't push the dashboard out of shape.
 *
 * Derived from `KPI_SECTIONS` rather than written out again: display order *is*
 * section order, and two hand-maintained lists would eventually disagree about
 * where TPTW sits — leaving a card in one section and its table column in the
 * other.
 */
export const CANONICAL_ORDER: string[] = KPI_SECTIONS.flatMap((s) => [...(s.dpOnly ?? []), ...s.labels])

/** Which half a category belongs to; `null` for a column no section claims. */
export function sectionOf(label: string): KpiSection | null {
  return KPI_SECTIONS.find((s) => s.labels.includes(label) || s.dpOnly?.includes(label)) ?? null
}

/**
 * Mandarin name for each category, lifted verbatim from the workbook's own
 * header rows rather than translated — so a supervisor reading the dashboard
 * and a supervisor reading the Excel are looking at the same words.
 */
export const CATEGORY_ZH: Record<string, string> = {
  '06:30 ABSENSI': '快递员出勤准点率',
  '07:30 KELUAR GUDANG': '0730出仓率',
  'TTD PAKET JAM 12:00': '1200签收率',
  'TTD RITASE 2': '二派签收率',
  'OTPU TIKTOK': '揽收成功及时率',
  'TPTW KESELURUHAN': '全量交件及时率',
  'PERSENTASE TTD': '全天签收率',
  'PICKUP NON-ECOMMERCE': '非平台揽收及时率',
  'RETUR COD NON-ECOMMERCE': '非平台COD退件率',
  'PENGGUNAAN E-MANIFEST PU': '揽收交接单使用率',
  'FOTO SUCCESS PICKUP': '揽收交接单照片合格率',
  'TINGKAT KELULUSAN POFP GAGAL PICKUP': '揽收失败交接单POFP合格率',
  'PENGGUNAAN APP RETUR': '退件签收APP使用率',
  'SCAN E-MANIFEST RETUR': '退件电子清单范围内扫描率',
}

/**
 * Mandarin name for each agent city.
 *
 * The per-agent tabs already write the combined form in their Agent column
 * ("TANGERANG唐格朗"), but the summary tabs write Latin only — and the summary
 * name is the one that wins the join, so it is the one shown. This puts the
 * Mandarin back, from a table rather than by keeping the CJK the parser strips.
 */
export const AGENT_ZH: Record<string, string> = {
  JAKARTA: '雅加达',
  TANGERANG: '唐格朗',
  BEKASI: '勿加西',
  BOGOR: '茂物',
  DEPOK: '德波',
  BANDUNG: '万隆',
  SEMARANG: '三宝垄',
  YOGYAKARTA: '日惹',
  SURABAYA: '泗水',
  BALI: '巴厘',
}

/** `''` for anything not on the list — a new city, or the all-agents row. */
export function agentZh(label: string): string {
  return AGENT_ZH[latin(label).toUpperCase().trim()] ?? ''
}

/** `TANGERANG 唐格朗` — for plain-text places: options, SVG labels, Excel. */
export function agentFull(label: string): string {
  const zh = agentZh(label)
  return zh ? `${label} ${zh}` : label
}

/**
 * The three categories a *sprinter* (courier) drives — attendance, leaving the
 * warehouse, and the first-ritase signature. Used for the default chart
 * category; the classification itself reads the narrower lists below.
 */
export const SPRINTER_LABELS = [
  '06:30 ABSENSI',
  '07:30 KELUAR GUDANG',
  'TTD PAKET JAM 12:00',
]

/**
 * Categories carried in the table but kept **out of the scorecard**.
 *
 * TTD RITASE 2 is the second delivery round's signature rate. It is a real
 * measurement and it stays a column — someone chasing a specific site still
 * wants to see it — but it is not something the region manages against, and
 * leaving it in the count meant a site could be marked down for the one number
 * nobody was going to act on. Scoring out of seven rather than eight makes the
 * count answer a question that has a follow-up.
 *
 * A list rather than a single label so the next one is a one-line change, and
 * so `SCORE_LABELS` below stays derived rather than hand-maintained beside it.
 */
export const UNSCORED_LABELS: readonly string[] = ['TTD RITASE 2']

/** Does this category count towards `Sesuai target` and the Status column? */
export const isScored = (label: string): boolean => !UNSCORED_LABELS.includes(label)

/**
 * Where each category lives outside Data Agen / Data per DP/CP: its figure on
 * a Display tab (tab id, KPI id) and its indicator on the RM tabs. Lets the
 * hand-edited lists in `dashboardSettings.ts` name a category once and have
 * it apply on every page.
 */
export const KPI_LINKS: Record<string, { display: { tab: string; kpi: string }; rm: string }> = {
  '06:30 ABSENSI': { display: { tab: 'absensi', kpi: 'ontime' }, rm: 'absensi' },
  '07:30 KELUAR GUDANG': { display: { tab: 'ttd730', kpi: '0730' }, rm: 'k0730' },
  'TTD PAKET JAM 12:00': { display: { tab: 'ttd730', kpi: '1200' }, rm: 'ttd1200' },
  'PERSENTASE TTD': { display: { tab: 'ritase', kpi: 'ttd' }, rm: 'ritase' },
  'TPTW KESELURUHAN': { display: { tab: 'tptw', kpi: 'all' }, rm: 'tptw' },
  'OTPU TIKTOK': { display: { tab: 'otpu', kpi: 'otpu' }, rm: 'otpu' },
}

/* A category name in the settings file that matches nothing is a typo the
   dashboard would otherwise ignore without a word. Said once, in the console. */
for (const label of [...Object.keys(TARGETS), ...NOT_JUDGED.map((n) => n.kpi)]) {
  if (!KPI_LINKS[label] && !CANONICAL_ORDER.includes(label)) {
    console.warn(`dashboardSettings.ts: unknown category "${label}"`)
  }
}

const siteKey = (s: string) => s.toUpperCase().replace(/\s+/g, ' ').trim()
/** Is `entry` (a Kode DP or an exact site name) this site? */
const siteIs = (entry: string, code: string, name: string) => {
  const e = siteKey(entry)
  return !!e && ((!!code && e === siteKey(code)) || e === siteKey(name))
}

/** Removed from the dashboard altogether — `HIDDEN_DPS` in `dashboardSettings.ts`. */
export const isHiddenDp = (code: string, name: string): boolean =>
  HIDDEN_DPS.some((e) => siteIs(e, code, name))

/** The hand-set target for a Data Agen / DP category, if there is one. */
export const targetOverrideOf = (label: string): number | null => TARGETS[label] ?? null

/** The hand-set target for a Display tab's KPI, if there is one. */
export function displayTargetOverride(tab: string, kpi: string): number | null {
  for (const [label, t] of Object.entries(TARGETS)) {
    const l = KPI_LINKS[label]
    if (l && l.display.tab === tab && l.display.kpi === kpi) return t
  }
  return null
}

/** The hand-set target for an RM indicator, if there is one. */
export function rmTargetOverride(indId: string): number | null {
  for (const [label, t] of Object.entries(TARGETS)) if (KPI_LINKS[label]?.rm === indId) return t
  return null
}

/**
 * One drop point taken off the scorecard for one category, by decision rather
 * than by data — `NOT_JUDGED` in `dashboardSettings.ts`.
 *
 * The figure stays exactly as the workbook states it — in the site's own cell,
 * and inside its agent's, region's and RM's percentages, which are the
 * workbook's to compute. What changes is that the dashboard stops judging the
 * site on it: no red cell, no place in a ranking or a worst list, no miss in
 * `Sesuai target`, no say in the Status column.
 */
export interface KpiExempt {
  /** Kode DP or exact site name */
  dp: string
  /** the category on Data DP / Status DP (a `CANONICAL_ORDER` label) */
  label: string
  /** the same category on the Display tabs, when it has one */
  display?: { tab: string; kpi: string }
  /** shown as the cell's tooltip, so whoever sees the grey cell knows why */
  why: string
}

export const KPI_EXEMPT: readonly KpiExempt[] = NOT_JUDGED.map((n) => ({
  dp: n.dp, label: n.kpi, display: KPI_LINKS[n.kpi]?.display, why: n.why,
}))

/** The exemption for a site on a Display tab's KPI, if there is one. */
export function exemptOnDisplay(
  site: { code: string; dp: string }, tab: string, kpi: string,
): KpiExempt | undefined {
  return KPI_EXEMPT.find((e) =>
    e.display?.tab === tab && e.display.kpi === kpi && siteIs(e.dp, site.code, site.dp))
}

/** The exemption for a drop point on a Data DP category, if there is one. */
export function exemptOnLabel(dp: { dpCode: string; name: string }, label: string): KpiExempt | undefined {
  return KPI_EXEMPT.find((e) => e.label === label && siteIs(e.dp, dp.dpCode, dp.name))
}

/** The categories the scorecard is built from, in display order — those a
 *  drop point can have a reading for (not the agent-only ones). */
export const SCORE_LABELS: readonly string[] = CANONICAL_ORDER.filter(
  (l) => isScored(l) && !AGENT_ONLY_LABELS.includes(l),
)

/**
 * The denominator the Status bands are quoted against — seven today.
 *
 * Derived, not written as `7`. The bands read "5–6 dari 7" on screen and the
 * day a category is added or retired that sentence has to move with the data,
 * or the legend starts describing a scorecard that no longer exists.
 */
export const SCORE_TOTAL = SCORE_LABELS.length

/**
 * How much attention a site needs, from how many of its scored categories it
 * missed.
 *
 * ── Counted in misses, quoted in hits ────────────────────────────────────────
 *
 * The bands were specified as hits — Stable is 7 of 7, Perhatian 5 or 6, Urgent
 * 4 or fewer — and that is how the legend states them, because it is how people
 * think about a scorecard. The arithmetic here is the mirror image: 0 missed,
 * 1–2 missed, 3 or more. On a site with all seven categories reading, the two
 * are the same statement.
 *
 * They stop being the same when a site has fewer than seven readings, and that
 * is the whole reason for the inversion. A Delivery site is structurally zero on
 * the categories it does not run, so those are left unscored (see the scoring
 * loop in DpSection) — it might have four. Counting hits against a fixed seven
 * would file a site that met every single category it runs as **Urgent**, for
 * the crime of not running the other three. Counting misses cannot do that: no
 * reading is no miss, and a clean sheet is Stable however long the sheet is.
 *
 * `''` when nothing was scored at all. Zero of zero is not a clean sheet, it is
 * an absence, and the column shows it as one.
 */
export type DpStatus = 'urgent' | 'perhatian' | 'stable' | ''

/** Misses tolerated before a site drops from Perhatian to Urgent. */
const PERHATIAN_MAX_MISS = 2

export function scoreStatusOf(onTarget: number, scored: number): DpStatus {
  if (scored <= 0) return ''
  const missed = scored - onTarget
  if (missed === 0) return 'stable'
  return missed <= PERHATIAN_MAX_MISS ? 'perhatian' : 'urgent'
}

export const DP_STATUS_LABEL: Record<DpStatus, string> = {
  urgent: 'Urgent',
  perhatian: 'Perhatian',
  stable: 'Stable',
  '': '—',
}

export const DP_STATUS_ZH: Record<DpStatus, string> = {
  urgent: '紧急', perhatian: '关注', stable: '稳定', '': '',
}

/**
 * The hit range each band covers, for the legend and the tooltips.
 *
 * Written out from `SCORE_TOTAL` rather than typed as "1–4 / 5–6 / 7", so the
 * key on screen cannot drift from the thresholds above it.
 */
export const DP_STATUS_RANGE: Record<Exclude<DpStatus, ''>, string> = {
  /* Zero is folded in here rather than given a band of its own. It was not in
     the specification — which starts at 1 — but a site can reach it, and a
     scorecard with a hole where the worst possible result should be is worse
     than one band reading slightly wide. */
  urgent: `0–${SCORE_TOTAL - PERHATIAN_MAX_MISS - 1}/${SCORE_TOTAL}`,
  perhatian: `${SCORE_TOTAL - PERHATIAN_MAX_MISS}–${SCORE_TOTAL - 1}/${SCORE_TOTAL}`,
  stable: `${SCORE_TOTAL}/${SCORE_TOTAL}`,
}

/**
 * Plain-language version of the same thing, for a tooltip.
 *
 * Phrased in misses because that is what the classifier actually counts, with
 * the hit range in brackets because that is what the column shows. Both halves
 * are generated from the thresholds — writing "1–2" by hand next to a constant
 * that says `2` is the exact kind of pair that survives one refactor and not two.
 */
export const DP_STATUS_HINT: Record<Exclude<DpStatus, ''>, string> = {
  urgent: `Meleset di ${PERHATIAN_MAX_MISS + 1} indikator atau lebih (${DP_STATUS_RANGE.urgent} sesuai target).`,
  perhatian: `Meleset di 1–${PERHATIAN_MAX_MISS} indikator (${DP_STATUS_RANGE.perhatian} sesuai target).`,
  stable: `Tidak ada yang meleset (${DP_STATUS_RANGE.stable} sesuai target).`,
}

/**
 * The kinds that run a delivery shift, and so are the only ones a top-five or
 * worst-five may draw from. `pickup` and `closed` are structurally zero on the
 * delivery categories and would own every worst-five without meaning anything.
 *
 * `''` — no Jenis Layanan stated — is on the list, and the reason is worth
 * spelling out because it looks like the wrong call. Excluding unknowns is the
 * cautious-looking option and it is the dangerous one: the day the column is
 * renamed, or a file arrives without it, *every* site is unknown, and the
 * exclusion would take both ranking charts and the whole "Sesuai target" column
 * off the page at once with nothing on screen saying why. Including them means
 * the same failure shows up as a Jenis Layanan column full of dashes — visible,
 * and obviously a data problem rather than a dashboard one.
 */
export const DP_RANKABLE: readonly DpKind[] = ['both', 'delivery', '']

/** Does this site run a delivery shift, i.e. may it appear in a ranking? */
export const isRankable = (kind: DpKind): boolean => DP_RANKABLE.includes(kind)

/**
 * KPIs pre-selected for the trend chart. Named explicitly so that reordering
 * CANONICAL_ORDER, hiding a KPI, or a direction flip can't silently change
 * which three lines you get. Everything else stays toggleable in the legend.
 */
export const TREND_DEFAULT = [
  '06:30 ABSENSI',
  '07:30 KELUAR GUDANG',
  'TTD PAKET JAM 12:00',
]

/**
 * Direction is not guessable for these — it is known. Everything on this list is
 * a completion rate (higher is better); RETUR is the one limit where lower wins.
 *
 * This exists because the per-file direction sniffing in `parseWorkbook` reads
 * the data rather than the meaning, and it got TTD PAKET JAM 12:00 backwards:
 * the chart then declared "Target ≤ 90%" and painted 93% bars red. Known
 * categories are pinned after the sniffing so the data can no longer overrule
 * them; unfamiliar columns still fall back to the guess.
 */
export const HIGHER_IS_BETTER = new Set([
  '06:30 ABSENSI',
  '07:30 KELUAR GUDANG',
  'TTD PAKET JAM 12:00',
  'TTD RITASE 2',
  'TPTW KESELURUHAN',
  'PERSENTASE TTD',
  'PICKUP NON-ECOMMERCE',
  'OTPU TIKTOK',
  'PENGGUNAAN E-MANIFEST PU',
  'FOTO SUCCESS PICKUP',
  'TINGKAT KELULUSAN POFP GAGAL PICKUP',
  'PENGGUNAAN APP RETUR',
  'SCAN E-MANIFEST RETUR',
  'TTD',
])
export const LOWER_IS_BETTER = new Set([
  'RETUR COD NON-ECOMMERCE',
])

export function shortLabel(name: string, group = ''): string {
  const combined = `${group} ${name}`
  if (EMANIFEST_RE.test(combined)) {
    for (const [re, out] of EMANIFEST_ALIASES) if (re.test(name)) return out
    return latin(name).toUpperCase().slice(0, 34) || 'KPI'
  }
  if (!NON_PLATFORM_RE.test(combined)) {
    for (const [re, out] of PLATFORM_ALIASES) if (re.test(name)) return out
  }
  for (const [re, out] of ALIASES) if (re.test(combined)) return out
  const l = latin(name).toUpperCase()
  return l.length > 34 ? `${l.slice(0, 33)}…` : (l || 'KPI')
}

const ICONS: [RegExp, string][] = [
  [/retur|return/i, '↺'],
  [/pickup|otpu/i, '📦'],
  [/absensi|kehadiran/i, '👥'],
  [/gudang/i, '🚚'],
  [/12:00|1200/i, '⏱'],
  [/ritase|reverse/i, '↻'],
  [/tptw|on time/i, '⏰'],
]
export function iconFor(label: string): string {
  for (const [re, out] of ICONS) if (re.test(label)) return out
  return '📈'
}

export function isLowerBetter(text: string): boolean {
  return /retur|退件|return|reject|gagal|fail|\blate\b|terlambat|keterlambatan|\blost\b|hilang|damage|rusak|komplain|complaint/i.test(text)
}

/* --------------------------------------------------- worksheet → matrix */

export interface Matrix { m: Cell[][]; lastC: number; hadMerges: boolean }

/** A cell Excel wrote but left without a value is still empty for our purposes. */
const isBlank = (c: Cell): boolean => c == null || c.v == null || String(c.v).trim() === ''

/**
 * `maxRows` reads only the top of the sheet, for callers that just need the
 * header block — `looksLikeDpSheet` asks that question of every tab in the file,
 * and the combined drop-point tab is ~1700 rows × 70 columns, so materialising
 * all of it twice per load is work with no answer in it. Merges are still applied
 * to the rows that were read, which is what the header block depends on.
 */
export function sheetMatrix(ws: XLSX.WorkSheet, maxRows = Infinity): Matrix {
  if (!ws || !ws['!ref']) return { m: [], lastC: 0, hadMerges: false }
  const r = XLSX.utils.decode_range(ws['!ref'])
  const lastR = Math.min(r.e.r, maxRows - 1), lastC = r.e.c
  const m: Cell[][] = []
  for (let R = 0; R <= lastR; R++) {
    const row: Cell[] = new Array(lastC + 1).fill(null)
    for (let C = 0; C <= lastC; C++) {
      const cell = ws[XLSX.utils.encode_cell({ r: R, c: C })] as XLSX.CellObject | undefined
      row[C] = cell ? { v: cell.v, z: (cell.z as string) || '', t: cell.t } : null
    }
    m.push(row)
  }
  const merges = ws['!merges'] || []
  for (const g of merges) {
    const src = m[g.s.r]?.[g.s.c] ?? null
    if (isBlank(src)) continue
    for (let R = g.s.r; R <= g.e.r; R++) {
      if (!m[R]) continue
      for (let C = g.s.c; C <= Math.min(g.e.c, lastC); C++) {
        if (isBlank(m[R][C])) m[R][C] = src
      }
    }
  }
  return { m, lastC, hadMerges: merges.length > 0 }
}

/* ------------------------------------------------------- per-sheet parse */

interface RawKpi {
  group: string
  name: string
  dateCols: { id: ColId; date: Date | null }[]
  monthlyCol: ColId | null
  targetCol: ColId | null
}
interface RawRow {
  key: string
  name: string
  code: string
  area: string
  vals: Record<ColId, number>
  isTotal: boolean
}
interface RawSheet { kpis: RawKpi[]; rows: RawRow[]; totalRow: RawRow | null }

/** A header over working columns, not report columns — see `parseOneSheet`. */
const HELPER_HEAD_RE = /^\s*helper\b/i

const IDENTITY_RE = /^(kode|code|kd\.?|id|no\.?|nomor|nama|name|agen|agent|area|region|wilayah|provinsi|pulau|cabang|outlet|hub|dc|drop\s*point|branch)\b/i

/** Errors thrown here are plain phrases — `parseWorkbook` prefixes the sheet name. */
function parseOneSheet(ws: XLSX.WorkSheet, sheetIdx: number): RawSheet {
  const { m, lastC } = sheetMatrix(ws)
  if (!m.length) throw new Error('sheet ini kosong')

  const cid = (C: number): ColId => `${sheetIdx}:${C}`

  /* 1 — locate the Agent header cell */
  let headerRow = -1, agentCol = -1, areaCol = -1, codeCol = -1
  const scanTo = Math.min(m.length, 40)
  for (let R = 0; R < scanTo && agentCol < 0; R++) {
    for (let C = 0; C <= Math.min(lastC, 12); C++) {
      const s = txt(m[R][C])
      if (!s) continue
      // "Agent" but NOT "Kode Agent"
      if (/^(agent|agen|代理区)$/i.test(s) || (/agent|代理区/i.test(s) && !/kode|code|kd\b/i.test(s))) {
        headerRow = R; agentCol = C; break
      }
    }
  }
  if (agentCol < 0) throw new Error('tidak ada judul kolom "Agent" pada 40 baris pertama')

  for (let C = 0; C < agentCol; C++) {
    const s = txt(m[headerRow][C])
    if (s && /area|区域|wilayah|region|provinsi|pulau/i.test(s)) { areaCol = C; break }
  }
  if (areaCol < 0 && agentCol > 0) areaCol = agentCol - 1

  /* 1b — skip any further identity columns (Kode Agent, No, …) */
  let kpiStart = agentCol + 1
  while (kpiStart <= lastC) {
    const s = txt(m[headerRow][kpiStart])
    if (!s || !IDENTITY_RE.test(s)) break
    if (/kode|code|kd\b|^id$/i.test(s) && codeCol < 0) codeCol = kpiStart
    kpiStart++
  }

  /* 2 — find the first data row */
  const numCount = (R: number) => {
    let n = 0
    for (let c = kpiStart; c <= lastC; c++) if (cellNum(m[R][c]) != null) n++
    return n
  }
  let dataStart = -1
  for (let R = headerRow + 1; R < m.length; R++) {
    const a = txt(m[R][agentCol])
    if (!a) continue
    if (/^(agent|agen|代理区|area|区域|kode)/i.test(a)) continue
    if (numCount(R) >= 2) { dataStart = R; break }
  }
  if (dataStart < 0) throw new Error('kolom Agent tidak memiliki baris data angka di bawahnya')

  const nHdr = dataStart - headerRow

  /* 2b — close every hole in the header block.
     Each header row is forward-filled to the right, so a column whose group or
     KPI-name cell is empty inherits the label of the column to its left. Merge
     metadata does this when the exporter writes it; this repairs the rows where
     it did not. Runs unconditionally — a workbook can carry merges for some
     header rows and not others. */
  if (nHdr > 1) {
    for (let R = headerRow; R < dataStart - 1; R++) {
      let last: Cell = null
      for (let C = kpiStart; C <= lastC; C++) {
        if (m[R][C] != null && txt(m[R][C])) last = m[R][C]
        else if (last) m[R][C] = last
      }
    }
  }

  /* 3 — describe every KPI column */
  const kpis: RawKpi[] = []
  const byKey = new Map<string, RawKpi>()

  for (let C = kpiStart; C <= lastC; C++) {
    const labels: string[] = []
    for (let k = 0; k < nHdr; k++) labels.push(txt(m[headerRow + k]?.[C] ?? null))
    const subCell = m[headerRow + nHdr - 1]?.[C] ?? null
    const sub = labels[nHdr - 1] || ''
    /* Positional read. Never collapse the upper rows with filter(Boolean): a
       hole in one row would shift the others and hand the column a different
       identity from its siblings — which is exactly how a single day goes
       missing from one KPI. Step 2b guarantees there are no holes left. */
    const upper = labels.slice(0, nHdr - 1)

    let group = upper[0] || ''
    let name = upper.length ? (upper[upper.length - 1] || group) : ''
    let kind: SubKind = 'value'
    let date: Date | null = null

    if (upper.length) {
      const d = cellDate(subCell, true)     // header row: unformatted serials count
      if (/^target|目标|标准|standar|kpi\s*target/i.test(sub)) kind = 'target'
      else if (/bulanan|monthly|月度|\bmtd\b|pencapaian|akumulasi/i.test(sub)) kind = 'monthly'
      else if (d) { kind = 'date'; date = d }
    } else {
      name = sub                                     // flat header
    }
    if (!name) continue
    /* A working block beside the report ("Helper POFP – logika HQ: …" on
       Pencapaian E-Manifest PU, 21 December): its columns are sums the sheet's
       own figures are built from, not KPIs. Read as KPIs they became seven
       empty PICKUP NON-ECOMMERCE cards. */
    if (HELPER_HEAD_RE.test(group) || HELPER_HEAD_RE.test(name)) continue
    // when group === name there is really only one header level
    if (group === name) group = ''

    const key = `${group}||${name}`
    let k = byKey.get(key)
    if (!k) {
      k = { group, name, dateCols: [], monthlyCol: null, targetCol: null }
      byKey.set(key, k); kpis.push(k)
    }
    if (kind === 'date') k.dateCols.push({ id: cid(C), date })
    else if (kind === 'monthly') { if (!k.monthlyCol) k.monthlyCol = cid(C) }
    else if (kind === 'target') { if (!k.targetCol) k.targetCol = cid(C) }
    else k.dateCols.push({ id: cid(C), date: null })   // unlabelled → treat as a day slot
  }
  if (!kpis.length) throw new Error('tidak ada kolom KPI di sebelah kanan kolom identitas')

  /* 4 — read data rows */
  const rows: RawRow[] = []
  let totalRow: RawRow | null = null
  let lastArea = '', blanks = 0

  const TOTAL_RE = /合计|^total$|^jumlah|grand\s*total|keseluruhan|^sum$/i
  for (let R = dataStart; R < m.length; R++) {
    const name = txt(m[R][agentCol])
    const nc = numCount(R)
    /* The Total row closes the table. Since 28 September the summary tabs keep
       working notes a few rows under it — a date ("9/1/26"), "G19: D5 (no
       agent" — and the date, a number in the agent column, was read as an agent
       called "46266". The total can be named in the agent column or only in the
       Area column ("合计 Total"), so both are checked. */
    const areaHere = areaCol >= 0 ? txt(m[R][areaCol]) : ''
    if (totalRow && !TOTAL_RE.test(name)) break
    if (!name && TOTAL_RE.test(areaHere)) break
    if (!name && nc === 0) { if (++blanks > 8) break; continue }
    blanks = 0
    if (!name || nc === 0) continue
    /* an agent is a name; a bare number or date in that column is not one */
    if (/^[\d\s.,/:-]+$/.test(name)) continue

    const isTotal = TOTAL_RE.test(name)
    const isTargetRow = /^target$|^目标$|^standar/i.test(name)
    if (isTargetRow) continue                          // a whole-row target is handled by targetCol

    const areaTxt = areaCol >= 0 ? txt(m[R][areaCol]) : ''
    if (areaTxt && !isTotal) lastArea = areaTxt

    const vals: Record<ColId, number> = {}
    for (let C = kpiStart; C <= lastC; C++) {
      const n = cellNum(m[R][C])
      if (n != null) vals[cid(C)] = n
    }

    const code = codeCol >= 0 ? txt(m[R][codeCol]) : ''
    const rec: RawRow = {
      key: normKey(isTotal ? '__TOTAL__' : (code || name)),
      name, code,
      area: isTotal ? '' : (latin(lastArea) || lastArea),
      vals, isTotal,
    }
    if (isTotal) totalRow = rec
    else rows.push(rec)
  }
  if (!rows.length) throw new Error('tidak ditemukan baris agen')

  /* 5 — percent-scaling fallback (0.9140 stored without a % format) */
  for (const k of kpis) {
    const ids = k.dateCols.map((d) => d.id)
    if (k.monthlyCol) ids.push(k.monthlyCol)
    const vs: number[] = [], ts: number[] = []
    for (const r of rows) for (const id of ids) if (r.vals[id] != null) vs.push(r.vals[id])
    if (k.targetCol) {
      for (const r of rows) if (r.vals[k.targetCol] != null) ts.push(r.vals[k.targetCol])
      ids.push(k.targetCol)
    }
    if (looksLikeFractions(vs, ts)) {
      for (const r of [...rows, totalRow]) {
        if (!r) continue
        for (const id of ids) if (r.vals[id] != null) r.vals[id] *= 100
      }
    }
  }

  return { kpis, rows, totalRow }
}

/**
 * Are these readings stored as fractions (0.914) rather than percentages (91.4)?
 *
 * The test used to be "every value is ≤ 1", and one real outlier broke it: the
 * 5 November file has a single 112% Retur COD reading (WAINGAPU), which left the
 * whole Retur column unscaled — every site read 0.04% against a 0.09% target.
 * A fraction column can hold the odd reading over 100%; a percent column cannot
 * hold almost nothing but readings under 1%. So the bulk decides (95%), and the
 * targets, which are never over 100%, must all be ≤ 1 as well.
 */
function looksLikeFractions(values: number[], targets: number[]): boolean {
  const all = [...values, ...targets]
  if (all.length < 3) return false
  if (targets.some((t) => Math.abs(t) > 1.0000001)) return false
  const small = all.filter((v) => Math.abs(v) <= 1.0000001).length
  return small >= all.length * 0.95
}

function normKey(s: string): string {
  return s.toUpperCase().replace(/\s+/g, ' ').trim()
}

/* --------------------------------------------------- drop-point sheet parse */

const DP_HEADER_RE = /drop\s*point|网点|dp\s*\/\s*cp/i
const CODE_HEADER_RE = /kode|code|编码|\bkd\b/i
const AGENT_HEADER_RE = /agent|agen\b|代理区/i
/* Loose on purpose: the title is written "商业模式 Model Bisnis" in the files seen
   so far, but "Bisnis" or "模式" alone is unambiguous in a header block whose only
   other columns are an agent, a code, a site name and eight percentage KPIs. */
const MODEL_HEADER_RE = /model\s*bisnis|bisnis|商业模式|模式|business\s*model/i

/**
 * `Franchise` / `Agent` out of the workbook's "Model Bisnis" column.
 *
 * `franchise` is tested first: `AGENT_HEADER_RE`-style words are the looser
 * match, and a value like "Franchise Agent" belongs to the partner, not to us.
 * Anything unrecognised comes back `''` rather than being forced into one of the
 * two — a wrong tag on the row is worse than a visibly missing one.
 */
function bizModelOf(s: string): BizModel {
  if (/franchise|frenchise|waralaba|加盟|\bfr\b/i.test(s)) return 'franchise'
  if (/agent|agen|自营|直营|\bag\b/i.test(s)) return 'agent'
  return ''
}

/**
 * Strict form, used only to *identify* the column by its contents: the cell has
 * to be the word itself, not merely contain it. `bizModelOf` is deliberately
 * loose so it can read a value once the column is known, but that looseness
 * would hand the job to `Kode Agent` — every one of whose cells reads "AGENT12".
 */
const isBizModelWord = (s: string): boolean =>
  /^(franchise|frenchise|waralaba|agent|agen|加盟|自营|直营)$/i.test(s.trim())

/* ------------------------------------------- jenis layanan & supervisor */

/**
 * The "Jenis Layanan" column — what the site is actually contracted to run.
 *
 * Tighter than `MODEL_HEADER_RE`, and deliberately so. "Bisnis" alone is safe
 * because nothing else in the block is about business; "Layanan" alone is not,
 * because a KPI group heading like "Kualitas Layanan" would match it and hand
 * the job to a column of percentages. The full phrase, or nothing — the content
 * fallback in `findValueCol` is what covers a file that titles it differently.
 */
const SERVICE_HEADER_RE = /jenis\s*layanan|jenis\s*service|service\s*type|tipe\s*layanan|服务类型|业务类型|服务类别/i

/** The Supervisor column on the `Fr&Ag` reference tab. */
const SPV_HEADER_RE = /supervisor|\bspv\b|penyelia|atasan|主管|督导/i

/**
 * The Regional Manager column on the `Fr&Ag` reference tab — written
 * `区域经理 Regional Manager (RM)` in the files seen so far.
 *
 * "Manager" on its own is deliberately not in here. The supervisor column sits
 * immediately beside this one and is titled `主管 Supervisor (SPV)` today, but
 * nothing stops a file from calling that role a manager too — and two adjacent
 * columns of free-text names is exactly the case a loose pattern gets wrong,
 * silently, with no shape in the values to catch it. The region word, the bare
 * initialism, or the Chinese: each of those names this column and only this one.
 */
const RM_HEADER_RE = /regional\s*manager|manajer\s*regional|\brm\b|区域经理|大区经理/i

/**
 * The site’s own code column on the `Fr&Ag` reference tab — 网点代码 Kode DP.
 *
 * Narrower than `CODE_HEADER_RE`, which matches "kode" on its own and would take
 * the Kode Agent column standing two places to the left of it.
 */
const DP_CODE_HEADER_RE = /网点代码|网点编码|kode\s*dp\b|kode\s*drop\s*point|dp\s*code|drop\s*point\s*code/i

/**
 * Read a Jenis Layanan cell.
 *
 * "Pickup Delivery" contains both words, so the combined case has to be decided
 * by testing for *both* rather than by whichever word is looked for first — an
 * ordered chain of single-word tests would classify every combined site as
 * whichever of the two happened to be checked earlier.
 *
 * `Tutup` is tested before either, because a closed site is closed regardless of
 * what it would otherwise run, and some files write it as "Tutup (Pickup)".
 *
 * Anything unrecognised comes back `''`, exactly as `bizModelOf` does — see the
 * note on `DpKind`.
 */
export function serviceKindOf(s: string): DpKind {
  const t = s.replace(/[\s_\-&/+,.]+/g, ' ').trim()
  if (!t) return ''
  if (/tutup|closed?|tidak\s*aktif|non\s*aktif|nonaktif|已关闭|关闭|停用/i.test(t)) return 'closed'
  const pick = /pick\s*up|pickup|jemput|揽收/i.test(t)
  const del = /deliver|antar|派送|派件/i.test(t)
  if (pick && del) return 'both'
  if (pick) return 'pickup'
  if (del) return 'delivery'
  return ''
}

/**
 * Strict form, used only to *identify* the column by its contents when no header
 * matched — the cell has to be one of the four words and nothing else.
 *
 * `serviceKindOf` is deliberately loose so it can read a value once the column
 * is known, but that looseness would hand the job to the drop-point name column:
 * plenty of sites are called something like `DP_PICKUP_CENTER`.
 */
const isServiceWord = (s: string): boolean =>
  /^(pick\s*up[\s_\-&/+]*(and[\s_\-&/+]*)?deliver(y|i)?|deliver(y|i)?[\s_\-&/+]*(and[\s_\-&/+]*)?pick\s*up|pick\s*up|deliver(y|i)?|tutup|closed?|揽收及派送|仅揽收|仅派送|已关闭)$/i
    .test(s.trim())

/**
 * Find a single identity column by header text anywhere in the block above the
 * data, with a content-based fallback for a column whose title was renamed,
 * mistyped, or left off entirely.
 *
 * Both halves are needed and they fail in opposite directions: a header match is
 * exact but brittle, and a content match is robust but can be claimed by the
 * wrong column. So they check each other. A header hit is only taken if the
 * cells beneath it actually read like the thing being looked for, and the
 * content pass requires a *majority* of a column's filled cells to match before
 * it will claim one. Both skip every column already spoken for.
 *
 * `isWord` is `null` for a column whose values have no recognisable shape — a
 * supervisor's name is free text and could be anything. That turns off both the
 * verification and the fallback, leaving the header as the only evidence, which
 * for such a column is the only evidence there is.
 */
function findValueCol(
  m: Cell[][], lastC: number, dataStart: number,
  headerRe: RegExp, isWord: ((s: string) => boolean) | null, taken: (C: number) => boolean,
): number {
  const probeEnd = Math.min(m.length, dataStart + 60)

  /** How many of a column's filled cells below the header read like the thing. */
  const tally = (C: number) => {
    let hits = 0, filled = 0
    for (let R = dataStart; R < probeEnd; R++) {
      const s = txt(m[R]?.[C] ?? null)
      if (!s) continue
      filled++
      if (isWord!(s)) hits++
    }
    return { hits, filled }
  }

  for (let R = 0; R < dataStart; R++) {
    if (!m[R]) continue
    for (let C = 0; C <= lastC; C++) {
      if (taken(C)) continue
      if (!headerRe.test(txt(m[R][C]))) continue
      if (!isWord) return C
      /* A titled column that says nothing recognisable is not the one — most
         likely the phrase was matched inside a KPI group heading merged across
         the top of the readings. Keep looking rather than lock onto it. */
      const { hits, filled } = tally(C)
      if (filled === 0 || hits > 0) return C
    }
  }

  if (!isWord) return -1

  let bestCol = -1, bestHits = 0
  for (let C = 0; C <= lastC; C++) {
    if (taken(C)) continue
    const { hits, filled } = tally(C)
    if (filled >= 2 && hits * 2 > filled && hits > bestHits) { bestHits = hits; bestCol = C }
  }
  return bestCol
}

/**
 * A report title, as opposed to a column heading.
 *
 * The drop-point tab carries a red banner across the top of the sheet — in the
 * current file `网管-雅加达网点质量达成 2026-08-06` and
 * `NM - Pencapaian Kualitas DropPoint Jakarta 2026-08-06` — and *both* of those
 * satisfy `DP_HEADER_RE` exactly as well as the real `网点 / Nama Drop point`
 * heading does. The banner is merged across the full width of the sheet, so it
 * is also the first match any top-down scan meets: taking it points the parser
 * at a column with nothing underneath it, and the whole tab then fails with
 * "kolom Drop point tidak memiliki baris data angka di bawahnya".
 *
 * The date inside the title is what separates the two. A column heading names a
 * thing; only a title says *when*. Length alone does not work — the Chinese
 * banner is shorter than several genuine headings in this file.
 */
const TITLE_RE = /\d{4}|\d{1,2}\s*[/.-]\s*\d{1,2}\s*[/.-]\s*\d{2,4}/

const isHeaderLabel = (s: string): boolean => !!s && s.length <= 80 && !TITLE_RE.test(s)

interface DpHeaderHit { headerRow: number; dpCol: number }

/** How far down a sheet the header block may start. */
const DP_HEADER_SCAN_ROWS = 30

/**
 * Locate the `Nama Drop point` heading — the anchor the whole DP parse hangs off.
 *
 * Three tiers, best first:
 *   1. a heading whose row *also* names the agent or its code somewhere else.
 *      A header block always carries its identity columns side by side, and a
 *      banner row never does, so this is the answer whenever it exists.
 *   2. any match that is not title-shaped (see `TITLE_RE`).
 *   3. failing both, the first match of any kind — the pre-existing behaviour,
 *      kept so an unfamiliar file shape degrades rather than disappears.
 */
function findDpHeader(m: Cell[][], lastC: number): DpHeaderHit | null {
  const maxR = Math.min(m.length, DP_HEADER_SCAN_ROWS)
  const maxC = Math.min(lastC, 20)
  let loose: DpHeaderHit | null = null
  let plain: DpHeaderHit | null = null

  for (let R = 0; R < maxR; R++) {
    const row = m[R]
    if (!row) continue
    for (let C = 0; C <= maxC; C++) {
      const s = txt(row[C])
      if (!s || !DP_HEADER_RE.test(s)) continue
      /* "网点代码 Kode DP" says 网点 too. From 28 September it sits immediately
         left of the name on "Display ALL DP", so without this the site codes
         were read as the site names. */
      if (DP_CODE_HEADER_RE.test(s)) continue
      if (!loose) loose = { headerRow: R, dpCol: C }
      if (!isHeaderLabel(s)) continue
      if (!plain) plain = { headerRow: R, dpCol: C }
      for (let C2 = 0; C2 <= maxC; C2++) {
        if (C2 === C) continue
        const t = txt(row[C2])
        if (!isHeaderLabel(t)) continue
        if (AGENT_HEADER_RE.test(t) || CODE_HEADER_RE.test(t)) return { headerRow: R, dpCol: C }
      }
    }
  }
  return plain ?? loose
}

/**
 * A drop-point tab lists sites, not agents, and must NOT be merged into the
 * agent-level model — doing so would create a second "06:30 ABSENSI" KPI (the
 * DP tabs spell it in Chinese) and duplicate every card on the dashboard.
 * The give-away is a "Nama Drop point" / 网点 column in the header block.
 *
 * The match has to be a real heading rather than a title (`isHeaderLabel`):
 * the agent-level tabs are titled in the same words, and one of them classified
 * as a DP tab would take its KPIs out of the dashboard entirely.
 */
export function looksLikeDpSheet(ws: XLSX.WorkSheet): boolean {
  if (!ws || !ws['!ref']) return false
  const { m, lastC } = sheetMatrix(ws, DP_HEADER_SCAN_ROWS)
  const hit = findDpHeader(m, lastC)
  return !!hit && isHeaderLabel(txt(m[hit.headerRow][hit.dpCol]))
}

interface RawDpSheet { rows: DpRow[]; kpiCount: number; dates: { key: string; date: Date | null }[] }

/* -------------------------------------------- business-model lookup sheet */

/**
 * One site's standing facts, as stated on a reference tab.
 *
 * "Business model" is the tab's original job and still names the type, but the
 * same `Fr&Ag` sheet is where the **supervisor** lives too — and it belongs
 * there for the same reason the model does: it is a fact about the site that
 * changes when someone is reassigned, not a fact about today's numbers, so
 * writing it once beside the site's name beats widening a 48-column readings
 * sheet by hand every morning.
 */
export interface BizModelEntry {
  /** Kode Agent, normalised — `AGENT40`; the agent's name when there is no code */
  agentCode: string
  /** the agent's name, Latin part, normalised — `JAKARTA` */
  agentName: string
  /** drop-point name, normalised */
  name: string
  model: BizModel
  /** `''` when the tab has no Supervisor column, or the cell is blank */
  supervisor: string
  /** `''` when the tab has no Regional Manager column, or the cell is blank */
  regionalManager: string
  /** the site’s own code; `''` when the tab has no Kode DP column */
  dpCode: string
  /**
   * `''` unless the reference tab happens to carry a Jenis Layanan column too.
   * The readings tab is the authority; this is only a fallback for a file that
   * states it here instead.
   */
  service: DpKind
}

/**
 * Read a tab that names each site's business model and nothing else.
 *
 * The daily report does not always carry a "Model Bisnis" column beside the
 * readings — the combined `ALL DP DATA` tab does not — and without it every site
 * on the dashboard is tagged `?`. Rather than have someone widen a 48-column
 * sheet by hand each morning, the fact can live on its own tab (`Fr&Ag`) that is
 * written once and changes only when a site changes hands.
 *
 * Such a tab looks almost exactly like a drop-point tab: agent, Kode Agent, site
 * name, and a header block. The one difference is that it has no readings, and
 * that is what this function checks. Returning `null` rather than throwing lets
 * the caller fall through to the real drop-point parser, so a tab that *does*
 * carry both a Model Bisnis column and readings is still parsed as data — which
 * is what the older per-agent tabs are.
 */
function parseBizModelSheet(ws: XLSX.WorkSheet): BizModelEntry[] | null {
  const { m, lastC } = sheetMatrix(ws)
  if (!m.length) return null

  const hit = findDpHeader(m, lastC)
  if (!hit) return null
  const { headerRow, dpCol } = hit

  /* The Model Bisnis column may sit either side of the site name, so the sweep
     covers the whole width rather than only the identity block to the left. */
  let modelCol = -1
  for (let R = 0; R <= headerRow + 3 && modelCol < 0; R++) {
    if (!m[R]) continue
    for (let C = 0; C <= lastC; C++) {
      if (C === dpCol) continue
      if (MODEL_HEADER_RE.test(txt(m[R][C]))) { modelCol = C; break }
    }
  }
  let agentCol = -1, codeCol = -1
  for (let C = 0; C < dpCol; C++) {
    const s = txt(m[headerRow][C])
    if (!s) continue
    if (CODE_HEADER_RE.test(s)) { if (codeCol < 0) codeCol = C }
    else if (AGENT_HEADER_RE.test(s)) { if (agentCol < 0) agentCol = C }
  }

  /*
   * A "Kode Agent" column that holds site codes.
   *
   * From 28 September the `Fr&Ag` tab heads its code column "代理区编码 Kode
   * Agent" but fills it with each site's own code (JKT07T, not AGENT40).
   * Joined as an agent code it matched nothing and every site fell back to the
   * weaker name-only match. So the column is judged by what it holds: if most of
   * its values are not agent-shaped it is the site code, which is the most exact
   * key the join has.
   */
  let codeIsDp = false
  if (codeCol >= 0) {
    let filled = 0, agentish = 0
    for (let R = headerRow + 1; R < Math.min(m.length, headerRow + 200); R++) {
      const s = txt(m[R]?.[codeCol] ?? null)
      if (!s || DP_HEADER_RE.test(s)) continue
      filled++
      if (/^ag(ent)?[\s_-]*\d+$/i.test(s)) agentish++
    }
    codeIsDp = filled >= 5 && agentish * 2 < filled
  }

  /*
   * Supervisor, and Jenis Layanan if this tab happens to carry one.
   *
   * Header-only, no content fallback: a supervisor's name is free text with no
   * shape to recognise, and the content pass for Jenis Layanan is the readings
   * tab's job — a lookup tab is exactly where a stray column of words is most
   * likely to be mistaken for one. `taken` keeps both off the columns already
   * spoken for, so `SPV_HEADER_RE`'s "atasan" cannot claim the agent column.
   */
  /* The site’s own code sits to the *right* of the name on this tab, so the
     identity scan above — which only looks left of it — never reaches it.
     Header-only for the same reason the supervisor is: a site code is a short
     opaque string with no shape to verify, and a content pass looking for one
     would be claimed by the first column of short opaque strings it met. */
  const dpCodeCol = codeIsDp ? codeCol : findValueCol(
    m, lastC, headerRow + 4, DP_CODE_HEADER_RE, null,
    (C) => C === dpCol || C === modelCol || C === agentCol || C === codeCol,
  )
  if (codeIsDp) codeCol = -1

  const claimed = (C: number) =>
    C === dpCol || C === modelCol || C === agentCol || C === codeCol || C === dpCodeCol
  /* The RM is looked for before the supervisor, not after, and the order is the
     point: `SPV_HEADER_RE` cannot match this column's title, but taking the RM
     first means that even a file that titles the two ambiguously hands the
     narrower pattern its column before the looser one gets to bid. */
  const rmCol = findValueCol(m, lastC, headerRow + 4, RM_HEADER_RE, null, claimed)
  const spvCol = findValueCol(
    m, lastC, headerRow + 4, SPV_HEADER_RE, null,
    (C) => claimed(C) || C === rmCol,
  )
  const svcCol = findValueCol(
    m, lastC, headerRow + 4, SERVICE_HEADER_RE, null,
    (C) => claimed(C) || C === rmCol || C === spvCol,
  )

  /* A reference tab says something about each site — its business model, its
     RM, its supervisor. With none of those it is not this kind of tab. (Model
     Bisnis used to be required; the 28 September file dropped that column and
     kept the RM and supervisor.) */
  if (modelCol < 0 && rmCol < 0 && spvCol < 0) return null

  const headerText = txt(m[headerRow][dpCol])
  const entries: BizModelEntry[] = []
  let lastCode = '', blanks = 0

  for (let R = headerRow + 1; R < m.length; R++) {
    const name = txt(m[R][dpCol])
    if (!name) { if (++blanks > 40) break; continue }
    blanks = 0
    /* the header block is merged down a few rows, so its own text reappears */
    if (name === headerText || DP_HEADER_RE.test(name)) continue
    if (/合计|^total$|^jumlah|grand\s*total|^sum$/i.test(name)) continue

    /* A reading anywhere on this row means the tab is a data tab after all, and
       parsing it as a lookup would throw its numbers away. Hand it back. */
    let nums = 0
    for (let C = dpCol + 1; C <= lastC; C++) if (cellNum(m[R][C]) != null) nums++
    if (nums >= 2) return null

    const model = modelCol >= 0 ? bizModelOf(txt(m[R][modelCol])) : ''
    const supervisor = spvCol >= 0 ? txt(m[R][spvCol]).trim() : ''
    const regionalManager = rmCol >= 0 ? txt(m[R][rmCol]).trim() : ''
    const service = svcCol >= 0 ? serviceKindOf(txt(m[R][svcCol])) : ''
    const dpCode = dpCodeCol >= 0 ? txt(m[R][dpCodeCol]).trim() : ''
    /* Nothing on this row worth carrying. The test used to be `!model` alone,
       which was right when the model was all this tab held — now a site with a
       named supervisor but a blank Model Bisnis cell has something to say, and
       dropping the row would lose it. */
    if (!model && !supervisor && !regionalManager && !service && !dpCode) continue

    const c = codeCol >= 0 ? txt(m[R][codeCol]) : ''
    if (c) lastCode = c
    const agent = agentCol >= 0 ? txt(m[R][agentCol]) : ''

    entries.push({
      agentCode: normKey(lastCode) || normKey(agent),
      agentName: normKey(latin(agent)),
      name: normKey(name),
      model,
      supervisor,
      regionalManager,
      service,
      dpCode,
    })
  }

  return entries.length ? entries : null
}

/**
 * Index the lookup two ways, because the join can be made on two different
 * strengths of evidence.
 *
 * `byPair` is Kode Agent plus site name, which is exact. `byName` is the site
 * name alone, and it is the weaker one: a name used by two agents is ambiguous,
 * and guessing which one is meant would put a confident wrong tag on a row,
 * which is worse than the `?` it replaced.
 *
 * Ambiguity is resolved **per field**, not per row, and that is a deliberate
 * change from when this held one value. Two rows for the same site name that
 * agree on Franchise but name different supervisors are not "an ambiguous row" —
 * they are an unambiguous model and an ambiguous supervisor, and blanking the
 * model along with it would throw away a fact the file states clearly. So the
 * duplicates are merged field by field and only the fields that actually
 * disagree go blank.
 */
function indexBizModels(entries: BizModelEntry[]) {
  const byPair = new Map<string, BizModelEntry>()
  const seen = new Map<string, BizModelEntry>()
  /* The site code, when the tab carries one, is the most exact key of all —
     one code, one site. A code listed twice is left out rather than guessed. */
  const byCode = new Map<string, BizModelEntry | null>()

  for (const e of entries) {
    byPair.set(`${e.agentCode}::${e.name}`, e)
    if (e.agentName) byPair.set(`${e.agentName}::${e.name}`, e)
    if (e.dpCode) {
      const k = normKey(e.dpCode)
      byCode.set(k, byCode.has(k) ? null : e)
    }
    const prev = seen.get(e.name)
    if (!prev) { seen.set(e.name, e); continue }
    seen.set(e.name, {
      ...prev,
      model: prev.model === e.model ? prev.model : '',
      supervisor: prev.supervisor === e.supervisor ? prev.supervisor : '',
      regionalManager: prev.regionalManager === e.regionalManager ? prev.regionalManager : '',
      service: prev.service === e.service ? prev.service : '',
      dpCode: prev.dpCode === e.dpCode ? prev.dpCode : '',
    })
  }

  return { byPair, byName: seen, byCode }
}

/**
 * `AG12` → `AGENT12`. The tab name is the fallback identity for a sheet whose
 * Kode Agent column is blank; without it such a tab's drop points would end up
 * orphaned and invisible behind the agent filter.
 *
 * Only one-agent-per-tab files (`AG12` … `AG40`) can be identified this way. A
 * combined tab — every agent's drop points on one sheet, as "ALL DP DATA" — has
 * no single agent to name, so it returns `''` and the row's own Kode Agent
 * column carries the identity instead. That column is per-row on such a sheet,
 * which is exactly what makes the combined shape work at all.
 */
function agentKeyFromSheet(sheetName: string): string {
  const m = sheetName.trim().match(/^ag[\s_-]*(\d+)$/i)
  return m ? `AGENT${m[1]}` : ''
}

/** Errors thrown here are plain phrases — `parseWorkbook` prefixes the sheet name. */
function parseDpSheet(ws: XLSX.WorkSheet, sheetName: string): RawDpSheet {
  const { m, lastC } = sheetMatrix(ws)
  if (!m.length) throw new Error('sheet ini kosong')

  /* 1 — locate the Drop point header cell */
  const hit = findDpHeader(m, lastC)
  if (!hit) throw new Error('tidak ada judul kolom "Nama Drop point"')
  const { headerRow, dpCol } = hit

  /* 1b — identity columns to its left. The site's own code ("网点代码 Kode DP",
     on "Display ALL DP" from 28 September) is a code column too, and must not
     be taken for the agent's. */
  /* From 5 November the `Fr&Ag` tab is gone and its RM and SPV columns live
     here, in the identity block left of the name ("RM", "SPV"). They are tested
     before the code and agent patterns so neither of those can claim them, and
     the RM before the SPV for the reason given in `parseBizModelSheet`. */
  let agentCol = -1, codeCol = -1, dpCodeCol = -1, rmCol = -1, spvCol = -1
  for (let C = 0; C < dpCol; C++) {
    const s = txt(m[headerRow][C])
    if (!s) continue
    if (DP_CODE_HEADER_RE.test(s)) { if (dpCodeCol < 0) dpCodeCol = C }
    else if (RM_HEADER_RE.test(s)) { if (rmCol < 0) rmCol = C }
    else if (SPV_HEADER_RE.test(s)) { if (spvCol < 0) spvCol = C }
    else if (CODE_HEADER_RE.test(s)) { if (codeCol < 0) codeCol = C }
    else if (AGENT_HEADER_RE.test(s)) { if (agentCol < 0) agentCol = C }
  }

  /* 2 — first data row */
  const numCount = (R: number) => {
    let n = 0
    for (let c = dpCol + 1; c <= lastC; c++) if (cellNum(m[R][c]) != null) n++
    return n
  }
  let dataStart = -1
  for (let R = headerRow + 1; R < m.length; R++) {
    if (!txt(m[R][dpCol])) continue
    if (DP_HEADER_RE.test(txt(m[R][dpCol]))) continue
    if (numCount(R) >= 2) { dataStart = R; break }
  }
  if (dataStart < 0) throw new Error('kolom Drop point tidak memiliki baris data angka di bawahnya')

  const nHdr = dataStart - headerRow
  if (nHdr < 2) throw new Error('blok judul terlalu dangkal untuk memuat nama KPI')

  /* 2a — the "Model Bisnis" column, which sits to the *right* of the drop-point
     name rather than with the other identity columns, so the step-1b scan does
     not reach it.
     The sweep starts at row 0, not at `headerRow`. `headerRow` is wherever the
     *网点* title happens to sit, and a title one row higher than that — its merge
     starting earlier, or a spare banner row above the block — put the column out
     of reach and every site came back "?". Run before step 2b, which overwrites
     blanks in the header block and would smear the title along the row. It stays
     out of the KPI scan on its own: "MODEL BISNIS" is not in CANONICAL_ORDER, so
     step 3 drops it like any other unknown column. */
  let modelCol = -1
  for (let R = 0; R < dataStart && modelCol < 0; R++) {
    for (let C = 0; C <= lastC; C++) {
      if (MODEL_HEADER_RE.test(txt(m[R][C]))) { modelCol = C; break }
    }
  }

  /* 2a-ii — "Jenis Layanan": what this site is contracted to run.
     This is the column the Status badge is now read from, in place of the eight
     zero-tests that used to guess it. Located here, before step 2b smears the
     header block sideways, for the same reason Model Bisnis is — and with a
     content fallback, because unlike Model Bisnis this one cannot be allowed to
     silently come back empty: nothing downstream can reconstruct it. */
  const svcCol = findValueCol(
    m, lastC, dataStart, SERVICE_HEADER_RE, isServiceWord,
    (C) => C === dpCol || C === modelCol || C === agentCol || C === codeCol || C === dpCodeCol
      || C === rmCol || C === spvCol,
  )

  /* 2b — close every hole in the header block (see parseOneSheet, step 2b) */
  for (let R = headerRow; R < dataStart - 1; R++) {
    let last: Cell = null
    for (let C = dpCol + 1; C <= lastC; C++) {
      if (m[R][C] != null && txt(m[R][C])) last = m[R][C]
      else if (last) m[R][C] = last
    }
  }

  /* 3 — describe every KPI column, resolved to a canonical label.
     Columns that do not resolve to a category this dashboard knows about are
     dropped outright — the DP tabs carry a few hidden helper columns holding
     copies of the drop-point name, and they must not become phantom KPIs. */
  interface DpCol { label: string; kind: SubKind; dateKey: string; date: Date | null }
  const cols: Record<number, DpCol> = {}
  const dateSlots = new Map<string, Date | null>()
  const seenLabels = new Set<string>()

  for (let C = dpCol + 1; C <= lastC; C++) {
    const labels: string[] = []
    for (let k = 0; k < nHdr; k++) labels.push(txt(m[headerRow + k]?.[C] ?? null))
    const sub = labels[nHdr - 1] || ''
    const group = labels[0] || ''
    const name = labels[nHdr - 2] || group
    if (!name) continue

    const label = shortLabel(name, group)
    if (!CANONICAL_ORDER.includes(label)) continue

    let kind: SubKind = 'value'
    let date: Date | null = null
    if (/^target|目标|标准|standar|kpi\s*target/i.test(sub)) kind = 'target'
    else if (/bulanan|monthly|月度|\bmtd\b|pencapaian|akumulasi/i.test(sub)) kind = 'monthly'
    else {
      const d = cellDate(m[headerRow + nHdr - 1]?.[C] ?? null, true)
      if (!d) continue                    // an unlabelled column carries no meaning here
      kind = 'date'; date = d
    }

    const dateKey = date ? dayKey(date, 0) : ''
    if (kind === 'date') dateSlots.set(dateKey, date)
    cols[C] = { label, kind, dateKey, date }
    seenLabels.add(label)
  }
  if (!seenLabels.size) throw new Error('tidak ada kolom KPI yang dikenali')

  /* 3b — model bisnis by content, when no header matched.
     The header is the fast path, but it is also the fragile one: a renamed title,
     a typo, or a column carrying the value with no title at all leaves every site
     tagged "?" with nothing to say why. "Franchise" and "Agent" are distinctive
     enough to recognise on sight, so fall back to reading the data.
     Only columns step 3 did not claim as a KPI are considered, and a column has
     to be *mostly* these two words — a majority of its non-empty cells — before
     it is accepted, so a stray note column cannot win the job. */
  if (modelCol < 0) {
    const probeEnd = Math.min(m.length, dataStart + 60)
    let bestCol = -1, bestHits = 0
    for (let C = 0; C <= lastC; C++) {
      if (cols[C] || C === dpCol || C === agentCol || C === codeCol || C === svcCol || C === dpCodeCol
        || C === rmCol || C === spvCol) continue
      let hits = 0, filled = 0
      for (let R = dataStart; R < probeEnd; R++) {
        const s = txt(m[R]?.[C] ?? null)
        if (!s) continue
        filled++
        if (isBizModelWord(s)) hits++
      }
      if (filled >= 2 && hits * 2 > filled && hits > bestHits) { bestHits = hits; bestCol = C }
    }
    modelCol = bestCol
  }

  /* 4 — read the drop points */
  const rows: DpRow[] = []
  const fallbackKey = agentKeyFromSheet(sheetName)
  let lastAgent = '', lastCode = '', blanks = 0

  for (let R = dataStart; R < m.length; R++) {
    const name = txt(m[R][dpCol])
    const nc = numCount(R)
    /* A tab that holds one agent ends where its list ends, so a short run of empty
       rows meant the end of the data. A combined tab is one agent's block after
       another's, and a spacer, a per-agent subtotal band or a page break between
       two of them is empty for as many rows as the author felt like — stopping at
       eight would silently drop every agent below the first gap. The scan is
       bounded by the sheet either way; the cost of looking further is nothing. */
    if (!name && nc === 0) { if (++blanks > 40) break; continue }
    blanks = 0
    if (!name) continue
    if (/合计|^total$|^jumlah|grand\s*total|^sum$/i.test(name)) continue

    /* Agent + code are written once and merged down the whole block on some tabs
       and repeated on every row on others — carry the last seen value forward so
       both shapes produce the same result. */
    const a = agentCol >= 0 ? txt(m[R][agentCol]) : ''
    const c = codeCol >= 0 ? txt(m[R][codeCol]) : ''
    if (a) lastAgent = a
    if (c) lastCode = c

    const vals: Record<string, DpKpiVals> = {}
    for (const cStr of Object.keys(cols)) {
      const C = Number(cStr)
      const col = cols[C]
      const v = cellNum(m[R][C])
      if (v == null) continue
      const slot = (vals[col.label] ??= { byDate: {}, mtd: null, target: null })
      if (col.kind === 'date') slot.byDate[col.dateKey] = v
      else if (col.kind === 'monthly') slot.mtd = v
      else if (col.kind === 'target') slot.target = v
    }

    const code = normKey(lastCode) || fallbackKey
    rows.push({
      key: `${code || sheetName}::${normKey(name)}`,
      name,
      label: latin(name) || name,
      agentKey: code || normKey(lastAgent) || sheetName,
      agentLabel: latin(lastAgent) || lastAgent || code || sheetName,
      agentCode: code,
      isCp: /^cp[\s_-]/i.test(name.trim()),
      bizModel: modelCol >= 0 ? bizModelOf(txt(m[R][modelCol])) : '',
      service: svcCol >= 0 ? serviceKindOf(txt(m[R][svcCol])) : '',
      /* Read off the row when this tab carries RM / SPV columns ("Display ALL
         DP" from 5 November). Older files kept them on the `Fr&Ag` reference
         tab instead; the join in `parseWorkbook` still fills a blank from it. */
      supervisor: spvCol >= 0 ? txt(m[R][spvCol]).trim() : '',
      regionalManager: rmCol >= 0 ? txt(m[R][rmCol]).trim() : '',
      dpCode: dpCodeCol >= 0 ? txt(m[R][dpCodeCol]).trim() : '',
      sheet: sheetName,
      vals,
    })
  }
  if (!rows.length) throw new Error('tidak ditemukan baris drop point')

  /* 5 — percent-scaling fallback (0.9140 stored without a % number-format) */
  for (const label of seenLabels) {
    const vs: number[] = [], ts: number[] = []
    for (const r of rows) {
      const s = r.vals[label]
      if (!s) continue
      for (const k of Object.keys(s.byDate)) vs.push(s.byDate[k])
      if (s.mtd != null) vs.push(s.mtd)
      if (s.target != null) ts.push(s.target)
    }
    if (looksLikeFractions(vs, ts)) {
      for (const r of rows) {
        const s = r.vals[label]
        if (!s) continue
        for (const k of Object.keys(s.byDate)) s.byDate[k] *= 100
        if (s.mtd != null) s.mtd *= 100
        if (s.target != null) s.target *= 100
      }
    }
  }

  return {
    rows,
    kpiCount: seenLabels.size,
    dates: [...dateSlots.entries()].map(([key, date]) => ({ key, date })),
  }
}

/* ------------------------------------------------- drop-point classification */

/*
 * There is no `dpStatusOf` any more, and its absence is the point.
 *
 * It used to derive a site's kind from the readings: all eight categories zero
 * meant closed, 06:30 and 07:30 both zero meant pickup-only, TPTW zero meant
 * delivery-only, anything else meant both. Every branch was an inference about
 * *why* a cell was zero, and the inference does not hold — a genuinely bad
 * morning at a full-service site reads exactly like a site with no sprinter
 * based at it, and the dashboard would then excuse the bad morning as
 * structural and drop the site out of the rankings that exist to catch it.
 *
 * The workbook states the answer in its Jenis Layanan column. `DpRow.service`
 * carries it verbatim, and every consumer reads that instead. The one thing the
 * classification is still used for is the ranking exclusion (`isRankable`),
 * which is unchanged — pickup-only and closed sites really are structurally
 * zero on the delivery categories — it is now told the answer rather than
 * guessing it.
 */

/** Jenis Layanan as it should read on screen and in the export. */
export const DP_KIND_LABEL: Record<DpKind, string> = {
  both: 'Pickup Delivery',
  delivery: 'Delivery',
  pickup: 'Pickup',
  closed: 'Tutup',
  '': '—',
}

export const DP_KIND_ZH: Record<DpKind, string> = {
  both: '揽收及派送',
  delivery: '仅派送',
  pickup: '仅揽收',
  closed: '已关闭',
  '': '',
}

/** CSS-safe form of a kind — `''` has no class name of its own. */
export const dpKindClass = (kind: DpKind): string => kind || 'unknown'

/** Model bisnis as it should read on screen and in the export. */
export const BIZ_MODEL_LABEL: Record<BizModel, string> = {
  franchise: 'Franchise',
  agent: 'Agent',
  '': '—',
}

/** The two-letter tag on the front of a drop-point name. */
export const BIZ_MODEL_TAG: Record<BizModel, string> = {
  franchise: 'FR',
  agent: 'AG',
  '': '?',
}

/** Reading for one category on one day; `null` when the column is absent. */
export function dpValue(dp: DpRow, label: string, dateKey: string): number | null {
  const v = dp.vals[label]?.byDate[dateKey]
  return v == null ? null : v
}

/** Target for this category *at this drop point* — its own column wins. */
export function dpTargetFor(dp: DpRow, kpi: Kpi): number {
  if (kpi.targetOverride != null) return kpi.targetOverride
  const own = dp.vals[kpi.label]?.target
  if (own != null) return own
  return targetFor(kpi, null)
}

/* --------------------------------------------------------- workbook parse */

/** Parse every readable sheet and merge them into a single model. */
export function parseWorkbook(wb: XLSX.WorkBook): Model {
  const sheets: SheetInfo[] = []
  const kpis: Kpi[] = []
  const kpiByKey = new Map<string, Kpi>()
  const rowByKey = new Map<string, AgentRow>()
  const rowOrder: AgentRow[] = []
  let totalRow: AgentRow | null = null
  const dps: DpRow[] = []
  const dpDateMap = new Map<string, Date | null>()
  const bizEntries: BizModelEntry[] = []

  wb.SheetNames.forEach((sheetName, sheetIdx) => {
    const ws = wb.Sheets[sheetName]

    /* Another report's tab — not part of this dashboard, not a broken sheet. */
    if (isIgnoredSheet(sheetName) || isDisplaySheet(sheetName)) return

    /* per-agent drop-point tab — parsed into its own model, never merged into
       the agent rows (see `looksLikeDpSheet`) */
    if (looksLikeDpSheet(ws)) {
      /* A reference tab naming each site's business model looks like a
         drop-point tab and is not one. Tried first, and it declines by returning
         null the moment it finds readings, so a real data tab falls straight
         through to the parser below. */
      const biz = parseBizModelSheet(ws)
      if (biz) {
        bizEntries.push(...biz)
        sheets.push({
          name: sheetName, ok: true, kind: 'lookup',
          kpiCount: 0, agentCount: biz.length,
        })
        return
      }

      try {
        const raw = parseDpSheet(ws, sheetName)
        dps.push(...raw.rows)
        for (const d of raw.dates) if (!dpDateMap.has(d.key)) dpDateMap.set(d.key, d.date)
        sheets.push({
          name: sheetName, ok: true, kind: 'dp',
          kpiCount: raw.kpiCount, agentCount: raw.rows.length,
        })
      } catch (e) {
        sheets.push({
          name: sheetName, ok: false, kind: 'dp',
          reason: (e as Error).message, kpiCount: 0, agentCount: 0,
        })
      }
      return
    }

    let raw: RawSheet
    try {
      raw = parseOneSheet(ws, sheetIdx)
    } catch (e) {
      sheets.push({ name: sheetName, ok: false, kind: 'agent', reason: (e as Error).message, kpiCount: 0, agentCount: 0 })
      return
    }
    sheets.push({ name: sheetName, ok: true, kind: 'agent', kpiCount: raw.kpis.length, agentCount: raw.rows.length })

    /* merge KPIs */
    for (const rk of raw.kpis) {
      const key = `${rk.group}||${rk.name}`
      let k = kpiByKey.get(key)
      if (!k) {
        k = {
          key, group: rk.group, name: rk.name,
          label: shortLabel(rk.name, rk.group),
          sheets: [], dateCols: [], monthlyCol: null, targetCol: null, byDateKey: {},
          lowerBetter: isLowerBetter(`${rk.name} ${rk.group}`),
          target: 0, targetOverride: null, enabled: true, inTrend: false,
        }
        kpiByKey.set(key, k); kpis.push(k)
      }
      if (!k.sheets.includes(sheetName)) k.sheets.push(sheetName)
      k.dateCols.push(...rk.dateCols)
      if (!k.monthlyCol) k.monthlyCol = rk.monthlyCol
      if (!k.targetCol) k.targetCol = rk.targetCol
    }

    /* merge agents */
    for (const rr of raw.rows) {
      let row = rowByKey.get(rr.key)
      if (!row) {
        row = {
          key: rr.key, name: rr.name, label: latin(rr.name) || rr.name,
          code: rr.code, area: rr.area, vals: {},
        }
        rowByKey.set(rr.key, row); rowOrder.push(row)
      }
      if (!row.area && rr.area) row.area = rr.area
      if (!row.code && rr.code) row.code = rr.code
      Object.assign(row.vals, rr.vals)
    }
    if (raw.totalRow) {
      if (!totalRow) {
        totalRow = { key: '__TOTAL__', name: 'TOTAL', label: 'TOTAL', code: '', area: '', vals: {} }
      }
      Object.assign(totalRow.vals, raw.totalRow.vals)
    }
  })

  if (!kpis.length) {
    const why = sheets.filter((s) => !s.ok).map((s) => `“${s.name}”: ${s.reason}`).join(' · ')
    throw new Error(`Tidak ada sheet yang dapat dibaca. ${why || 'Workbook ini tidak memiliki tabel Area/Agent yang dikenali.'}`)
  }

  /* sort each KPI's day columns oldest → newest (the file lists them newest first) */
  for (const k of kpis) {
    k.dateCols.sort((a, b) => (a.date && b.date ? +a.date - +b.date : 0))
  }

  /* shared date axis (day-precision keys, so tabs line up) */
  const seen = new Set<string>()
  const dates: DateSlot[] = []
  for (const k of kpis) {
    k.dateCols.forEach((d, i) => {
      const key = dayKey(d.date, i)
      if (!seen.has(key)) { seen.add(key); dates.push({ key, date: d.date, seq: i }) }
    })
  }
  dates.sort((a, b) => {
    if (a.date && b.date) return +a.date - +b.date
    if (!a.date && !b.date) return a.seq - b.seq
    return a.date ? 1 : -1        // undated slots sort before any real day
  })

  for (const k of kpis) {
    k.byDateKey = {}
    k.dateCols.forEach((d, i) => { k.byDateKey[dayKey(d.date, i)] = d.id })
  }

  /**
   * Direction, inferred from the data rather than the column name.
   *
   * A name-based guess is wrong for this report: "Retur COD Non-Ecommerce" sounds
   * like a return rate you want small, but the file scores it against a 85% target
   * that the values sit *above* — so it is really a ≥ metric. When a Target column
   * exists, whichever side the readings cluster on tells us the true direction.
   * Only fall back to the name when there is no target to compare against.
   */
  for (const k of kpis) {
    if (!k.targetCol) continue                      // keep the name-based guess
    let above = 0, below = 0
    for (const r of rowOrder) {
      const t = r.vals[k.targetCol]
      if (t == null) continue
      for (const d of k.dateCols) {
        const v = r.vals[d.id]
        if (v == null) continue
        if (v > t) above++
        else if (v < t) below++
      }
    }
    if (above !== below) k.lowerBetter = below > above
  }

  /* the sniffing above only applies to columns we don't already know */
  for (const k of kpis) {
    if (HIGHER_IS_BETTER.has(k.label)) k.lowerBetter = false
    else if (LOWER_IS_BETTER.has(k.label)) k.lowerBetter = true
  }

  /* fallback targets */
  for (const k of kpis) {
    let t: number | null = null
    if (k.targetCol) {
      for (const r of rowOrder) { if (r.vals[k.targetCol] != null) { t = r.vals[k.targetCol]; break } }
    }
    k.target = t ?? (k.lowerBetter ? 2 : 95)
    /* a target set by hand in dashboardSettings.ts wins over the workbook's */
    k.targetOverride = targetOverrideOf(k.label)
    if (k.targetOverride != null) k.target = k.targetOverride
  }

  /* keep only the real categories, in the agreed display order */
  const rank = (k: Kpi) => {
    const i = CANONICAL_ORDER.indexOf(k.label)
    return i < 0 ? CANONICAL_ORDER.length : i
  }
  for (const k of kpis) k.enabled = CANONICAL_ORDER.includes(k.label)
  kpis.sort((a, b) => rank(a) - rank(b))
  // nothing matched (an unfamiliar file) — fall back to showing everything
  if (!kpis.some((k) => k.enabled)) for (const k of kpis) k.enabled = true

  /* default trend series — see TREND_DEFAULT */
  for (const k of kpis) k.inTrend = k.enabled && TREND_DEFAULT.includes(k.label)
  if (!kpis.some((k) => k.inTrend)) {
    kpis.filter((k) => k.enabled && !k.lowerBetter).slice(0, 3).forEach((k) => { k.inTrend = true })
  }

  /**
   * Keep Jawa & Bali only. If the workbook ever carries other regions they are
   * dropped here — and the file's own Total row is discarded with them, since it
   * would be a national total rather than a regional one. When no row carries a
   * recognisable region (blank Area column) everything is kept as-is.
   */
  const regional = rowOrder.filter((r) => REGION_RE.test(r.area))
  const rows = regional.length ? regional : rowOrder
  if (regional.length && regional.length !== rowOrder.length) totalRow = null
  const region = rows[0]?.area || REGION_LABEL

  /**
   * Attach every drop point to an agent that survived the regional filter.
   *
   * The join is on Kode Agent (`AGENT12`), which both levels carry, with the
   * agent's own display name copied over the DP tab's — the tabs write
   * "TANGERANG唐格朗" where the summary sheet writes "TANGERANG", and the agent
   * picker has to show one name, not two.
   */
  /**
   * Fill in the standing facts from the `Fr&Ag` reference tab: the business
   * model where the readings tab did not carry one, and the supervisor and
   * regional manager, which only ever live there.
   *
   * Done before the agent join below, which overwrites `agentKey` with the
   * summary sheet's key — `agentCode` is the raw Kode Agent both tabs share, and
   * it is what the exact match is made on.
   *
   * Anything already read off the row itself wins. The older per-agent tabs
   * carry their own Model Bisnis column and `ALL DP DATA` carries Jenis Layanan,
   * and a reference tab that has drifted out of date must not overrule the sheet
   * the numbers came from. The supervisor and the regional manager have no such
   * contest — the readings tabs never state either — so they are simply copied
   * across.
   */
  if (bizEntries.length) {
    const { byPair, byName, byCode } = indexBizModels(bizEntries)
    for (const d of dps) {
      const key = normKey(d.name)
      const e = (d.dpCode ? byCode.get(normKey(d.dpCode)) : null)
        ?? byPair.get(`${d.agentCode}::${key}`)
        ?? byPair.get(`${normKey(latin(d.agentLabel))}::${key}`)
        ?? byName.get(key)
      if (!e) continue
      if (!d.bizModel) d.bizModel = e.model
      if (!d.service) d.service = e.service
      if (!d.supervisor) d.supervisor = e.supervisor
      if (!d.regionalManager) d.regionalManager = e.regionalManager
      if (!d.dpCode) d.dpCode = e.dpCode
    }
  }

  const byCode = new Map<string, AgentRow>()
  for (const r of rows) {
    if (r.code) byCode.set(normKey(r.code), r)
    byCode.set(r.key, r)
  }
  let matched = 0
  for (const d of dps) {
    const hit = byCode.get(d.agentKey)
    if (!hit) continue
    d.agentKey = hit.key
    d.agentLabel = hit.label
    matched++
  }
  /**
   * Unmatched drop points are dropped only when the join demonstrably worked —
   * they then belong to an agent outside this region. If *nothing* matched the
   * join itself is broken (a renamed code column, a workbook with no summary
   * tab), and silently discarding every drop point would take the whole section
   * off the page with no explanation. In that case keep them as they came.
   */
  const joined = matched > 0
    ? dps.filter((d) => byCode.has(d.agentKey) || rows.some((r) => r.key === d.agentKey))
    : dps
  /* the sites listed in HIDDEN_DPS (dashboardSettings.ts) are not shown at all */
  const keptDps = joined.filter((d) => !isHiddenDp(d.dpCode, d.name))

  const dpDates: DateSlot[] = [...dpDateMap.entries()]
    .map(([key, date], i) => ({ key, date, seq: i }))
    .sort((a, b) => (a.date && b.date ? +a.date - +b.date : a.seq - b.seq))

  return { kpis, rows, region, dates, totalRow, sheets, dps: keptDps, dpDates }
}

/* ------------------------------------------------------------- selectors */

/**
 * The drop-point day to show for a given dashboard day.
 *
 * The agent tabs carry a week; the per-agent DP tabs carry only the last two
 * days. Asking for 24/07 at DP level therefore has no answer, and returning
 * nothing would blank the whole section for five of the seven selectable days.
 * Instead we fall back to the newest DP day that is not after the one asked for,
 * and failing that to the oldest one available — the caller says so on screen.
 */
export function resolveDpDate(dpDates: DateSlot[], want: DateSlot | null): DateSlot | null {
  if (!dpDates.length) return null
  if (!want) return dpDates[dpDates.length - 1]
  const exact = dpDates.find((d) => d.key === want.key)
  if (exact) return exact
  if (!want.date) return dpDates[dpDates.length - 1]
  let best: DateSlot | null = null
  for (const d of dpDates) if (d.date && +d.date <= +want.date) best = d
  return best ?? dpDates[0]
}

export function kpiSeries(kpi: Kpi, rec: AgentRow, dates: DateSlot[]): (number | null)[] {
  return dates.map((d) => {
    const id = kpi.byDateKey[d.key]
    if (id == null) return null
    return rec.vals[id] ?? null
  })
}

/** Target for this KPI *for this agent* — manual override → target column → fallback. */
export function targetFor(kpi: Kpi, rec: AgentRow | null): number {
  if (kpi.targetOverride != null) return kpi.targetOverride
  if (kpi.targetCol && rec) {
    const v = rec.vals[kpi.targetCol]
    if (v != null) return v
  }
  return kpi.target
}

/** Binary by design: anything that misses the target is red. */
export function statusOf(kpi: Kpi, v: number | null, target: number): Status {
  if (v == null) return 'na'
  const ok = kpi.lowerBetter ? v <= target : v >= target
  return ok ? 'ok' : 'bad'
}

export interface Explanation { tone: Status; title: string; lines: string[] }

/** Plain-language reason behind a status dot, shown on hover. */
export function explain(
  kpi: Kpi, v: number | null, prev: number | null, target: number, prevLabel: string,
): Explanation {
  const dir = kpi.lowerBetter ? '≤' : '≥'
  if (v == null) {
    return {
      tone: 'na', title: 'Tidak ada data',
      lines: [`Tidak ada catatan untuk hari ini.`, `Target ${dir} ${target.toFixed(2)}%`],
    }
  }

  const ok = kpi.lowerBetter ? v <= target : v >= target
  const gap = Math.abs(v - target)
  const lines = [`${v.toFixed(2)}% terhadap target ${dir} ${target.toFixed(2)}%`]

  if (ok) {
    lines.push(kpi.lowerBetter
      ? `${gap.toFixed(2)} poin di bawah batas — aman.`
      : `${gap.toFixed(2)} poin di atas target — aman.`)
  } else {
    lines.push(kpi.lowerBetter
      ? `${gap.toFixed(2)} poin MELEBIHI batas.`
      : `Kurang ${gap.toFixed(2)} poin dari target.`)
  }

  if (prev != null) {
    const d = v - prev
    if (Math.abs(d) < 0.005) lines.push(`Tidak berubah dibanding ${prevLabel}.`)
    else {
      const better = kpi.lowerBetter ? d < 0 : d > 0
      lines.push(`${better ? 'Naik' : 'Turun'} ${d > 0 ? '+' : ''}${d.toFixed(2)} dibanding ${prevLabel}.`)
    }
  }

  if (kpi.group) lines.push(latin(kpi.group))

  return {
    tone: ok ? 'ok' : 'bad',
    title: ok ? 'Sesuai target' : kpi.lowerBetter ? 'Di atas batas' : 'Di bawah target',
    lines,
  }
}

/** Average an arbitrary set of agent rows into one synthetic row. */
export function averageRows(list: AgentRow[], label: string, area: string): AgentRow {
  const sum: Record<string, number> = {}
  const cnt: Record<string, number> = {}
  for (const r of list) {
    for (const id of Object.keys(r.vals)) {
      sum[id] = (sum[id] ?? 0) + r.vals[id]
      cnt[id] = (cnt[id] ?? 0) + 1
    }
  }
  const vals: Record<string, number> = {}
  for (const id of Object.keys(sum)) if (cnt[id]) vals[id] = sum[id] / cnt[id]
  return { key: '__AVG__', name: label, label, code: '', area, vals }
}

/**
 * Read an ArrayBuffer into a workbook.
 *
 * `cellDates: false` is deliberate — we convert Excel serials ourselves in
 * `serialToDate`, which is exact, instead of relying on SheetJS's
 * timezone-sensitive conversion. `cellNF: true` keeps the number-format string
 * on `.z`, which is what tells us "this is a date" and "this is a percentage".
 *
 * `cellText: false` skips the formatted text (`.w`) SheetJS would otherwise
 * write for every cell. Profiled on the September workbook, that formatting was
 * two thirds of the whole read — ALL DP DATA alone is 120,000 numbers, each run
 * through the number formatter — and the parsers read values, not text. The few
 * places that want a cell as Excel prints it (a dated header) ask `cellText`.
 */
const READ_OPTS: XLSX.ParsingOptions = { type: 'array', cellDates: false, cellNF: true, cellText: false }

export function readWorkbook(buf: ArrayBuffer): XLSX.WorkBook {
  return XLSX.read(new Uint8Array(buf), READ_OPTS)
}

/** A cell as Excel prints it — `27/Sep` for a date serial — formatted on demand. */
export function cellText(cell: XLSX.CellObject | undefined): string {
  if (!cell || cell.v == null) return ''
  if (cell.w != null) return cell.w
  try {
    return XLSX.utils.format_cell(cell)
  } catch {
    return String(cell.v)
  }
}

/**
 * The workbook’s sheet names, and not one cell.
 *
 * `bookSheets` returns from the reader before it reaches the worksheet loop, so
 * this costs the zip directory and `workbook.xml` — a fraction of a second on a
 * file whose full read is several. It exists so the caller can decide *which*
 * sheets are worth reading before paying to read any of them, which is the whole
 * of `readWorkbookSheets` below.
 */
export function readSheetNames(buf: ArrayBuffer): string[] {
  const wb = XLSX.read(new Uint8Array(buf), { type: 'array', bookSheets: true })
  return wb.SheetNames ?? []
}

/**
 * `readWorkbook`, restricted to the sheets named.
 *
 * The cost of reading a workbook is the cost of turning its cells into objects,
 * and it is not spread evenly: one large tab can be most of the cells and most
 * of the time. Reading only the tabs the page actually needs is the difference
 * between a dashboard that opens and one that hangs.
 *
 * `SheetNames` still lists every tab — SheetJS fills it from the workbook part,
 * not from what it parsed — so `parseWorkbook` still reports the file’s true
 * shape, and the sheets it was not given simply have no worksheet behind them.
 * It already tolerates that: ignored tabs are skipped by name before the
 * worksheet is touched, and `looksLikeDpSheet` answers `false` for a missing one.
 *
 * An empty list means "no opinion" rather than "nothing": it falls through to a
 * full read, because `sheets: []` matches no tab at all and would turn a file
 * this function was merely unsure about into an unreadable one.
 */
export function readWorkbookSheets(
  buf: ArrayBuffer, names: string[],
  /** also read column widths and hidden flags (`!cols`) — slower, so opt-in */
  styles = false,
): XLSX.WorkBook {
  if (!names.length) return readWorkbook(buf)
  return XLSX.read(new Uint8Array(buf), { ...READ_OPTS, sheets: names, cellStyles: styles })
}

/* ------------------------------------------------------------- PNG export */

const frame = () => new Promise<void>((r) => requestAnimationFrame(() => r()))

/**
 * Wait until `el` has stopped changing size.
 *
 * ── Why two frames was not enough ────────────────────────────────────────────
 *
 * This used to be a fixed `requestAnimationFrame(() => requestAnimationFrame(…))`
 * — long enough for the browser to apply `body.shooting` and reflow to the
 * pinned 1480px capture width. That covers a pure CSS reflow. It does not cover
 * what actually happens on a phone.
 *
 * The charts are not CSS. Each one measures its own container with a
 * `ResizeObserver` and re-renders at a different *shape* below 560px — upright
 * and roughly square, because 1100×300 squeezed into a phone is a 98px smear.
 * So widening the page to 1480px starts a chain: observer fires, React sets
 * state, React commits, the SVG re-renders landscape, the panel's height
 * changes. That is at minimum a frame after the reflow the old wait was timing,
 * and on a phone it is several.
 *
 * Both mobile failures came out of that one gap, from opposite sides of it:
 *
 *   Captured too early — the shot went out with the charts still in portrait
 *   shape, stretched across a desktop-width page: giant axis type, bars running
 *   off the panel.
 *
 *   Measured too early — `scrollHeight` was read while the page was still tall,
 *   html2canvas allocated a canvas that size, and by the time it painted, the
 *   charts had shortened. Hence a correct picture with a screen of empty
 *   background under it.
 *
 * Polling for stability fixes both, and it is honest about what it is waiting
 * for: not a duration, but "nothing moved for three frames". The cap is a
 * second — past that something is animating and will never settle, and a
 * slightly wrong picture beats a button that hangs.
 */
async function settleLayout(el: HTMLElement, maxFrames = 60): Promise<void> {
  let last = ''
  let still = 0
  for (let i = 0; i < maxFrames; i++) {
    await frame()
    const now = `${el.scrollWidth}x${el.scrollHeight}`
    if (now === last) {
      if (++still >= 3) return
    } else {
      still = 0
      last = now
    }
  }
}

/**
 * How big the picture has to be to hold all of `el`.
 *
 * `scrollWidth`/`scrollHeight` are integers — the browser rounds them *down* —
 * and the panel is laid out on fractional pixels (353.125px is a real height for
 * four rows of 14px type). Rounding down a tenth of a pixel and then multiplying
 * by the capture scale is how the bottom row came out shaved.
 *
 * The bounding rect keeps the fraction, so the two are taken together, and the
 * descendants are measured as well: anything that spills outside its parent —
 * the grid is wider than the panel by design — is part of the picture whether or
 * not the parent's scroll box counts it.
 */
function capturedSize(el: HTMLElement): { width: number; height: number } {
  const box = el.getBoundingClientRect()
  let right = box.right
  let bottom = box.bottom
  for (const node of el.querySelectorAll<HTMLElement>('*')) {
    const r = node.getBoundingClientRect()
    /* a hidden element reports 0×0 at the origin; including it would stretch the
       canvas back to the top-left of the viewport */
    if (!r.width && !r.height) continue
    if (r.right > right) right = r.right
    if (r.bottom > bottom) bottom = r.bottom
  }
  return {
    width: Math.ceil(Math.max(el.scrollWidth, box.width, right - box.left)),
    height: Math.ceil(Math.max(el.scrollHeight, box.height, bottom - box.top)),
  }
}

/**
 * The page's own background, read at capture time.
 *
 * It was `#F4F6FA` — a pale grey left over from the light theme, which put a
 * near-white mount around a black table and made every export look like a
 * screenshot of the wrong site. Reading the live value instead means the export
 * follows the theme, including any future change to it, without anyone having to
 * remember this line exists.
 */
function pageBackground(): string {
  const raw = getComputedStyle(document.body).backgroundColor
  /* a transparent body would make html2canvas produce a PNG with an alpha hole
     rather than a dark plate, so fall back to the token's own value */
  if (!raw || raw === 'transparent' || raw.startsWith('rgba(0, 0, 0, 0')) return '#141414'
  return raw
}

/**
 * The page's own CSS, read out of the live document as text, keyed by the exact
 * `href` its `<link>` carries.
 *
 * ── Why the export came out unstyled ────────────────────────────────────────
 *
 * html2canvas photographs a *clone* of the page, and the clone does not live in
 * this document — it is written into an `about:blank` iframe with
 * `document.open()` / `write()` / `close()`, and the cloned `<html>` is adopted
 * into it afterwards. Everything the clone needs in order to look like the page
 * therefore has to survive that move.
 *
 * A `<style>` block does: its rules are inline, they travel with the node.
 * A `<link rel="stylesheet">` does not. It is a *reference*, and once adopted
 * into the iframe it has to be fetched and applied all over again before the
 * clone means anything. Two separate things then go wrong with that fetch:
 *
 *   The load is not waited for. `close()` is what queues the iframe's `load`
 *   event, and it is called *before* the cloned `<html>` — the one holding the
 *   link — is adopted in. So the document reaches `readyState: 'complete'` on
 *   the strength of an empty `<html></html>`, and the library's poll, which
 *   waits for exactly that, is satisfied while the stylesheet is still in
 *   flight. Nothing in the library ever waits for it again.
 *
 *   The URL may not even resolve. An `about:blank` document has no base of its
 *   own, so `/assets/index-*.css` is meaningless inside it; the library injects
 *   a `<base>` to cover that, and this app's Content-Security-Policy sets
 *   `base-uri 'none'`, which is the browser's instruction to drop that element
 *   on the floor.
 *
 * Either one alone produces the same picture, and it is the one being reported:
 * a page with no CSS at all. The wordmark is an `<img>` with its size in a
 * class, so with the class gone it draws at the PNG's own resolution and fills
 * the frame; the header below it falls back to serif; the sidebar and the
 * buttons, which are hidden by `body.shooting` rules that no longer exist,
 * come back. Meanwhile the canvas was sized from the *real* page, so what lands
 * in Downloads is that giant logo with the report cropped off underneath.
 *
 * Reading the rules here and handing them to the clone as text removes the
 * fetch from the picture entirely: nothing to race, nothing to resolve. It is
 * legal to read them because the stylesheet is same-origin — a cross-origin
 * sheet throws on `.cssRules`, and that one is skipped and left as a link,
 * which is no worse than today.
 */
function stylesheetText(): Map<string, string> {
  const out = new Map<string, string>()
  for (const sheet of Array.from(document.styleSheets)) {
    const node = sheet.ownerNode as HTMLLinkElement | null
    /* `<style>` blocks are already inline and travel with the clone; only the
       links need rescuing */
    if (!node || node.tagName !== 'LINK') continue
    const href = node.getAttribute('href')
    if (!href) continue
    let css = ''
    try {
      const rules = (sheet as CSSStyleSheet).cssRules
      if (!rules) continue
      for (const rule of Array.from(rules)) css += `${rule.cssText}\n`
    } catch {
      /* SecurityError — a cross-origin sheet. Leave its link alone. */
      continue
    }
    if (css) out.set(href, css)
  }
  return out
}

/**
 * Swap every `<link rel="stylesheet">` in the clone for a `<style>` holding the
 * same rules.
 *
 * In place, rather than appending one block to `<head>`, because the cascade is
 * an ordering: a rule appended after the page's own `<style>` elements would
 * start winning ties it does not win on screen, and the export would differ from
 * the dashboard in exactly the small ways nobody would think to look for.
 *
 * Matched on the raw `href` attribute, which is character-identical between the
 * live node and its clone. The *resolved* `.href` is not — that is the property
 * the missing `<base>` breaks.
 */
function inlineStylesheets(doc: Document, sheets: Map<string, string>): void {
  if (!sheets.size) return
  for (const link of Array.from(doc.querySelectorAll<HTMLLinkElement>('link[rel~="stylesheet"]'))) {
    const css = sheets.get(link.getAttribute('href') ?? '')
    if (css == null) continue
    const style = doc.createElement('style')
    style.textContent = css
    link.replaceWith(style)
  }
}

/**
 * Can this browser actually allocate a bitmap this big?
 *
 * Over the limit, engines do not agree on how to fail: some return a canvas
 * whose dimensions were quietly clamped, some allocate it but leave it blank,
 * some throw only on read. Writing one pixel into the far corner and reading it
 * back is the one check that catches all three, because it is the outcome we
 * actually care about — is the bottom-right of the picture really there.
 */
function canvasFits(cw: number, ch: number): boolean {
  try {
    const c = document.createElement('canvas')
    c.width = cw
    c.height = ch
    if (c.width !== cw || c.height !== ch) return false
    const ctx = c.getContext('2d')
    if (!ctx) return false
    ctx.fillStyle = '#fff'
    ctx.fillRect(cw - 1, ch - 1, 1, 1)
    const px = ctx.getImageData(cw - 1, ch - 1, 1, 1).data
    /* free it now rather than waiting for the collector; the next probe is about
       to ask for another one just as large */
    c.width = c.height = 0
    return px[3] !== 0
  } catch {
    return false
  }
}

/**
 * Largest of these scales the browser will really give us, or `null` if even the
 * smallest is refused.
 *
 * Stepped rather than solved, because the limit differs per engine and per
 * device and each probe costs a real allocation. Below 0.5 the type stops being
 * readable — a picture of a table nobody can read is not a smaller success, it
 * is a different failure, so that is where it gives up and says so.
 */
function fittingScale(width: number, height: number, want: number): number | null {
  for (const s of [want, 1.5, 1.25, 1, 0.75, 0.5]) {
    if (s > want) continue
    if (canvasFits(Math.ceil(width * s), Math.ceil(height * s))) return s
  }
  return null
}

/**
 * Renders `el` to a PNG download. The renderer is code-split, so it is fetched
 * on first press only and the Excel path never waits for it.
 *
 * The library is `html2canvas-pro`, installed as a dependency, and both halves
 * of that sentence are a bug fix.
 *
 * *Which* library, first. This used to be html2canvas 1.4.1, whose value parser
 * throws `SyntaxError: Error parsing CSS component value, unexpected EOF` the
 * moment `getComputedStyle` hands it an **empty string** for any of the seventy
 * properties it reads:
 *
 *     const value = style != null ? style.toString() : descriptor.initialValue
 *     ...
 *     if (token.type === EOF) throw new SyntaxError('… unexpected EOF')
 *
 * A property the browser does not implement is `undefined`, and `undefined`
 * takes the `initialValue` branch — that case is safe. A property the browser
 * *does* implement but resolves to `''` is not: it goes to the tokenizer, the
 * tokenizer produces nothing but EOF, and the whole capture dies before a single
 * pixel is drawn. Which properties resolve that way is a per-engine detail
 * (Safari and older WebKit views are the usual reporters), so the button worked
 * on the machine it was written on and did nothing on somebody else's phone.
 * Nothing in this repository could reach inside the library to stop it, because
 * the library was a `<script>` tag from a CDN.
 *
 * html2canvas-pro is the maintained fork of exactly that code, and it fixes this
 * upstream by treating a blank value as the absent value:
 *
 *     if (rawValue.trim() === '') rawValue = descriptor.initialValue
 *
 * Same options, same rendering, plus modern colour syntax (`oklch`, `lab`,
 * `color-mix`) that 1.4.1 could not parse either.
 *
 * *Installed* rather than fetched, second. The old loader appended a script tag
 * pointing at cdnjs and rejected on `onerror`, which made every export depend on
 * a third party being reachable — a blocked CDN, a captive portal or a corporate
 * proxy showed up as a button that did nothing. As a dependency it is part of
 * the build: Vite gives the dynamic `import()` its own chunk, served from this
 * origin, allowed by the existing `script-src 'self'`, and working offline.
 *
 * Capturing the *whole* dashboard, not just the visible part, needs four things
 * that html2canvas will not infer on its own:
 *
 *   1. `body.shooting` pins .wrap to a fixed width, so the capture does not
 *      depend on the current window size (see dashboard.css).
 *   2. The page is scrolled to the top and `scrollX/scrollY` are zeroed —
 *      otherwise html2canvas offsets the clone by the scroll position and the
 *      top of the dashboard is cut off.
 *   3. `width`/`height` are taken from `scrollWidth`/`scrollHeight` (the full
 *      laid-out size), not from the viewport, so panels below the fold render.
 *   4. `windowWidth`/`windowHeight` match, so media queries inside the clone
 *      evaluate against the full canvas rather than the real window.
 */
/** The largest box, in CSS pixels, html2canvas-pro will agree to capture. */
const MAX_CAPTURE_PX = 32_767

export async function exportPng(
  el: HTMLElement,
  filename: string,
  /** see `capturePng` */
  bodyClass = '',
): Promise<void> {
  saveBlob(await capturePng(el, bodyClass), filename)
}

/**
 * The photograph alone, as a PNG blob — `exportPng` without the download, for
 * callers that hand the picture somewhere else (the WhatsApp share sheet).
 */
export async function capturePng(
  el: HTMLElement,
  /**
   * Extra body class applied for the duration of the shot, so a caller can
   * decide what belongs in *its* picture — `shoot-main` drops the DP/CP section
   * from the dashboard shot, `shoot-table` keeps nothing but the DP/CP table.
   * It goes on before the two settling frames, so the reflow it causes is
   * included in the measurement rather than fighting it.
   */
  bodyClass = '',
): Promise<Blob> {
  /* Loaded before anything is moved on the page: a failure here must leave the
     dashboard exactly as the user left it, not mid-photograph. The only way this
     rejects now is a chunk that is missing or stale — a deploy that landed while
     the tab was open — which is a reload, not an internet problem, so the
     message says so. */
  let render: typeof import('html2canvas-pro').default
  try {
    render = (await import('html2canvas-pro')).default
  } catch {
    throw new Error(
      /* The Cetak / PDF button these three messages used to point at is gone.
         The print stylesheet behind it is not, so the fallback still exists —
         it is just reached with Ctrl+P now, and has to say so. */
      'Pustaka gambar gagal dimuat. Muat ulang halaman ini (Ctrl+Shift+R) lalu coba lagi, '
      + 'atau cetak lewat browser (Ctrl+P) sebagai gantinya.',
    )
  }

  const prevX = window.scrollX
  const prevY = window.scrollY

  /* Told, not inferred. The charts re-render out of their phone shape on this
     line rather than waiting for a ResizeObserver to notice the page got wider
     — see lib/capture.ts. */
  setCapturing(true)
  document.body.classList.add('shooting')
  if (bodyClass) document.body.classList.add(bodyClass)
  window.scrollTo(0, 0)
  /* Waits for the charts to finish re-shaping, not just for the CSS reflow —
     see `settleLayout`. Measuring before they have is what put a screen of
     empty background under the mobile exports. */
  await settleLayout(el)

  try {
    const { width, height } = capturedSize(el)

    /*
     * Nothing left to photograph.
     *
     * This is the check that was missing, and its absence is why a scope bug
     * showed up as a mystery instead of a message. A body class that hides more
     * than it meant to leaves an element laid out at a few pixels tall;
     * html2canvas renders it perfectly happily, `canvas.width` is non-zero
     * because the *width* survived, and what lands in Downloads is a thin strip
     * of background. The failure is downstream of everything worth checking.
     *
     * 40px is comfortably below any real capture — the top bar alone is taller —
     * and comfortably above the couple of pixels an emptied container collapses
     * to. The message names the button rather than the CSS, because the person
     * reading it pressed a button.
     */
    if (width < 8 || height < 40) {
      throw new Error(
        'Tidak ada yang bisa difoto pada bagian ini — kemungkinan semua isinya sedang ' +
        'disembunyikan oleh filter. Longgarkan filternya lalu coba lagi.',
      )
    }

    /*
     * The renderer refuses any capture whose box is over 32,767 CSS pixels on
     * either side, whatever the scale — and says so in an English validation
     * string ("Dimensions exceed maximum allowed") that means nothing to the
     * person who pressed the button. A full DP/CP list or seller list after
     * "Tampilkan semua" is far taller than that, so it is caught here with a
     * message that names the way out.
     */
    if (width > MAX_CAPTURE_PX || height > MAX_CAPTURE_PX) {
      throw new Error(
        'Bagian ini terlalu panjang untuk dijadikan satu gambar PNG. Tekan "Tampilkan 40 pertama" '
        + 'atau persempit filter, lalu coba lagi — atau gunakan Ekspor PDF / Ekspor Excel untuk '
        + 'menyimpan semua baris.',
      )
    }

    /*
     * The scale used to be floored at 1, and that is what cut the bottom off a
     * long DP/CP export.
     *
     * Browsers refuse a canvas past a certain size, and — this is the part that
     * makes it a silent bug rather than an error — they do not throw. iOS Safari
     * caps either axis at 4096px and hands back a bitmap truncated at that line.
     * A 70-row table lays out about 2400px tall, the old formula chose scale 2,
     * and 4800px of canvas became 4096px of picture with the last rows gone.
     *
     * The limit is not the same on every browser and there is no API that
     * reports it, so `fittingScale` finds it by asking: allocate, write to the
     * far corner, read it back. Desktop keeps its scale 2; a phone steps down
     * until the bitmap is real.
     */
    const want = Math.min(2, Math.sqrt(30_000_000 / (width * height)))
    const scale = fittingScale(width, height, want)

    if (scale == null) {
      throw new Error(
        'Tabel ini terlalu panjang untuk satu gambar. Persempit dengan filter di atas, ' +
        'atau cetak lewat browser (Ctrl+P) yang membaginya ke beberapa halaman.',
      )
    }

    const canvas = await render(el, {
      backgroundColor: pageBackground(),
      scale,
      useCORS: true,
      logging: false,
      /* Everything the clone needs in order to look like the dashboard, handed
         over as text. Without this the picture comes out with no CSS at all —
         see `stylesheetText`. Read here, inside the shot, so `body.shooting` is
         already on: not that it changes the rules, but it keeps the read and the
         use in the same state. */
      onclone: (doc: Document) => { inlineStylesheets(doc, stylesheetText()) },
      scrollX: 0,
      scrollY: 0,
      width,
      height,
      windowWidth: width,
      windowHeight: height,
    })

    if (!canvas.width || !canvas.height) {
      throw new Error(
        'Hasil tangkapan layar kosong. Cetak lewat browser (Ctrl+P) sebagai gantinya.',
      )
    }

    const blob = await new Promise<Blob | null>((res) => canvas.toBlob(res, 'image/png'))
    if (!blob) throw new Error('Browser tidak dapat mengodekan gambar ini.')
    return blob
  } finally {
    document.body.classList.remove('shooting')
    if (bodyClass) document.body.classList.remove(bodyClass)
    setCapturing(false)
    window.scrollTo(prevX, prevY)
  }
}

/** Hand a finished file (a PNG, a ZIP of them) to the browser as a download. */
export function saveBlob(blob: Blob, filename: string): void {
  const url = URL.createObjectURL(blob)

  /*
   * A picture that exists and never reaches the phone is the same failure as
   * no picture, so the save is checked rather than assumed.
   *
   * `<a download>` is the good path and the only one that gets to name the
   * file. It is also not universal: the in-app browsers people open a link
   * from — WhatsApp, Instagram, Facebook — and older iOS Safari either ignore
   * the attribute or refuse the click outright, and a browser that ignores it
   * navigates away from the dashboard to the image instead of saving it.
   *
   * `'download' in a` is what separates the two, and it is a real feature test
   * rather than a guess at which browser this is. Where the attribute is not
   * supported the image is opened in a tab instead — long-press, "Simpan
   * gambar" — and where even that is blocked the message says which button of
   * the browser's own to press, because at that point nothing this code does
   * can save the file for them.
   */
  const a = document.createElement('a')
  if ('download' in a) {
    a.href = url
    a.download = filename
    document.body.appendChild(a)
    a.click()
    a.remove()
  } else if (!window.open(url, '_blank')) {
    URL.revokeObjectURL(url)
    throw new Error(
      'Browser ini tidak mengizinkan unduhan otomatis. Izinkan pop-up untuk halaman ini, '
      + 'atau buka dashboard di Chrome / Safari lalu coba lagi.',
    )
  }
  /* Late enough for the download or the new tab to have taken its copy, early
     enough that a session of exports does not hold every bitmap in memory. */
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
}