import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import React from 'react';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { Workspace } from '../src/ui/Workspace';
import { IssueContext } from '../src/ui/IssueContext';
import { graph as connectorApi } from '@forge/teamwork-graph';
import { Queue } from '@forge/events';
import { NeedsAuthenticationError } from '@forge/api';
import * as jira from '../src/adapters/jira';
import * as confluence from '../src/adapters/confluence';
import * as curated from '../src/adapters/graph-read';
import {
  analyzeReleaseCut,
  handler,
  onConnectionChange,
  recordRehearsal,
  simulateUnblock,
  syncRehearsal,
  validateRehearsalConnection,
} from '../src';
import { blueprint } from '../src/scenario';
import type { Report } from '../src/contracts';
import type { Change } from '../src/connector';
import { seedScenario } from '../src/seed';

const memory = vi.hoisted(() => new Map<string, unknown>());
const bridge = vi.hoisted(() =>
  vi.fn<(key: string, payload?: Record<string, unknown>) => Promise<unknown>>()
);
vi.mock('@forge/bridge', () => ({ makeInvoke: () => bridge }));
vi.mock('@forge/react', () =>
  Object.fromEntries(
    [
      'Box',
      'Button',
      'DynamicTable',
      'Heading',
      'Inline',
      'Label',
      'Lozenge',
      'SectionMessage',
      'Select',
      'Spinner',
      'Stack',
      'Tab',
      'TabList',
      'TabPanel',
      'Tabs',
      'Text',
      'Textfield',
    ].map((key) => [key, key])
  )
);
const ctx = vi.hoisted(() => ({
  appAri: 'ari:cloud:ecosystem::app/freshly-registered',
  accountId: 'recorder' as string | undefined,
  license: undefined as { active?: boolean; isActive?: boolean } | undefined,
  installation: { contexts: [{ cloudId: 'site' }] },
}));
vi.mock('@forge/api', async (original) => ({
  ...(await original<typeof import('@forge/api')>()),
  getAppContext: () => ctx,
}));
vi.mock('@forge/kvs', () => ({
  WhereConditions: { beginsWith: (prefix: string) => prefix },
  kvs: {
    get: async (k: string) => structuredClone(memory.get(k)),
    set: async (k: string, v: unknown) => {
      memory.set(k, structuredClone(v));
    },
    delete: async (k: string) => {
      memory.delete(k);
    },
    query: () => ({
      where: (_key: string, prefix: string) => ({
        getMany: async () => ({
          results: [...memory]
            .filter(([key]) => key.startsWith(prefix))
            .map(([key, value]) => ({ key, value })),
        }),
      }),
    }),
  },
}));
vi.mock('../src/seed', () => ({ seedScenario: vi.fn() }));
const mapping: Record<string, string> = {
  A: 'CUT-1',
  B: 'CUT-2',
  W: 'CUT-3',
  R: 'CUT-4',
  C: 'CUT-5',
  D: 'CUT-6',
  Z: 'CUT-7',
};
function siteGraph() {
  const { graph } = blueprint();
  graph.targetKey = mapping.R;
  graph.issues = graph.issues.map((i, index) => ({ ...i, key: mapping[i.key], id: String(10000 + index) }));
  graph.links = graph.links.map((e) => ({ ...e, from: mapping[e.from], to: mapping[e.to] }));
  return graph;
}
const input = { targetKey: 'CUT-4', assumedDone: 'CUT-1, CUT-2' };
const change = (action: Change['action'], connectionId = 'connection-1') =>
  onConnectionChange({ body: { action, connectionId, configProperties: { publishRehearsals: true } } });
const ui = (functionKey: string, payload: Record<string, unknown>, runtime?: Record<string, unknown>) =>
  handler({ call: { functionKey, payload }, context: { extension: { project: { key: 'CUT' } } } }, runtime);
let liveGraph = siteGraph(),
  pages = blueprint().pages;
beforeEach(() => {
  vi.restoreAllMocks();
  vi.clearAllMocks();
  memory.clear();
  ctx.license = undefined;
  ctx.accountId = 'recorder';
  liveGraph = siteGraph();
  pages = blueprint().pages;
  vi.spyOn(jira, 'getIssue').mockImplementation(async (key) => {
    const i = liveGraph.issues.find((i) => i.key === key);
    if (!i) throw new jira.ProductError('Read Jira issue', 404);
    return {
      key: i.key,
      id: i.id,
      fields: {
        summary: i.summary,
        security: i.secured ? { id: 'protected' } : null,
        issuerestriction: { issuerestrictions: {} },
        status: { statusCategory: { key: 'new' } },
        project: { key: 'CUT' },
      },
    };
  });
  vi.spyOn(jira, 'linkTypes').mockResolvedValue([]);
  vi.spyOn(jira, 'siteOrigin').mockResolvedValue('https://cut.atlassian.net');
  vi.spyOn(jira, 'loadGraph').mockImplementation(async (target) => ({
    ...structuredClone(liveGraph),
    targetKey: target.key,
  }));
  vi.spyOn(jira, 'remotePages').mockResolvedValue({ values: ['1'], reasons: [] });
  vi.spyOn(curated, 'linkedPages').mockImplementation(async (_site, id) => ({
    values: id === '1' ? ['2'] : ['3'],
    reasons: [],
  }));
  vi.spyOn(confluence, 'getPage').mockImplementation(async (id) => {
    const page = pages.find((p) => p.id === id);
    if (!page) throw new jira.ProductError('Read Confluence storage', 403);
    return page;
  });
  vi.spyOn(connectorApi, 'setObjects').mockImplementation(async ({ objects }) => ({
    success: true,
    results: {
      accepted: objects.map((o) => ({ entityType: 'atlassian:document', entityId: { id: o.id } })),
      rejected: [],
    },
  }));
  vi.spyOn(connectorApi, 'setRelationships').mockImplementation(async ({ relationships }) => ({
    success: true,
    results: {
      [relationships[0].type!]: relationships.map((r) => ({
        ...r,
        updateSequenceNumber: r.updateSequenceNumber!,
      })),
    },
  }));
  vi.spyOn(Queue.prototype, 'push').mockResolvedValue({ jobId: 'job-7' });
});
describe('real resolver, Rovo and MCP service paths', () => {
  it('returns the same live analysis and multi-fix projection from every surface, including exactly one page hop', async () => {
    const report = await analyzeReleaseCut(input);
    expect(await ui('analyze', input)).toEqual(report);
    expect(report.evidence.gates).toMatchObject({
      architecture: { state: 'PASS' },
      verification: { state: 'PASS' },
      rollback: { state: 'GAP' },
    });
    expect(curated.linkedPages).toHaveBeenCalledWith('site', '1');
    expect(curated.linkedPages).not.toHaveBeenCalledWith('site', '2');
    expect(await ui('simulate', { ...input, assumedDone: ['CUT-1', 'CUT-2'] })).toEqual(
      await simulateUnblock(input)
    );
    expect(report.simulation.newlyReady).toEqual(['CUT-3']);
    expect(recordRehearsal).toBeTypeOf('function');
  });
  it('records an idempotent baseline while disconnected and returns all live changes through the same API', async () => {
    const first = await recordRehearsal(input);
    expect(first.receipt.state).toBe('DISCONNECTED');
    expect(await ui('record', input)).toEqual(first);
    expect(connectorApi.setObjects).not.toHaveBeenCalled();
    liveGraph.links.push({ from: 'CUT-7', to: 'CUT-3', id: 'new-92' });
    pages[1] = {
      ...pages[1],
      version: 2,
      storage: pages[1].storage + '<h2>Rollback Plan</h2><p>Restore traffic.</p>',
    };
    expect((await analyzeReleaseCut({ targetKey: 'CUT-4' })).drift).toMatchObject({
      addedBlockers: [{ id: 'new-92' }],
      newlyBlockedFromUnblockSet: ['CUT-3'],
      resolvedEvidenceGaps: ['rollback'],
    });
  });
  it('isolates user baselines and never returns a baseline after the target becomes inaccessible', async () => {
    await recordRehearsal(input);
    ctx.accountId = 'different-user';
    expect((await analyzeReleaseCut(input)).baseline).toBeNull();
    vi.mocked(jira.getIssue).mockRejectedValue(new jira.ProductError('Read issue', 403));
    await expect(ui('analyze', input)).rejects.toThrow('403');
    await expect(ui('indexStatus', input)).rejects.toThrow('403');
  });
  it('rejects unknown assumptions and resolves seeding project from the trusted extension', async () => {
    await expect(simulateUnblock({ ...input, assumedDone: 'CUT-999' })).rejects.toThrow(/visible/);
    await ui('seed', { project: 'FAKE', spaceId: '10' });
    expect(seedScenario).toHaveBeenCalledWith('CUT', '10', false);
  });
  it('authorizes on trusted invocation metadata for every callable write and never accepts a payload license', async () => {
    const denied = { license: { active: false } };
    await expect(ui('record', { ...input, license: { active: true } }, denied)).rejects.toThrow(/license/);
    await expect(recordRehearsal(input, denied)).rejects.toThrow(/license/);
    await expect(ui('seed', {}, denied)).rejects.toThrow(/license/);
    expect(jira.getIssue).not.toHaveBeenCalled();
    expect(seedScenario).not.toHaveBeenCalled();
  });
  it('uses the trusted action principal/Forge resolver account and ignores actor values in the tool payload', async () => {
    ctx.accountId = undefined;
    await recordRehearsal(input, { principal: { accountId: 'owner' } });
    const same = (await ui(
      'analyze',
      { ...input, accountId: 'other' },
      { principal: { accountId: 'owner' } }
    )) as Report;
    expect(same.baseline).toBeTruthy();
    expect((await analyzeReleaseCut(input, { accountId: 'other' })).baseline).toBeNull();
    await expect(analyzeReleaseCut(input)).rejects.toThrow(/same Atlassian account/);
  });
  it.each([analyzeReleaseCut, simulateUnblock, recordRehearsal])(
    'translates an asUser consent exception on every external tool',
    async (operation) => {
      vi.mocked(jira.getIssue).mockRejectedValue(
        new NeedsAuthenticationError('Authentication required', 'atlassian')
      );
      await expect(operation(input)).rejects.toThrow(
        /Open Release Cut in Jira once.*grant user consent.*same Atlassian account/
      );
    }
  );
  it('preserves partial graph pages and reports unknown short links as indeterminate gates', async () => {
    vi.mocked(jira.remotePages).mockResolvedValue({ values: ['1'], reasons: ['Unknown tiny link.'] });
    vi.mocked(curated.linkedPages).mockResolvedValue({ values: ['2'], reasons: ['Traversal truncated.'] });
    const report = await analyzeReleaseCut(input);
    expect(report.evidence.gates.verification.state).toBe('PASS');
    expect(report.evidence.gates.rollback.state).toBe('INDETERMINATE');
    expect(report.evidence.reasons).toEqual(['Traversal truncated.', 'Unknown tiny link.']);
  });
  it('shares a permission-checked per-project custom mapping across all three actions', async () => {
    const type = { id: '107', name: 'Launch order', inward: 'receives', outward: 'supplies' };
    vi.mocked(jira.linkTypes).mockResolvedValue([type]);
    const permission = vi.spyOn(jira, 'requireProjectPermissions').mockResolvedValue(undefined);
    const mapping = { linkTypeId: '107', blockingDirection: 'inward' };
    await ui('configureDependency', { project: 'UNTRUSTED', mapping });
    expect(permission).toHaveBeenCalledWith('CUT', ['BROWSE_PROJECTS', 'LINK_ISSUES']);
    expect(memory.get('dependency-mapping:CUT')).toEqual(mapping);
    await recordRehearsal(input);
    await analyzeReleaseCut(input);
    await simulateUnblock(input);
    expect(vi.mocked(jira.loadGraph).mock.calls.every(([, m]) => m?.linkTypeId === '107')).toBe(true);
    expect(vi.mocked(jira.loadGraph).mock.calls[1][2]).toContain('10003');
    permission.mockRejectedValueOnce(new Error('Link Issues required'));
    await expect(ui('configureDependency', { mapping: null })).rejects.toThrow(/Link Issues/);
    await ui('configureDependency', { mapping: null });
    expect(memory.has('dependency-mapping:CUT')).toBe(false);
  });
  it('shows incomplete evidence without turning permission loss into a missing gate', async () => {
    await recordRehearsal(input);
    pages = pages.slice(0, 1);
    const r = (await ui('analyze', input)) as Report;
    expect(r.evidence.gates.verification.state).toBe('INDETERMINATE');
    expect(r.drift?.newEvidenceGaps).toEqual([]);
    expect(r.drift?.indeterminate.length).toBeGreaterThan(0);
  });
});
describe('UI Kit surfaces using the same resolver', () => {
  let mounted: ReactTestRenderer | undefined;
  afterEach(async () => {
    await act(async () => {
      mounted?.unmount();
    });
    mounted = undefined;
  });
  const button = (label: string) =>
    mounted!.root.findAll((n) => n.props.children === label && typeof n.props.onClick === 'function')[0];
  const labels = () =>
    mounted!.root
      .findAll((n) => typeof n.type === 'string' && ['Text', 'Lozenge'].includes(n.type))
      .map((n) => n.children.filter((value) => typeof value === 'string').join(''));
  it('isolates blueprint data, seeds once, simulates a real multi-fix and shows the saved receipt', async () => {
    let seeded = false;
    vi.spyOn(jira, 'projectIssues').mockImplementation(async () => ({
      truncated: false,
      issues: seeded ? await Promise.all(liveGraph.issues.map((i) => jira.getIssue(i.key))) : [],
    }));
    vi.spyOn(confluence, 'listSpaces').mockResolvedValue([{ id: '9', key: 'OPS', name: 'Operations' }]);
    vi.spyOn(curated, 'assignedWork').mockResolvedValue({ values: [], reasons: [] });
    vi.mocked(seedScenario).mockImplementation(async () => {
      seeded = true;
      return { done: true, targetKey: 'CUT-4', progress: 16, total: 16, message: 'Scenario ready.' };
    });
    bridge.mockImplementation((key, payload = {}) => ui(key, payload));
    await act(async () => {
      mounted = create(React.createElement(Workspace));
    });
    await act(async () => {
      button('Blueprint Preview').props.onClick();
    });
    expect(button('Record Rehearsal Baseline').props.isDisabled).toBe(true);
    expect(bridge.mock.calls.map(([key]) => key)).not.toContain('analyze');
    const choose = async (values: string[]) =>
      act(async () => {
        mounted!.root.findByProps({ inputId: 'fix-set' }).props.onChange(values.map((value) => ({ value })));
      });
    await choose(['A', 'B']);
    expect(labels()).toContain('Newly ready · W');
    await act(async () => {
      await button('Seed Realistic Demo Scenario').props.onClick();
    });
    expect(seedScenario).toHaveBeenCalledTimes(1);
    expect(seedScenario).toHaveBeenCalledWith('CUT', '9', false);
    expect(button('Blueprint Preview')).toBeUndefined();
    const values = mounted!.root
      .findByProps({ inputId: 'fix-set' })
      .props.options.map((o: { value: string }) => o.value);
    expect(values).toContain('CUT-1');
    expect(values).not.toContain('A');
    await choose(['CUT-1', 'CUT-2']);
    expect(labels()).toContain('Newly ready · CUT-3');
    await act(async () => {
      await button('Record Rehearsal Baseline').props.onClick();
    });
    expect(bridge).toHaveBeenCalledWith('record', { targetKey: 'CUT-4', assumedDone: ['CUT-1', 'CUT-2'] });
    expect(labels()).toContain('DISCONNECTED');
  });
  function projectFor(keys: string[]) {
    return {
      issues: keys.map((key) => ({ key, summary: key })),
      assignedKeys: [],
      assignmentNotice: null,
      customTypes: [],
      mapping: null,
      mappingNotice: null,
      truncated: false,
    };
  }
  it('renders a moved target by canonical key, ignores stale responses, and records against the displayed target', async () => {
    const canonical = await analyzeReleaseCut(input);
    let oldResponse!: (value: Report) => void;
    bridge.mockImplementation(async (key, payload) => {
      if (key === 'workspace') return projectFor(['OLD-1', 'NEW-1']);
      if (key === 'spaces') return { spaces: [], notice: null };
      if (key === 'analyze' && payload?.targetKey === 'OLD-1')
        return new Promise<Report>((resolve) => {
          oldResponse = resolve;
        });
      if (key === 'record') return { receipt: { state: 'DISCONNECTED', detail: 'Saved.' } };
      return canonical;
    });
    await act(async () => {
      mounted = create(React.createElement(Workspace));
    });
    await act(async () => {
      mounted!.root.findByProps({ inputId: 'release-target' }).props.onChange({ value: 'NEW-1' });
    });
    await act(async () => {
      oldResponse({ ...canonical, graph: { ...canonical.graph, targetKey: 'STALE-1' } });
    });
    expect(mounted!.root.findByProps({ inputId: 'release-target' }).props.value.value).toBe('CUT-4');
    expect(mounted!.root.findAllByProps({ label: 'Inspecting live dependencies and runbooks' })).toHaveLength(
      0
    );
    await act(async () => {
      await button('Record Rehearsal Baseline').props.onClick();
    });
    expect(bridge).toHaveBeenCalledWith('record', { targetKey: 'CUT-4', assumedDone: [] });
    await act(async () => {
      mounted!.update(React.createElement(IssueContext, { issueKey: 'NEW-1' }));
    });
    expect(mounted!.root.findAllByProps({ label: 'Checking issue readiness' })).toHaveLength(0);
    expect(labels()).toContain('Direct blockers · CUT-3');
  });
  it('saves a selected custom link direction from the workspace picker', async () => {
    const type = { id: '42', name: 'Handoff', inward: 'receives', outward: 'sends' };
    bridge.mockImplementation(async (key) => {
      if (key === 'workspace') return { ...projectFor([]), customTypes: [type] };
      return key === 'spaces' ? { spaces: [] } : { saved: true };
    });
    await act(async () => {
      mounted = create(React.createElement(Workspace));
    });
    const select = mounted!.root.findByProps({ inputId: 'dependency-type' });
    expect(select.props.options).toHaveLength(3);
    await act(async () => {
      await select.props.onChange({ value: '42/inward' });
    });
    expect(bridge).toHaveBeenCalledWith('configureDependency', {
      mapping: { linkTypeId: '42', blockingDirection: 'inward' },
    });
  });
  it('stops on lease contention and honors Pause and explicit retry from the project UI', async () => {
    let finishStep!: (value: unknown) => void;
    let clicks = 0;
    bridge.mockImplementation(async (key) => {
      if (key === 'workspace') return projectFor([]);
      if (key === 'spaces') return { spaces: [], notice: null };
      if (key !== 'seed') throw new Error('Unexpected UI call ' + key);
      clicks++;
      const partial = { progress: 1, total: 12, done: false, message: 'Step 1' };
      if (clicks === 1) return { ...partial, contended: true };
      if (clicks === 2) return { ...partial, paused: true };
      return new Promise((resolve) => {
        finishStep = resolve;
      });
    });
    await act(async () => {
      mounted = create(React.createElement(Workspace));
    });
    await act(async () => {
      await button('Seed Realistic Demo Scenario').props.onClick();
    });
    expect(clicks).toBe(1);
    expect(labels().join(' ')).toContain('1/12');
    await act(async () => {
      await button('Seed Realistic Demo Scenario').props.onClick();
    });
    let running!: Promise<unknown>;
    await act(async () => {
      running = button('Retry / Reconcile Interrupted Step').props.onClick();
    });
    expect(bridge).toHaveBeenLastCalledWith('seed', { spaceId: undefined, retryPending: true });
    await act(async () => {
      button('Pause').props.onClick();
    });
    await act(async () => {
      finishStep({ progress: 2, total: 12, done: false, message: 'Advanced' });
      await running;
    });
    expect(clicks).toBe(3);
    expect(labels().join(' ')).toContain('2/12');
    expect(button('Pause')).toBeUndefined();
  });
  it('bounds seed invocations even when the server keeps reporting forward progress', async () => {
    let count = 0;
    bridge.mockImplementation(async (key) =>
      key === 'workspace'
        ? projectFor([])
        : key === 'spaces'
          ? { spaces: [], notice: null }
          : { progress: ++count, total: 200, done: false, message: 'Advanced' }
    );
    await act(async () => {
      mounted = create(React.createElement(Workspace));
    });
    await act(async () => {
      await button('Seed Realistic Demo Scenario').props.onClick();
    });
    expect(count).toBe(16);
    expect(labels().join(' ')).toContain('Paused');
  });
  it('shows a real issue bottleneck badge, direct blockers, a single-fix projection and gate summary', async () => {
    bridge.mockImplementation((key, payload = {}) => ui(key, payload));
    await act(async () => {
      mounted = create(React.createElement(IssueContext, { issueKey: 'CUT-3' }));
    });
    const text = labels().join(' ');
    expect(text).toContain('CUT-1, CUT-2');
    expect(text).toContain('Strict bottleneck for CUT-4');
    expect(text).toContain('Rehearse ');
    expect(text).toContain('rollback');
  });
});
describe('connector and queue lifecycle', () => {
  it('requires publication acknowledgement and writes four documents before acknowledging the relationship', async () => {
    expect(
      validateRehearsalConnection({ body: { configProperties: { publishRehearsals: 'false' } } }).success
    ).toBe(false);
    expect(
      validateRehearsalConnection({ body: { configProperties: { publishRehearsals: 'true' } } }).success
    ).toBe(true);
    await change('CREATED');
    await change('UPDATED');
    const r = await recordRehearsal(input);
    expect(r.receipt.state).toBe('ACCEPTED');
    const { objects, connectionId } = vi.mocked(connectorApi.setObjects).mock.calls[0][0];
    expect(connectionId).toBe('connection-1');
    expect(objects).toHaveLength(4);
    expect(objects[0]).toHaveProperty('displayName', expect.stringContaining('CUT-4'));
    expect(JSON.stringify(objects[0])).toContain('CUT-1, CUT-2');
    for (const child of objects.slice(1))
      expect(child.parentKey).toEqual({ type: 'atlassian:document', value: { entityId: objects[0].id } });
    expect(vi.mocked(connectorApi.setObjects).mock.invocationCallOrder[0]).toBeLessThan(
      vi.mocked(connectorApi.setRelationships).mock.invocationCallOrder[0]
    );
    expect(Queue.prototype.push).toHaveBeenCalledTimes(1);
    const watch = vi.mocked(Queue.prototype.push).mock.calls[0][0] as Parameters<typeof syncRehearsal>[0];
    expect(await syncRehearsal(watch)).toEqual({ state: 'ACCEPTED' });
    expect(connectorApi.setObjects).toHaveBeenCalledTimes(1);
    vi.spyOn(connectorApi, 'getObjectIndexStatusByExternalId').mockResolvedValue({
      success: true,
      objectType: 'atlassian:document',
      externalId: objects[0].id,
      entityId: '1',
      status: 'INDEXED',
      checkedAt: '2026-11-30T10:00:00Z',
    });
    expect(await ui('indexStatus', input)).toBe('INDEXED');
    expect(connectorApi.getObjectIndexStatusByExternalId).toHaveBeenCalledWith({
      connectionId,
      objectType: 'atlassian:document',
      externalId: objects[0].id,
    });
  });
  it.each([true, false])(
    'accepts both callback envelopes (wrapped %s), rejects absent consent and always cleans up on delete',
    async (wrapped) => {
      const config = { name: 'Release Cut', configProperties: { publishRehearsals: 'true' } };
      const wrap = <T>(value: T) => (wrapped ? { body: value } : value);
      expect(validateRehearsalConnection(wrap(config)).success).toBe(true);
      expect(validateRehearsalConnection(wrap({ name: 'Test' })).success).toBe(false);
      for (const action of ['CREATED', 'UPDATED'] as const) {
        await expect(onConnectionChange(wrap({ action, connectionId: 'db' }))).rejects.toThrow(
          /acknowledgement/
        );
        expect((await recordRehearsal(input)).receipt.state).toBe('DISCONNECTED');
        await onConnectionChange(wrap({ ...config, action, connectionId: 'db' }));
      }
      ctx.license = { active: false };
      await onConnectionChange(wrap({ action: 'DELETED', connectionId: 'db' }));
      ctx.license = undefined;
      expect((await recordRehearsal(input)).receipt.state).toBe('DISCONNECTED');
    }
  );
  it('requires renewed consent for legacy ID-only registrations and handles a null body on a flat callback', async () => {
    await change('CREATED');
    const key = String(memory.get('rehearsal-connection-slot'));
    memory.set(key, 'connection-1');
    expect((await recordRehearsal(input)).receipt.state).toBe('DISCONNECTED');
    const flat = {
      body: null,
      action: 'UPDATED' as const,
      connectionId: 'connection-1',
      configProperties: { publishRehearsals: true },
    };
    expect(validateRehearsalConnection(flat).success).toBe(true);
    await onConnectionChange(flat);
    expect((await recordRehearsal(input)).receipt.state).toBe('ACCEPTED');
    ctx.license = { active: false };
    await onConnectionChange({ ...flat, action: 'DELETED' });
    expect(memory.has(key)).toBe(false);
  });
  it('rechecks target, named blockers and issue references embedded in the visible summary', async () => {
    await change('CREATED');
    const lookup = vi.mocked(jira.getIssue).getMockImplementation()!;
    vi.mocked(jira.getIssue).mockImplementation(async (...args) => {
      const issue = await lookup(...args);
      if (issue.key === 'CUT-4') issue.fields.summary = 'Prepare CUT-7 and CUT-2';
      if (issue.key === 'CUT-7')
        issue.fields.issuerestriction = { issuerestrictions: { projectrole: ['secret'] } };
      if (issue.key === 'CUT-2') delete issue.fields.security;
      return issue;
    });
    expect((await recordRehearsal(input)).receipt.state).toBe('ACCEPTED');
    const written = JSON.stringify(vi.mocked(connectorApi.setObjects).mock.calls[0][0].objects);
    expect(written).toContain('Prepare restricted issue and restricted issue');
    expect(written).toContain('CUT-1');
    expect(written).not.toMatch(/CUT-[27]/);
    expect(connectorApi.setRelationships).toHaveBeenCalledTimes(1);
  });
  it('arms durable recovery before a synchronous invocation cuts off inside setObjects', async () => {
    await change('CREATED');
    let started!: () => void;
    const reachedGraph = new Promise<void>((resolve) => {
      started = resolve;
    });
    vi.mocked(connectorApi.setObjects).mockImplementationOnce(async () => {
      started();
      return new Promise<never>(() => {
        /* Simulate Forge terminating this invocation. */
      });
    });
    void recordRehearsal(input);
    await reachedGraph;
    const delivery = vi.mocked(Queue.prototype.push).mock.calls[0][0] as Parameters<typeof syncRehearsal>[0];
    expect(Object.keys(delivery.body)).toEqual(['key']);
    expect(memory.get(delivery.body.key)).toMatchObject({
      state: 'PENDING',
      intent: { recorder: 'recorder' },
    });
    expect(await syncRehearsal(delivery)).toEqual({ state: 'ACCEPTED' });
    expect(memory.get(delivery.body.key)).toMatchObject({ state: 'ACCEPTED' });
    expect(await syncRehearsal(delivery)).toEqual({ state: 'ACCEPTED' });
    expect(connectorApi.setRelationships).toHaveBeenCalledTimes(1);
  });
  it.each([400, 401, 403, 422])(
    'marks a worker HTTP %i failure terminal and keeps it inspectable',
    async (status) => {
      await change('CREATED');
      vi.mocked(connectorApi.setObjects).mockResolvedValueOnce({
        success: false,
        originalError: { status: 503 },
      });
      expect((await recordRehearsal(input)).receipt.state).toBe('QUEUED');
      const delivery = vi.mocked(Queue.prototype.push).mock.calls[0][0] as Parameters<
        typeof syncRehearsal
      >[0];
      vi.mocked(connectorApi.setRelationships).mockResolvedValueOnce({
        success: false,
        originalError: { status, code: 'NETWORK_ERROR' },
      });
      expect(await syncRehearsal(delivery)).toEqual({ state: 'FAILED' });
      expect(memory.get(delivery.body.key)).toMatchObject({
        state: 'FAILED',
        detail: expect.stringContaining(String(status)),
      });
      expect(await ui('indexStatus', input)).toMatch(/FAILED/);
      expect(await syncRehearsal(delivery)).toEqual({ state: 'FAILED' });
      expect(connectorApi.setRelationships).toHaveBeenCalledTimes(1);
    }
  );
  it('rechecks a now-restricted target and a now-inaccessible named blocker before retry', async () => {
    await change('CREATED');
    vi.mocked(connectorApi.setObjects).mockResolvedValueOnce({
      success: false,
      originalError: { status: 429 },
    });
    expect((await recordRehearsal(input)).receipt.state).toBe('QUEUED');
    const event = vi.mocked(Queue.prototype.push).mock.calls[0][0] as Parameters<typeof syncRehearsal>[0];
    const lookup = vi.mocked(jira.getIssue).getMockImplementation()!;
    vi.mocked(jira.getIssue).mockImplementation(async (...args) => {
      if (args[0] === 'CUT-1') throw new jira.ProductError('Read issue', 404);
      const i = await lookup(...args);
      if (i.key === 'CUT-4') i.fields.issuerestriction = { issuerestrictions: { group: ['private'] } };
      return i;
    });
    expect(await syncRehearsal(event)).toEqual({ state: 'ACCEPTED' });
    const objects = vi.mocked(connectorApi.setObjects).mock.calls[1][0].objects;
    expect(objects.every((o) => o.url === 'https://cut.atlassian.net')).toBe(true);
    expect(JSON.stringify(objects)).not.toMatch(/CUT-[14]|10003|Cut over production traffic/);
    expect(connectorApi.setRelationships).not.toHaveBeenCalled();
  });
  it('uses the newest active registration immediately and keeps an older connection usable after its deletion', async () => {
    await change('CREATED', 'old-connection');
    await change('CREATED', 'new-connection');
    await recordRehearsal(input);
    expect(vi.mocked(connectorApi.setObjects).mock.calls[0][0].connectionId).toBe('new-connection');
    await change('DELETED', 'new-connection');
    await recordRehearsal(input);
    expect(vi.mocked(connectorApi.setObjects).mock.calls[1][0].connectionId).toBe('old-connection');
  });
  it('redacts restricted target keys, titles and assumptions across body, URL, identifiers and queue material', async () => {
    await change('CREATED');
    for (const i of liveGraph.issues) if (['CUT-4', 'CUT-1'].includes(i.key)) i.secured = true;
    await recordRehearsal(input);
    const written = JSON.stringify(vi.mocked(connectorApi.setObjects).mock.calls[0]);
    expect(written).not.toContain('CUT-4');
    expect(written).not.toContain('CUT-1');
    expect(written).not.toContain('Cut over production traffic');
    expect(written).toContain('CUT-2');
    expect(written).toContain('CUT-3');
    expect(connectorApi.setRelationships).not.toHaveBeenCalled();
    expect(written).not.toContain('10003');
    expect(JSON.stringify(vi.mocked(Queue.prototype.push).mock.calls)).not.toContain('CUT-');
  });
  it('queues a transient relationship failure, retries idempotently and stops stale work after deletion', async () => {
    await change('CREATED');
    vi.mocked(connectorApi.setRelationships).mockResolvedValueOnce({
      success: false,
      originalError: { status: 429 },
    });
    const saved = await recordRehearsal(input);
    expect(saved.receipt.state).toBe('QUEUED');
    const event = vi.mocked(Queue.prototype.push).mock.calls[0][0] as Parameters<typeof syncRehearsal>[0];
    vi.mocked(connectorApi.setObjects).mockResolvedValueOnce({
      success: false,
      originalError: { code: 'NETWORK_ERROR' },
    });
    expect(await syncRehearsal(event)).toHaveProperty('retryOptions');
    expect(await syncRehearsal(event)).toEqual({ state: 'ACCEPTED' });
    const attempts = vi.mocked(connectorApi.setObjects).mock.calls;
    expect(attempts[2][0].objects.map((o) => o.id)).toEqual(attempts[0][0].objects.map((o) => o.id));
    expect(jira.getIssue).toHaveBeenCalledWith('CUT-4', undefined, 'recorder');
    ctx.license = { active: false };
    await change('DELETED');
    expect([...memory.keys()].some((k) => k.startsWith('connection:'))).toBe(false);
    ctx.license = undefined;
    expect(await syncRehearsal(event)).toEqual({ state: 'DISCONNECTED' });
    expect(connectorApi.setObjects).toHaveBeenCalledTimes(3);
  });
  it('never reports ACCEPTED for a partially rejected batch or an unacknowledged Jira relationship', async () => {
    await change('CREATED');
    vi.mocked(connectorApi.setObjects).mockResolvedValueOnce({
      success: true,
      results: {
        accepted: [],
        rejected: [{ key: { entityType: 'atlassian:document', entityId: { entityId: 'x' } }, errors: [] }],
      },
    });
    expect((await recordRehearsal(input)).receipt.state).toBe('FAILED');
    expect(connectorApi.setRelationships).not.toHaveBeenCalled();
    vi.mocked(connectorApi.setRelationships).mockResolvedValueOnce({ success: true, results: {} });
    expect((await recordRehearsal(input)).receipt.state).toBe('FAILED');
    const watch = vi.mocked(Queue.prototype.push).mock.calls[1][0] as Parameters<typeof syncRehearsal>[0];
    expect(await syncRehearsal(watch)).toEqual({ state: 'FAILED' });
    expect(connectorApi.setObjects).toHaveBeenCalledTimes(2);
  });
  it('preserves the local baseline on transient write and queue failure; inactive licenses allow only deletion', async () => {
    await change('CREATED');
    vi.mocked(connectorApi.setObjects).mockResolvedValueOnce({
      success: false,
      originalError: { status: 503 },
    });
    vi.mocked(Queue.prototype.push).mockRejectedValueOnce(new Error('queue unavailable'));
    expect((await recordRehearsal(input)).receipt).toMatchObject({
      state: 'FAILED',
      detail: expect.stringContaining('queue unavailable'),
    });
    expect((await analyzeReleaseCut(input)).baseline).toBeTruthy();
    ctx.license = { isActive: false };
    expect(() => change('UPDATED')).toThrow(/license/);
    await change('DELETED');
    expect([...memory.keys()].some((k) => k.startsWith('connection:'))).toBe(false);
  });
});
