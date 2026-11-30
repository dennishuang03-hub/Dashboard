/**
 * The "Unduh semua RM" pop-up: choose the RMs, then download their details.
 *
 * Its faces, in the order someone meets them:
 *
 *   pick  — every RM of the period, ticked, grouped by region with a tick box
 *           per region, and a search box. All of them is the default.
 *   run   — a loading animation while each RM's detail is photographed under
 *           an opaque cover — machinery, not something to watch.
 *   done  — what was downloaded.
 *
 * (It could also send the pictures to the agents' WhatsApp groups until
 * 30 November 2026; that was removed, unused.)
 */
import { useEffect, useMemo, useRef, useState } from 'react'
import { scoreOf, verdictOf } from '../lib/rm'
import type { RmIndicator, RmRow } from '../lib/rm'
import BtnIcon from './BtnIcon'

export interface BatchProgress {
  i: number
  n: number
  rm: string
}

export interface BatchResult {
  ok: number
  failed: string[]
  /** the ZIP's name; '' when nothing was saved */
  zip: string
  cancelled?: boolean
  error?: string
}

export default function RmBatchDialog({
  rows, scope, inds, periodName, periodLabel, progress, result, onStart, onStop, onClose,
}: {
  /** the RMs on offer, in sheet order — every agent's, or only the one the page is filtered to */
  rows: RmRow[]
  /** the agent the page is filtered to; '' for all of them */
  scope: string
  inds: RmIndicator[]
  periodName: string
  periodLabel: string
  progress: BatchProgress | null
  result: BatchResult | null
  onStart: (keys: string[]) => void
  onStop: () => void
  onClose: () => void
}) {
  /* the RMs switched off — empty means all, the default */
  const [off, setOff] = useState<ReadonlySet<string>>(() => new Set())
  const [q, setQ] = useState('')
  const boxRef = useRef<HTMLDivElement>(null)

  const phase = result ? 'done' : progress ? 'run' : 'pick'

  const regions = useMemo(() => {
    const m = new Map<string, RmRow[]>()
    for (const r of rows) m.set(r.region, [...(m.get(r.region) ?? []), r])
    return [...m]
  }, [rows])

  const needle = q.trim().toLowerCase()
  const picked = rows.length - rows.filter((r) => off.has(r.key)).length
  const allOn = off.size === 0

  const download = () => onStart(rows.filter((r) => !off.has(r.key)).map((r) => r.key))

  const setMany = (keys: string[], on: boolean) => setOff((prev) => {
    const next = new Set(prev)
    for (const k of keys) {
      if (on) next.delete(k)
      else next.add(k)
    }
    return next
  })

  /* focus in on open, Escape closes — except while working, where only Batal stops it */
  const busy = phase === 'run'
  useEffect(() => { boxRef.current?.focus() }, [phase])
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      if (e.key !== 'Escape' || busy) return
      e.preventDefault()
      onClose()
    }
    document.addEventListener('keydown', key)
    return () => document.removeEventListener('keydown', key)
  })

  const pct = progress ? Math.round((progress.i / progress.n) * 100) : 0

  return (
    <div
      className={`rmb-scrim${phase === 'run' ? ' covering' : ''}`}
      onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose() }}
    >
      <div className="rmb" role="dialog" aria-modal="true" aria-labelledby="rmb-title" ref={boxRef} tabIndex={-1}>
        <header className="rmb-head">
          <span className="rmb-titles">
            <h2 id="rmb-title">Unduh Pencapaian RM</h2>
            <span className="rmb-sub">{scope || 'Semua agen'} · {periodName} · {periodLabel}</span>
          </span>
          {!busy && (
            <button className="rmd-close" onClick={onClose} aria-label="Tutup" title="Tutup (Esc)">
              <BtnIcon name="close" />
            </button>
          )}
        </header>

        {phase === 'pick' && (
          <>
            <div className="rmb-tools">
              <div className="dpsearchbox">
                <input type="text" placeholder="Cari nama RM…" value={q}
                       onChange={(e) => setQ(e.target.value)} aria-label="Cari nama RM" />
                {q && (
                  <button type="button" className="dpsearchx" onClick={() => setQ('')}
                          title="Hapus kata kunci" aria-label="Hapus kata kunci">×</button>
                )}
              </div>
              <label className="rmb-all">
                <input
                  type="checkbox" checked={allOn}
                  ref={(el) => { if (el) el.indeterminate = !allOn && picked > 0 }}
                  onChange={(e) => setOff(e.target.checked ? new Set() : new Set(rows.map((r) => r.key)))}
                />
                <span>{scope ? `Semua RM ${scope}` : 'Semua agen & RM'}</span>
                <b>{picked} / {rows.length}</b>
              </label>
            </div>

            <div className="rmb-list">
              {regions.map(([region, list]) => {
                const hits = list.filter((r) => !needle || r.rm.toLowerCase().includes(needle))
                if (!hits.length) return null
                const on = list.filter((r) => !off.has(r.key)).length
                return (
                  <section className={`rmb-reg${scope ? ' solo' : ''}`} key={region}>
                    {/* one agent only: the "Semua RM <agent>" box above already is this */}
                    {!scope && (
                      <label className="rmb-reghead">
                        <input
                          type="checkbox" checked={on === list.length}
                          ref={(el) => { if (el) el.indeterminate = on > 0 && on < list.length }}
                          onChange={(e) => setMany(list.map((r) => r.key), e.target.checked)}
                        />
                        <span>{region}</span>
                        <b>{on} / {list.length}</b>
                      </label>
                    )}
                    {hits.map((r) => {
                      const sc = scoreOf(r, inds)
                      return (
                        <label className={`rmb-row${off.has(r.key) ? ' unticked' : ''}`} key={r.key}>
                          <input type="checkbox" checked={!off.has(r.key)}
                                 onChange={(e) => setMany([r.key], e.target.checked)} />
                          <span className={`rmc-dot v-${verdictOf(sc.met, sc.of)}`} aria-hidden="true" />
                          <span className="rmb-name">{r.rm}</span>
                          <span className="rmb-score">{sc.of ? `${sc.met}/${sc.of}` : '—'}</span>
                        </label>
                      )
                    })}
                  </section>
                )
              })}
              {needle && !rows.some((r) => r.rm.toLowerCase().includes(needle)) && (
                <div className="rmb-empty">Tidak ada nama RM yang memuat “{q.trim()}”.</div>
              )}
            </div>

            <footer className="rmb-foot">
              <span className="rmb-note">Satu PNG per RM, dalam satu file ZIP.</span>
              <button type="button" className="rmb-btn ghost" onClick={onClose}>Batal</button>
              <button type="button" className="rmb-btn primary" disabled={!picked} onClick={download}>
                <BtnIcon name="image" />
                Unduh {picked} RM
              </button>
            </footer>
          </>
        )}

        {phase === 'run' && progress && (
          <div className="rmb-run" role="status" aria-live="polite">
            <div className="rmb-loader" aria-hidden="true">
              <span className="rmb-ring" />
              <span className="rmb-pct">{pct}%</span>
            </div>
            <div className="rmb-runtxt">
              <b>Menyiapkan gambar {Math.min(progress.i + 1, progress.n)} dari {progress.n} RM…</b>
              <span>{progress.rm}</span>
            </div>
            <div className="rmb-track" aria-hidden="true"><span style={{ width: `${pct}%` }} /></div>
            <p className="rmb-hint">Jangan tutup halaman ini. File ZIP akan terunduh otomatis setelah selesai.</p>
            <button type="button" className="rmb-btn ghost" onClick={onStop}>Batal</button>
          </div>
        )}

        {phase === 'done' && result && (
          <div className="rmb-run">
            {(() => {
              const bad = !!result.cancelled || !!result.error || !result.ok
              return (
                <div className={`rmb-badge ${bad ? 'bad' : 'ok'}`} aria-hidden="true">
                  <BtnIcon name={bad ? 'close' : 'check'} />
                </div>
              )
            })()}
            <div className="rmb-runtxt" role="status">
              {result.cancelled ? (
                <b>Unduhan dibatalkan.</b>
              ) : result.error ? (
                <><b>Gagal membuat file.</b><span>{result.error}</span></>
              ) : !result.ok ? (
                <b>Tidak ada gambar yang berhasil dibuat.</b>
              ) : (
                <><b>{result.ok} detail RM berhasil diunduh.</b><span>“{result.zip}”</span></>
              )}
            </div>
            {result.failed.length > 0 && (
              <p className="rmb-fail">{result.failed.length} gambar gagal dibuat: {result.failed.join(', ')}</p>
            )}
            <div className="rmb-done-actions">
              <button type="button" className="rmb-btn primary" onClick={onClose}>Tutup</button>
            </div>
          </div>
        )}
      </div>
    </div>
  )
}
