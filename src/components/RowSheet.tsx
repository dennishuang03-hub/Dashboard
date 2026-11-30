/**
 * One drop point's whole row, as a panel that slides up from the bottom of a
 * phone screen.
 *
 * On a phone the DP/CP grid shows the pinned name and two or three figures; the
 * rest are a long sideways swipe away, and by the time they are on screen the
 * name has scrolled out of mind. Tapping a row opens this instead: the full
 * name, who runs the site, and every figure in the row as a labelled list,
 * each against its target. The grid stays exactly as it is underneath.
 *
 * Rendered into `document.body` so no sticky or transformed ancestor in the
 * table can trap a `position:fixed` panel inside itself.
 */
import { useEffect, useRef } from 'react'
import type { ReactNode } from 'react'
import { createPortal } from 'react-dom'
import BtnIcon from './BtnIcon'

export type SheetTone = 'ok' | 'bad' | 'off' | ''

export interface SheetItem {
  label: string
  value: string
  tone?: SheetTone
  /** a short line under the value — the target, or why the figure is grey */
  hint?: string
}

export interface SheetGroup {
  title: string
  items: SheetItem[]
}

export default function RowSheet({ title, code, sub, badges, groups, onClose }: {
  title: string
  code?: string
  /** agent · RM · supervisor, one per line */
  sub: string[]
  badges?: ReactNode
  groups: SheetGroup[]
  onClose: () => void
}) {
  const boxRef = useRef<HTMLDivElement>(null)

  /* Escape closes; the page behind stops scrolling while the panel is up, or a
     swipe inside the list scrolls the table underneath instead */
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose() }
    document.addEventListener('keydown', key)
    const prev = document.body.style.overflow
    document.body.style.overflow = 'hidden'
    boxRef.current?.focus()
    return () => {
      document.removeEventListener('keydown', key)
      document.body.style.overflow = prev
    }
  }, [onClose])

  return createPortal(
    <div className="rsheet-scrim" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose() }}>
      <div className="rsheet" role="dialog" aria-modal="true" aria-label={title} ref={boxRef} tabIndex={-1}>
        <div className="rsheet-grip" aria-hidden="true" />
        <header className="rsheet-head">
          <div className="rsheet-id">
            <h3 className="rsheet-title">{title}</h3>
            {code && <span className="dpcode rsheet-code">{code}</span>}
            {sub.filter(Boolean).map((s) => <span className="rsheet-sub" key={s}>{s}</span>)}
            {badges && <div className="rsheet-badges">{badges}</div>}
          </div>
          <button type="button" className="rsheet-close" onClick={onClose} aria-label="Tutup">
            <BtnIcon name="close" />
          </button>
        </header>
        <div className="rsheet-body">
          {groups.filter((g) => g.items.length).map((g) => (
            <section className="rsheet-grp" key={g.title}>
              {g.title && <h4>{g.title}</h4>}
              <dl>
                {g.items.map((it) => (
                  <div className={`rsheet-item ${it.tone || ''}`} key={it.label}>
                    <dt>{it.label}</dt>
                    <dd>
                      <span className="rsheet-val">{it.value}</span>
                      {it.hint && <span className="rsheet-hint">{it.hint}</span>}
                    </dd>
                  </div>
                ))}
              </dl>
            </section>
          ))}
        </div>
      </div>
    </div>,
    document.body,
  )
}

/** "CP_KEBON_JERUK_RAYA" with a break opportunity after every underscore, so a
 *  long site name wraps at its own word boundaries instead of mid-word. The
 *  opportunity is a CSS zero-width space (`.brk`) that only the phone rules
 *  switch on — a `<wbr>` breaks even under `white-space:nowrap` in Chrome, and
 *  wrapped the desktop names too. */
export function BreakName({ name }: { name: string }) {
  const parts = name.split('_')
  return (
    <>
      {parts.map((p, i) => (
        <span key={i}>{p}{i < parts.length - 1 && <>_<span className="brk" /></>}</span>
      ))}
    </>
  )
}
