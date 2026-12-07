/**
 * Searching a DP/CP table for one thing or for a pasted list of them.
 *
 * Shared by the Data per DP/CP page and every Display page, so a list of codes
 * copied out of Excel works the same wherever it is pasted. The box itself is
 * components/SearchBox.tsx.
 */
import { useState } from 'react'
import type { ClipboardEvent, KeyboardEvent } from 'react'

/**
 * What separates one search term from the next in pasted text.
 *
 * Newlines and tabs are what a column copied out of Excel actually arrives as;
 * commas and semicolons are what the same list looks like once it has been
 * through a chat message or a cell someone joined by hand.
 *
 * A space is deliberately **not** a separator. Site names carry underscores, but
 * the RM and supervisor names in the same search space are two and three words
 * long, and splitting on spaces would turn a search for one person into a search
 * for everyone sharing either of their names.
 */
const TERM_SPLIT_RE = /[\n\r\t,;]+/

/** Pasted text → the terms in it, trimmed, with the empties dropped. */
const splitTerms = (s: string): string[] =>
  s.split(TERM_SPLIT_RE).map((t) => t.trim()).filter(Boolean)

export interface SearchTerms {
  /** what is being typed */
  q: string
  setQ: (q: string) => void
  /** the terms already entered, in the order they were added */
  terms: readonly string[]
  /** both together — what the table is filtered on; any one of them is a match */
  all: readonly string[]
  remove: (term: string) => void
  clear: () => void
  onPaste: (e: ClipboardEvent<HTMLInputElement>) => void
  onKeyDown: (e: KeyboardEvent<HTMLInputElement>) => void
}

/**
 * The state behind a search box: one half-typed term and a list of committed
 * ones, OR'd together.
 *
 * That split is what lets a column of codes become a filter: the paste arrives
 * as one string of many lines, which as a single needle matches nothing at all,
 * so it is split into terms instead of being typed into the box. The live text
 * counts as a term of its own, so the table still narrows on every keystroke.
 */
export function useSearchTerms(): SearchTerms {
  const [q, setQ] = useState('')
  const [terms, setTerms] = useState<readonly string[]>([])

  /* Case-insensitively deduplicated: the same code pasted twice is one filter.
     The first spelling entered is the one kept — it is already on screen. */
  const add = (incoming: string[]) => {
    if (!incoming.length) return
    setTerms((prev) => {
      const seen = new Set(prev.map((t) => t.toUpperCase()))
      const next = [...prev]
      for (const t of incoming) {
        const up = t.toUpperCase()
        if (seen.has(up)) continue
        seen.add(up)
        next.push(t)
      }
      return next
    })
  }

  const live = q.trim()
  return {
    q, setQ, terms,
    all: live ? [...terms, live] : terms,
    remove: (t) => setTerms((prev) => prev.filter((x) => x !== t)),
    clear: () => { setTerms([]); setQ('') },
    /* Intercepted only when it carries more than one term. A single value stays
       an ordinary paste: text in the box that can still be edited. */
    onPaste: (e) => {
      const text = e.clipboardData.getData('text')
      if (!TERM_SPLIT_RE.test(text)) return
      e.preventDefault()
      add(splitTerms(text))
      setQ('')
    },
    onKeyDown: (e) => {
      if (e.key === 'Enter' && live) {
        e.preventDefault()
        add(splitTerms(q))
        setQ('')
        return
      }
      /* Backspace on an empty box takes back the last term — the standard
         gesture, and the only way to undo a mis-typed Enter without the mouse. */
      if (e.key === 'Backspace' && !q && terms.length) {
        e.preventDefault()
        setTerms((prev) => prev.slice(0, -1))
      }
    },
  }
}

/** What a row can be found by. */
export interface Findable {
  name: string
  /** '' (or the sheet's "-") when the site has no code */
  code: string
  /** everything else the search reaches: agent, RM, supervisor */
  other: string
}

const isCode = (code: string) => /[A-Za-z0-9]/.test(code)

/** Every site name and code on a table, upper-cased — see `matcherOf`. */
export function exactKeysOf<T>(rows: readonly T[], find: (row: T) => Findable): ReadonlySet<string> {
  const set = new Set<string>()
  for (const r of rows) {
    const f = find(r)
    if (f.name) set.add(f.name.toUpperCase())
    if (isCode(f.code)) set.add(f.code.toUpperCase())
  }
  return set
}

/**
 * A term that *is* a DP code or a site name matches exactly, and that is the
 * whole point of the paste: `DPK26` and `DPK260` are two different sites, and a
 * substring test would hand you both when you asked for one. Anything else — a
 * partly typed name, an RM, a supervisor — is a substring search across the
 * identity columns.
 *
 * `exact` must come from every row before any filter: a code has to be
 * recognised as a code even when the row it names is filtered out, or the same
 * paste would behave differently depending on the dropdowns.
 *
 * Returns how a row matched: `'exact'` when it was asked for by its own code or
 * name, `'part'` for a substring, `''` for no match. No terms matches nothing
 * here — the caller decides what an empty search shows.
 */
export function matcherOf<T>(
  terms: readonly string[], exact: ReadonlySet<string>, find: (row: T) => Findable,
): (row: T) => 'exact' | 'part' | '' {
  const whole = new Set<string>()
  const parts: string[] = []
  for (const t of terms) {
    const up = t.toUpperCase()
    if (exact.has(up)) whole.add(up)
    else parts.push(t.toLowerCase())
  }
  return (row) => {
    const f = find(row)
    if (whole.size && (whole.has(f.name.toUpperCase()) || whole.has(f.code.toUpperCase()))) return 'exact'
    if (!parts.length) return ''
    const hay = `${f.name} ${f.code} ${f.other}`.toLowerCase()
    return parts.some((p) => hay.includes(p)) ? 'part' : ''
  }
}
