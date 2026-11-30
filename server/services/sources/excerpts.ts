/**
 * Excerpts and figures from a saved source (§126) — ordinary code, no model.
 *
 * A research worker that asks a question of a page needs the sentences that
 * bear on it, the qualifications attached to them, and the figures stated —
 * not 60,000 characters of navigation and boilerplate in its context. The
 * sentence selection is the free lane's own (`pageSentences`, which has been
 * measured on production pages since 2026-11), so a Claude worker reading
 * through `brain_fetch_source` and a free-lane model read the same passages.
 *
 * What this adds:
 *  - **Qualifications stay attached.** A selected sentence keeps the sentence
 *    after it when that one qualifies it ("However…", "Excludes…", "Only…"),
 *    so a figure is never shown without the condition its page put on it.
 *  - **Figures are parsed deterministically** into value, unit and the
 *    sentence that states them, and can be filtered by a numeric range.
 *  - **Disagreement is kept, not averaged.** Across sources, figures of one
 *    unit whose values diverge are reported as divergent with every source —
 *    a decision for the reasoning worker, never resolved here.
 */
import { pageSentences, sentencesOf } from '../freeLane/worker.ts';

/** Sentences that qualify the one before them. */
const QUALIFIER = /^(however|but|except|excluding|excludes|only|note|unless|although|this (?:excludes|does not|applies only)|these (?:figures|prices|rates) (?:exclude|do not)|prices? (?:exclude|do not)|not (?:including|available)|subject to|in some|estimates?|preliminary|figures? (?:are|were) (?:estimated|preliminary))\b/i;
/** Words inside a sentence that mark it as a qualification or a caveat worth keeping beside a figure. */
export const HEDGE = /\b(approximately|about|around|estimated?|up to|as low as|starting at|from|at least|at most|average|median|typically|roughly|preliminary|excluding|plus|per)\b/i;

export interface Excerpt {
  text: string;
  /** Position of the sentence in the page, for citing and ordering. */
  index: number;
  /** True when kept because it qualifies the sentence before it. */
  qualifier: boolean;
}

/** The sentences of a page that bear on a question, with their qualifications. Pure. */
export function excerptsFor(text: string, query: string, budget = 4_000, max = 40): Excerpt[] {
  const all = sentencesOf(text, 100_000);
  const position = new Map<string, number>();
  all.forEach((one, i) => {
    if (!position.has(one)) position.set(one, i);
  });
  const chosen = pageSentences(text, query, budget, max);
  const picked = new Set(chosen.map((one) => position.get(one) ?? -1).filter((i) => i >= 0));
  const out: Excerpt[] = [];
  let used = chosen.reduce((n, one) => n + one.length + 1, 0);
  for (const i of [...picked].sort((a, b) => a - b)) {
    out.push({ text: all[i]!, index: i, qualifier: false });
    const next = all[i + 1];
    if (next && !picked.has(i + 1) && QUALIFIER.test(next) && used + next.length <= budget * 1.25) {
      out.push({ text: next, index: i + 1, qualifier: true });
      picked.add(i + 1);
      used += next.length + 1;
    }
  }
  return out.sort((a, b) => a.index - b.index);
}

export interface Figure {
  value: number;
  /** Normalized unit: a currency code, '%', or the word that followed the number ('' when none). */
  unit: string;
  /** "per month", "per user" … when the sentence states a denominator right after the figure. */
  per: string | null;
  raw: string;
  sentence: string;
  /** The sentence carries a hedge ("up to", "about", "starting at" …). */
  hedged: boolean;
}

const CURRENCY: Record<string, string> = { $: 'USD', 'US$': 'USD', usd: 'USD', '€': 'EUR', eur: 'EUR', '£': 'GBP', gbp: 'GBP' };
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, m: 1e6, mm: 1e6, million: 1e6, b: 1e9, bn: 1e9, billion: 1e9 };
const FIGURE =
  /(US\$|\$|€|£|\b(?:USD|EUR|GBP)\s?)?(\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?(k|mm|m|bn|b|thousand|million|billion)?\b\s?(%|percent\b)?(?:\s?(USD|EUR|GBP)\b)?(?:\s+([a-z][a-z-]{2,20}))?(?:\s*(?:\/|per|a|an|each)\s+([a-z][a-z-]{2,20}))?/gi;
const YEAR_LIKE = /^(19|20)\d{2}$/;

/** Every figure stated in some sentences, parsed. Pure and deterministic. */
export function figuresIn(sentences: string[]): Figure[] {
  const out: Figure[] = [];
  for (const sentence of sentences) {
    for (const m of sentence.matchAll(FIGURE)) {
      const [raw, cur, num, scale, pct, curAfter, word, per] = m;
      if (!num) continue;
      const value0 = Number(num.replace(/,/g, ''));
      if (!Number.isFinite(value0)) continue;
      const currency = cur ? CURRENCY[cur.trim().toLowerCase()] ?? cur.trim().toUpperCase() : curAfter ? curAfter.toUpperCase() : null;
      // A bare four-digit year is a date, not a figure.
      if (!currency && !pct && !scale && YEAR_LIKE.test(num)) continue;
      const value = value0 * (scale ? SCALE[scale.toLowerCase()] ?? 1 : 1);
      const unit = currency ?? (pct ? '%' : (word ?? '').toLowerCase());
      out.push({
        value,
        unit,
        per: per ? per.toLowerCase() : null,
        raw: raw.trim(),
        sentence,
        hedged: HEDGE.test(sentence),
      });
    }
  }
  return out;
}

export interface FigureFilter {
  min?: number;
  max?: number;
  /** Match on the normalized unit, case-insensitive ("USD", "%", "employees"). */
  unit?: string;
}

/** Figures inside a numeric range and unit. Pure. */
export function filterFigures(figures: Figure[], filter: FigureFilter = {}): Figure[] {
  const unit = filter.unit?.trim().toLowerCase();
  return figures.filter(
    (f) =>
      (filter.min === undefined || f.value >= filter.min) &&
      (filter.max === undefined || f.value <= filter.max) &&
      (!unit || f.unit.toLowerCase() === unit),
  );
}

export interface FigureComparison {
  unit: string;
  per: string | null;
  low: number;
  high: number;
  sources: { url: string; value: number; raw: string; sentence: string; hedged: boolean }[];
  /** Highest over lowest above 1.5 across at least two sources: kept for the reasoning worker, never averaged. */
  divergent: boolean;
}

/** Figures of one unit compared across sources. Pure. */
export function compareFigures(bySource: { url: string; figures: Figure[] }[]): FigureComparison[] {
  const groups = new Map<string, FigureComparison>();
  for (const { url, figures } of bySource) {
    for (const f of figures) {
      if (!f.unit) continue;
      const key = `${f.unit}|${f.per ?? ''}`;
      const g = groups.get(key) ?? { unit: f.unit, per: f.per, low: f.value, high: f.value, sources: [], divergent: false };
      g.low = Math.min(g.low, f.value);
      g.high = Math.max(g.high, f.value);
      if (!g.sources.some((s) => s.url === url && s.value === f.value)) g.sources.push({ url, value: f.value, raw: f.raw, sentence: f.sentence, hedged: f.hedged });
      groups.set(key, g);
    }
  }
  return [...groups.values()]
    .map((g) => ({ ...g, divergent: new Set(g.sources.map((s) => s.url)).size >= 2 && g.low > 0 && g.high / g.low > 1.5 }))
    .filter((g) => new Set(g.sources.map((s) => s.url)).size >= 2)
    .sort((a, b) => Number(b.divergent) - Number(a.divergent) || b.sources.length - a.sources.length);
}
