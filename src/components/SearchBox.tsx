/**
 * The DP/CP search field: type one name, or paste a whole list of names or
 * codes out of Excel. The behaviour is `useSearchTerms` in lib/searchTerms.ts;
 * the red magnifier at its left end is drawn in CSS on `.dpsearchbox`, which
 * the plain search fields on the RM pages share.
 */
import type { SearchTerms } from '../lib/searchTerms'
import TermDropdown from './TermDropdown'

export default function SearchBox({ search, disabled = false }: {
  search: SearchTerms
  disabled?: boolean
}) {
  const { q, setQ, terms, remove, clear, onPaste, onKeyDown } = search
  return (
    <div className="dpsearchbox">
      <input
        type="text"
        placeholder={terms.length ? 'Tambah lagi…' : 'Cari / tempel nama atau kode DP…'}
        title="Ketik nama DP, kode DP, RM, atau supervisor — atau tempel beberapa nama / kode sekaligus dari Excel"
        value={q}
        onChange={(e) => setQ(e.target.value)}
        onPaste={onPaste}
        onKeyDown={onKeyDown}
        aria-label="Cari drop point — tempel beberapa nama atau kode sekaligus"
        disabled={disabled}
      />
      {/* The X and the term list share the right-hand end of the field, and only
          one of them is ever there: the list has a Clear of its own in its
          footer, so a second clear button beside its caret would be the same
          action twice. With no list, the X is the only way to empty the box. */}
      {q && terms.length === 0 && !disabled && (
        <button
          type="button" className="dpsearchx" onClick={clear}
          title="Hapus kata kunci" aria-label="Hapus kata kunci"
        >×</button>
      )}
      {/* Renders nothing while the list is empty. Keyed so that disabling the
          box closes an open list — see `TermDropdown`. */}
      <TermDropdown
        key={disabled ? 'off' : 'on'}
        terms={terms} onRemove={remove} onClear={clear} disabled={disabled}
      />
    </div>
  )
}
