/** Camp Hill January 2027. Section on the threshold in the advertiser agreement.
 * The cutoff is fixed for this edition, never rolled forward at year end. */
export function neighborCardClosed(): boolean {
  return Date.now() >= Date.parse('2026-12-09T17:00:00-05:00');
}
