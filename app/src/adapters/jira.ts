import api, { NeedsAuthenticationError, route } from '@forge/api';
import type { APIResponse, RequestInit } from '@forge/api';
import { compare, sorted } from '../contracts';
import type { DependencyMapping, Graph, Issue, Link, LinkType } from '../contracts';
export type { LinkType } from '../contracts';

export class ProductError extends Error {
  constructor(
    readonly operation: string,
    readonly status: number
  ) {
    super(`${operation} returned HTTP ${status}.`);
  }
}
export async function json<T>(pending: Promise<APIResponse>, operation: string): Promise<T> {
  const response = await pending;
  if (!response.ok) throw new ProductError(operation, response.status);
  return response.json();
}
export const consentMessage =
  'Open Release Cut in Jira once and grant user consent with the same Atlassian account, then retry.';
export function needsConsent(error: unknown) {
  return (
    error instanceof NeedsAuthenticationError ||
    (error instanceof Error && ['NEEDS_AUTHENTICATION_ERR', 'NeedsAuthenticationError'].includes(error.name))
  );
}
export function body(value: unknown, signal?: AbortSignal): RequestInit {
  return {
    method: 'POST',
    headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
    body: JSON.stringify(value),
    signal,
  };
}
export function projectKey(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}$/.test(value))
    throw new Error('A valid Jira project key is required.');
  return value;
}
export function issueKey(value: unknown) {
  if (typeof value !== 'string' || !/^[A-Z][A-Z0-9_]{0,63}-[1-9]\d*$/.test(value))
    throw new Error('A valid Jira issue key is required.');
  return value;
}
interface JiraLink {
  id: string;
  type: LinkType;
  inwardIssue?: { key: string; id?: string };
  outwardIssue?: { key: string; id?: string };
}
export interface RawIssue {
  key: string;
  id: string;
  fields: {
    summary: string;
    status: { statusCategory: { key: string } };
    security?: object | null;
    issuerestriction?: { issuerestrictions?: unknown } | null;
    project: { key: string };
    issuelinks?: JiraLink[];
    labels?: string[];
  };
}
const fields = ['summary', 'status', 'issuelinks', 'security', 'issuerestriction', 'project', 'labels'];
export function restricted(fields: RawIssue['fields']) {
  if (fields.security !== null || !Object.hasOwn(fields, 'issuerestriction')) return true;
  if (fields.issuerestriction === null) return false;
  const restrictions = fields.issuerestriction?.issuerestrictions;
  if (!restrictions || typeof restrictions !== 'object') return true;
  if (Array.isArray(restrictions)) return restrictions.length > 0;
  return Object.values(restrictions).some(
    (group) => !group || typeof group !== 'object' || Object.keys(group).length > 0
  );
}
export function toIssue(i: RawIssue): Issue {
  return {
    key: i.key,
    id: i.id,
    summary: i.fields.summary,
    done: i.fields.status.statusCategory.key === 'done',
    secured: restricted(i.fields),
  };
}

const directionPairs = [
  ['blocks', 'is blocked by'],
  ['is depended on by', 'depends on'],
  ['must be completed before', 'cannot start until'],
];
const normalized = (s: string) => s.trim().toLowerCase().replace(/\s+/g, ' ');
export function informational(type: LinkType) {
  return (
    ['relates', 'relates to', 'duplicate', 'duplicates', 'cloners', 'clones'].includes(
      normalized(type.name)
    ) ||
    [type.inward, type.outward].every((s) =>
      /^(?:relates to|duplicates|is duplicated by|clones|is cloned by)$/.test(normalized(s))
    )
  );
}
export function blockingSide(
  type: LinkType,
  mapping?: DependencyMapping | null
): 'outward' | 'inward' | null {
  if (informational(type)) return null;
  if (mapping?.linkTypeId === type.id) return mapping.blockingDirection;
  const outward = normalized(type.outward);
  const inward = normalized(type.inward);
  for (const [before, after] of directionPairs) {
    if (outward === before && inward === after) return 'outward';
    if (inward === before && outward === after) return 'inward';
  }
  return null;
}
export function dependencyLinks(issue: RawIssue, mapping?: DependencyMapping | null): Link[] {
  const links: Link[] = [];
  for (const link of issue.fields.issuelinks ?? []) {
    const side = blockingSide(link.type, mapping);
    const peer = link.outwardIssue ?? link.inwardIssue;
    if (!side || !peer) continue;
    const outgoing = Boolean(link.outwardIssue) === (side === 'outward');
    links.push({ from: outgoing ? issue.key : peer.key, to: outgoing ? peer.key : issue.key, id: link.id });
  }
  return links;
}
export function getIssue(key: string, signal?: AbortSignal, recorder?: string) {
  return json<RawIssue>(
    api
      .asUser(recorder)
      .requestJira(route`/rest/api/3/issue/${issueKey(key)}?fields=${fields.join(',')}`, { signal }),
    'Read Jira issue'
  );
}
interface Search {
  issues: RawIssue[];
  isLast?: boolean;
  nextPageToken?: string;
}
function reconcileIds(ids: Iterable<string>) {
  return [...new Set([...ids].filter((id) => /^\d+$/.test(id)).map(Number))]
    .filter((id) => Number.isSafeInteger(id) && id > 0)
    .slice(0, 50);
}
async function search(
  jql: string,
  maxResults: number,
  nextPageToken?: string,
  signal?: AbortSignal,
  ids: string[] = []
) {
  return json<Search>(
    api.asUser().requestJira(
      route`/rest/api/3/search/jql`,
      body(
        {
          jql,
          fields,
          maxResults,
          nextPageToken,
          reconcileIssues: reconcileIds(ids),
        },
        signal
      )
    ),
    'Search visible Jira issues'
  );
}
async function searchPages(jql: string, limit: number, ids: string[], signal?: AbortSignal) {
  const issues = new Map<string, RawIssue>();
  const cursors = new Set<string>();
  let token: string | undefined;
  do {
    const page = await search(jql, limit - issues.size, token, signal, ids);
    for (const issue of page.issues) issues.set(issue.key, issue);
    token = page.isLast ? undefined : page.nextPageToken;
    if ((page.isLast === false && !token) || (token && cursors.has(token)))
      throw new Error('Jira returned an invalid search cursor.');
    if (token) cursors.add(token);
  } while (token && issues.size < limit);
  return { issues: [...issues.values()], truncated: Boolean(token) };
}
export async function projectIssues(key: string, ids: string[] = [], openOnly = false) {
  const scope = openOnly ? ' AND statusCategory != Done' : '';
  return searchPages(`project = "${projectKey(key)}"${scope} ORDER BY updated DESC, key ASC`, 64, ids);
}
export async function loadGraph(
  target: RawIssue,
  mapping?: DependencyMapping | null,
  recentIds: string[] = []
): Promise<Graph> {
  const limit = 96;
  const byKey = new Map([[target.key, target]]);
  const authoritative = new Map<string, Set<string>>();
  const denied = new Set<string>();
  const reasons = new Set<string>();
  const uncertain = new Set<string>();
  const ids = [target.id];
  const rememberLinks = (issue: RawIssue) => {
    for (const l of issue.fields.issuelinks ?? []) {
      const peer = l.inwardIssue ?? l.outwardIssue;
      if (peer?.id) ids.push(peer.id);
    }
  };
  function rememberDirect(issue: RawIssue) {
    byKey.set(issue.key, issue);
    if (issue.fields.issuelinks)
      authoritative.set(issue.key, new Set(dependencyLinks(issue, mapping).map((l) => l.id)));
    rememberLinks(issue);
  }
  rememberDirect(target);
  const neighbors = sorted(
    dependencyLinks(target, mapping).map((l) => (l.from === target.key ? l.to : l.from))
  )
    .filter((key) => key !== target.key)
    .slice(0, limit - 1);
  // GET is strongly consistent at the release and its immediate dependencies. Never resurrect
  // an edge missing from those reads via a stale reciprocal copy in enhanced search.
  for (let i = 0; i < neighbors.length; i += 8) {
    await Promise.all(
      neighbors.slice(i, i + 8).map(async (key) => {
        try {
          rememberDirect(await getIssue(key));
        } catch (error) {
          if (!(error instanceof ProductError && [403, 404].includes(error.status))) throw error;
          denied.add(key);
        }
      })
    );
  }
  const reconciled = [...ids, ...recentIds];
  const page = await projectIssues(target.fields.project.key, reconciled, true);
  if (page.truncated)
    reasons.add(
      'Project selection is limited to the 64 most recently updated visible open issues plus the release and linked work.'
    );
  for (const row of page.issues) {
    if (byKey.size >= limit) {
      reasons.add('The visible graph is limited to 96 issues.');
      break;
    }
    if (!byKey.has(row.key) && !denied.has(row.key)) byKey.set(row.key, row);
  }
  const consistent = (edge: Link) =>
    [edge.from, edge.to].every((key) => !authoritative.has(key) || authoritative.get(key)!.has(edge.id));
  for (let hop = 0; hop < 4 && byKey.size < limit; hop++) {
    const missing = sorted(
      [...byKey.values()].flatMap((row) =>
        dependencyLinks(row, mapping)
          .filter(consistent)
          .flatMap((e) => [e.from, e.to])
      )
    )
      .filter((key) => !byKey.has(key) && !denied.has(key))
      .slice(0, limit - byKey.size);
    if (!missing.length) break;
    const found = await searchPages(
      `key in (${missing.map((key) => `"${issueKey(key)}"`).join(',')})`,
      missing.length,
      [...ids, ...recentIds]
    );
    for (const row of found.issues) {
      byKey.set(row.key, row);
      rememberLinks(row);
    }
    // Only classify absent neighbors after consuming the complete cursor chain.
    if (!found.truncated) for (const key of missing) if (!byKey.has(key)) denied.add(key);
  }
  const links = new Map<string, Link>();
  for (const row of byKey.values()) {
    if (!row.fields.issuelinks) {
      reasons.add('Some dependency fields could not be inspected.');
      uncertain.add(row.key);
    }
    for (const l of row.fields.issuelinks ?? []) {
      if (informational(l.type)) continue;
      if (!blockingSide(l.type, mapping)) {
        reasons.add(
          `Unmapped Jira link type “${l.type.name}” (${l.type.id}). Select its blocking direction in the project workspace.`
        );
        uncertain.add(row.key);
        const peer = l.inwardIssue ?? l.outwardIssue;
        if (peer && byKey.has(peer.key)) uncertain.add(peer.key);
      } else if (!l.inwardIssue && !l.outwardIssue) {
        reasons.add('A dependency endpoint could not be inspected.');
        uncertain.add(row.key);
      }
    }
    for (const e of dependencyLinks(row, mapping)) {
      if (!consistent(e)) {
        if (authoritative.get(row.key)?.has(e.id) && byKey.has(e.to)) {
          uncertain.add(e.to);
          reasons.add('Jira direct reads disagreed about a dependency. Refresh to compare it again.');
        }
        continue;
      }
      if (byKey.has(e.from) && byKey.has(e.to)) links.set(e.id, e);
      else {
        if (byKey.has(e.to)) uncertain.add(e.to);
        reasons.add('Some linked work is inaccessible or outside the traversal limit.');
      }
    }
  }
  return {
    targetKey: target.key,
    issues: [...byKey.values()].map(toIssue).sort((a, b) => compare(a.key, b.key)),
    links: [...links.values()].sort((a, b) => compare(a.id, b.id)),
    coverage: { complete: !reasons.size, reasons: sorted(reasons), uncertainKeys: sorted(uncertain) },
  };
}
export async function siteOrigin(signal?: AbortSignal) {
  const { baseUrl } = await json<{ baseUrl: string }>(
    api.asUser().requestJira(route`/rest/api/3/serverInfo`, { signal }),
    'Read Jira site URL'
  );
  return new URL(baseUrl).origin;
}
export async function remotePages(target: string, origin: string) {
  const links = await json<{ object: { url: string } }[]>(
    api.asUser().requestJira(route`/rest/api/3/issue/${target}/remotelink`),
    'Read Jira remote links'
  );
  const ids: string[] = [];
  const reasons = new Set<string>();
  for (const { object } of links) {
    if (!object?.url || !URL.canParse(object.url, origin)) continue;
    const url = new URL(object.url, origin);
    if (url.origin !== origin) continue;
    const id =
      url.pathname.match(/^\/wiki\/(?:spaces\/[^/]+\/)?pages\/(\d+)(?:\/|$)/)?.[1] ??
      (url.pathname === '/wiki/pages/viewpage.action' ? url.searchParams.get('pageId') : null);
    if (id && /^\d+$/.test(id)) ids.push(id);
    else if (/^\/wiki(?:\/|$)/.test(url.pathname))
      reasons.add(
        'A same-site Confluence link has an unknown page ID. Attach its canonical page URL to inspect its gates.'
      );
  }
  return { values: sorted(ids), reasons: sorted(reasons) };
}

export async function linkTypes(signal?: AbortSignal) {
  const { issueLinkTypes } = await json<{ issueLinkTypes: LinkType[] }>(
    api.asUser().requestJira(route`/rest/api/3/issueLinkType`, { signal }),
    'Discover dependency link types'
  );
  return issueLinkTypes.sort((a, b) => compare(a.id, b.id));
}
export async function requireProjectPermissions(project: string, names: string[], signal?: AbortSignal) {
  const { permissions } = await json<{ permissions: Record<string, { havePermission: boolean }> }>(
    api
      .asUser()
      .requestJira(
        route`/rest/api/3/mypermissions?projectKey=${projectKey(project)}&permissions=${names.join(',')}`,
        { signal }
      ),
    'Check Jira project permissions'
  );
  if (!names.every((name) => permissions[name]?.havePermission))
    throw new Error(`This operation requires Jira project permissions: ${names.join(', ')}.`);
}
interface CreateType {
  id: string;
  name: string;
  subtask: boolean;
  hierarchyLevel?: number;
}
interface CreateField {
  fieldId?: string;
  key?: string;
  name: string;
  required: boolean;
  hasDefaultValue?: boolean;
  operations?: string[];
}
async function createMeta<T>(
  project: string,
  property: 'issueTypes' | 'fields',
  signal?: AbortSignal,
  typeId?: string
) {
  const rows: T[] = [];
  let startAt = 0;
  for (;;) {
    const path = typeId
      ? route`/rest/api/3/issue/createmeta/${project}/issuetypes/${typeId}?startAt=${startAt}&maxResults=50`
      : route`/rest/api/3/issue/createmeta/${project}/issuetypes?startAt=${startAt}&maxResults=50`;
    const page = await json<{ issueTypes?: T[]; fields?: T[]; values?: T[]; total: number; startAt: number }>(
      api.asUser().requestJira(path, { signal }),
      'Read Jira create-screen metadata'
    );
    const values = page[property] ?? page.values;
    if (!Array.isArray(values) || !Number.isInteger(page.total) || page.startAt !== startAt)
      throw new Error('Jira returned incomplete create-screen metadata.');
    rows.push(...values);
    startAt += values.length;
    if (startAt >= page.total) return rows;
    if (!values.length) throw new Error('Jira returned an empty create metadata page before the final page.');
  }
}
export async function seedMetadata(project: string, signal?: AbortSignal) {
  const checked = projectKey(project);
  await requireProjectPermissions(checked, ['BROWSE_PROJECTS', 'CREATE_ISSUES', 'LINK_ISSUES'], signal);
  const [projectInfo, types, issueTypes] = await Promise.all([
    json<{ id: string }>(
      api.asUser().requestJira(route`/rest/api/3/project/${checked}`, { signal }),
      'Read Jira project'
    ),
    linkTypes(signal),
    createMeta<CreateType>(checked, 'issueTypes', signal),
  ]);
  const candidates = types.filter((type) => blockingSide(type));
  const blocks = candidates.find((type) => normalized(type.name) === 'blocks') ?? candidates[0];
  if (!blocks) throw new Error('Configure a Jira dependency link type with a recognized blocking direction.');
  const standard = issueTypes
    .filter((type) => !type.subtask && (type.hierarchyLevel == null || type.hierarchyLevel === 0))
    .sort(
      (a, b) =>
        Number(normalized(b.name) === 'task') - Number(normalized(a.name) === 'task') || compare(a.id, b.id)
    );
  if (!standard.length) throw new Error('The project needs a standard issue type the caller can create.');
  const rejected: string[] = [];
  for (const type of standard) {
    const fields = await createMeta<CreateField>(checked, 'fields', signal, type.id);
    const canLabel = fields.some((f) => (f.fieldId ?? f.key) === 'labels' && f.operations?.includes('set'));
    const supplied = new Set(['project', 'issuetype', 'summary', ...(canLabel ? ['labels'] : [])]);
    const missing = fields.filter(
      (f) => f.required && !f.hasDefaultValue && !supplied.has(f.fieldId ?? f.key ?? '')
    );
    if (!missing.length) return { projectId: projectInfo.id, issueTypeId: type.id, canLabel, blocks };
    rejected.push(`${type.name}: ${missing.map((f) => f.name).join(', ')}`);
  }
  throw new Error(`Set defaults for the required create-screen fields and retry. ${rejected.join('. ')}.`);
}
export async function findSeedIssue(
  project: string,
  marker: string,
  signal: AbortSignal,
  summary: string,
  canLabel: boolean
): Promise<string | undefined> {
  if (!/^release-cut-[a-z0-9-]+$/.test(marker) || !/^\[[A-Z]\] [a-zA-Z ]+$/.test(summary))
    throw new Error('Invalid scenario identification.');
  const words = summary.slice(4);
  const summaryMatch = `summary ~ "\\"${words}\\"" OR summary ~ "\\"${marker}\\""`;
  const scope = canLabel ? `(labels = "${marker}" OR ${summaryMatch})` : `(${summaryMatch})`;
  const jql = `project = "${projectKey(project)}" AND ${scope} ORDER BY key ASC`;
  const matches = new Set<string>();
  const cursors = new Set<string>();
  let token: string | undefined;
  do {
    const page = await search(jql, 50, token, signal);
    for (const issue of page.issues)
      if (
        issue.fields.labels?.includes(marker) ||
        issue.fields.summary === summary ||
        issue.fields.summary.includes(`[${marker}]`)
      )
        matches.add(issue.key);
    if (matches.size > 1)
      throw new Error(
        'Multiple Jira issues match this scenario role. Reconcile the matching issues before resuming.'
      );
    token = page.isLast ? undefined : page.nextPageToken;
    if ((page.isLast === false && !token) || (token && cursors.has(token)))
      throw new Error('Jira returned an invalid scenario search cursor.');
    if (token) cursors.add(token);
  } while (token);
  return [...matches][0];
}
export async function createSeedIssue(
  projectId: string,
  issueTypeId: string,
  summary: string,
  marker: string,
  signal: AbortSignal,
  canLabel: boolean
) {
  const result = await json<{ key: string }>(
    api.asUser().requestJira(
      route`/rest/api/3/issue`,
      body(
        {
          fields: {
            project: { id: projectId },
            issuetype: { id: issueTypeId },
            summary: canLabel ? summary : `${summary} [${marker}]`,
            ...(canLabel ? { labels: [marker] } : {}),
          },
        },
        signal
      )
    ),
    'Create scenario issue'
  );
  return result.key;
}
export async function ensureDependency(from: string, to: string, type: LinkType, signal?: AbortSignal) {
  const exists = async () =>
    dependencyLinks(await getIssue(from, signal)).some((e) => e.from === from && e.to === to);
  if (await exists()) return;
  const side = blockingSide(type);
  if (!side) throw new Error('Dependency link direction is ambiguous.');
  // Jira returns the peer under outwardIssue when GET is made at the inwardIssue endpoint.
  const [inward, outward] = side === 'outward' ? [from, to] : [to, from];
  const response = await api
    .asUser()
    .requestJira(
      route`/rest/api/3/issueLink`,
      body({ type: { id: type.id }, inwardIssue: { key: inward }, outwardIssue: { key: outward } }, signal)
    );
  if (!response.ok) throw new ProductError('Create scenario dependency', response.status);
  if (!(await exists()))
    throw new Error(
      'Jira did not confirm the requested dependency direction. Check the site link type before resuming.'
    );
}
export async function linkPage(
  target: string,
  page: { id: string; title: string },
  origin: string,
  signal?: AbortSignal
) {
  const globalId = `release-cut:${target}:page:${page.id}`;
  const response = await api.asUser().requestJira(
    route`/rest/api/3/issue/${target}/remotelink`,
    body(
      {
        globalId,
        relationship: 'documents',
        object: { url: `${origin}/wiki/pages/viewpage.action?pageId=${page.id}`, title: page.title },
      },
      signal
    )
  );
  if (!response.ok) throw new ProductError('Attach scenario page', response.status);
}
