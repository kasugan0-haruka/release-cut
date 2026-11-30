import { beforeEach, describe, expect, it, vi } from 'vitest';
import { seedScenario } from '../src/seed';
import { dependencies, roles } from '../src/scenario';
import * as jira from '../src/adapters/jira';
import * as confluence from '../src/adapters/confluence';

const platform = vi.hoisted(() => ({
  values: new Map<string, unknown>(),
  remaining: vi.fn(() => 25000),
  invocation: 0,
}));
vi.mock('@forge/api', async (original) => ({
  ...(await original<typeof import('@forge/api')>()),
  getAppContext: () => ({
    invocationRemainingTimeInMillis: platform.remaining,
    invocationId: String(++platform.invocation),
  }),
}));
type Conditions = {
  entityName: string;
  conditions: { filters: () => { property: string; condition: string; values: unknown[] }[] };
};
vi.mock('@forge/kvs', async (original) => ({
  ...(await original<typeof import('@forge/kvs')>()),
  kvs: {
    get: async (key: string) => structuredClone(platform.values.get(key)),
    set: async (key: string, value: unknown) => {
      platform.values.set(key, structuredClone(value));
    },
    entity: () => ({ get: async (key: string) => platform.values.get(key) }),
    transact: () => ({
      set: (key: string, value: { owner: string; expiresAt: number }, options: Conditions) => ({
        execute: async () => {
          const old = platform.values.get(key) as typeof value | undefined;
          const conditions = options.conditions.filters();
          expect(options.entityName).toBe('seed-lease');
          expect(conditions[0]).toMatchObject({ property: 'owner', condition: 'NOT_EXISTS' });
          expect(conditions[1]).toMatchObject({ property: 'expiresAt', condition: 'LESS_THAN_EQUAL_TO' });
          if (old && old.expiresAt > Number(conditions[1].values[0]))
            throw new Error('Conditional write conflict');
          platform.values.set(key, value);
        },
      }),
      delete: (key: string, options: Conditions) => ({
        execute: async () => {
          const holder = platform.values.get(key) as { owner: string };
          expect(options.conditions.filters()[0]).toMatchObject({
            property: 'owner',
            condition: 'EQUAL_TO',
            values: [holder.owner],
          });
          platform.values.delete(key);
        },
      }),
    }),
  },
}));
const issues = new Map<string, { key: string; summary: string }>(),
  pages = new Map<string, { id: string; body: string }>();
const edges = new Set<string>(),
  links = new Set<string>();
async function finish(space?: string) {
  for (let attempt = 0; attempt < 12; attempt++) {
    const result = await seedScenario('CUT', space);
    if (result.done || result.paused) return result;
  }
  throw new Error('Seeder did not finish within the bounded fixture.');
}
beforeEach(() => {
  vi.restoreAllMocks();
  platform.values.clear();
  platform.remaining.mockReturnValue(25000);
  issues.clear();
  pages.clear();
  edges.clear();
  links.clear();
  vi.spyOn(jira, 'seedMetadata').mockResolvedValue({
    projectId: '73',
    issueTypeId: '9',
    canLabel: true,
    blocks: { id: '90', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' },
  });
  vi.spyOn(jira, 'findSeedIssue').mockImplementation(async (_project, marker) => issues.get(marker)?.key);
  vi.spyOn(jira, 'createSeedIssue').mockImplementation(async (_p, _type, summary, marker) => {
    const key = `CUT-${issues.size + 1}`;
    issues.set(marker, { key, summary });
    return key;
  });
  vi.spyOn(jira, 'ensureDependency').mockImplementation(async (from, to) => {
    edges.add(`${from}>${to}`);
  });
  vi.spyOn(confluence, 'findSeedPage').mockImplementation(async (_space, title) => pages.get(title)?.id);
  vi.spyOn(confluence, 'createPage').mockImplementation(async (_space, title, body) => {
    const id = String(pages.size + 81);
    pages.set(title, { id, body });
    return id;
  });
  vi.spyOn(jira, 'siteOrigin').mockResolvedValue('https://cut.atlassian.net');
  vi.spyOn(jira, 'linkPage').mockImplementation(async (target, page) => {
    links.add(`${target}:${page.id}`);
  });
  vi.spyOn(jira, 'getIssue').mockImplementation(async (key) => ({
    key,
    id: '4',
    fields: { summary: 'Cutover', project: { key: 'CUT' }, status: { statusCategory: { key: 'new' } } },
  }));
});
describe('resumable real project seeder', () => {
  it('checkpoints phases, creates the complete blueprint and preserves judge changes on subsequent clicks', async () => {
    const first = await seedScenario('CUT', '8');
    expect(first.done).toBe(false);
    expect(first.progress).toBe(4);
    const result = await finish('8');
    expect(result).toMatchObject({ done: true, total: 16, progress: 16, targetKey: 'CUT-4' });
    expect(issues.size).toBe(7);
    const lookup = (r: string) => issues.get(`release-cut-73-${r.toLowerCase()}`)!.key;
    expect([...edges]).toEqual(dependencies.map(([a, b]) => `${lookup(a)}>${lookup(b)}`));
    expect([...links]).toEqual(['CUT-4:81', 'CUT-4:82']);
    const adr = pages.get('Release Architecture & ADR')!,
      runbook = pages.get('Cutover Runbook')!;
    expect(adr.body).toContain('ri:content-title="Cutover Runbook"');
    expect(runbook.body).toContain('ri:content-title="Release Architecture &amp; ADR"');
    expect(runbook.body).toContain('Verification Steps');
    expect(runbook.body).not.toContain('Rollback Plan');
    runbook.body = '<h2>Rollback Plan</h2>Restore traffic.';
    issues.get('release-cut-73-a')!.summary = 'Edited by judge';
    edges.delete('CUT-1>CUT-3');
    await finish('8');
    expect(jira.createSeedIssue).toHaveBeenCalledTimes(roles.length);
    expect(confluence.createPage).toHaveBeenCalledTimes(2);
    expect(jira.ensureDependency).toHaveBeenCalledTimes(5);
    expect(jira.linkPage).toHaveBeenCalledTimes(2);
    expect(issues.get('release-cut-73-a')?.summary).toBe('Edited by judge');
    expect(runbook.body).toContain('Restore traffic.');
    expect(edges.has('CUT-1>CUT-3')).toBe(false);
  });
  it('takes over an abandoned lease immediately after expiry even while its row still exists', async () => {
    platform.values.set('seed:v1:CUT:lock', { owner: 'abandoned', expiresAt: Date.now() - 1 });
    expect((await seedScenario('CUT')).progress).toBe(4);
    expect(platform.values.has('seed:v1:CUT:lock')).toBe(false);
  });
  it('serializes concurrent callers with a conditional KVS lease', async () => {
    const [a, b] = await Promise.all([seedScenario('CUT'), seedScenario('CUT')]);
    expect([a.progress, b.progress].sort()).toEqual([0, 4]);
    await finish();
    expect(jira.createSeedIssue).toHaveBeenCalledTimes(7);
    expect(pages.size).toBe(0);
    expect(platform.values.has('seed:v1:CUT:lock')).toBe(false);
  });
  it('recovers a committed Jira create whose response was lost and waits for delayed search indexing', async () => {
    vi.mocked(jira.createSeedIssue).mockImplementationOnce(async (_p, _type, summary, marker) => {
      issues.set(marker, { key: 'CUT-1', summary });
      throw new Error('response timed out');
    });
    await expect(seedScenario('CUT')).rejects.toThrow(/timed out/);
    vi.mocked(jira.findSeedIssue).mockResolvedValueOnce(undefined);
    expect(await seedScenario('CUT')).toMatchObject({ paused: true, progress: 0 });
    expect(await finish()).toMatchObject({ done: true, progress: 12 });
    expect(jira.createSeedIssue).toHaveBeenCalledTimes(7);
  });
  it('checks permission before an explicit retry, reconciles first and recovers an uncommitted pending create', async () => {
    vi.mocked(jira.createSeedIssue).mockRejectedValueOnce(new Error('network timeout'));
    await expect(seedScenario('CUT')).rejects.toThrow(/timeout/);
    expect(await seedScenario('CUT')).toMatchObject({ paused: true, progress: 0 });
    vi.mocked(jira.seedMetadata).mockRejectedValueOnce(
      new jira.ProductError('Check project permissions', 403)
    );
    await expect(seedScenario('CUT', '', true)).rejects.toThrow('403');
    expect(jira.createSeedIssue).toHaveBeenCalledTimes(1);
    const checks = vi.mocked(jira.findSeedIssue).mock.calls.length;
    expect(await seedScenario('CUT', '', true)).toMatchObject({ paused: false, progress: 4 });
    expect(vi.mocked(jira.findSeedIssue).mock.invocationCallOrder[checks]).toBeLessThan(
      vi.mocked(jira.createSeedIssue).mock.invocationCallOrder[1]
    );
    expect(await finish()).toMatchObject({ done: true, progress: 12, targetKey: 'CUT-4' });
    expect(issues.size).toBe(7);
  });
  it('reuses a pending create found during explicit reconciliation without another POST', async () => {
    platform.values.set('seed:v1:CUT', { step: 0, issues: {}, pages: [], space: null, pending: 'A' });
    issues.set('release-cut-73-a', { key: 'CUT-1', summary: '[A] Edited' });
    await seedScenario('CUT', undefined, true);
    await finish();
    expect(jira.createSeedIssue).toHaveBeenCalledTimes(6);
  });
  it.each(['', undefined])(
    'honors Jira-only requests (%s) after Confluence was selected',
    async (requested) => {
      await finish('8');
      vi.mocked(confluence.findSeedPage).mockClear();
      vi.mocked(jira.linkPage).mockClear();
      expect(await seedScenario('CUT', requested)).toMatchObject({
        done: true,
        targetKey: 'CUT-4',
        total: 12,
        progress: 12,
      });
      expect(confluence.findSeedPage).not.toHaveBeenCalled();
      expect(jira.linkPage).not.toHaveBeenCalled();
      expect(platform.values.get('seed:v1:CUT')).toMatchObject({ step: 16, space: '8', pages: ['81', '82'] });
    }
  );
  it('clears the pending intent on a definite Jira rejection and resumes after permission restoration', async () => {
    vi.mocked(jira.createSeedIssue).mockRejectedValueOnce(new jira.ProductError('Create issue', 403));
    await expect(seedScenario('CUT')).rejects.toThrow('403');
    await finish();
    expect(issues.size).toBe(7);
  });
  it('finishes Jira independently and attaches pages later when Confluence is connected', async () => {
    await finish();
    vi.mocked(confluence.findSeedPage).mockRejectedValueOnce(new jira.ProductError('Read space', 403));
    expect(await finish('8')).toMatchObject({
      done: true,
      targetKey: 'CUT-4',
      message: expect.stringContaining('403'),
    });
    expect(issues.size).toBe(7);
    expect(pages.size).toBe(0);
    await finish('8');
    expect(jira.createSeedIssue).toHaveBeenCalledTimes(7);
    expect(pages.size).toBe(2);
  });
  it('recovers a page committed before a lost response without rewriting it', async () => {
    await finish();
    vi.mocked(confluence.createPage).mockImplementationOnce(async (_space, title, body) => {
      pages.set(title, { id: '81', body });
      throw new Error('network interruption');
    });
    expect(await seedScenario('CUT', '8')).toMatchObject({
      done: true,
      targetKey: 'CUT-4',
      message: expect.stringContaining('interruption'),
    });
    await finish('8');
    expect(confluence.createPage).toHaveBeenCalledTimes(2);
  });
  it('declines an invocation with insufficient budget and passes the invocation deadline to remote writes', async () => {
    platform.remaining.mockReturnValueOnce(5000);
    await expect(seedScenario('CUT')).rejects.toThrow('Insufficient invocation time');
    expect(jira.seedMetadata).not.toHaveBeenCalled();
    await seedScenario('CUT');
    expect(vi.mocked(jira.createSeedIssue).mock.calls[0][4]).toBeInstanceOf(AbortSignal);
  });
  it('does not expose the saved target to a caller who lost issue access', async () => {
    await finish();
    vi.mocked(jira.getIssue).mockRejectedValueOnce(new jira.ProductError('Read issue', 404));
    await expect(seedScenario('CUT')).rejects.toThrow('404');
  });
});
