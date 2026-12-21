/**
 * One agent's copy of the workbook — every other agent's rows removed before a
 * single byte leaves the server.
 *
 * An agent login (TANGERANG, BEKASI, …) must see its own numbers and nothing
 * else: not another agent's sites, not another agent's RMs, not the Jawa-Bali
 * totals. Hiding the rest in the browser would not do it — the browser would
 * still have received them, and anyone can open the Network tab. So the server
 * builds a smaller workbook per agent and sends that instead.
 *
 * Every tab the dashboard reads names its agent in one column, under a header
 * of "Agent" / "代理区" / "Regional" (see `AGENT_HEAD`). For each tab:
 *
 *   above and including that header row   kept — titles, notes, column names
 *   between the header and the first agent row
 *                                          kept, except a TOTAL row: one that
 *                                          says "Total" in the agent column, or
 *                                          one full of plain numbers (the
 *                                          Display tabs' unlabelled Jawa-Bali
 *                                          row). The RM tabs' Target row stays.
 *   agent rows                             kept only for this agent; for the RM
 *                                          tabs that includes its own "Total
 *                                          Regional" row
 *   everything else below                  dropped — the "合计 Total" rows and
 *                                          the notes under the tables
 *
 * A tab with no agent column cannot be filtered, so it is left out entirely:
 * when in doubt, send less.
 *
 * The kept rows are moved up to close the gaps, so the dashboard reads the
 * smaller tab exactly as it reads the full one.
 */
import * as XLSX from 'xlsx'
import { sheetNamesOf, splitWorkbook, tabInPart } from './xlsxsplit.js'
import type { ReportPart } from './xlsxsplit.js'
import { AGENTS, agentOf, isAgentName } from './agents.js'
import type { AgentName } from './agents.js'

export { AGENTS, agentOf }

/**
 * Kode Agent → agent, for the rows that leave the name blank and give only the
 * code (Display ALL DP's DC_KRAMAT_JATI on 29 November). The dashboard reads
 * such a row by its code, so the filter has to as well. The workbook's own
 * pairs are learnt on every request (see `learnCodes`); this table is only the
 * fallback when no tab pairs a code with its name.
 */
const KNOWN_CODES: Record<string, AgentName> = {
  AGENT12: 'TANGERANG', AGENT13: 'BEKASI', AGENT14: 'BOGOR', AGENT15: 'DEPOK', AGENT16: 'BANDUNG',
  AGENT17: 'SEMARANG', AGENT18: 'YOGYAKARTA', AGENT19: 'SURABAYA', AGENT21: 'BALI', AGENT40: 'JAKARTA',
}
type CodeMap = ReadonlyMap<string, AgentName>
const codeOf = (v: unknown) => String(v ?? '').replace(/\s+/g, '').toUpperCase()
const CODE_HEAD = /kode\s*agent|代理区编码/i

/** The header over a tab's agent column, once newlines and spacing are folded. */
const AGENT_HEAD = /^(代理区)?\s*(agent|regional)?$/i
const TOTAL_RE = /total|合计|jumlah/i
const TARGET_RE = /target|目标/i

type Cell = XLSX.CellObject
type Sheet = XLSX.WorkSheet

const text = (c: Cell | undefined) => (c?.v == null ? '' : String(c.v).replace(/\s+/g, ' ').trim())

/** Where the agent column is: the header row and column, or null. */
function findAgentColumn(ws: Sheet, range: XLSX.Range): { row: number; col: number } | null {
  for (let r = range.s.r; r <= Math.min(range.e.r, range.s.r + 15); r++) {
    for (let c = range.s.c; c <= Math.min(range.e.c, range.s.c + 8); c++) {
      const t = text(ws[XLSX.utils.encode_cell({ r, c })]).toLowerCase()
      if (t && AGENT_HEAD.test(t)) return { row: r, col: c }
    }
  }
  return null
}

/** The Kode Agent column on the agent column's header row, if the tab has one. */
function findCodeColumn(ws: Sheet, range: XLSX.Range, row: number): number | null {
  for (let c = range.s.c; c <= range.e.c; c++) {
    if (CODE_HEAD.test(text(ws[XLSX.utils.encode_cell({ r: row, c })]))) return c
  }
  return null
}

/** A number format that prints a date ("d-mmm", "yyyy/m/d"), not a figure.
 *  Quoted text, [colours] and escaped characters are ignored before looking. */
function isDateFormat(z: unknown): boolean {
  if (typeof z !== 'string' || !z || z === 'General') return false
  const bare = z.replace(/"[^"]*"|\[[^\]]*\]|\\./g, '')
  return !bare.includes('%') && /[dmy]/i.test(bare)
}

/**
 * A row of totals with no label: three or more plain numbers. Date headers do
 * not count — a header cell holding a date is either date-formatted or an
 * Excel day number (20000–80000) — so a column-heading row survives and the
 * Display tabs' unlabelled Jawa-Bali row does not.
 */
function isTotalsRow(ws: Sheet, r: number, range: XLSX.Range): boolean {
  let plain = 0
  for (let c = range.s.c; c <= range.e.c; c++) {
    const cell = ws[XLSX.utils.encode_cell({ r, c })] as Cell | undefined
    if (!cell || cell.t !== 'n' || typeof cell.v !== 'number') continue
    if (isDateFormat(cell.z)) continue
    if (cell.v >= 20000 && cell.v < 80000 && Number.isInteger(cell.v)) continue
    if (++plain >= 3) return true
  }
  return false
}

/** One tab cut down to `agent`, or null when the tab cannot be filtered. */
function scopeSheet(ws: Sheet, agent: AgentName, codes: CodeMap): Sheet | null {
  if (!ws['!ref']) return null
  const range = XLSX.utils.decode_range(ws['!ref'])
  const head = findAgentColumn(ws, range)
  if (!head) return null
  const codeCol = findCodeColumn(ws, range, head.row)
  /* the name, or — when the name cell is blank — whoever the row's code belongs to */
  const agentAt = (r: number) => {
    const name = agentOf(text(ws[XLSX.utils.encode_cell({ r, c: head.col })]))
    if (name || codeCol == null) return name
    return codes.get(codeOf(ws[XLSX.utils.encode_cell({ r, c: codeCol })]?.v)) ?? ''
  }

  let firstData = -1
  for (let r = head.row + 1; r <= range.e.r && firstData < 0; r++) {
    if (isAgentName(agentAt(r))) firstData = r
  }
  /* no agent rows at all: nothing here this agent may see, and nothing to
     recognise the layout by */
  if (firstData < 0) return null

  const keep = new Set<number>()
  for (let r = range.s.r; r <= range.e.r; r++) {
    if (r <= head.row) { keep.add(r); continue }
    if (r < firstData) {
      const label = text(ws[XLSX.utils.encode_cell({ r, c: head.col })])
      if (TOTAL_RE.test(label)) continue
      if (!TARGET_RE.test(label) && isTotalsRow(ws, r, range)) continue
      keep.add(r)
      continue
    }
    if (agentAt(r) === agent) keep.add(r)
  }

  /* Columns left of the agent column (the summary tabs' "Area") are often
     written once at the top of the table and left blank below. A kept row
     further down gets that value back, or it would read as belonging to no
     area at all. */
  const carry = new Map<number, Cell>()
  const out: Sheet = {}
  let newR = 0
  const rowMap = new Map<number, number>()
  for (let r = range.s.r; r <= range.e.r; r++) {
    const kept = keep.has(r)
    if (r >= firstData) {
      for (let c = range.s.c; c < head.col; c++) {
        const cell = ws[XLSX.utils.encode_cell({ r, c })] as Cell | undefined
        if (cell && cell.v != null && cell.v !== '') carry.set(c, cell)
      }
    }
    if (!kept) continue
    rowMap.set(r, newR)
    for (let c = range.s.c; c <= range.e.c; c++) {
      let cell = ws[XLSX.utils.encode_cell({ r, c })] as Cell | undefined
      if (!cell && r >= firstData && c < head.col && carry.has(c)) cell = carry.get(c)
      if (!cell) continue
      /* values only: a formula would still name the cells it came from */
      const { f: _f, F: _F, ...plain } = cell as Cell & { F?: string }
      void _f; void _F
      out[XLSX.utils.encode_cell({ r: newR, c })] = { ...plain }
    }
    newR++
  }

  out['!ref'] = XLSX.utils.encode_range({ s: { r: 0, c: range.s.c }, e: { r: Math.max(0, newR - 1), c: range.e.c } })
  if (ws['!cols']) out['!cols'] = ws['!cols']
  if (ws['!rows']) {
    out['!rows'] = []
    for (const [from, to] of rowMap) if (ws['!rows'][from]) out['!rows'][to] = ws['!rows'][from]
  }
  /* a merge survives only if every row it covers survived, in one piece */
  const merges: XLSX.Range[] = []
  for (const m of ws['!merges'] ?? []) {
    const s = rowMap.get(m.s.r), e = rowMap.get(m.e.r)
    if (s == null || e == null || e - s !== m.e.r - m.s.r) continue
    merges.push({ s: { r: s, c: m.s.c }, e: { r: e, c: m.e.c } })
  }
  if (merges.length) out['!merges'] = merges
  return out
}

/** Every code-and-name pair the tabs state, over the built-in table. */
function learnCodes(wb: XLSX.WorkBook, names: string[]): CodeMap {
  const map = new Map<string, AgentName>(Object.entries(KNOWN_CODES))
  for (const n of names) {
    const ws = wb.Sheets[n]
    if (!ws?.['!ref']) continue
    const range = XLSX.utils.decode_range(ws['!ref'])
    const head = findAgentColumn(ws, range)
    const codeCol = head ? findCodeColumn(ws, range, head.row) : null
    if (!head || codeCol == null) continue
    for (let r = head.row + 1; r <= range.e.r; r++) {
      const name = agentOf(text(ws[XLSX.utils.encode_cell({ r, c: head.col })]))
      const code = codeOf(ws[XLSX.utils.encode_cell({ r, c: codeCol })]?.v)
      if (code && isAgentName(name)) map.set(code, name)
    }
  }
  return map
}

/**
 * The part of the workbook `part` asks for, holding only `agent`'s rows, as an
 * .xlsx file.
 *
 * `sheets` is every tab the agent's copy offers across all parts — what
 * `X-Report-Sheets` must say, because the dashboard learns from the first,
 * `boot` part which Display and RM pages exist and fetches their tabs later
 * (an HQ `boot` part lists them too: its workbook.xml is the original's).
 */
export function scopeWorkbook(bytes: Buffer, agent: AgentName, part: ReportPart): { body: Buffer; sheets: string[] } {
  /* The names come from the zip directory, and the read below is of the part
     alone: SheetJS unpacks every entry of whatever it is given, so reading the
     whole workbook to keep one tab cost seconds per copy. */
  const all = sheetNamesOf(bytes) ?? XLSX.read(bytes, { type: 'buffer', bookSheets: true }).SheetNames ?? []
  const names = all.filter((n) => tabInPart(n, part))
  const src = part === 'full' ? bytes : splitWorkbook(bytes, part).body
  const wb = XLSX.read(src, {
    type: 'buffer', sheets: names, cellNF: true, cellStyles: true, cellDates: false,
  })
  const out = XLSX.utils.book_new()
  const date1904 = wb.Workbook?.WBProps?.date1904
  if (date1904) out.Workbook = { WBProps: { date1904 } }
  const codes = learnCodes(wb, names)
  for (const name of names) {
    const ws = wb.Sheets[name]
    const scoped = ws ? scopeSheet(ws, agent, codes) : null
    if (scoped) XLSX.utils.book_append_sheet(out, scoped, name)
  }
  /* SheetJS refuses to write a book with no sheets; an empty tab says
     "nothing for you here" without failing the request */
  if (!out.SheetNames.length) XLSX.utils.book_append_sheet(out, XLSX.utils.aoa_to_sheet([[]]), 'Kosong')
  const body = XLSX.write(out, { type: 'buffer', bookType: 'xlsx', compression: true, cellStyles: true }) as Buffer
  return { body, sheets: all.filter((n) => tabInPart(n, 'daily')) }
}
