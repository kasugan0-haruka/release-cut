import { beforeEach, describe, expect, it, vi } from 'vitest';
import { inspectStorage, auditEvidence } from '../src/evidence';
import { baselineKey, diffRehearsal, saveBaseline, snapshot } from '../src/rehearsal';
import { blueprint } from '../src/scenario';
import { kvs } from '@forge/kvs';
const getStored = vi.hoisted(() => vi.fn<(key: string) => Promise<unknown>>());
vi.mock('@forge/kvs', () => ({ kvs: { get: getStored, set: vi.fn() } }));
const at = '2026-11-30T10:00:00.000Z';
beforeEach(() => vi.resetAllMocks());
describe('Confluence evidence', () => {
  it.each([
    '<p>Verification Steps and architecture</p>',
    '<pre><h1>Rollback</h1>procedure</pre>',
    '<ac:structured-macro ac:name="code"><ac:plain-text-body><![CDATA[<h1>ADR</h1>done]]></ac:plain-text-body></ac:structured-macro>',
    '<h2><code>Test Plan</code></h2><p>Run it</p>',
    '<h2>Smoke Check</h2>&nbsp;<h2>Notes</h2>Check telemetry',
    '<h2>Rollback Plan</h2><h3>Recovery Plan</h3><h2>Next</h2>Restore traffic',
    '<h3>ADR</h3><p>TBD</p>',
    '<h2>Rollback</h2><p><em>T</em>BD.</p><p>TO<strong>DO</strong></p>',
    '<h2>Test Plan</h2><ac:placeholder><p>Describe the verification procedure.</p></ac:placeholder>',
    '<h2><ac:placeholder>Architecture</ac:placeholder></h2><p>Body under a template heading.</p>',
    '<h2>ADR</h2><p><b>N</b>/A</p><p>TODO!</p>',
    '<h1>Rollback</h1><code>revert</code><!-- verify -->',
  ])('rejects false evidence in %s', (storage) => {
    expect([...inspectStorage(storage)]).toEqual([]);
  });
  it('accepts nested headings with substantive body, formatted titles and alternate gate names', () => {
    const html =
      '<H1>Platform ADR</H1><h2>Test <em>Plan</em></h2><p>Compare row counts.</p><h1>Backout</h1><ul><li>Restore the previous mapping.</li></ul>';
    expect([...inspectStorage(html)].sort()).toEqual(['architecture', 'rollback', 'verification']);
    expect([
      ...inspectStorage('<h2>Rollback</h2><p>T<i>BD</i></p><p>Restore the <em>previous</em> version.</p>'),
    ]).toEqual(['rollback']);
    expect([...inspectStorage('<h6>Recovery Plan</h6>Revert the flag.')]).toEqual(['rollback']);
  });
  it('returns page identity and version, with positive evidence surviving partial visibility', () => {
    const { pages } = blueprint();
    expect(auditEvidence(pages, ['A page became inaccessible.']).gates).toMatchObject({
      architecture: { state: 'PASS', sources: [{ id: '1', version: 1 }] },
      verification: { state: 'PASS' },
      rollback: { state: 'INDETERMINATE' },
    });
  });
});
describe('baseline and five dimensions of drift', () => {
  it('replays the recorded multi-fix set and finds all five changes on fresh data', () => {
    const { graph, pages } = blueprint();
    const base = snapshot(graph, auditEvidence(pages), ['B', 'A'], at);
    graph.links = graph.links.filter((e) => e.from !== 'C');
    graph.links.push({ id: 'new-link', from: 'Z', to: 'W' });
    pages[1] = {
      ...pages[1],
      version: 2,
      storage: '<h2>Rollback Plan</h2><p>Restore the previous deployment and verify telemetry.</p>',
    };
    const d = diffRehearsal(base, graph, auditEvidence(pages));
    expect(d).toEqual({
      addedBlockers: [{ from: 'Z', to: 'W', id: 'new-link' }],
      removedBlockers: [{ from: 'C', to: 'D', id: 'preview-C-D' }],
      newlyBlockedFromUnblockSet: ['W'],
      resolvedEvidenceGaps: ['rollback'],
      newEvidenceGaps: ['verification'],
      indeterminate: [],
    });
  });
  it('hides disappeared keys, suppresses false removals and marks lost access indeterminate', () => {
    const { graph, pages } = blueprint();
    const base = snapshot(graph, auditEvidence(pages), ['A', 'B'], at);
    graph.issues = graph.issues.filter((i) => i.key !== 'A');
    graph.links = graph.links.filter((e) => e.from !== 'A');
    const d = diffRehearsal(
      base,
      graph,
      auditEvidence(pages.slice(1), ['Some pages are no longer visible.'])
    );
    expect(d.indeterminate).toEqual(
      expect.arrayContaining([expect.stringMatching(/visibility/), expect.stringMatching(/replayed/)])
    );
    expect(d.removedBlockers).toEqual([]);
    expect(d.newEvidenceGaps).toEqual([]);
    expect(d.newlyBlockedFromUnblockSet).toEqual([]);
    expect(JSON.stringify(d)).not.toContain('preview-A');
  });
  it.each([true, false])(
    'classifies a newly visible blocker as indeterminate with baseline completeness %s',
    (complete) => {
      const { graph, pages } = blueprint();
      const evidence = auditEvidence(pages);
      const baselineGraph = {
        ...graph,
        issues: graph.issues.filter((i) => i.key !== 'Z'),
        coverage: { ...graph.coverage, complete },
      };
      const base = snapshot(baselineGraph, evidence, ['A', 'B'], at);
      graph.links.push({ from: 'Z', to: 'W', id: 'newly-visible' }, { from: 'C', to: 'R', id: 'comparable' });
      const drift = diffRehearsal(base, graph, evidence);
      expect(drift.addedBlockers).toEqual([{ from: 'C', to: 'R', id: 'comparable' }]);
      expect(drift.indeterminate.join(' ')).toMatch(/Z → W.*newly-visible.*visibility/);
      expect(drift.newlyBlockedFromUnblockSet).toEqual([]);
    }
  );
  it('compares replayed readiness even if a previously unlocked item is now actually ready or done', () => {
    const { graph, pages } = blueprint(),
      e = auditEvidence(pages);
    const base = snapshot(graph, e, ['A', 'B'], at);
    graph.issues
      .filter((i) => ['A', 'B'].includes(i.key))
      .forEach((i) => {
        i.done = true;
      });
    expect(diffRehearsal(base, graph, e).newlyBlockedFromUnblockSet).toEqual([]);
    graph.issues.find((i) => i.key === 'W')!.done = true;
    graph.links.push({ id: 'late', from: 'Z', to: 'W' });
    expect(diffRehearsal(base, graph, e).newlyBlockedFromUnblockSet).toEqual([]);
  });
  it('fingerprints canonical content, isolates caller keys and reuses the original timestamp', async () => {
    const { graph, pages } = blueprint();
    const original = snapshot(graph, auditEvidence(pages), ['A', 'B'], at);
    graph.links.reverse();
    graph.issues.reverse();
    pages.reverse();
    const next = snapshot(graph, auditEvidence(pages), ['B', 'A'], '2026-12-01T00:00:00Z');
    expect(next.fingerprint).toBe(original.fingerprint);
    expect(baselineKey('one', '1')).not.toBe(baselineKey('two', '1'));
    await saveBaseline('one', original);
    getStored.mockResolvedValue(original);
    expect(await saveBaseline('one', next)).toEqual(original);
    expect(kvs.set).toHaveBeenCalledTimes(1);
    graph.issues.find((i) => i.key === 'A')!.secured = true;
    expect(snapshot(graph, auditEvidence(pages), ['A', 'B'], at).fingerprint).not.toBe(original.fingerprint);
  });
  it('rejects UTF-8 byte sizes at and above the storage budget before calling KVS', async () => {
    const { graph, pages } = blueprint(),
      base = snapshot(graph, auditEvidence(pages), [], at);
    const n = 240 * 1024 - Buffer.byteLength(JSON.stringify(base));
    await expect(
      saveBaseline('sample', { ...base, targetKey: base.targetKey + 'x'.repeat(n) })
    ).rejects.toThrow('240 KiB');
    await expect(saveBaseline('sample', { ...base, targetKey: '门'.repeat(90000) })).rejects.toThrow(
      '240 KiB'
    );
    expect(kvs.set).not.toHaveBeenCalled();
    await expect(
      saveBaseline('sample', { ...base, targetKey: base.targetKey + 'x'.repeat(n - 1) })
    ).resolves.toBeDefined();
  });
});
