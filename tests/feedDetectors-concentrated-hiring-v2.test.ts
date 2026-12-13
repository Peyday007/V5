/**
 * DETECTOR_MISSES:CONCENTRATED_HIRING@1 — the recorded misses, reproduced on v1
 * and read by v2 (SHADOW).
 *
 * The five recorded items are the remoteOK posts the free screen kept and v1
 * left out, with the employer and date remoteOK lists for each. Two of them
 * ('Solutions Architect, Onchain Compliance - EMEA', 'Customer Experience
 * Specialist') match none of v1's families, so v1 drops them before grouping
 * and could never keep them. Any other title below is a fixture, named as one.
 */
import { describe, expect, it } from 'vitest';
import { freshProject } from './helpers.ts';
import { getDb } from '../server/db/database.ts';
import { insertFeedItems } from '../server/repos/feeds.ts';
import {
  CONCENTRATED_HIRING,
  CONCENTRATED_HIRING_V2,
  DETECTORS,
  HIRING_MIN_TITLES,
  HIRING_WINDOW_MS,
  JOB_FAMILIES,
  jobFamily,
  jobFamilyV2,
  ruleReading,
  runDetectors,
  titleKey,
  titleKeyV2,
  type DetectorRecord,
} from '../server/services/feeds/detectors.ts';

const now = new Date('2026-12-08T12:00:00.000Z');
const RO = 'https://remoteOK.com/remote-jobs';

function post(id: string, title: string, organization: string, day: string, url = `${RO}/${id}`): DetectorRecord {
  return {
    id: `fi_${id}`,
    source: 'remoteok',
    url,
    title,
    organization,
    publishedAt: `${day}T00:00:00.000Z`,
    fetchedAt: `${day}T06:00:00.000Z`,
  };
}

/** The five recorded misses, verbatim. */
const RECORDED: readonly DetectorRecord[] = [
  post('1138647', 'Solutions Architect, Onchain Compliance - EMEA', 'TRM Labs', '2026-12-06', `${RO}/remote-solutions-architect-onchain-compliance-emea-trm-labs-1138647`),
  post('1138433', 'Customer Experience Specialist', 'TRM Labs', '2026-12-02', `${RO}/remote-customer-experience-specialist-trm-labs-1138433`),
  post('1138380', 'Compliance Engineer', 'TRM Labs', '2026-12-01', `${RO}/remote-compliance-engineer-trm-labs-1138380`),
  post('1138340', 'Field Service Engineer', 'Intuitive', '2026-12-03', `${RO}/remote-field-service-engineer-intuitive-1138340`),
  post('1138334', 'Senior Product Designer - Travel & Hospitality', 'Truelogic Software', '2026-12-04', `${RO}/remote-senior-product-designer-travel-hospitality-truelogic-software-1138334`),
];

describe('CONCENTRATED_HIRING@1 recorded misses', () => {
  it('v1 reads no family for two of them, so it could never keep them (the recorded cause)', () => {
    expect(jobFamily('Solutions Architect, Onchain Compliance - EMEA')).toBeNull();
    expect(jobFamily('Customer Experience Specialist')).toBeNull();
    expect(jobFamily('Compliance Engineer')?.key).toBe('ENGINEERING');
  });

  it('v2 reads a family for every one of the five; only the two v1 could not read gain one', () => {
    const families = RECORDED.map((one) => jobFamilyV2(one.title)?.key ?? null);
    expect(families).toEqual(['ENGINEERING', 'SUPPORT', 'ENGINEERING', 'ENGINEERING', 'DESIGN']);
    expect(RECORDED.map((one) => jobFamily(one.title)?.key ?? null)).toEqual([null, null, 'ENGINEERING', 'ENGINEERING', 'DESIGN']);
    for (const one of RECORDED) expect(titleKeyV2(one.title)).not.toBe('');
  });

  it('v2 keeps a TRM Labs engineering group v1 drops, because v1 cannot read the architect title', () => {
    // Fixture: a third TRM Labs engineering title beside the two recorded ones.
    const records = [...RECORDED, post('fx-be', 'Backend Engineer', 'TRM Labs', '2026-12-05')];
    expect(CONCENTRATED_HIRING.detect(records, now)).toEqual([]);
    const v2 = CONCENTRATED_HIRING_V2.detect(records, now);
    expect(v2).toHaveLength(1);
    expect(v2[0]!.groupKey).toBe('trm labs|ENGINEERING');
    expect(v2[0]!.memberIds.sort()).toEqual(['fi_1138380', 'fi_1138647', 'fi_fx-be']);
    expect(v2[0]!.sourceUrls).toContain(`${RO}/remote-solutions-architect-onchain-compliance-emea-trm-labs-1138647`);
  });

  it('v2 still keeps a compliance group of titles no other family claims', () => {
    // Fixture: three TRM Labs titles that name only compliance, risk or legal work.
    const records = [
      post('fx-c1', 'AML Investigator', 'TRM Labs', '2026-12-02'),
      post('fx-c2', 'Compliance Officer', 'TRM Labs', '2026-12-03'),
      post('fx-c3', 'Legal Counsel', 'TRM Labs', '2026-12-04'),
    ];
    expect(CONCENTRATED_HIRING.detect(records, now)).toEqual([]);
    const v2 = CONCENTRATED_HIRING_V2.detect(records, now);
    expect(v2.map((one) => one.groupKey)).toEqual(['trm labs|COMPLIANCE']);
  });
});

/**
 * The Intuitive and Truelogic Software misses are NOT addressed by v2. Both
 * titles were already classifiable in v1 (ENGINEERING, DESIGN), v2 reads the
 * same families and the same title keys, so their miss is the group size —
 * fewer than HIRING_MIN_TITLES distinct titles from that employer in that family
 * inside the window — or a recognised detection in another family; which one
 * cannot be settled without Brain's feed rows. These tests pin what each version
 * actually does with them, so no claim of coverage rests on classification alone.
 */
describe('CONCENTRATED_HIRING v2 and the two recorded misses it does not change', () => {
  const intuitive = RECORDED[3]!;
  const truelogic = RECORDED[4]!;

  it('v2 reads them exactly as v1 does: same family, same distinct-title key', () => {
    for (const one of [intuitive, truelogic]) {
      expect(jobFamilyV2(one.title)?.key).toBe(jobFamily(one.title)?.key);
      expect(titleKeyV2(one.title)).toBe(titleKey(one.title));
    }
  });

  it('alone, neither v1 nor v2 keeps them: the rule needs three distinct titles per employer and family', () => {
    for (const one of [intuitive, truelogic]) {
      expect(CONCENTRATED_HIRING.detect([one], now)).toEqual([]);
      expect(CONCENTRATED_HIRING_V2.detect([one], now)).toEqual([]);
    }
    expect(CONCENTRATED_HIRING.detect(RECORDED, now)).toEqual([]);
    expect(CONCENTRATED_HIRING_V2.detect(RECORDED, now)).toEqual([]);
  });

  it('beside two other distinct titles from the same employer and family, v1 and v2 both keep them alike', () => {
    // Fixtures: two further titles per employer, in the recorded item's family.
    const records = [
      intuitive,
      post('fx-i1', 'Firmware Engineer', 'Intuitive', '2026-12-02'),
      post('fx-i2', 'Software Engineer', 'Intuitive', '2026-12-05'),
      truelogic,
      post('fx-t1', 'UX Designer', 'Truelogic Software', '2026-12-02'),
      post('fx-t2', 'Graphic Designer', 'Truelogic Software', '2026-12-05'),
    ];
    for (const detector of [CONCENTRATED_HIRING, CONCENTRATED_HIRING_V2]) {
      const kept = detector.detect(records, now).map((one) => [one.groupKey, [...one.memberIds].sort()]);
      expect(kept.sort()).toEqual([
        ['intuitive|ENGINEERING', ['fi_1138340', 'fi_fx-i1', 'fi_fx-i2']],
        ['truelogic software|DESIGN', ['fi_1138334', 'fi_fx-t1', 'fi_fx-t2']],
      ]);
    }
  });

  it('beside one other title, neither keeps them: v2 does not lower the bar to catch them', () => {
    // Fixtures: one further title per employer, in the recorded item's family.
    const records = [
      intuitive,
      post('fx-i1', 'Firmware Engineer', 'Intuitive', '2026-12-02'),
      truelogic,
      post('fx-t1', 'UX Designer', 'Truelogic Software', '2026-12-02'),
    ];
    expect(CONCENTRATED_HIRING.detect(records, now)).toEqual([]);
    expect(CONCENTRATED_HIRING_V2.detect(records, now)).toEqual([]);
  });

  it('the recorded Truelogic role posted for three clients is three titles in both versions', () => {
    // Fixture: the recorded role, posted for two further clients. A client suffix is not a region.
    const clients = [
      truelogic,
      post('fx-c1', 'Senior Product Designer - Fintech', 'Truelogic Software', '2026-12-05'),
      post('fx-c2', 'Senior Product Designer - Healthcare', 'Truelogic Software', '2026-12-06'),
    ];
    const v1 = CONCENTRATED_HIRING.detect(clients, now);
    const v2 = CONCENTRATED_HIRING_V2.detect(clients, now);
    expect(v1).toHaveLength(1);
    expect(v2.map((one) => [one.groupKey, [...one.memberIds].sort()])).toEqual(v1.map((one) => [one.groupKey, [...one.memberIds].sort()]));
  });
});

describe('CONCENTRATED_HIRING v2 counts one role posted for several regions or clients once', () => {
  // Fixture: one role, three regional posts, which v1 counts as three distinct titles.
  const regional = [
    post('fx-r1', 'Senior Software Engineer - EMEA', 'Acme', '2026-12-02'),
    post('fx-r2', 'Senior Software Engineer - APAC', 'Acme', '2026-12-03'),
    post('fx-r3', 'Senior Software Engineer, US', 'Acme', '2026-12-04'),
  ];

  it('v1 groups the three reposts as three titles; v2 as one, which does not reach the threshold', () => {
    expect(new Set(regional.map((one) => titleKey(one.title))).size).toBe(3);
    expect(new Set(regional.map((one) => titleKeyV2(one.title))).size).toBe(1);
    expect(CONCENTRATED_HIRING.detect(regional, now)).toHaveLength(1);
    expect(CONCENTRATED_HIRING_V2.detect(regional, now)).toEqual([]);
  });

  it('strips only a region, after a dash, a bar or a comma, and keeps any other qualifier', () => {
    expect(titleKeyV2('Solutions Architect, Onchain Compliance - EMEA')).toBe('solutions architect onchain compliance');
    expect(titleKeyV2('Software Engineer - Payments, EMEA')).toBe(titleKeyV2('Software Engineer - Payments'));
    expect(titleKeyV2('Software Engineer | APAC')).toBe(titleKeyV2('Software Engineer'));
    expect(titleKeyV2('Senior Product Designer - Travel & Hospitality')).toBe(titleKey('Senior Product Designer - Travel & Hospitality'));
    expect(titleKeyV2('Software Engineer, Payments')).not.toBe(titleKeyV2('Software Engineer, Infrastructure'));
    expect(titleKeyV2('Software Engineer - Payments')).not.toBe(titleKeyV2('Software Engineer - Infrastructure'));
  });
});

describe('CONCENTRATED_HIRING v2 does not misfile word prefixes or compound titles', () => {
  it.each([
    ['Taxonomy Specialist', 'FINANCE', false],
    ['Webinar Producer', 'ENGINEERING', false],
    ['Brand Ambassador', 'DESIGN', false],
    ['Sales Engineer', 'SALES', true],
    ['Customer Success Engineer', 'SUPPORT', true],
    ['Tax Manager', 'FINANCE', true],
    ['Web Developer', 'ENGINEERING', true],
    ['Senior Data Analyst', 'DATA', true],
  ] as const)('%s → %s is %s', (title, family, expected) => {
    expect(jobFamilyV2(title)?.key === family).toBe(expected);
  });
});

describe('CONCENTRATED_HIRING v2 is a SHADOW version beside v1, and no bar moved', () => {
  it('v2 starts in SHADOW and is installed beside v1, which stays installed, ACTIVE, version 1', () => {
    expect(CONCENTRATED_HIRING_V2.id).toBe('CONCENTRATED_HIRING');
    expect(CONCENTRATED_HIRING_V2.version).toBe(2);
    expect(CONCENTRATED_HIRING_V2.mode).toBe('SHADOW');
    expect(CONCENTRATED_HIRING.version).toBe(1);
    expect(CONCENTRATED_HIRING.mode).toBe('ACTIVE');
    expect(DETECTORS.filter((one) => one.id === 'CONCENTRATED_HIRING')).toEqual([CONCENTRATED_HIRING, CONCENTRATED_HIRING_V2]);
  });

  it('threshold, window, sources and v1 families are unchanged', () => {
    expect(HIRING_MIN_TITLES).toBe(3);
    expect(HIRING_WINDOW_MS).toBe(14 * 86_400_000);
    expect(CONCENTRATED_HIRING_V2.sources).toEqual(CONCENTRATED_HIRING.sources);
    expect(CONCENTRATED_HIRING_V2.lookbackMs).toBe(CONCENTRATED_HIRING.lookbackMs);
    expect(JOB_FAMILIES.map((one) => one.key)).toEqual(['DATA', 'DESIGN', 'WRITING', 'MARKETING', 'FINANCE', 'OPERATIONS', 'ENGINEERING', 'SALES', 'SUPPORT']);
  });

  it('two distinct titles stay below the threshold in v2', () => {
    const two = [post('fx-a', 'Compliance Analyst', 'Acme', '2026-12-02'), post('fx-b', 'Risk Officer', 'Acme', '2026-12-03')];
    expect(CONCENTRATED_HIRING_V2.detect(two, now)).toEqual([]);
  });
});

describe('CONCENTRATED_HIRING v2 keeps engineers in ENGINEERING and teams as distinct titles (review finding F3)', () => {
  it.each(['Compliance Engineer', 'Risk Engineer', 'Privacy Engineer', 'Legal Engineer', 'Regulatory Software Engineer'])(
    '%s reads as ENGINEERING in v2, as in v1',
    (title) => {
      expect(jobFamily(title)?.key).toBe('ENGINEERING');
      expect(jobFamilyV2(title)?.key).toBe('ENGINEERING');
    },
  );

  it('a compliance or risk engineer joins the employer ENGINEERING group in v2 exactly as in v1', () => {
    // Fixture: three engineering titles at one employer, two of them on compliance or risk.
    const records = [
      post('fx-e1', 'Compliance Engineer', 'Acme', '2026-12-02'),
      post('fx-e2', 'Risk Engineer', 'Acme', '2026-12-03'),
      post('fx-e3', 'Backend Engineer', 'Acme', '2026-12-04'),
    ];
    const v1 = CONCENTRATED_HIRING.detect(records, now);
    const v2 = CONCENTRATED_HIRING_V2.detect(records, now);
    expect(v1.map((one) => one.groupKey)).toEqual(['acme|ENGINEERING']);
    expect(v2.map((one) => one.groupKey)).toEqual(['acme|ENGINEERING']);
    expect(v2[0]!.memberIds.sort()).toEqual(v1[0]!.memberIds.sort());
  });

  it('one role hired for three teams is three distinct titles in v2, as in v1, and is detected', () => {
    // Fixture: genuine multi-team hiring, each team set off by a spaced dash.
    const records = [
      post('fx-t1', 'Software Engineer - Payments', 'Acme', '2026-12-02'),
      post('fx-t2', 'Software Engineer - Infrastructure', 'Acme', '2026-12-03'),
      post('fx-t3', 'Software Engineer - Platform', 'Acme', '2026-12-04'),
    ];
    expect(new Set(records.map((one) => titleKeyV2(one.title))).size).toBe(3);
    expect(CONCENTRATED_HIRING.detect(records, now)).toHaveLength(1);
    const v2 = CONCENTRATED_HIRING_V2.detect(records, now);
    expect(v2).toHaveLength(1);
    expect(v2[0]!.memberTitles).toHaveLength(3);
  });
});

describe('CONCENTRATED_HIRING v2 runs in production beside v1 (review finding F1)', () => {
  const live = new Date();
  const ago = (days: number) => new Date(live.getTime() - days * 86_400_000).toISOString();

  async function seed(): Promise<Map<string, string>> {
    const items = [
      // A group both versions keep: three DATA titles from one employer.
      ['acme-1', 'Data Analyst', 'Acme', 1],
      ['acme-2', 'Analytics Engineer', 'Acme', 3],
      ['acme-3', 'BI Developer', 'Acme', 6],
      // The recorded TRM Labs failure class: v1 reads no family for the architect title, so only v2 reaches three.
      ['trm-1', 'Solutions Architect, Onchain Compliance - EMEA', 'TRM Labs', 2],
      ['trm-2', 'Compliance Engineer', 'TRM Labs', 4],
      ['trm-3', 'Backend Engineer', 'TRM Labs', 5],
    ] as const;
    await insertFeedItems('remoteok', items.map(([id, title, org, d]) => ({ externalId: id, url: `https://remoteok.test/${id}`, title, body: null, organization: org, publishedAt: ago(d) })));
    const rows = await getDb().all<{ id: string; external_id: string }>("SELECT id, external_id FROM feed_items WHERE source = 'remoteok'");
    return new Map(rows.map((row) => [row.external_id, row.id]));
  }

  it('one runDetectors pass writes v2 rows in SHADOW, separate from v1 rows, and v2 covers nothing', async () => {
    await freshProject();
    const ids = await seed();
    const reports = await runDetectors({ now: live, rules: ['CONCENTRATED_HIRING'] });
    expect(reports.map((one) => [one.rule, one.mode])).toEqual([['CONCENTRATED_HIRING@1', 'ACTIVE'], ['CONCENTRATED_HIRING@2', 'SHADOW']]);
    expect(reports[0]).toMatchObject({ signals: 1, created: 1, covered: 3 });
    expect(reports[1]).toMatchObject({ signals: 2, created: 2, covered: 0, filed: 0 });

    const rows = await getDb().all<{ rule_version: number; group_key: string; mode: string; member_ids: string }>(
      "SELECT rule_version, group_key, mode, member_ids FROM feed_detections WHERE rule_id = 'CONCENTRATED_HIRING' ORDER BY rule_version, group_key",
    );
    expect(rows.map((row) => [Number(row.rule_version), row.group_key.split('|').slice(0, 2).join('|'), row.mode])).toEqual([
      [1, 'acme|DATA', 'ACTIVE'],
      [2, 'acme|DATA', 'SHADOW'],
      [2, 'trm labs|ENGINEERING', 'SHADOW'],
    ]);
    const trm = rows.find((row) => row.group_key.startsWith('trm labs|'))!;
    expect((JSON.parse(trm.member_ids) as string[]).sort()).toEqual([ids.get('trm-1'), ids.get('trm-2'), ids.get('trm-3')].sort());

    // Coverage is v1's alone: a SHADOW version never takes items away from the free screen.
    const covered = await getDb().all<{ item_id: string }>('SELECT DISTINCT item_id FROM feed_item_coverage');
    expect(covered.map((row) => row.item_id).sort()).toEqual([ids.get('acme-1'), ids.get('acme-2'), ids.get('acme-3')].sort());
  });

  it('each version reads only its own rows, and a second pass extends neither into the other', async () => {
    await freshProject();
    await seed();
    await runDetectors({ now: live, rules: ['CONCENTRATED_HIRING'] });
    const again = await runDetectors({ now: live, rules: ['CONCENTRATED_HIRING'] });
    expect(again.map((one) => [one.rule, one.created, one.extended])).toEqual([['CONCENTRATED_HIRING@1', 0, 0], ['CONCENTRATED_HIRING@2', 0, 0]]);
    expect((await getDb().all("SELECT id FROM feed_detections WHERE rule_id = 'CONCENTRATED_HIRING'")).length).toBe(3);

    const v1 = await ruleReading(CONCENTRATED_HIRING, live);
    const v2 = await ruleReading(CONCENTRATED_HIRING_V2, live);
    expect(v1).toMatchObject({ rule: 'CONCENTRATED_HIRING@1', detections: 1, members: 3 });
    expect(v2).toMatchObject({ rule: 'CONCENTRATED_HIRING@2', detections: 2, members: 6 });
  });
});
