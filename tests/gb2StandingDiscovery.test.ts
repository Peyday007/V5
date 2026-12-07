import { describe, expect, it } from 'vitest';
import { buyersOf } from '../server/services/knowledge/discovery.ts';
import { marketCodeIn } from '../server/domain/commercialKnowledge.ts';
import type { KnowledgeFactRow } from '../server/domain/types.ts';

const SUBJECTS = [
  { name: 'Commercial laundry services in Germany', market: 'DE' },
  { name: 'Dental laboratories in Texas', market: 'US-48' },
  { name: 'Cold-chain logistics in Kenya', market: 'KE' },
] as const;
const T0 = '2026-11-01T00:00:00.000Z';

describe('the market a subject names reaches the question and the fact read', () => {
  it('reads a stated market, and none when none is stated', () => {
    expect(marketCodeIn(SUBJECTS[0].name)).toBe('DE');
    expect(marketCodeIn(SUBJECTS[1].name)).toBe('US-48');
    expect(marketCodeIn(SUBJECTS[2].name)).toBe('KE');
    expect(marketCodeIn('Freight brokerage in the United States')).toBe('US');
    expect(marketCodeIn('Thai restaurants')).toBeNull();
    expect(marketCodeIn('Solar installers in New Mexico')).toBe('US-35');
    expect(marketCodeIn('Commercial cleaning')).toBeNull();
    expect(marketCodeIn('Exporters between Germany and Kenya')).toBeNull();
  });

  it('reads a state\'s own figures when Brain holds them, the nation\'s otherwise, and never another country\'s', () => {
    const fact = (geo: string, value: number): KnowledgeFactRow =>
      ({ id: `f-${geo}`, subject_key: `CBP|621210|${geo}`, naics: '621210', metric: 'ESTABLISHMENTS', size_class: 'ALL', geo_code: geo, value, epistemic: 'FACT', unit: 'establishments', period: '2022', source_title: 'CBP', source_url: 'https://www.census.gov/', observed_at: T0, basis: null }) as unknown as KnowledgeFactRow;
    const titles = new Map([['621210', 'Offices of Dentists']]);
    const texas = buyersOf('621', titles, [fact('US', 130_000), fact('US-48', 11_000)], 'US-48');
    expect(texas[0]?.establishments).toBe(11_000);
    const ohio = buyersOf('621', titles, [fact('US', 130_000)], 'US-39');
    expect(ohio[0]?.establishments).toBe(130_000);
    // Kenya: no published count is held, and the national US count is never read in its place.
    const kenya = buyersOf('621', titles, [fact('US', 130_000)], 'KE');
    expect(kenya.every((one) => one.establishments === null)).toBe(true);
    expect(buyersOf('621', titles, [fact('US', 130_000)])[0]?.establishments).toBe(130_000);
  });
});
