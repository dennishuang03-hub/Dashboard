/**
 * Phone-only behaviour for the DP/CP grids — see components/RowSheet.tsx.
 */

/** Phone-width screens only; on a desktop the whole row is already visible. */
export const isPhoneView = () =>
  typeof window !== 'undefined' && window.matchMedia('(max-width:640px)').matches

/**
 * Taps that belong to something inside the row — the comparison tick, a link,
 * a button — are theirs, not a request for the row panel.
 */
export const isOwnTap = (e: { target: EventTarget }) =>
  e.target instanceof Element && !!e.target.closest('input,button,a,label,select')
