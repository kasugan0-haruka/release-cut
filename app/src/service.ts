import { getAppContext } from '@forge/api';
import { kvs } from '@forge/kvs';
import distribution from './distribution.json';
import { auditEvidence } from './evidence';
import { analyzeGraph, simulateFix } from './engine';
import { baselineKey, diffRehearsal, saveBaseline, snapshot } from './rehearsal';
import type { Baseline } from './rehearsal';
import { indexStatus, publication, publish } from './connector';
import * as jira from './adapters/jira';
import * as confluence from './adapters/confluence';
import { assignedWork, linkedPages } from './adapters/graph-read';
import { seedScenario } from './seed';
import { sorted } from './contracts';
import type { DependencyMapping, Evidence, Page, ProjectView, Report } from './contracts';

type License = { active?: boolean; isActive?: boolean } | null;
const placeholderMarket = 'ari:cloud:ecosystem::app/22222222-2222-4222-8222-222222222222';
const placeholderJudge = 'ari:cloud:ecosystem::app/11111111-1111-4111-8111-111111111111';
export function checkLicense(
  context: { license?: License; appAri: { toString(): string } },
  marketAri = distribution.marketAppAri
) {
  marketAri = marketAri.trim().toLowerCase();
  const realMarket =
    /^ari:cloud:ecosystem::app\/[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i.test(marketAri) &&
    ![
      placeholderMarket,
      placeholderJudge,
      'ari:cloud:ecosystem::app/00000000-0000-0000-0000-000000000000',
    ].includes(marketAri);
  const license = context.license;
  if (
    (license !== undefined || (realMarket && context.appAri.toString().trim().toLowerCase() === marketAri)) &&
    (license?.active ?? license?.isActive) !== true
  )
    throw new Error('An active Release Cut license is required.');
}

export type Invocation = {
  license?: License;
  cloudId?: string;
  installContext?: string;
  accountId?: string;
  principal?: { accountId?: string };
};
function caller(context: Invocation | undefined, runtime: Invocation) {
  const id =
    context?.accountId ?? context?.principal?.accountId ?? runtime.accountId ?? runtime.principal?.accountId;
  if (!id) throw new Error(jira.consentMessage);
  return id;
}
export function guard(invocation?: Invocation) {
  const runtime = getAppContext();
  checkLicense({
    appAri: runtime.appAri,
    license: invocation?.license !== undefined ? invocation.license : runtime.license,
  });
  return runtime;
}
export function message(error: unknown) {
  if (jira.needsConsent(error) || (error instanceof jira.ProductError && error.status === 401))
    return jira.consentMessage;
  return error instanceof Error ? error.message : 'The platform returned an unexpected error.';
}
export async function readEvidence(key: string, origin: string, cloudId: string): Promise<Evidence> {
  const reasons: string[] = [];
  let direct: string[];
  try {
    const links = await jira.remotePages(key, origin);
    direct = links.values;
    reasons.push(...links.reasons);
  } catch (error) {
    return auditEvidence([], [message(error)]);
  }
  if (direct.length > 12) reasons.push('The inspection limit is 12 directly linked pages.');
  const roots = direct.slice(0, 12);
  const expansions = await Promise.allSettled(roots.map((id) => linkedPages(cloudId, id)));
  const ids = new Set(roots);
  for (const result of expansions) {
    if (result.status === 'fulfilled') {
      result.value.values.forEach((id) => ids.add(id));
      reasons.push(...result.value.reasons);
    } else reasons.push(message(result.reason));
  }
  if (ids.size > 36) reasons.push('The inspection limit is 36 direct and one-hop pages.');
  const pages: Page[] = [];
  const requested = [...ids].slice(0, 36);
  for (let i = 0; i < requested.length; i += 8) {
    const batch = await Promise.allSettled(requested.slice(i, i + 8).map(confluence.getPage));
    for (const result of batch) {
      if (result.status === 'fulfilled') pages.push(result.value);
      else reasons.push(message(result.reason));
    }
  }
  return auditEvidence(pages, reasons);
}
const mappingKey = (project: string) => `dependency-mapping:${jira.projectKey(project)}`;
async function customTypes() {
  return (await jira.linkTypes()).filter((type) => !jira.informational(type) && !jira.blockingSide(type));
}
export async function configureDependency(
  project: string,
  mapping: DependencyMapping | null,
  invocation?: Invocation
) {
  guard(invocation);
  await jira.requireProjectPermissions(project, ['BROWSE_PROJECTS', 'LINK_ISSUES']);
  if (mapping === null) await kvs.delete(mappingKey(project));
  else {
    if (
      !['inward', 'outward'].includes(mapping?.blockingDirection) ||
      !(await customTypes()).some((t) => t.id === mapping.linkTypeId)
    )
      throw new Error('Choose a current custom Jira link type and its blocking direction.');
    await kvs.set(mappingKey(project), {
      linkTypeId: mapping.linkTypeId,
      blockingDirection: mapping.blockingDirection,
    });
  }
  return { saved: true };
}
export async function workspace(project: string, invocation?: Invocation): Promise<ProjectView> {
  const actor = caller(invocation, guard(invocation));
  const [page, assigned, types, mapping] = await Promise.all([
    jira.projectIssues(project),
    assignedWork(actor).catch((error: unknown) => ({ values: [] as string[], reasons: [message(error)] })),
    customTypes()
      .then((values) => ({ values, notice: null as string | null }))
      .catch((error: unknown) => ({ values: [], notice: message(error) })),
    kvs.get<DependencyMapping>(mappingKey(project)),
  ]);
  const issues = page.issues.map(jira.toIssue);
  const visible = new Set(issues.map((i) => i.key));
  return {
    issues,
    truncated: page.truncated,
    customTypes: types.values,
    mappingNotice: types.notice,
    mapping: mapping ?? null,
    assignedKeys: assigned.values.filter((key) => visible.has(key)),
    assignmentNotice: assigned.reasons.join(' ') || null,
  };
}
export async function spaces(invocation?: Invocation) {
  guard(invocation);
  try {
    return { spaces: await confluence.listSpaces(), notice: null };
  } catch (error) {
    return { spaces: [], notice: message(error) };
  }
}
export async function seed(project: string, space?: string, invocation?: Invocation, retryPending = false) {
  guard(invocation);
  return seedScenario(project, space, retryPending === true);
}
export interface Inputs {
  targetKey?: unknown;
  assumedDone?: unknown;
}
function parseAssumptions(input: unknown) {
  const keys: unknown =
    typeof input === 'string'
      ? input
          .trim()
          .split(/[\s,]+/)
          .filter(Boolean)
      : (input ?? []);
  if (!Array.isArray(keys) || keys.length > 96)
    throw new Error('Provide at most 96 assumed Jira issue keys.');
  return sorted(keys.map(jira.issueKey));
}

async function live(input: Inputs, invocation?: Invocation) {
  const context = guard(invocation);
  const key = jira.issueKey(input.targetKey);
  const assumed = parseAssumptions(input.assumedDone);
  const actor = caller(invocation, context);
  const [target, origin] = await Promise.all([jira.getIssue(key), jira.siteOrigin()]);
  const storageKey = baselineKey(actor, target.id);
  const [base, mapping] = await Promise.all([
    kvs.get<Baseline>(storageKey),
    kvs.get<DependencyMapping>(mappingKey(target.fields.project.key)),
  ]);
  const cloudId =
    context.installation?.contexts.find((c) => c.cloudId)?.cloudId ??
    invocation?.cloudId ??
    invocation?.installContext?.match(/^ari:cloud:(?:jira|confluence):([^:]+):/)?.[1] ??
    '';
  const [graph, evidence] = await Promise.all([
    jira.loadGraph(target, mapping, base?.reconcileIds),
    readEvidence(target.key, origin, cloudId),
  ]);
  return { graph, evidence, assumed, storageKey, origin, actor, base };
}
export async function analyze(input: Inputs, invocation?: Invocation): Promise<Report> {
  const { graph, evidence, assumed, base } = await live(input, invocation);
  const analysis = analyzeGraph(graph);
  return {
    graph,
    evidence,
    analysis,
    simulation: simulateFix(graph, assumed, analysis),
    baseline: base ? { fingerprint: base.fingerprint, recordedAt: base.recordedAt } : null,
    drift: base ? diffRehearsal(base, graph, evidence, analysis) : null,
  };
}
export async function simulate(input: Inputs, invocation?: Invocation) {
  const actor = caller(invocation, guard(invocation));
  const assumed = parseAssumptions(input.assumedDone);
  const target = await jira.getIssue(jira.issueKey(input.targetKey));
  const [base, mapping] = await Promise.all([
    kvs.get<Baseline>(baselineKey(actor, target.id)),
    kvs.get<DependencyMapping>(mappingKey(target.fields.project.key)),
  ]);
  const graph = await jira.loadGraph(target, mapping, base?.reconcileIds);
  return { targetKey: graph.targetKey, coverage: graph.coverage, ...simulateFix(graph, assumed) };
}
export async function record(input: Inputs, invocation?: Invocation) {
  const { graph, evidence, assumed, origin, actor, storageKey } = await live(input, invocation);
  const base = await saveBaseline(storageKey, snapshot(graph, evidence, assumed, new Date().toISOString()));
  const receipt = await publish(publication(base, origin, actor));
  return { fingerprint: base.fingerprint, recordedAt: base.recordedAt, receipt };
}
export async function inspectIndex(input: Inputs, invocation?: Invocation) {
  const actor = caller(invocation, guard(invocation));
  const target = await jira.getIssue(jira.issueKey(input.targetKey));
  const base = await kvs.get<Baseline>(baselineKey(actor, target.id));
  return base ? indexStatus(base) : 'NO_BASELINE';
}
