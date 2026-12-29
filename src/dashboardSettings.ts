/**
 * Dashboard settings — the one file to edit by hand.
 *
 * Nothing here touches the Excel. The workbook keeps its own numbers; these
 * lists only change what the dashboard shows and how it judges.
 *
 * After editing: save, then commit and push as usual (Vercel redeploys).
 * A line starting with // is switched off. Remove the // to switch it on,
 * put it back to switch it off again.
 *
 * Category names (for TARGETS and NOT_JUDGED) — copy one exactly:
 *   '06:30 ABSENSI'
 *   '07:30 KELUAR GUDANG'
 *   'TTD PAKET JAM 12:00'
 *   'PERSENTASE TTD'
 *   'TPTW KESELURUHAN'
 *   'OTPU TIKTOK'
 */

/* ───────────────────────────── 1. TARGETS ─────────────────────────────
 * A target in percent that replaces the one written in the Excel, on every
 * page: Data Agen, Data per DP/CP, the Display page and Pencapaian RM.
 * Remove a line to go back to the Excel's own target.
 */
export const TARGETS: Record<string, number> = {
  'TPTW KESELURUHAN': 98,
  // '06:30 ABSENSI': 90,
}

/* ─────────────────────────── 2. HIDDEN DP/CP ──────────────────────────
 * DP/CP removed from the dashboard completely: not in any table, ranking,
 * count or export. Write the Kode DP (best — 'SNX02') or the exact site name
 * ('ARJASA'). Only that exact site: 'ARJASA' does not hide JBR_ARJASA_1.
 *
 * The agent / RM / TOTAL percentages on the cards still come from the Excel,
 * so they do not change.
 */
export const HIDDEN_DPS: string[] = [
  // 'SNX02',      // ARJASA
]

/* ─────────────────────────── 3. NOT JUDGED ────────────────────────────
 * DP/CP still shown, but not judged on one category: the cell is grey, the
 * site is left out of the worst lists, the "Di bawah target" counts and its
 * Status. Its number still shows and still counts in the agent / RM totals.
 *
 *   dp   Kode DP or exact site name, as above
 *   kpi  one of the category names at the top of this file
 *   why  shown when hovering the grey cell
 */
export const NOT_JUDGED: { dp: string; kpi: string; why: string }[] = [
  { dp: 'SNX02', kpi: 'TTD PAKET JAM 12:00', why: 'Tidak dinilai: lokasi di pulau, paket tiba setelah 12:00' }, // ARJASA
]
