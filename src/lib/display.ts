/**
 * The "Display" tabs — per-DP detail reports for single categories.
 *
 *   Display Absensi 630         Persentase Absensi Tepat Waktu Sprinter
 *   Display 730 & 1200          Persentase 0730 & TTD 1200
 *   Display Ritase Keseluruhan  Persentase Keseluruhan TTD Berdasarkan Ritase
 *   Display Retur               Monitoring Retur Agent (lower is better)
 *   Display TPTW                Laporan TPTW Retur, Normal & Keseluruhan
 *   Display OTPU                Laporan OTPU & OTFPU Pickup Platform (TikTok)
 *   Display E-Manifest PU       Laporan Penggunaan E-Manifest Pickup (3 figures)
 *   Display E-Manifest Retur    Laporan APP & Scan E-Manifest Retur (2 figures)
 *
 * They share one layout, which is what lets one parser and one page serve all
 * of them: a title in A1, a two-row header (row 2 names the column, row 3 dates
 * the ones that were merged across several days), a TOTAL row, a blank row, and
 * then one row per drop point — Agent, RM, Nama DP, figures. Display TPTW
 * (from 3 November) adds one more header row on top: three sections, one per
 * figure, each repeating the same columns — see `Spec.sectioned`. Display OTPU
 * (from 25 November) has the same shape with two sections.
 *
 * Columns are found by their header text rather than by letter. The three tabs
 * put the same kinds of figure in different places, and a template that gains a
 * column should move a figure, not silently swap it for its neighbour. A column
 * that cannot be found is dropped; a report whose headline figure cannot be
 * found is not offered at all, rather than drawn with holes.
 */
import * as XLSX from 'xlsx'
import { cellDate, cellText, displayTargetOverride, isHiddenDp, latin } from './jnt'
import type { DpKind, DpRow } from './jnt'

export type DisplayId = 'absensi' | 'ttd730' | 'ritase' | 'retur' | 'tptw' | 'otpu' | 'empu' | 'emretur'
export type DisplayColKind = 'int' | 'pct' | 'delta'

/** A header the sheet merges across several columns — a band over them. */
export interface DisplayGroup { id: string; label: string; zh: string }

/** A column the sheet shows, as the sheet heads it. */
export interface DisplayCol {
  id: string
  label: string
  zh?: string
  /** the band it sits under; '' for a column with a header of its own */
  group: string
  /** one day (or week) of several under a shared header — 20/Dec, 19/Dec… —
   *  which the table heads in the date colour. Not the same as having a
   *  `group`: in a sectioned tab every column sits under its section's band. */
  dated?: boolean
  kind: DisplayColKind
  /** a percentage judged against the row's target — shaded green/red */
  scored?: boolean
  /** a column of a figure with no target (OTFPU): its changes are not coloured
   *  good or bad either */
  plain?: boolean
  /** only in the full ("Lengkap") table; the short one leaves it out — see `Spec.keep` */
  detail?: boolean
}

/** Two column ids whose sum-ratio is a percentage: numerator, denominator. */
export type Ratio = [string, string]

/**
 * One headline figure. The 0730 & 1200 tab carries two; the others carry one.
 *
 * Every period is a ratio of two counts, so the figure can be recomputed for any
 * subset of rows — one agent, or whatever the filters leave — and stay exactly
 * the number the workbook would print for that subset.
 */
export interface DisplayKpi {
  id: string
  label: string
  zh: string
  /** column ids of the per-row percentages, for the table and the rankings */
  day: string
  prev?: string
  prev2?: string
  delta?: string
  month?: string
  week?: string
  weekPrev?: string
  weekDelta?: string
  /** the counts behind them */
  dayRatio: Ratio
  prevRatio?: Ratio
  monthRatio?: Ratio
  weekRatio?: Ratio
  weekPrevRatio?: Ratio
  /**
   * Fewest due a site needs to enter the best / worst rankings on this figure,
   * when it differs from the report's default. TPTW Retur needs one: returns
   * run around 1% of normal volume (median about 66 per site), so the
   * report-wide 200 left only a handful of sites rankable.
   */
  minDue?: number
  /**
   * Column id of this figure's own Target column, for tabs that state a target
   * per figure — Display TPTW has one in each section (Retur, Normal,
   * Keseluruhan). Without it every figure would be judged on the tab's first
   * Target column, which in TPTW is Retur's.
   */
  targetCol?: string
  /** this figure's target in percent: as the TOTAL row states it (filled by the
   *  parse), or set in the spec, without a `targetCol`, to overrule the sheet */
  target?: number | null
  /**
   * A figure the sheet reports without a target — OTFPU, whose Target column
   * reads "-". Its card shows the figure and the trend but judges nothing, and
   * it cannot be picked to drive the status column or the rankings.
   */
  info?: boolean
}

export interface DisplayRow {
  key: string
  /** Latin part of the Agent column — `JAKARTA雅加达` → `JAKARTA` */
  agent: string
  rm: string
  /**
   * The site's supervisor. The Display tabs do not carry one — it comes from the
   * SPV column on `Display ALL DP` (the `Fr&Ag` tab in files before 5 November)
   * by way of the DP rows, see `attachDpInfo`. `''` when no DP row names one.
   */
  spv: string
  /**
   * The site's Jenis Layanan (Pickup Delivery / Pickup / Tutup …). Not in the
   * Display tabs either — joined from the DP rows like `spv`, see
   * `attachDpInfo`. `''` when no DP row matches.
   */
  service: DpKind
  dp: string
  /** the site's own code (JKT41W); `''` when the tab has no Kode DP column */
  code: string
  /** percent, e.g. 90 */
  target: number | null
  /** by column id; pct and delta columns in percent (0.9262 → 92.62) */
  vals: Record<string, number | null>
}

export interface DisplayReport {
  id: DisplayId
  sheet: string
  /** short name for the rail and the band */
  label: string
  zh: string
  /** the report's own title, as written in A1 minus the date */
  title: string
  date: Date | null
  /** the target the TOTAL row states, in percent */
  target: number | null
  /** the headline is a rate to keep *under* the target (Retur), not over it */
  lowerBetter: boolean
  /** a pickup figure (OTPU): delivery-only sites have nothing to rank on it,
   *  pickup-only sites do — the reverse of every other tab */
  pickup: boolean
  /** the table: the sheet's visible columns, in order, and the bands over them */
  groups: DisplayGroup[]
  cols: DisplayCol[]
  kpis: DisplayKpi[]
  rows: DisplayRow[]
}

/* ------------------------------------------------------------ recognition */

/**
 * Which report a tab is, by name.
 *
 * By name only, the same test as `isDisplaySheet` in `lib/jnt.ts`, which keeps
 * these tabs out of the DP parser — change one and change the other.
 */
export function displayIdOf(sheetName: string): DisplayId | null {
  const n = sheetName.toLowerCase()
  if (!/^\s*display\b/.test(n)) return null
  /* first: "Display E-Manifest Retur" would otherwise be taken for "Display
     Retur", and the real Retur page would lose its place to it */
  if (/manifest/.test(n)) return /retur/.test(n) ? 'emretur' : 'empu'
  if (/absen/.test(n)) return 'absensi'
  if (/730|1200/.test(n)) return 'ttd730'
  if (/ritase/.test(n)) return 'ritase'
  /* before Retur: the TPTW tab's sections include a "TPTW Retur" */
  if (/tptw/.test(n)) return 'tptw'
  if (/otpu/.test(n)) return 'otpu'
  if (/retur/.test(n)) return 'retur'
  return null
}

/* ------------------------------------------------------------ the specs */

/**
 * How to find a column.
 *
 * `one` — a single-column header, the `nth` time that exact text appears.
 * `grp` — a header merged across several columns (one per day or week), and
 *         `at` picks the column inside it: 0 is the newest.
 *
 * Header text is compared after stripping the Mandarin line and any dates, so
 * "总人数\nTotal Orang\n22/09/2026" is `total orang`, occurrence 1.
 */
type Find = ({ one: string; nth?: number } | { grp: string; nth?: number; at: number }) & {
  /** where to look when this header is not found — a column the sheet has since renamed */
  alt?: Find
}

/**
 * A figure the headline arithmetic needs, by id — found whether or not the
 * sheet shows it. What the *table* shows is read from the sheet itself.
 */
interface ColSpec { id: string; kind: DisplayColKind; find: Find }

/** A count the sheet does not carry, made from two it does: `from[0] - from[1]`. */
interface DeriveSpec { id: string; from: [string, string] }

interface Spec {
  label: string
  zh: string
  cols: ColSpec[]
  derive?: DeriveSpec[]
  kpis: DisplayKpi[]
  /**
   * Counts that stay in the short ("Ringkas") table.
   *
   * The short table is every percentage and every change, plus the day's due of
   * each headline figure — what the sheets themselves showed until 6 December,
   * when their working columns were unhidden. The other counts are detail, for
   * the full table. Absensi always showed a few more of its counts; they are
   * named here.
   */
  keep?: string[]
  lowerBetter?: boolean
  /** see `DisplayReport.pickup` */
  pickup?: boolean
  /**
   * The header has a section row above the column row: a band merged across
   * every column of one figure ("TPTW Retur", "TPTW Normal", "TPTW Keseluruhan"),
   * under which the same column names repeat. The column row is then the one
   * *below* the row naming "Nama DP", and in the table each section becomes the
   * band over its columns.
   */
  sectioned?: boolean
}

/**
 * One section of Display TPTW. All three carry the same columns in the same
 * order, so the `k`-th section's copy of a column is found by occurrence: a
 * heading written once per section is occurrence `k`; the H-1 and weekly
 * counts, written twice per section, are `2k` and `2k + 1`; and "Kirim Tepat
 * Waktu", written for the day, H-1 and H-2, starts at `3k`.
 *
 * The day's figure is the day's on-time count over "Seharusnya Kirim H-1" —
 * the parcels due to be handed over that day.
 */
function tptwSection(k: number, p: string, band: string): ColSpec[] {
  return [
    { id: `${p}_due`, kind: 'int', find: { one: 'seharusnya kirim h-1', nth: k } },
    /* each section states its own target — Retur's need not be Normal's */
    { id: `${p}_tgt`, kind: 'pct', find: { one: 'target', nth: k } },
    { id: `${p}_ok`, kind: 'int', find: { one: 'kirim tepat waktu', nth: 3 * k } },
    { id: `${p}_pct`, kind: 'pct', find: { grp: band, at: 0 } },
    { id: `${p}_delta`, kind: 'delta', find: { one: 'perbandingan h-1', nth: k } },
    { id: `${p}_t1`, kind: 'pct', find: { grp: band, at: 1 } },
    { id: `${p}_t2`, kind: 'pct', find: { grp: band, at: 2 } },
    { id: `${p}_mdue`, kind: 'int', find: { one: 'seharusnya kirim bulanan', nth: k } },
    { id: `${p}_mok`, kind: 'int', find: { one: 'kirim tepat waktu bulanan', nth: k } },
    { id: `${p}_mpct`, kind: 'pct', find: { one: 'persentase bulanan', nth: k } },
    { id: `${p}_wpct`, kind: 'pct', find: { grp: 'persentase mingguan', nth: k, at: 0 } },
    { id: `${p}_wprev`, kind: 'pct', find: { grp: 'persentase mingguan', nth: k, at: 1 } },
    { id: `${p}_wdelta`, kind: 'delta', find: { one: 'perbandingan mingguan', nth: k } },
    /* counts behind H-1 and the two weeks, for recomputing a subset */
    { id: `${p}_pdue`, kind: 'int', find: { one: 'seharusnya kirim', nth: 2 * k } },
    { id: `${p}_pok`, kind: 'int', find: { one: 'kirim tepat waktu', nth: 3 * k + 1 } },
    { id: `${p}_wdue`, kind: 'int', find: { one: 'seharusnya kirim mingguan', nth: 2 * k } },
    { id: `${p}_wok`, kind: 'int', find: { one: 'kirim tepat waktu mingguan', nth: 2 * k } },
    { id: `${p}_wpdue`, kind: 'int', find: { one: 'seharusnya kirim mingguan', nth: 2 * k + 1 } },
    { id: `${p}_wpok`, kind: 'int', find: { one: 'kirim tepat waktu mingguan', nth: 2 * k + 1 } },
  ]
}

/**
 * One section of Display OTPU, laid out like a TPTW section: the day's on-time
 * count over "Total Order H-1". Its two sections name their counts differently
 * ("Ontime Pickup", "Ontime Gagal Pickup"), so only the columns both share —
 * Total Order, Target, Persentase, Perbandingan — are found by section
 * occurrence `k`.
 */
function otpuSection(k: number, p: string, band: string, ok: string): ColSpec[] {
  return [
    { id: `${p}_due`, kind: 'int', find: { one: 'total order h-1', nth: k } },
    { id: `${p}_tgt`, kind: 'pct', find: { one: 'target', nth: k } },
    { id: `${p}_ok`, kind: 'int', find: { one: ok } },
    { id: `${p}_pct`, kind: 'pct', find: { grp: band, at: 0 } },
    { id: `${p}_delta`, kind: 'delta', find: { one: 'perbandingan h-1', nth: k } },
    { id: `${p}_t1`, kind: 'pct', find: { grp: band, at: 1 } },
    { id: `${p}_t2`, kind: 'pct', find: { grp: band, at: 2 } },
    { id: `${p}_mdue`, kind: 'int', find: { one: 'total order bulanan', nth: k } },
    { id: `${p}_mok`, kind: 'int', find: { one: `${ok} bulanan` } },
    { id: `${p}_mpct`, kind: 'pct', find: { one: 'persentase bulanan', nth: k } },
    { id: `${p}_wpct`, kind: 'pct', find: { grp: 'persentase mingguan', nth: k, at: 0 } },
    { id: `${p}_wprev`, kind: 'pct', find: { grp: 'persentase mingguan', nth: k, at: 1 } },
    { id: `${p}_wdelta`, kind: 'delta', find: { one: 'perbandingan mingguan', nth: k } },
    { id: `${p}_pdue`, kind: 'int', find: { one: 'total order', nth: 2 * k } },
    { id: `${p}_pok`, kind: 'int', find: { one: ok, nth: 1 } },
    { id: `${p}_wdue`, kind: 'int', find: { one: 'total order mingguan', nth: 2 * k } },
    { id: `${p}_wok`, kind: 'int', find: { one: `${ok} mingguan`, nth: 0 } },
    { id: `${p}_wpdue`, kind: 'int', find: { one: 'total order mingguan', nth: 2 * k + 1 } },
    { id: `${p}_wpok`, kind: 'int', find: { one: `${ok} mingguan`, nth: 1 } },
  ]
}

/**
 * One section of the E-Manifest tabs (from 20 December 2026), laid out like an
 * OTPU section: the day's count over the day's total, under a band of three
 * dated percentages. Each section names its two counts in its own words —
 * "Total Success Pickup" / "Total Penggunaan Manifest", "Total Foto Manifest" /
 * "Foto Valid" — except on the Retur tab, where both sections count over
 * "Total TTD Retur"; `dn` is which copy of the total this section's is.
 */
/**
 * `due` and `ok` may each be a pair: the header as the sheet first named it,
 * then a later name to look for when that one is gone (the POFP counts became
 * "Total Manifest POFP" and "Manifest Valid" on 21 December).
 */
function emSection(
  k: number, p: string, band: string, due: string | [string, string], ok: string | [string, string], dn = 0,
): ColSpec[] {
  const one = (name: string | [string, string], suffix: string, nth?: number): Find => {
    const [a, b] = typeof name === 'string' ? [name, null] : name
    const f = { one: `${a}${suffix}`, nth }
    return b ? { ...f, alt: { one: `${b}${suffix}`, nth } } : f
  }
  return [
    { id: `${p}_due`, kind: 'int', find: one(due, ' h-1', dn) },
    { id: `${p}_tgt`, kind: 'pct', find: { one: 'target', nth: k } },
    { id: `${p}_ok`, kind: 'int', find: one(ok, '') },
    { id: `${p}_pct`, kind: 'pct', find: { grp: band, at: 0 } },
    { id: `${p}_delta`, kind: 'delta', find: { one: 'perbandingan h-1', nth: k } },
    { id: `${p}_t1`, kind: 'pct', find: { grp: band, at: 1 } },
    { id: `${p}_t2`, kind: 'pct', find: { grp: band, at: 2 } },
    { id: `${p}_mdue`, kind: 'int', find: one(due, ' bulanan', dn) },
    { id: `${p}_mok`, kind: 'int', find: one(ok, ' bulanan') },
    { id: `${p}_mpct`, kind: 'pct', find: { one: 'persentase bulanan', nth: k } },
    { id: `${p}_wpct`, kind: 'pct', find: { grp: 'persentase mingguan', nth: k, at: 0 } },
    { id: `${p}_wprev`, kind: 'pct', find: { grp: 'persentase mingguan', nth: k, at: 1 } },
    { id: `${p}_wdelta`, kind: 'delta', find: { one: 'perbandingan mingguan', nth: k } },
    { id: `${p}_pdue`, kind: 'int', find: one(due, '', 2 * dn) },
    { id: `${p}_pok`, kind: 'int', find: one(ok, '', 1) },
    { id: `${p}_wdue`, kind: 'int', find: one(due, ' mingguan', 2 * dn) },
    { id: `${p}_wok`, kind: 'int', find: one(ok, ' mingguan', 0) },
    { id: `${p}_wpdue`, kind: 'int', find: one(due, ' mingguan', 2 * dn + 1) },
    { id: `${p}_wpok`, kind: 'int', find: one(ok, ' mingguan', 1) },
  ]
}

/** The headline figure of one section, from the columns `tptwSection`,
 *  `otpuSection` or `emSection` finds. */
function sectionKpi(p: string, id: string, label: string, zh: string, minDue?: number): DisplayKpi {
  return {
    id, label, zh, minDue, targetCol: `${p}_tgt`,
    day: `${p}_pct`, prev: `${p}_t1`, prev2: `${p}_t2`, delta: `${p}_delta`, month: `${p}_mpct`,
    week: `${p}_wpct`, weekPrev: `${p}_wprev`, weekDelta: `${p}_wdelta`,
    dayRatio: [`${p}_ok`, `${p}_due`], prevRatio: [`${p}_pok`, `${p}_pdue`],
    monthRatio: [`${p}_mok`, `${p}_mdue`], weekRatio: [`${p}_wok`, `${p}_wdue`],
    weekPrevRatio: [`${p}_wpok`, `${p}_wpdue`],
  }
}

const SPECS: Record<DisplayId, Spec> = {
  absensi: {
    label: 'Absensi Tepat Waktu',
    zh: '打卡准点率',
    cols: [
      { id: 'd_total', kind: 'int', find: { one: 'total orang' } },
      { id: 'd_absen', kind: 'int', find: { one: 'jumlah yang absensi' } },
      { id: 'd_ontime', kind: 'int', find: { one: 'jumlah absensi tepat waktu' } },
      { id: 'd_pabs', kind: 'pct', find: { grp: 'persentase absensi', at: 0 } },
      { id: 'd_pct', kind: 'pct', find: { grp: 'persentase absensi tepat waktu', at: 0 } },
      { id: 'd_delta', kind: 'delta', find: { one: 'perbandingan h-1' } },
      { id: 't_1', kind: 'pct', find: { grp: 'persentase absensi tepat waktu', at: 1 } },
      { id: 't_2', kind: 'pct', find: { grp: 'persentase absensi tepat waktu', at: 2 } },
      { id: 'm_total', kind: 'int', find: { one: 'total orang bulanan' } },
      { id: 'm_ontime', kind: 'int', find: { one: 'jumlah absensi tepat waktu bulanan' } },
      { id: 'm_pct', kind: 'pct', find: { one: 'persentase bulanan' } },
      { id: 'w_pct', kind: 'pct', find: { grp: 'persentase mingguan absensi tepat waktu', at: 0 } },
      { id: 'w_prev', kind: 'pct', find: { grp: 'persentase mingguan absensi tepat waktu', at: 1 } },
      { id: 'w_delta', kind: 'delta', find: { one: 'perbandingan mingguan' } },
      /* counts behind H-1 and the two weeks, for recomputing a subset */
      { id: 'p_total', kind: 'int', find: { one: 'total orang', nth: 1 } },
      { id: 'p_ontime', kind: 'int', find: { one: 'jumlah absensi tepat waktu', nth: 1 } },
      { id: 'p2_ontime', kind: 'int', find: { one: 'jumlah absensi tepat waktu', nth: 2 } },
      { id: 'w_total', kind: 'int', find: { one: 'total orang mingguan', nth: 0 } },
      { id: 'w_ontime', kind: 'int', find: { one: 'jumlah absensi tepat waktu', nth: 3 } },
      { id: 'wp_total', kind: 'int', find: { one: 'total orang mingguan', nth: 1 } },
      { id: 'wp_ontime', kind: 'int', find: { one: 'jumlah absensi tepat waktu', nth: 4 } },
    ],
    keep: ['d_absen', 'd_ontime', 'p_ontime', 'p2_ontime', 'm_total', 'm_ontime'],
    kpis: [{
      id: 'ontime', label: 'Absensi Tepat Waktu', zh: '打卡准点率',
      day: 'd_pct', prev: 't_1', prev2: 't_2', delta: 'd_delta', month: 'm_pct',
      week: 'w_pct', weekPrev: 'w_prev', weekDelta: 'w_delta',
      dayRatio: ['d_ontime', 'd_total'], prevRatio: ['p_ontime', 'p_total'],
      monthRatio: ['m_ontime', 'm_total'], weekRatio: ['w_ontime', 'w_total'],
      weekPrevRatio: ['wp_ontime', 'wp_total'],
    }],
  },

  ttd730: {
    label: '0730 & TTD 1200',
    zh: '出仓率 & 签收率',
    cols: [
      { id: 'd_rit1', kind: 'int', find: { one: 'seharusnya ttd rit-1' } },
      /* Headed "Persentase Keluar Gudang 0730" in the file, but it is the count —
         the percentage is the merged group of the same name further right. */
      { id: 'd_0730n', kind: 'int', find: { one: 'persentase keluar gudang 0730' } },
      { id: 'd_1200n', kind: 'int', find: { one: 'ttd sebelum 1200' } },
      { id: 'd_0730', kind: 'pct', find: { grp: 'persentase keluar gudang 0730', at: 0 } },
      { id: 'd_0730d', kind: 'delta', find: { one: 'perbandingan h-1', nth: 0 } },
      { id: 'd_1200', kind: 'pct', find: { grp: 'ttd sebelum 1200', at: 0 } },
      { id: 'd_1200d', kind: 'delta', find: { one: 'perbandingan h-1', nth: 1 } },
      { id: 't0730_1', kind: 'pct', find: { grp: 'persentase keluar gudang 0730', at: 1 } },
      { id: 't0730_2', kind: 'pct', find: { grp: 'persentase keluar gudang 0730', at: 2 } },
      { id: 't1200_1', kind: 'pct', find: { grp: 'ttd sebelum 1200', at: 1 } },
      { id: 't1200_2', kind: 'pct', find: { grp: 'ttd sebelum 1200', at: 2 } },
      { id: 'm_rit1', kind: 'int', find: { one: 'seharusnya ttd rit-1 bulanan' } },
      { id: 'm_0730n', kind: 'int', find: { one: 'persentase keluar gudang 0730 bulanan' } },
      /* "Persentase Bulanan 0730" from 28 September, since written "… 730"; before
         that the two monthly columns were both "Persentase Bulanan", told apart
         by position */
      {
        id: 'm_0730', kind: 'pct',
        find: { one: 'persentase bulanan 0730', alt: { one: 'persentase bulanan 730', alt: { one: 'persentase bulanan', nth: 0 } } },
      },
      { id: 'm_1200n', kind: 'int', find: { one: 'ttd sebelum 1200 bulanan' } },
      { id: 'm_1200', kind: 'pct', find: { one: 'persentase bulanan 1200', alt: { one: 'persentase bulanan', nth: 1 } } },
      { id: 'w_1200', kind: 'pct', find: { grp: 'persentase mingguan ttd 1200', at: 0 } },
      { id: 'w_1200p', kind: 'pct', find: { grp: 'persentase mingguan ttd 1200', at: 1 } },
      { id: 'w_delta', kind: 'delta', find: { one: 'perbandingan mingguan' } },
      { id: 'p_rit1', kind: 'int', find: { one: 'seharusnya ttd rit-1', nth: 1 } },
      { id: 'p_0730n', kind: 'int', find: { one: 'persentase keluar gudang 0730', nth: 1 } },
      { id: 'p_1200n', kind: 'int', find: { one: 'ttd sebelum 1200', nth: 1 } },
      { id: 'w_rit1', kind: 'int', find: { one: 'seharusnya ttd rit-1 mingguan', nth: 0 } },
      { id: 'w_1200n', kind: 'int', find: { one: 'ttd sebelum 1200 mingguan', nth: 0 } },
      { id: 'wp_rit1', kind: 'int', find: { one: 'seharusnya ttd rit-1 mingguan', nth: 1 } },
      { id: 'wp_1200n', kind: 'int', find: { one: 'ttd sebelum 1200 mingguan', nth: 1 } },
      /* The weekly 0730, from 3 November. This week's count is headed "Hitung
         Deliv Mingguan 0730", last week's "Keluar Gudang 0730 Mingguan"; both
         are over the same weekly Rit-1 due as the 1200 figure. */
      { id: 'w_0730', kind: 'pct', find: { grp: 'persentase mingguan keluar gudang 0730', at: 0 } },
      { id: 'w_0730p', kind: 'pct', find: { grp: 'persentase mingguan keluar gudang 0730', at: 1 } },
      { id: 'w_0730d', kind: 'delta', find: { one: 'perbandingan mingguan', nth: 1 } },
      { id: 'w_0730n', kind: 'int', find: { one: 'hitung deliv mingguan 0730' } },
      { id: 'wp_0730n', kind: 'int', find: { one: 'keluar gudang 0730 mingguan' } },
    ],
    kpis: [
      {
        id: '0730', label: 'Keluar Gudang 07:30', zh: '0730出仓率',
        day: 'd_0730', prev: 't0730_1', prev2: 't0730_2', delta: 'd_0730d', month: 'm_0730',
        week: 'w_0730', weekPrev: 'w_0730p', weekDelta: 'w_0730d',
        dayRatio: ['d_0730n', 'd_rit1'], prevRatio: ['p_0730n', 'p_rit1'],
        monthRatio: ['m_0730n', 'm_rit1'], weekRatio: ['w_0730n', 'w_rit1'],
        weekPrevRatio: ['wp_0730n', 'wp_rit1'],
      },
      {
        id: '1200', label: 'TTD Sebelum 12:00', zh: '1200签收率',
        day: 'd_1200', prev: 't1200_1', prev2: 't1200_2', delta: 'd_1200d', month: 'm_1200',
        week: 'w_1200', weekPrev: 'w_1200p', weekDelta: 'w_delta',
        dayRatio: ['d_1200n', 'd_rit1'], prevRatio: ['p_1200n', 'p_rit1'],
        monthRatio: ['m_1200n', 'm_rit1'], weekRatio: ['w_1200n', 'w_rit1'],
        weekPrevRatio: ['wp_1200n', 'wp_rit1'],
      },
    ],
  },

  ritase: {
    label: 'TTD All Ritase',
    zh: '全天签收率',
    cols: [
      { id: 'd_due', kind: 'int', find: { one: 'seharusnya ttd h-1' } },
      { id: 'd_done', kind: 'int', find: { one: 'ttd sebelum 2359' } },
      { id: 'd_open', kind: 'int', find: { one: 'belum ttd' } },
      { id: 'd_pct', kind: 'pct', find: { grp: 'persentase ttd all ritase', at: 0 } },
      { id: 'd_delta', kind: 'delta', find: { one: 'perbandingan h-1' } },
      { id: 't_1', kind: 'pct', find: { grp: 'persentase ttd all ritase', at: 1 } },
      { id: 't_2', kind: 'pct', find: { grp: 'persentase ttd all ritase', at: 2 } },
      { id: 'm_due', kind: 'int', find: { one: 'seharusnya ttd bulanan' } },
      { id: 'm_done', kind: 'int', find: { one: 'ttd bulanan' } },
      { id: 'm_open', kind: 'int', find: { one: 'belum ttd bulanan' } },
      { id: 'm_pct', kind: 'pct', find: { one: 'persentase bulanan' } },
      { id: 'w_pct', kind: 'pct', find: { grp: 'persentase mingguan ttd all ritase', at: 0 } },
      { id: 'w_prev', kind: 'pct', find: { grp: 'persentase mingguan ttd all ritase', at: 1 } },
      { id: 'w_delta', kind: 'delta', find: { one: 'perbandingan mingguan' } },
      { id: 'p_due', kind: 'int', find: { one: 'seharusnya ttd', nth: 0 } },
      { id: 'p_done', kind: 'int', find: { one: 'ttd sebelum 2359', nth: 1 } },
      { id: 'w_due', kind: 'int', find: { one: 'seharusnya ttd mingguan', nth: 0 } },
      { id: 'w_done', kind: 'int', find: { one: 'ttd mingguan', nth: 0 } },
      { id: 'wp_due', kind: 'int', find: { one: 'seharusnya ttd mingguan', nth: 1 } },
      { id: 'wp_done', kind: 'int', find: { one: 'ttd mingguan', nth: 1 } },
    ],
    kpis: [{
      id: 'ttd', label: 'TTD All Ritase', zh: '全天签收率',
      day: 'd_pct', prev: 't_1', prev2: 't_2', delta: 'd_delta', month: 'm_pct',
      week: 'w_pct', weekPrev: 'w_prev', weekDelta: 'w_delta',
      dayRatio: ['d_done', 'd_due'], prevRatio: ['p_done', 'p_due'],
      monthRatio: ['m_done', 'm_due'], weekRatio: ['w_done', 'w_due'],
      weekPrevRatio: ['wp_done', 'wp_due'],
    }],
  },

  /* Retur = regist − void, and %Retur = Retur ÷ Total Delivery, for every
     period — the sheet's own "Logic" note. The target is a ceiling. */
  retur: {
    label: 'Retur',
    zh: '退件率',
    lowerBetter: true,
    cols: [
      { id: 'd_deliv', kind: 'int', find: { one: 'total delivery' } },
      { id: 'd_reg', kind: 'int', find: { one: 'jumlah regist retur' } },
      { id: 'd_void', kind: 'int', find: { one: 'jumlah void retur' } },
      { id: 'd_pct', kind: 'pct', find: { grp: '%retur', at: 0 } },
      { id: 't_1', kind: 'pct', find: { grp: '%retur', at: 1 } },
      { id: 't_2', kind: 'pct', find: { grp: '%retur', at: 2 } },
      { id: 'd_delta', kind: 'delta', find: { one: 'perbandingan h-1' } },
      { id: 'p_deliv', kind: 'int', find: { one: 'total delivery', nth: 1 } },
      { id: 'p_reg', kind: 'int', find: { one: 'jumlah regist retur', nth: 1 } },
      { id: 'p_void', kind: 'int', find: { one: 'jumlah void retur', nth: 1 } },
      /* H-2's counts — the third point of the Pencapaian RM trend */
      { id: 'p2_deliv', kind: 'int', find: { one: 'total delivery', nth: 2 } },
      { id: 'p2_reg', kind: 'int', find: { one: 'jumlah regist retur', nth: 2 } },
      { id: 'p2_void', kind: 'int', find: { one: 'jumlah void retur', nth: 2 } },
      { id: 'm_deliv', kind: 'int', find: { one: 'total delivery bulanan' } },
      { id: 'm_reg', kind: 'int', find: { one: 'jumlah regist retur bulanan' } },
      { id: 'm_void', kind: 'int', find: { one: 'jumlah void retur bulanan' } },
      { id: 'm_pct', kind: 'pct', find: { one: '%retur bulanan' } },
      { id: 'w_pct', kind: 'pct', find: { grp: 'persentase mingguan', at: 0 } },
      { id: 'w_prev', kind: 'pct', find: { grp: 'persentase mingguan', at: 1 } },
      { id: 'w_delta', kind: 'delta', find: { one: 'perbandingan mingguan' } },
      { id: 'w_deliv', kind: 'int', find: { one: 'total delivery mingguan', nth: 0 } },
      { id: 'w_reg', kind: 'int', find: { one: 'jumlah regist retur mingguan', nth: 0 } },
      { id: 'w_void', kind: 'int', find: { one: 'jumlah void retur mingguan', nth: 0 } },
      { id: 'wp_deliv', kind: 'int', find: { one: 'total delivery mingguan', nth: 1 } },
      { id: 'wp_reg', kind: 'int', find: { one: 'jumlah regist retur mingguan', nth: 1 } },
      { id: 'wp_void', kind: 'int', find: { one: 'jumlah void retur mingguan', nth: 1 } },
    ],
    derive: [
      { id: 'd_ret', from: ['d_reg', 'd_void'] },
      { id: 'p_ret', from: ['p_reg', 'p_void'] },
      { id: 'p2_ret', from: ['p2_reg', 'p2_void'] },
      { id: 'm_ret', from: ['m_reg', 'm_void'] },
      { id: 'w_ret', from: ['w_reg', 'w_void'] },
      { id: 'wp_ret', from: ['wp_reg', 'wp_void'] },
    ],
    kpis: [{
      id: 'retur', label: '%Retur', zh: '退件率',
      day: 'd_pct', prev: 't_1', prev2: 't_2', delta: 'd_delta', month: 'm_pct',
      week: 'w_pct', weekPrev: 'w_prev', weekDelta: 'w_delta',
      dayRatio: ['d_ret', 'd_deliv'], prevRatio: ['p_ret', 'p_deliv'],
      monthRatio: ['m_ret', 'm_deliv'], weekRatio: ['w_ret', 'w_deliv'],
      weekPrevRatio: ['wp_ret', 'wp_deliv'],
    }],
  },

  /* Three figures in one tab — the handover of returns, of normal parcels, and
     of both together. Keseluruhan leads: it is the figure the RM tabs and the
     summary tab carry as TPTW. */
  tptw: {
    label: 'TPTW',
    zh: '交件及时率',
    sectioned: true,
    cols: [
      ...tptwSection(0, 'r', 'tptw retur'),
      ...tptwSection(1, 'n', 'tptw normal'),
      ...tptwSection(2, 'a', 'tptw keseluruhan'),
    ],
    kpis: [
      sectionKpi('a', 'all', 'TPTW Keseluruhan', '全量交件及时率'),
      sectionKpi('n', 'normal', 'TPTW Normal', '正向交件准点率'),
      /* Retur's target is 90%. Its Target column repeats the 98% of the other two
         sections (7 December), so the column is not read. */
      { ...sectionKpi('r', 'retur', 'TPTW Retur', '退件交件及时率', 20), targetCol: undefined, target: 90 },
    ],
  },

  /* TikTok platform pickups. OTPU is the share of the day's orders picked up
     on time, judged on its own Target column. OTFPU is the share whose failed
     pickup was reported on time — the sheet gives it no target ("-"), so it is
     shown, not judged. With the late-without-reason share the two make 100%. */
  otpu: {
    label: 'OTPU TikTok',
    zh: 'TT平台揽收及时率',
    sectioned: true,
    pickup: true,
    cols: [
      ...otpuSection(0, 'o', 'otpu%', 'ontime pickup'),
      ...otpuSection(1, 'f', 'otfpu%', 'ontime gagal pickup'),
    ],
    kpis: [
      sectionKpi('o', 'otpu', 'OTPU Pickup TikTok', 'TT平台揽收成功及时率'),
      { ...sectionKpi('f', 'otfpu', 'OTFPU (Ontime Gagal Pickup)', 'TT平台揽收失败及时率'), targetCol: undefined, info: true },
    ],
  },

  /* E-Manifest for pickups: how many successful pickups went on a manifest,
     how many manifest photos passed, and how many failed-pickup photos (POFP)
     passed — each judged on its own Target column (75%, 70%, 90%). */
  empu: {
    label: 'E-Manifest Pickup',
    zh: '揽收电子交接单',
    sectioned: true,
    pickup: true,
    cols: [
      ...emSection(0, 'u', '% penggunaan', 'total success pickup', 'total penggunaan manifest'),
      ...emSection(1, 'p', '% kelulusan foto', 'total foto manifest', 'foto valid'),
      ...emSection(2, 'g', '% kelulusan pofp', ['total foto pofp', 'total manifest pofp'], ['pofp valid', 'manifest valid']),
    ],
    kpis: [
      sectionKpi('u', 'penggunaan', 'Penggunaan E-Manifest PU', '揽收交接单使用率'),
      /* The day's photo pass rate is valid photos over successful pickups, not
         over manifests (the HQ rule the sheet follows from 21 December — every
         DP/CP's own percentage is worked out that way). The month and the
         weeks stay valid photos over manifests, as the sheet keeps them. */
      {
        ...sectionKpi('p', 'foto', 'Kelulusan Foto Success Pickup', '揽收交接单照片合格率'),
        dayRatio: ['p_ok', 'u_due'], prevRatio: ['p_pok', 'u_pdue'],
      },
      /* failed pickups are few — a median site has tens, not hundreds */
      sectionKpi('g', 'pofp', 'Kelulusan POFP Gagal Pickup', '揽收失败交接单POFP合格率', 20),
    ],
  },

  /* E-Manifest for returns: how many return signatures were taken in the app,
     and how many were scanned inside the manifest's coverage (90% each). */
  emretur: {
    label: 'E-Manifest Retur',
    zh: '退件电子交接单',
    sectioned: true,
    cols: [
      ...emSection(0, 'a', '% pengunaan app', 'total ttd retur', 'ttd pakai app', 0),
      ...emSection(1, 's', '% scan dlm cakupan', 'total ttd retur', 'jml dlm cakupan', 1),
    ],
    kpis: [
      sectionKpi('a', 'app', 'Penggunaan APP TTD Retur', '退件签收APP使用率'),
      sectionKpi('s', 'scan', 'Scan Dlm Cakupan E-Manifest', '退件电子清单范围内扫描率'),
    ],
  },
}

/** Rail order, and the order the pages are numbered in. */
export const DISPLAY_ORDER: DisplayId[] = ['absensi', 'ttd730', 'ritase', 'retur', 'tptw', 'otpu', 'empu', 'emretur']

/* ------------------------------------------------------------ helpers */

/** A line written in Mandarin (CJK punctuation through the unified ideographs). */
const HAS_CJK = new RegExp('[\\u3000-\\u9fff]')

const MONTHS = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec']
const MONTHS_ID: Record<string, number> = { mei: 4, agu: 7, agt: 7, okt: 9, des: 11 }
const SHORT_ID = ['Jan', 'Feb', 'Mar', 'Apr', 'Mei', 'Jun', 'Jul', 'Agu', 'Sep', 'Okt', 'Nov', 'Des']

/** `23 Sep` */
const shortDay = (d: Date) => `${d.getDate()} ${SHORT_ID[d.getMonth()]}`

/** A written-out date in a header — "24 Sep 2026", "18 Sep" — as the Retur tab dates its columns. */
const WORD_DATE = /\b\d{1,2}\s+(?:jan|feb|mar|apr|mei|may|jun|jul|agu|agt|aug|sep|okt|oct|nov|des|dec)[a-z]*\.?(?:\s+\d{4})?\b/gi

/**
 * Header text as the specs name it: no Mandarin, no dates, one line, lower case.
 *
 * Whole Mandarin *lines* are dropped rather than the characters in them — the
 * Mandarin line often opens with Latin ("T-1应签收", "0730出仓率"), and keeping
 * that prefix would make the same figure read differently from tab to tab.
 */
function norm(s: unknown): string {
  return String(s ?? '')
    .split(/\r?\n/)
    .filter((l) => !HAS_CJK.test(l))
    .join(' ')
    .replace(/\d{1,2}\/\d{1,2}\/\d{2,4}/g, ' ')
    .replace(WORD_DATE, ' ')
    .replace(/\s+-\s+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase()
}

/** The date at the end of the A1 title — "… Jawa-Bali 23 Sep 2026". */
function titleDate(title: string): Date | null {
  const m = title.match(/(\d{1,2})\s+([A-Za-z]{3})[a-z]*\.?\s+(\d{4})/)
  if (!m) return null
  const k = m[2].toLowerCase()
  const mi = MONTHS.indexOf(k) >= 0 ? MONTHS.indexOf(k) : MONTHS_ID[k]
  if (mi == null) return null
  return new Date(Number(m[3]), mi, Number(m[1]))
}

/** A cell as a number: raw numbers as they are, text with thousands separators
 *  and a trailing % or arrow read the way the sheet prints it. */
function num(cell: XLSX.CellObject | undefined, kind: DisplayColKind): number | null {
  if (!cell || cell.v == null || cell.v === '') return null
  if (typeof cell.v === 'number') return kind === 'int' ? cell.v : cell.v * 100
  const s = String(cell.v).trim()
  const neg = /▼/.test(s) && !/-/.test(s)
  const n = Number(s.replace(/[^\d.-]/g, ''))
  if (!Number.isFinite(n) || !/\d/.test(s)) return null
  const v = /%/.test(s) || kind === 'int' ? n : n * 100
  return neg ? -v : v
}

/* ------------------------------------------------------------ the parse */

interface Head { name: string; c: number; span: number }

export function parseDisplaySheet(id: DisplayId, sheet: string, ws: XLSX.WorkSheet | undefined): DisplayReport | null {
  if (!ws || !ws['!ref']) return null
  const spec = SPECS[id]
  const range = XLSX.utils.decode_range(ws['!ref'])
  const at = (r: number, c: number) => ws[XLSX.utils.encode_cell({ r, c })] as XLSX.CellObject | undefined
  const text = (r: number, c: number) => String(at(r, c)?.v ?? '')

  /* The header row is the one naming "Nama DP" — row 2 in every copy seen so
     far, found rather than assumed so an extra title line does not break it. */
  let top = -1
  for (let r = range.s.r; r <= Math.min(range.e.r, 10) && top < 0; r++) {
    for (let c = range.s.c; c <= Math.min(range.e.c, 6); c++) {
      if (/nama\s*dp/i.test(text(r, c))) { top = r; break }
    }
  }
  if (top < 0) return null

  const merges = ws['!merges'] ?? []
  /* A sectioned tab names its columns one row lower. The identity columns
     (Agent, RM, Nama DP) are merged down from the section row, so their text
     stays up there. */
  const hr = spec.sectioned ? top + 1 : top
  const sections = spec.sectioned
    ? merges.filter((x) => x.s.r === top && x.e.r === top && x.e.c > x.s.c && text(top, x.s.c).trim())
    : []
  const sectionAt = (c: number) => sections.find((x) => x.s.c <= c && c <= x.e.c)
  const headText = (c: number) => text(hr, c) || (hr !== top && !sectionAt(c) ? text(top, c) : '')
  const heads: Head[] = []
  for (let c = range.s.c; c <= range.e.c; c++) {
    const raw = headText(c)
    if (!raw.trim()) continue
    const m = merges.find((x) => x.s.r === hr && x.e.r === hr && x.s.c === c)
    const span = m ? m.e.c - m.s.c + 1 : 1
    heads.push({ name: norm(raw), c, span })
  }

  const locate = (f: Find): number | null => {
    let c: number | null
    if ('one' in f) {
      const hits = heads.filter((h) => h.span === 1 && h.name === f.one)
      c = hits[f.nth ?? 0]?.c ?? null
    } else {
      const hits = heads.filter((h) => h.span > 1 && h.name === f.grp)
      const h = hits[f.nth ?? 0]
      c = h && f.at < h.span ? h.c + f.at : null
    }
    return c ?? (f.alt ? locate(f.alt) : null)
  }

  const title = String(at(range.s.r, range.s.c)?.v ?? '')
  const latinTitle = title.split(/\n/).map((l) => l.trim()).find((l) => /[a-z]{4}/i.test(l) && !HAS_CJK.test(l)) ?? ''
  /* The spec's columns are the arithmetic's inputs — found whether or not the
     sheet shows them, since most of the counts are in hidden columns. */
  const colAt = new Map<string, number>()
  const specKind = new Map<string, DisplayColKind>()
  for (const s of spec.cols) {
    const c = locate(s.find)
    if (c == null) continue
    colAt.set(s.id, c)
    specKind.set(s.id, s.kind)
  }

  /*
   * The day the figures are for.
   *
   * The A1 title is typed by hand and is sometimes left over from an earlier
   * day — the 30 September workbook had three tabs still titled "28 Sep 2026"
   * over 30 September figures. The headline column's own date (the newest day
   * under its band, a real Excel date such as "30/Sep") moves with the data, so
   * it wins; the title is only the fallback when that cell is not a date.
   * Text cells are skipped: "30/Sep" typed as text carries no year.
   */
  const dayCol = colAt.get(spec.kpis[0].day)
  const dayHead = dayCol == null ? undefined : at(hr + 1, dayCol)
  const headDate = dayHead && typeof dayHead.v !== 'string'
    ? cellDate({ v: dayHead.v, z: String(dayHead.z ?? '') })
    : null
  const date = headDate ?? titleDate(latinTitle)
  const day = (back: number) => {
    if (!date) return back ? `H-${back}` : 'Hari ini'
    const d = new Date(date)
    d.setDate(d.getDate() - back)
    return shortDay(d)
  }
  const derived = (spec.derive ?? []).filter((d) => colAt.has(d.from[0]) && colAt.has(d.from[1]))
  const derivedIds = new Set(derived.map((d) => d.id))

  /* A figure is kept only if everything it is made of was found. */
  const found = (id: string) => colAt.has(id) || derivedIds.has(id)
  const has = (id?: string) => !id || found(id)
  const hasR = (r?: Ratio) => !r || (found(r[0]) && found(r[1]))
  const kpis: DisplayKpi[] = []
  for (const k of spec.kpis) {
    if (!has(k.day) || !hasR(k.dayRatio)) continue
    kpis.push({
      ...k,
      prev: has(k.prev) ? k.prev : undefined,
      prev2: has(k.prev2) ? k.prev2 : undefined,
      delta: has(k.delta) ? k.delta : undefined,
      month: has(k.month) ? k.month : undefined,
      week: has(k.week) ? k.week : undefined,
      weekPrev: has(k.weekPrev) ? k.weekPrev : undefined,
      weekDelta: has(k.weekDelta) ? k.weekDelta : undefined,
      prevRatio: hasR(k.prevRatio) ? k.prevRatio : undefined,
      monthRatio: hasR(k.monthRatio) ? k.monthRatio : undefined,
      weekRatio: hasR(k.weekRatio) ? k.weekRatio : undefined,
      weekPrevRatio: hasR(k.weekPrevRatio) ? k.weekPrevRatio : undefined,
      targetCol: k.targetCol && found(k.targetCol) ? k.targetCol : undefined,
    })
  }
  if (!kpis.length) return null

  /* The identity columns, by header — Agent, RM, Nama DP. */
  const idCol = (re: RegExp) => heads.find((h) => re.test(h.name))?.c ?? null
  const cAgent = idCol(/^agent$/)
  const cRm = idCol(/^rm$/)
  /*
   * The site's name and its own code ("网点代码 Kode DP", from 28 September).
   *
   * Both are found on the raw header text, not the cleaned `name`: the code's
   * header is one line mixing Mandarin and Latin, and the clean-up drops any
   * line with Mandarin in it, so it came out empty. And "Display 730 & 1200"
   * heads *both* columns "网点名称 Nama DP" — the first holds the codes
   * (JKT41W), the second the names — so when "Nama DP" appears twice the last
   * one is the name and the one before it is the code.
   */
  const rawAt = (c: number) => headText(c)
  const nameHeads = heads.filter((h) => /nama\s*dp/i.test(rawAt(h.c)))
  const cDp = nameHeads.length ? nameHeads[nameHeads.length - 1].c : null
  const cCode = heads.find((h) => /kode\s*dp|网点代码|网点编码/i.test(rawAt(h.c)))?.c
    ?? (nameHeads.length > 1 ? nameHeads[nameHeads.length - 2].c : null)
  const cTarget = idCol(/^target$/)
  if (cDp == null) return null

  /*
   * The table: exactly the columns the sheet shows, in the sheet's order, under
   * the sheet's own headers.
   *
   * Hidden columns (`!cols[i].hidden`, which SheetJS only fills when the sheet
   * is read with `cellStyles`) are the ones the report's author chose not to
   * show, and are left out altogether. Of those that remain, the raw counts are
   * marked `detail`: the page's short table skips them, its full table does not.
   * A header merged across several columns becomes a band over them, with
   * each column named by the line beneath it (the date), as in the sheet.
   */
  const hidden = new Set<number>()
  ;(ws['!cols'] ?? []).forEach((ci, i) => { if (ci?.hidden) hidden.add(i) })
  const idAt = new Map<number, string>()
  for (const [sid, c] of colAt) if (!idAt.has(c)) idAt.set(c, sid)
  const lines = (raw: string) => raw.split(/\r?\n/).map((l) => l.trim()).filter(Boolean)
  const latinOf = (raw: string) => lines(raw).filter((l) => !HAS_CJK.test(l)).join(' ')
  const zhOf = (raw: string) => lines(raw).filter((l) => HAS_CJK.test(l)).join(' ')
  /* every Target column stays out of the table, not only the first */
  const targetCols = heads.filter((h) => h.name === 'target').map((h) => h.c)
  /* "Status RM Dihitung / Tidak Dihitung" is a text flag, not a figure — left out of the table */
  const cRmStatus = idCol(/^status rm\b/)
  const skip = new Set([cAgent, cRm, cDp, cCode, cTarget, cRmStatus, ...targetCols].filter((c): c is number => c != null))

  /* How a column prints, from its number format in the first rows that have one.
     Empty cells do not count: the blank row under TOTAL is formatted 0.00% all
     the way across, and on the Retur tab it turned plain counts (Void, TTD) into
     percentages. */
  const kindAt = (c: number, name: string): DisplayColKind => {
    for (let r = hr + 2; r <= Math.min(range.e.r, hr + 40); r++) {
      const cell = at(r, c)
      const z = String(cell?.z ?? '')
      if (cell?.v == null || cell.v === '' || !z || z === 'General') continue
      if (/▲|▼/.test(z)) return 'delta'
      return z.includes('%') ? 'pct' : 'int'
    }
    return /perbandingan/.test(name) ? 'delta' : 'int'
  }

  const keep = new Set([...(spec.keep ?? []), ...kpis.map((k) => k.dayRatio[1])])
  const cols: DisplayCol[] = []
  const groups: DisplayGroup[] = []
  for (const h of heads) {
    const raw = headText(h.c)
    /* In a sectioned tab every column of a section sits under that section's
       band, the one-column ones included — the section is what tells its
       "Persentase Bulanan" from the other two. */
    const sec = sectionAt(h.c)
    const group = sec ? `s${sec.s.c}` : h.span > 1 ? `g${h.c}` : ''
    const groupRaw = sec ? text(top, sec.s.c) : raw
    /* `w`, the text as Excel prints it: some of these are real dates, and their
       value is a serial number (46288) rather than "23/Sep". */
    const subs = Array.from({ length: h.span }, (_, i) => {
      const cell = at(hr + 1, h.c + i)
      return cellText(cell).trim()
    })
    /* One copy of the 0730 tab dates its three days 23/Sep, 22/Sep, 22/Sep. A
       repeated date is a typo in the sheet, so the days are counted back from
       the report's own date instead. */
    if (h.span > 1 && new Set(subs).size < subs.length && subs.every((s) => /\d/.test(s))) {
      subs.forEach((_, i) => { subs[i] = day(i) })
    }
    for (let i = 0; i < h.span; i++) {
      const c = h.c + i
      if (hidden.has(c) || skip.has(c)) continue
      if (group && !groups.some((g) => g.id === group)) {
        groups.push({ id: group, label: latinOf(groupRaw), zh: zhOf(groupRaw) })
      }
      const kind = kindAt(c, h.name)
      const dated = h.span > 1
      const cid = idAt.get(c) ?? `x${c}`
      cols.push({
        id: cid,
        label: dated ? subs[i] || `Kolom ${i + 1}` : latinOf(raw),
        zh: dated ? undefined : zhOf(raw) || undefined,
        group,
        dated: dated || undefined,
        kind,
        scored: kind === 'pct',
        detail: kind === 'int' && !keep.has(cid),
      })
    }
  }
  /* A figure with no target leaves every column of its section unjudged. */
  const infoGroups = new Set(kpis.filter((k) => k.info).map((k) => cols.find((c) => c.id === k.day)?.group).filter(Boolean))
  for (const col of cols) {
    if (infoGroups.has(col.group)) { col.scored = false; col.plain = true }
  }

  const readAt: [string, number, DisplayColKind][] = [
    ...[...colAt].map(([sid, c]): [string, number, DisplayColKind] => [sid, c, specKind.get(sid) ?? 'int']),
    ...cols.filter((col) => !colAt.has(col.id))
      .map((col): [string, number, DisplayColKind] => [col.id, Number(col.id.slice(1)), col.kind]),
  ]
  const readVals = (r: number) => {
    const vals: Record<string, number | null> = {}
    for (const [vid, c, k] of readAt) vals[vid] = num(at(r, c), k)
    for (const d of derived) {
      const a = vals[d.from[0]], b = vals[d.from[1]]
      vals[d.id] = a == null && b == null ? null : (a ?? 0) - (b ?? 0)
    }
    return vals
  }

  let target: number | null = null
  let totalRow = -1
  const rows: DisplayRow[] = []
  const seen = new Map<string, number>()
  for (let r = hr + 2; r <= range.e.r; r++) {
    const dp = text(r, cDp).trim()
    const agentRaw = cAgent != null ? text(r, cAgent).trim() : ''
    /* The TOTAL row carries no agent (the 0730 tab writes "AGENT40" where the
       name would be) — it is read only for the target it states. */
    if (!agentRaw) {
      if (target == null && cTarget != null) {
        target = num(at(r, cTarget), 'pct')
        if (target != null) totalRow = r
      }
      continue
    }
    if (!dp) continue
    const agent = latin(agentRaw).trim() || agentRaw
    /* Same name twice in one tab is rare but not impossible; the key must stay
       unique or React will drop a row. */
    const base = `${agent}|${dp}`
    const n = seen.get(base) ?? 0
    seen.set(base, n + 1)
    rows.push({
      key: n ? `${base}#${n}` : base,
      agent,
      /* the sheet writes "-" for a site with no RM; that is no RM, not an RM
         called "-" that would sort to the top of the list */
      rm: cRm != null ? text(r, cRm).trim().replace(/^[-–—\s]+$/, '') : '',
      spv: '',
      service: '',
      dp,
      code: cCode != null ? text(r, cCode).trim() : '',
      target: cTarget != null ? num(at(r, cTarget), 'pct') : null,
      vals: readVals(r),
    })
  }
  /* the sites listed in HIDDEN_DPS (dashboardSettings.ts) are not shown at all */
  for (let i = rows.length - 1; i >= 0; i--) if (isHiddenDp(rows[i].code, rows[i].dp)) rows.splice(i, 1)
  if (!rows.length) return null
  canonRms(rows)
  /* each figure's own target: its TOTAL row cell, else the first site that states one */
  for (const k of kpis) {
    if (!k.targetCol) continue
    const c = colAt.get(k.targetCol)!
    const tc = k.targetCol
    k.target = (totalRow >= 0 ? num(at(totalRow, c), 'pct') : null)
      ?? rows.find((r) => r.vals[tc] != null)?.vals[tc] ?? null
  }
  /* A target set by hand in dashboardSettings.ts wins over the sheet's. The
     Target column is let go so no site's own cell can win it back. */
  let leadOverride: number | null = null
  for (const [i, k] of kpis.entries()) {
    const t = displayTargetOverride(id, k.id)
    if (t == null) continue
    k.target = t
    k.targetCol = undefined
    if (i === 0) leadOverride = t
  }

  return {
    id, sheet,
    label: spec.label,
    zh: spec.zh,
    title: latinTitle.replace(/^NM-/, '').replace(/\s+\d{1,2}\s+[A-Za-z]{3,}\.?\s+\d{4}\s*$/, '').trim() || spec.label,
    date,
    target: leadOverride ?? target ?? rows.find((r) => r.target != null)?.target ?? null,
    lowerBetter: !!spec.lowerBetter,
    pickup: !!spec.pickup,
    groups,
    cols,
    kpis,
    rows,
  }
}

/**
 * One spelling per RM within an agent.
 *
 * The workbook sometimes spells the same RM two ways — on 11 November the
 * Display tabs had "I MADE DWI PUDJAWARDANA" on seven sites and
 * "I MADE DWI PU DJAWARDANA" on KEDOYA_UTARA. Grouping on the raw text split
 * the RM into two groups in the table. Names that match once case and every
 * space are dropped are taken as one RM, written the way most of their sites
 * write it (ties: the first spelling met).
 */
function canonRms(rows: DisplayRow[]): void {
  const squash = (r: DisplayRow) => `${r.agent}|${r.rm.toUpperCase().replace(/\s+/g, '')}`
  const tally = new Map<string, Map<string, number>>()
  for (const r of rows) {
    if (!r.rm) continue
    const k = squash(r)
    let t = tally.get(k)
    if (!t) tally.set(k, (t = new Map()))
    t.set(r.rm, (t.get(r.rm) ?? 0) + 1)
  }
  const pick = new Map<string, string>()
  for (const [k, t] of tally) {
    if (t.size < 2) continue
    let best = '', most = 0
    for (const [name, n] of t) if (n > most) { best = name; most = n }
    pick.set(k, best)
  }
  if (!pick.size) return
  for (const r of rows) {
    const name = r.rm && pick.get(squash(r))
    if (name) r.rm = name
  }
}

/** A Display tab the workbook carries, known from its name before any cell is read. */
export interface DisplayTab {
  id: DisplayId
  sheet: string
  label: string
  zh: string
  /** the headline figures the spec looks for — the rail's hint until the tab is read */
  kpiLabels: string[]
}

/**
 * Every Display tab the workbook carries, in rail order, from the sheet names
 * alone.
 *
 * The tabs themselves are read one at a time, the first time their page is
 * opened: reading all four with column styles cost more than a second and a
 * half of every load, for pages most visits never open.
 */
export function displayTabs(sheetNames: string[]): DisplayTab[] {
  const out: DisplayTab[] = []
  for (const sheet of sheetNames) {
    const id = displayIdOf(sheet)
    if (!id || out.some((t) => t.id === id)) continue
    const spec = SPECS[id]
    out.push({ id, sheet, label: spec.label, zh: spec.zh, kpiLabels: spec.kpis.map((k) => k.label) })
  }
  return out.sort((a, b) => DISPLAY_ORDER.indexOf(a.id) - DISPLAY_ORDER.indexOf(b.id))
}

/**
 * Fill in each Display row's supervisor and Jenis Layanan from the DP rows,
 * which already carry them (the supervisor from `Display ALL DP`'s SPV column).
 *
 * Joined on agent plus site name first — exact — and on the site name alone
 * only when every agent using that name agrees. A guessed value on the wrong
 * site is worse than a blank. The service is tried on the site code first,
 * which is unique where the name is not.
 */
export function attachDpInfo(reports: DisplayReport[], dps: DpRow[]): DisplayReport[] {
  const norm = (s: string) => s.toUpperCase().replace(/\s+/g, ' ').trim()
  const lookup = <T extends string>(pick: (d: DpRow) => T) => {
    const byPair = new Map<string, T>()
    const byName = new Map<string, T | ''>()
    for (const d of dps) {
      const v = pick(d)
      if (!v) continue
      const name = norm(d.name)
      byPair.set(`${norm(latin(d.agentLabel))}::${name}`, v)
      const prev = byName.get(name)
      byName.set(name, prev == null || prev === v ? v : '')
    }
    return (r: DisplayRow): T | '' => byPair.get(`${norm(r.agent)}::${norm(r.dp)}`) ?? byName.get(norm(r.dp)) ?? ''
  }
  const spvOf = lookup((d) => d.supervisor)
  const svcOf = lookup((d) => d.service)
  const byCode = new Map<string, DpKind>()
  for (const d of dps) if (d.dpCode && d.service) byCode.set(norm(d.dpCode), d.service)
  return reports.map((rep) => ({
    ...rep,
    rows: rep.rows.map((r) => {
      const spv = spvOf(r)
      const service = (r.code && byCode.get(norm(r.code))) || svcOf(r)
      return spv || service ? { ...r, spv: spv || r.spv, service: service || r.service } : r
    }),
  }))
}

/* ------------------------------------------------------------ arithmetic */

/**
 * A ratio over a set of rows, in percent — the figure the workbook would print
 * for exactly those rows. `null` when there is nothing to divide by.
 *
 * Capped at 100%, as the workbook caps it. The count on top can outrun the one
 * below — E-Manifest PU counts manifests used against pickups made, and on 20
 * December 380 drop points used more manifests than they had pickups — and the
 * workbook prints those, and the agents made of them, as 100%: JAKARTA is 100%
 * on "Pencapaian E-Manifest PU", not the 102.41% its raw sums give.
 */
export function ratioOf(rows: DisplayRow[], r: Ratio | undefined): number | null {
  if (!r) return null
  /* Capped agent by agent, then added up — the "logika HQ" the E-Manifest
     sheets follow: a total of all agents counts JAKARTA's surplus manifests
     only up to its pickups, so it is 81.17%, not the 81.18% of the raw sums. */
  const by = new Map<string, [number, number]>()
  for (const row of rows) {
    const s = by.get(row.agent) ?? [0, 0]
    s[0] += row.vals[r[0]] ?? 0
    s[1] += row.vals[r[1]] ?? 0
    by.set(row.agent, s)
  }
  let n = 0, d = 0
  for (const [a, b] of by.values()) { n += Math.min(a, b); d += b }
  return d > 0 ? (n / d) * 100 : null
}

/** A row has nothing to judge when the denominator of the headline is zero. */
export function isActive(row: DisplayRow, k: DisplayKpi): boolean {
  return (row.vals[k.dayRatio[1]] ?? 0) > 0
}

export const fmtDayLong = (d: Date | null): string => {
  if (!d) return 'tanggal laporan'
  const long = ['Januari', 'Februari', 'Maret', 'April', 'Mei', 'Juni', 'Juli', 'Agustus', 'September', 'Oktober', 'November', 'Desember']
  return `${d.getDate()} ${long[d.getMonth()]} ${d.getFullYear()}`
}
