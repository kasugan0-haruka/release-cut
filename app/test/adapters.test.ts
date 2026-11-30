import fs from 'node:fs';
import { buildSchema, parse, validate } from 'graphql';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  blockingSide,
  createSeedIssue,
  findSeedIssue,
  dependencyLinks,
  ensureDependency,
  getIssue,
  linkPage,
  loadGraph,
  projectIssues,
  remotePages,
  seedMetadata,
  toIssue,
} from '../src/adapters/jira';
import type { LinkType, RawIssue } from '../src/adapters/jira';
import { createPage, findSeedPage, getPage, listSpaces } from '../src/adapters/confluence';
import { assignedQuery, assignedWork, linkedPages, linkedQuery } from '../src/adapters/graph-read';

const io = vi.hoisted(() => ({ jira: vi.fn(), confluence: vi.fn(), graph: vi.fn() }));
vi.mock('@forge/api', async (original) => {
  const actual = await original<typeof import('@forge/api')>();
  return {
    ...actual,
    default: {
      asUser: () => ({
        requestJira: io.jira,
        requestConfluence: io.confluence,
        requestTeamworkGraph: io.graph,
      }),
    },
  };
});
const response = (value: unknown, status = 200) => ({
  status,
  ok: status >= 200 && status < 300,
  json: async () => value,
});
const blocks: LinkType = { id: '41', name: 'Blocks', inward: 'is blocked by', outward: 'blocks' };
const raw = (key: string): RawIssue => ({
  key,
  id: key.slice(2),
  fields: {
    summary: key,
    status: { statusCategory: { key: 'new' } },
    project: { key: 'P' },
    issuelinks: [],
    security: null,
    issuerestriction: { issuerestrictions: {} },
  },
});
const link = (key: string, type = blocks) => ({ id: '11', type, outwardIssue: { key } });
beforeEach(() => vi.resetAllMocks());

describe('Jira v3 as-user adapter', () => {
  it('reads direction from the site labels and security from the actual field', () => {
    const a = raw('P-1');
    a.fields.issuelinks = [link('P-2')];
    expect(dependencyLinks(a)).toEqual([{ id: '11', from: 'P-1', to: 'P-2' }]);
    a.fields.security = { id: 's' };
    expect(toIssue(a).secured).toBe(true);
    a.fields.issuelinks = [link('P-2', { ...blocks, inward: 'blocks', outward: 'is blocked by' })];
    expect(dependencyLinks(a)[0].from).toBe('P-2');
    expect(blockingSide({ ...blocks, inward: 'relates to' })).toBeNull();
  });
  it('uses the enhanced search cursor and declares coverage when a linked issue is invisible', async () => {
    const one = raw('P-1'),
      two = raw('P-2');
    two.fields.issuelinks = [{ type: blocks, id: 'hidden', inwardIssue: { key: 'PRIVATE-1' } }];
    io.jira
      .mockResolvedValueOnce(response({ issues: [one], nextPageToken: 'next' }))
      .mockResolvedValueOnce(response({ issues: [two], isLast: true }))
      .mockResolvedValueOnce(response({ issues: [], isLast: true }));
    const g = await loadGraph(one);
    expect(g.coverage).toMatchObject({ complete: false, uncertainKeys: ['P-2'] });
    expect(JSON.stringify(g)).not.toContain('PRIVATE-1');
    expect(JSON.parse(io.jira.mock.calls[1][1].body).nextPageToken).toBe('next');
    expect(io.jira.mock.calls[0][0].value).toBe('/rest/api/3/search/jql');
  });
  it('retrieves accessible cross-project dependencies and reports a truncated project', async () => {
    const one = raw('P-1'),
      foreign = raw('X-9');
    one.fields.issuelinks = [{ id: 'x', type: blocks, inwardIssue: { key: 'X-9' } }];
    foreign.fields.issuelinks = [{ id: 'x', type: blocks, outwardIssue: { key: one.key } }];
    io.jira
      .mockResolvedValueOnce(response(foreign))
      .mockResolvedValueOnce(response({ issues: [one], isLast: true }));
    expect(await loadGraph(one)).toMatchObject({
      links: [{ from: 'X-9', to: 'P-1', id: 'x' }],
      coverage: { complete: true },
    });
    io.jira.mockResolvedValueOnce(
      response({ issues: Array.from({ length: 64 }, (_, i) => raw(`P-${i + 1}`)), nextPageToken: 'more' })
    );
    expect((await projectIssues('P')).truncated).toBe(true);
    await expect(projectIssues('P OR EMPTY')).rejects.toThrow(/valid Jira/);
  });
  it('hydrates any target component and recently updated open project work without role-label queries', async () => {
    const target = raw('P-200'),
      neighbor = raw('X-9');
    target.fields.issuelinks = [{ id: 'x', type: blocks, inwardIssue: { key: neighbor.key, id: '9' } }];
    neighbor.fields.issuelinks = [{ id: 'x', type: blocks, outwardIssue: { key: target.key } }];
    const project = Array.from({ length: 64 }, (_, i) => raw(`P-${i + 1}`));
    io.jira
      .mockResolvedValueOnce(response(neighbor))
      .mockResolvedValueOnce(response({ issues: project, nextPageToken: 'more' }));
    const result = await loadGraph(target);
    expect(result.issues.map((i) => i.key)).toEqual(expect.arrayContaining(['P-200', 'X-9', 'P-63']));
    expect(result.coverage.complete).toBe(false);
    const { jql, reconcileIssues } = JSON.parse(io.jira.mock.calls[1][1].body);
    expect(jql).toContain('statusCategory != Done');
    expect(jql).not.toContain('labels');
    expect(reconcileIssues).toEqual([200, 9]);
  });
  it('fails closed on company security, team restriction arrays/maps and omitted or malformed fields', async () => {
    const i = raw('P-1');
    expect(toIssue(i).secured).toBe(false);
    for (const group of [{ projectrole: ['p'] }, { group: { id: 'g' } }, { group: 'unexpected' }]) {
      i.fields.issuerestriction = { issuerestrictions: group };
      expect(toIssue(i).secured).toBe(true);
    }
    i.fields.issuerestriction = { issuerestrictions: { projectrole: [], group: {} } };
    expect(toIssue(i).secured).toBe(false);
    i.fields.issuerestriction = { issuerestrictions: [] };
    expect(toIssue(i).secured).toBe(false);
    delete i.fields.security;
    expect(toIssue(i).secured).toBe(true);
    i.fields.security = null;
    delete i.fields.issuerestriction;
    expect(toIssue(i).secured).toBe(true);
    i.fields.issuerestriction = {};
    expect(toIssue(i).secured).toBe(true);
    io.jira.mockResolvedValueOnce(response(i)).mockResolvedValueOnce(response({ issues: [i], isLast: true }));
    await getIssue(i.key);
    await projectIssues('P');
    expect(decodeURIComponent(io.jira.mock.calls[0][0].value)).toContain('security,issuerestriction');
    expect(JSON.parse(io.jira.mock.calls[1][1].body).fields).toEqual(
      expect.arrayContaining(['security', 'issuerestriction'])
    );
  });
  it.each([
    ['Depends', 'depends on', 'is depended on by', 'inward'],
    ['Depends', 'is depended on by', 'depends on', 'outward'],
    ['Workflow', 'must be completed before', 'cannot start until', 'outward'],
    ['Workflow', 'cannot start until', 'must be completed before', 'inward'],
  ])('interprets %s %s / %s as %s', (name, outward, inward, direction) => {
    expect(blockingSide({ id: '17', name, outward, inward })).toBe(direction);
  });
  it('marks unknown types partial, applies a selected mapping, and ignores informational types', async () => {
    const a = raw('P-1'),
      b = raw('P-2');
    const custom = { id: '42', name: 'Production handoff', inward: 'receives', outward: 'hands off' };
    a.fields.issuelinks = [{ id: 'handoff', type: custom, outwardIssue: { key: b.key } }];
    b.fields.issuelinks = [{ id: 'handoff', type: custom, inwardIssue: { key: a.key } }];
    const project = response({ issues: [a, b], isLast: true });
    io.jira.mockResolvedValueOnce(project);
    const partial = await loadGraph(a);
    expect(partial.coverage).toMatchObject({ complete: false, uncertainKeys: ['P-1', 'P-2'] });
    expect(partial.coverage.reasons.join(' ')).toContain('Production handoff');
    io.jira.mockResolvedValueOnce(response(b)).mockResolvedValueOnce(project);
    expect(await loadGraph(a, { linkTypeId: '42', blockingDirection: 'inward' })).toMatchObject({
      links: [{ from: 'P-2', to: 'P-1', id: 'handoff' }],
      coverage: { complete: true },
    });
    a.fields.issuelinks = ['Relates', 'Duplicate', 'Cloners'].map((name) => link(b.key, { ...custom, name }));
    b.fields.issuelinks = [];
    io.jira.mockResolvedValueOnce(project);
    expect(await loadGraph(a)).toMatchObject({ links: [], coverage: { complete: true } });
  });
  it('consumes all neighbor cursors and prioritizes linked numeric IDs within the fifty-ID reconciliation budget', async () => {
    const target = raw('P-1'),
      w = raw('P-2'),
      a = raw('X-3'),
      b = raw('X-4');
    target.fields.issuelinks = [{ id: 'w', type: blocks, inwardIssue: { key: w.key, id: w.id } }];
    w.fields.issuelinks = [
      { id: 'w', type: blocks, outwardIssue: { key: target.key, id: target.id } },
      ...[a, b].map((peer) => ({ id: peer.id, type: blocks, inwardIssue: { key: peer.key, id: peer.id } })),
    ];
    io.jira
      .mockResolvedValueOnce(response(w))
      .mockResolvedValueOnce(response({ issues: [], isLast: true }))
      .mockResolvedValueOnce(response({ issues: [a], nextPageToken: 'page2' }))
      .mockResolvedValueOnce(response({ issues: [b], isLast: true }));
    const result = await loadGraph(
      target,
      null,
      Array.from({ length: 70 }, (_, n) => String(100 + n))
    );
    expect(result.coverage.complete).toBe(true);
    expect(result.links.map((edge) => edge.id)).toEqual(['3', '4', 'w']);
    for (const [, init] of io.jira.mock.calls.slice(1)) {
      const ids = JSON.parse(init.body).reconcileIssues;
      expect(ids).toHaveLength(50);
      expect(ids.slice(0, 4)).toEqual([1, 2, 3, 4]);
    }
    expect(JSON.parse(io.jira.mock.calls.at(-1)![1].body).nextPageToken).toBe('page2');
  });
  it('reports conflicting direct reads as partial instead of claiming the release is ready', async () => {
    const r = raw('P-10'),
      w = raw('P-11');
    r.fields.issuelinks = [{ id: 'wr', type: blocks, inwardIssue: { key: w.key } }];
    io.jira.mockResolvedValueOnce(response(w)).mockResolvedValueOnce(response({ issues: [], isLast: true }));
    const result = await loadGraph(r);
    expect(result.coverage).toMatchObject({ complete: false, uncertainKeys: [r.key] });
    expect(result.coverage.reasons.join(' ')).toMatch(/direct reads/);
  });
  it('preserves a directly observed blocker when its opposite endpoint omits the links field', async () => {
    const r = raw('P-10'),
      w = raw('P-11');
    r.fields.issuelinks = [{ id: 'wr', type: blocks, inwardIssue: { key: w.key } }];
    delete w.fields.issuelinks;
    io.jira.mockResolvedValueOnce(response(w)).mockResolvedValueOnce(response({ issues: [], isLast: true }));
    expect(await loadGraph(r)).toMatchObject({
      links: [{ id: 'wr', from: w.key, to: r.key }],
      coverage: { complete: false, uncertainKeys: [w.key] },
    });
  });
  it.each([true, false])(
    'honors immediate Z-to-W link presence %s despite a stale reciprocal search result',
    async (added) => {
      const r = raw('P-10'),
        w = raw('P-11'),
        z = raw('P-12');
      r.fields.issuelinks = [{ id: 'wr', type: blocks, inwardIssue: { key: w.key, id: w.id } }];
      w.fields.issuelinks = [{ id: 'wr', type: blocks, outwardIssue: { key: r.key, id: r.id } }];
      const staleW = structuredClone(w);
      if (added) w.fields.issuelinks.push({ id: 'zw', type: blocks, inwardIssue: { key: z.key, id: z.id } });
      else {
        staleW.fields.issuelinks!.push({ id: 'zw', type: blocks, inwardIssue: { key: z.key } });
        z.fields.issuelinks = [{ id: 'zw', type: blocks, outwardIssue: { key: w.key } }];
      }
      io.jira
        .mockResolvedValueOnce(response(r))
        .mockResolvedValueOnce(response(w))
        .mockResolvedValueOnce(response({ issues: [r, staleW, z], isLast: true }));
      const g = await loadGraph(await getIssue(r.key));
      expect(g.links.some((edge) => edge.id === 'zw')).toBe(added);
      expect(g.coverage.complete).toBe(true);
    }
  );
  function createScreens(blockAll = false, labels = false) {
    const perms = Object.fromEntries(
      ['BROWSE_PROJECTS', 'LINK_ISSUES', 'CREATE_ISSUES'].map((k) => [k, { havePermission: true }])
    );
    const type = (id: string, name: string, subtask = false) => ({ id, name, subtask });
    const required = (name: string) => ({ name, fieldId: 'customfield_10001', required: true });
    io.jira.mockImplementation(async ({ value }: { value: string }) => {
      if (value.includes('/mypermissions')) return response({ permissions: perms });
      if (value.includes('/project/P')) return response({ id: '12' });
      if (value.endsWith('/issueLinkType')) return response({ issueLinkTypes: [{ ...blocks, id: '4321' }] });
      const second = value.includes('startAt=1');
      if (value.includes('/issuetypes/9?'))
        return response({ fields: [required('Change owner')], startAt: 0, total: 1 });
      if (value.includes('/issuetypes/8?'))
        return response({
          fields: [
            second
              ? blockAll
                ? required('Cost center')
                : { fieldId: 'labels', operations: labels ? ['set'] : [] }
              : { fieldId: 'customfield_10002', name: 'Tier', required: true, hasDefaultValue: true },
          ],
          startAt: second ? 1 : 0,
          total: 2,
        });
      if (value.includes('/issuetypes?'))
        return response({
          issueTypes: second ? [type('8', 'Story'), type('7', 'Subtask', true)] : [type('9', 'Task')],
          startAt: second ? 1 : 0,
          total: 3,
        });
      throw new Error('Unexpected fixture route: ' + value);
    });
  }
  it.each([true, false])(
    'paginates both create metadata endpoints and applies the labels create-screen setting %s',
    async (labels) => {
      createScreens(false, labels);
      const meta = await seedMetadata('P');
      expect(meta).toMatchObject({
        projectId: '12',
        issueTypeId: '8',
        canLabel: labels,
        blocks: { id: '4321' },
      });
      io.jira.mockResolvedValueOnce(response({ key: 'P-9' }, 201));
      await createSeedIssue(
        '12',
        '8',
        '[A] Validate release',
        'release-cut-12-a',
        new AbortController().signal,
        meta.canLabel
      );
      const fields = JSON.parse(io.jira.mock.calls.at(-1)![1].body).fields;
      expect(fields.labels).toEqual(labels ? ['release-cut-12-a'] : undefined);
      if (!labels) expect(fields.summary).toContain('[release-cut-12-a]');
    }
  );
  it('surfaces the exact unsatisfied required fields for every standard type', async () => {
    createScreens(true);
    await expect(seedMetadata('P')).rejects.toThrow(/Task: Change owner.*Story: Cost center/);
    expect(io.jira.mock.calls.some(([r]) => r.value.includes('/issuetypes/7?'))).toBe(false);
  });
  it('reconciles a label-free edited summary by its stable role tag on page two', async () => {
    const existing = raw('P-11');
    existing.fields.summary = 'Judge edit [release-cut-12-a]';
    io.jira
      .mockResolvedValueOnce(response({ issues: [raw('P-9')], nextPageToken: 'more' }))
      .mockResolvedValueOnce(response({ issues: [existing], isLast: true }));
    expect(
      await findSeedIssue(
        'P',
        'release-cut-12-a',
        new AbortController().signal,
        '[A] Validate release',
        false
      )
    ).toBe('P-11');
    expect(JSON.parse(io.jira.mock.calls[0][1].body).jql).not.toContain('labels =');
  });
  it.each([false, true])(
    'posts and verifies the dependency using the configured direction (reversed %s)',
    async (reverse) => {
      const type = reverse ? { ...blocks, inward: 'blocks', outward: 'is blocked by' } : blocks;
      const after = raw('P-1');
      after.fields.issuelinks = [
        { id: '1', type, [reverse ? 'inwardIssue' : 'outwardIssue']: { key: 'P-2' } },
      ];
      io.jira
        .mockResolvedValueOnce(response(raw('P-1')))
        .mockResolvedValueOnce(response(null, 201))
        .mockResolvedValueOnce(response(after));
      await ensureDependency('P-1', 'P-2', type);
      expect(JSON.parse(io.jira.mock.calls[1][1].body)).toMatchObject({
        inwardIssue: { key: reverse ? 'P-2' : 'P-1' },
        outwardIssue: { key: reverse ? 'P-1' : 'P-2' },
      });
      io.jira.mockResolvedValueOnce(response(after));
      await ensureDependency('P-1', 'P-2', type);
      expect(io.jira).toHaveBeenCalledTimes(4);
    }
  );
  it('detects a server-side direction mismatch after a successful POST', async () => {
    io.jira
      .mockResolvedValueOnce(response(raw('P-1')))
      .mockResolvedValueOnce(response(null, 201))
      .mockResolvedValueOnce(response(raw('P-1')));
    await expect(ensureDependency('P-1', 'P-2', blocks)).rejects.toThrow(/direction/);
  });
  it('accepts only same-site Confluence page URLs and upserts a stable globalId', async () => {
    const origin = 'https://team.atlassian.net';
    const links = [
      origin + '/wiki/spaces/S/pages/12/ADR',
      origin + '/wiki/pages/viewpage.action?pageId=13',
      origin + '/wiki/pages/viewpage.action?pageId=12',
      'https://other.atlassian.net/wiki/pages/14',
      'unexpected',
      origin + '/browse/P-1',
      '/wiki/x/tiny',
      origin + '/wiki/display/REL/Runbook',
    ];
    io.jira
      .mockResolvedValueOnce(response(links.map((url) => ({ object: { url } }))))
      .mockResolvedValue(response(null, 201));
    expect(await remotePages('P-1', origin)).toEqual({
      values: ['12', '13'],
      reasons: [expect.stringContaining('unknown page ID')],
    });
    for (let i = 0; i < 2; i++) await linkPage('P-1', { id: '12', title: 'Architecture' }, origin);
    const writes = io.jira.mock.calls.slice(1).map(([, init]) => JSON.parse(init.body));
    expect(writes[0]).toEqual(writes[1]);
    expect(writes[0].globalId).toBe('release-cut:P-1:page:12');
  });
  it('preserves caller denial and stops before returning any issue data', async () => {
    io.jira.mockResolvedValueOnce(response({}, 403));
    await expect(getIssue('P-1')).rejects.toMatchObject({ status: 403 });
  });
});
describe('Confluence v2', () => {
  it('consumes storage and page versions, creates reciprocal-link-capable pages and prevents title collisions', async () => {
    const page = {
      id: '19',
      title: 'ADR',
      version: { number: 3 },
      body: { storage: { value: '<p>Release marker</p>' } },
    };
    io.confluence
      .mockResolvedValueOnce(response(page))
      .mockResolvedValueOnce(response({ id: '19' }, 201))
      .mockResolvedValueOnce(response({ results: [page] }));
    expect(await getPage('19')).toEqual({
      id: '19',
      title: 'ADR',
      version: 3,
      storage: '<p>Release marker</p>',
    });
    expect(await createPage('8', 'ADR', '<p>body</p>')).toBe('19');
    expect(JSON.parse(io.confluence.mock.calls[1][1].body)).toMatchObject({
      spaceId: '8',
      body: { representation: 'storage' },
    });
    await expect(findSeedPage('8', 'ADR', 'unrelated-marker')).rejects.toThrow(/already exists/);
  });
  it('reads the second page of the space picker and surfaces an unavailable product', async () => {
    io.confluence
      .mockResolvedValueOnce(
        response({
          results: [{ id: '1', key: 'S', name: 'Space' }],
          _links: { next: '/wiki/api/v2/spaces?cursor=next' },
        })
      )
      .mockResolvedValueOnce(response({ results: [{ id: '2', key: 'T', name: 'Other' }] }))
      .mockResolvedValueOnce(response({}, 404));
    expect((await listSpaces()).map((s) => s.id)).toEqual(['1', '2']);
    expect(io.confluence.mock.calls[1][0].value).toContain('cursor=next');
    await expect(listSpaces()).rejects.toMatchObject({ status: 404 });
  });
});

// Offline projection of the public SDL at https://api.atlassian.com/graphql/twg/schema (2026-11-30).
// Set RELEASE_CUT_TWG_SCHEMA to validate against a downloaded full schema instead.
const projection = `
  type Query {
    atlassianUserAssignedJiraWorkItems(after:String,first:Int,userId:ID!): AtlassianUserAssignedJiraWorkItemsConnection
    confluencePageLinkedConfluencePages(after:String,first:Int,id:ID!): ConfluencePageLinkedConfluencePagesConnection
  }
  type JiraWorkItem { id:ID! key:String summary:String }
  type ConfluencePage { id:ID! pageId:ID }
  union AtlassianUserAssignedJiraWorkItemsResponse=JiraWorkItem
  union ConfluencePageLinkedConfluencePagesResponse=ConfluencePage
  type AtlassianUserAssignedJiraWorkItemsEdge {cursor:String! node:AtlassianUserAssignedJiraWorkItemsResponse!}
  type ConfluencePageLinkedConfluencePagesEdge {cursor:String! node:ConfluencePageLinkedConfluencePagesResponse!}
  type AtlassianUserAssignedJiraWorkItemsConnection {edges:[AtlassianUserAssignedJiraWorkItemsEdge] pageInfo:PageInfo!}
  type ConfluencePageLinkedConfluencePagesConnection {edges:[ConfluencePageLinkedConfluencePagesEdge] pageInfo:PageInfo!}
  type PageInfo {endCursor:String hasNextPage:Boolean!}
`;
describe('curated Teamwork Graph', () => {
  it('validates both production operations and rejects the nonexistent Jira title field', () => {
    const file = process.env.RELEASE_CUT_TWG_SCHEMA;
    const schema = buildSchema(file ? fs.readFileSync(file, 'utf8') : projection);
    for (const query of [linkedQuery, assignedQuery]) expect(validate(schema, parse(query))).toEqual([]);
    expect(validate(schema, parse(assignedQuery.replace('key summary', 'key title'))).length).toBeGreaterThan(
      0
    );
  });
  it('retains accessible nodes across null edges, missing nodes and a capped final page', async () => {
    const page = (edges: unknown, cursor: string) =>
      response({
        data: {
          confluencePageLinkedConfluencePages: {
            edges,
            pageInfo: { hasNextPage: true, endCursor: cursor },
          },
        },
      });
    io.graph
      .mockResolvedValueOnce(page(null, '1'))
      .mockResolvedValueOnce(page([null, { node: null }, { node: { pageId: '22' } }], '2'))
      .mockResolvedValueOnce(page([{ node: { pageId: '29' } }], '3'));
    const result = await linkedPages('site', '11');
    expect(result.values).toEqual(['22', '29']);
    expect(result.reasons.join(' ')).toMatch(/incomplete/);
    expect(result.reasons.join(' ')).toMatch(/truncated/);
    expect(io.graph).toHaveBeenCalledTimes(3);
  });
  it('handles pagination, precise ARIs and partial GraphQL errors', async () => {
    const connection = (id: string, more: boolean) => ({
      data: {
        confluencePageLinkedConfluencePages: {
          edges: [{ node: { pageId: id } }],
          pageInfo: { hasNextPage: more, endCursor: more ? 'next' : null },
        },
      },
    });
    io.graph
      .mockResolvedValueOnce(response(connection('22', true)))
      .mockResolvedValueOnce(response(connection('29', false)));
    expect(await linkedPages('site', '11')).toEqual({ values: ['22', '29'], reasons: [] });
    expect(io.graph.mock.calls[0][1]).toEqual({ id: 'ari:cloud:confluence:site:page/11', after: null });
    expect(io.graph.mock.calls[1][1].after).toBe('next');
    io.graph.mockResolvedValueOnce(response({ data: {}, errors: [{ message: 'scope disabled' }] }));
    expect(await assignedWork('actor')).toEqual({
      values: [],
      reasons: [expect.stringMatching(/incomplete/)],
    });
    expect(io.graph.mock.calls.at(-1)?.[1].userId).toBe('ari:cloud:identity::user/actor');
  });
});
