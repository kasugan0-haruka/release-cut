import { createHash } from 'node:crypto';
import { kvs } from '@forge/kvs';
import { compare, gateNames, sorted } from './contracts';
import type { Analysis, Drift, Evidence, GateName, Graph, Link } from './contracts';
import { analyzeGraph, simulateFix } from './engine';

export function digest(value: unknown) {
  return createHash('sha256').update(JSON.stringify(value)).digest('hex');
}
export const baselineKey = (accountId: string, issueId: string) => `baseline:${digest([accountId, issueId])}`;
const edgeKey = (e: Link) => JSON.stringify([e.from, e.to, e.id]);

function unmet(graph: Graph) {
  const open = new Set(graph.issues.filter((i) => !i.done).map((i) => i.key));
  return graph.links
    .filter((e) => open.has(e.from) && open.has(e.to))
    .map(({ from, to, id }) => ({ from, to, id }))
    .sort((a, b) => compare(edgeKey(a), edgeKey(b)));
}

export function snapshot(
  graph: Graph,
  evidence: Evidence,
  assumed: string[],
  now: string,
  analysis?: Analysis
) {
  const simulation = simulateFix(graph, assumed, analysis);
  const data = {
    version: 1,
    targetKey: graph.targetKey,
    assumedDone: simulation.assumedDone,
    newlyReady: simulation.newlyReady,
    visibleKeys: sorted(graph.issues.map((i) => i.key)),
    completedKeys: sorted(graph.issues.filter((i) => i.done).map((i) => i.key)),
    complete: graph.coverage.complete,
    uncertainKeys: sorted(graph.coverage.uncertainKeys),
    blockers: unmet(graph),
    gates: gateNames.map((name) => ({
      name,
      state: evidence.gates[name].state,
      pages: evidence.gates[name].sources
        .map((p) => ({ id: p.id, version: p.version }))
        .sort((a, b) => compare(a.id, b.id)),
    })),
  };
  // A changed display name or security classification must produce a new publication.
  const target = graph.issues.find((i) => i.key === graph.targetKey)!;
  const namedKeys = new Set([...data.assumedDone, ...data.newlyReady]);
  const restricted = sorted(graph.issues.filter((i) => namedKeys.has(i.key) && i.secured).map((i) => i.key));
  const fingerprint = digest([
    data,
    target.id,
    target.secured,
    target.secured ? '' : target.summary,
    restricted,
  ]);
  return {
    ...data,
    fingerprint,
    recordedAt: now,
    reconcileIds: sorted(graph.issues.map((i) => i.id)).slice(0, 50),
  };
}
export type Baseline = Omit<ReturnType<typeof snapshot>, 'reconcileIds'> & { reconcileIds?: string[] };

export async function saveBaseline(key: string, next: Baseline) {
  if (Buffer.byteLength(JSON.stringify(next), 'utf8') >= 240 * 1024)
    throw new Error('Baseline exceeds the 240 KiB storage budget.');
  const previous = await kvs.get<Baseline>(key);
  if (previous?.fingerprint === next.fingerprint) return previous;
  await kvs.set(key, next);
  return next;
}

export function diffRehearsal(base: Baseline, live: Graph, evidence: Evidence, analysis?: Analysis): Drift {
  const reasons = new Set<string>();
  const visible = new Set(live.issues.map((i) => i.key));
  const comparable = (e: Link) =>
    visible.has(e.from) && visible.has(e.to) && !live.coverage.uncertainKeys.includes(e.to);
  if (base.visibleKeys.some((k) => !visible.has(k)))
    reasons.add('Some baseline issues are outside current visibility.');
  if (!base.complete || !live.coverage.complete) reasons.add('Graph coverage is partial.');
  const before = new Map(base.blockers.map((e) => [edgeKey(e), e]));
  const after = new Map(unmet(live).map((e) => [edgeKey(e), e]));
  const previousKeys = new Set(base.visibleKeys);
  const addedBlockers: Link[] = [];
  for (const [id, edge] of after) {
    if (before.has(id)) continue;
    if (
      !previousKeys.has(edge.from) ||
      !previousKeys.has(edge.to) ||
      base.uncertainKeys.includes(edge.to) ||
      base.uncertainKeys.includes(edge.from)
    ) {
      reasons.add(
        `Blocker ${edge.from} → ${edge.to} (#${edge.id}) was not comparable under baseline visibility.`
      );
    } else addedBlockers.push(edge);
  }
  const removedBlockers = [...before].filter(([id, e]) => !after.has(id) && comparable(e)).map(([, e]) => e);
  let newlyBlockedFromUnblockSet: string[] = [];
  if (base.assumedDone.every((k) => visible.has(k))) {
    const current = analysis ?? analyzeGraph(live);
    const replay = simulateFix(live, base.assumedDone, current);
    const available = new Set([...replay.newlyReady, ...replay.assumedDone]);
    const assumed = new Set(replay.assumedDone);
    newlyBlockedFromUnblockSet = base.newlyReady.filter((key) => {
      const state = current.states[key];
      if (!visible.has(key) || available.has(key) || state === 'DONE' || state === 'READY_NOW') return false;
      // Partial coverage alone cannot establish that previously ready work regressed.
      return current.directBlockers[key].some(
        (blocker) => !assumed.has(blocker) && previousKeys.has(blocker) && !base.uncertainKeys.includes(key)
      );
    });
  } else reasons.add('A baseline assumption cannot be replayed with current access.');
  const resolvedEvidenceGaps: GateName[] = [],
    newEvidenceGaps: GateName[] = [];
  for (const old of base.gates) {
    const current = evidence.gates[old.name].state;
    const lostSource = old.pages.some((p) => !evidence.inspected.some((livePage) => livePage.id === p.id));
    if (current === 'INDETERMINATE' || old.state === 'INDETERMINATE' || (current === 'GAP' && lostSource)) {
      reasons.add(`Evidence comparison is indeterminate for ${old.name}.`);
    } else if (old.state === 'GAP' && current === 'PASS') resolvedEvidenceGaps.push(old.name);
    else if (old.state === 'PASS' && current === 'GAP') newEvidenceGaps.push(old.name);
  }
  return {
    addedBlockers,
    removedBlockers,
    newlyBlockedFromUnblockSet,
    resolvedEvidenceGaps,
    newEvidenceGaps,
    indeterminate: sorted(reasons),
  };
}
