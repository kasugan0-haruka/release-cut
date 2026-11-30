import { compare, sorted } from './contracts';
import type { Analysis, Candidate, Cycle, Graph, Link, Readiness, Simulation } from './contracts';

function adjacency(keys: string[], links: Link[], direction: 'from' | 'to') {
  const result = new Map(keys.map((key) => [key, [] as Link[]]));
  for (const link of links) result.get(link[direction])?.push(link);
  return result;
}

function network(graph: Graph, assumed: Set<string>) {
  const keys = sorted(
    graph.issues.filter((issue) => !issue.done && !assumed.has(issue.key)).map((i) => i.key)
  );
  const active = new Set(keys);
  const links = graph.links
    .filter((e) => active.has(e.from) && active.has(e.to))
    .sort((a, b) => compare(a.from, b.from) || compare(a.to, b.to) || compare(a.id, b.id));
  return { keys, links, incoming: adjacency(keys, links, 'to'), outgoing: adjacency(keys, links, 'from') };
}
type Network = ReturnType<typeof network>;

// Tarjan visits each vertex and edge once. Ordering and witness selection are separate.
function components(net: Network) {
  const discovery = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const onStack = new Set<string>();
  const groups: string[][] = [];
  function visit(key: string) {
    discovery.set(key, discovery.size);
    low.set(key, discovery.get(key)!);
    stack.push(key);
    onStack.add(key);
    for (const { to } of net.outgoing.get(key)!) {
      if (!discovery.has(to)) {
        visit(to);
        low.set(key, Math.min(low.get(key)!, low.get(to)!));
      } else if (onStack.has(to)) {
        low.set(key, Math.min(low.get(key)!, discovery.get(to)!));
      }
    }
    if (low.get(key) === discovery.get(key)) {
      const members: string[] = [];
      let member: string;
      do {
        member = stack.pop()!;
        onStack.delete(member);
        members.push(member);
      } while (member !== key);
      groups.push(members);
    }
  }
  for (const key of net.keys) if (!discovery.has(key)) visit(key);
  return groups;
}

function compareList(a: string[], b: string[]) {
  for (let i = 0; i < Math.min(a.length, b.length); i++) {
    const order = compare(a[i], b[i]);
    if (order) return order;
  }
  return a.length - b.length;
}

function shortestWitness(members: string[], net: Network): Cycle {
  const allowed = new Set(members);
  let best: Cycle | undefined;
  for (const start of members) {
    // A canonical cycle starts at its smallest key. BFS chooses shortest paths,
    // then the smallest key sequence and smallest parallel link for each step.
    const queue = [start];
    const via = new Map<string, Link>();
    for (let head = 0; head < queue.length; head++) {
      const key = queue[head];
      for (const edge of net.outgoing.get(key)!) {
        if (!allowed.has(edge.to) || compare(edge.to, start) < 0) continue;
        if (edge.to === start) {
          const path = [edge];
          let cursor = key;
          while (cursor !== start) {
            const previous = via.get(cursor)!;
            path.push(previous);
            cursor = previous.from;
          }
          path.reverse();
          const candidate = { issueKeys: [start, ...path.map((e) => e.to)], linkIds: path.map((e) => e.id) };
          if (
            !best ||
            path.length < best.linkIds.length ||
            (path.length === best.linkIds.length &&
              (compareList(candidate.issueKeys, best.issueKeys) ||
                compareList(candidate.linkIds, best.linkIds)) < 0)
          )
            best = candidate;
        } else if (!via.has(edge.to)) {
          via.set(edge.to, edge);
          queue.push(edge.to);
        }
      }
    }
  }
  return best!;
}

function ancestors(key: string, incoming: Map<string, Link[]>, excluded?: string) {
  const seen = new Set([key]);
  const stack = [key];
  while (stack.length) {
    for (const { from } of incoming.get(stack.pop()!) ?? []) {
      if (from !== excluded && !seen.has(from)) {
        seen.add(from);
        stack.push(from);
      }
    }
  }
  seen.delete(key);
  return seen;
}

function sourceKeys(net: Network, groups: string[][]) {
  const groupOf = new Map(groups.flatMap((g, i) => g.map((k) => [k, i] as const)));
  const entries = new Set(groups.map((_, i) => i));
  for (const { from, to } of net.links) {
    if (groupOf.get(from) !== groupOf.get(to)) entries.delete(groupOf.get(to)!);
  }
  return new Set(groups.flatMap((members, i) => (entries.has(i) ? members : [])));
}

// Deleting one vertex from the virtual-source graph identifies all issues it strictly dominates.
export function dominatedIssues(graph: Graph, key: string) {
  const net = network(graph, new Set());
  if (!net.incoming.has(key)) return [];
  const reachable = sourceKeys(net, components(net));
  reachable.delete(key);
  for (const start of reachable) {
    for (const { to } of net.outgoing.get(start)!) if (to !== key) reachable.add(to);
  }
  return net.keys.filter((k) => k !== key && !reachable.has(k));
}
function dominators(target: string, net: Network, groups: string[][]) {
  if (!net.incoming.has(target)) return [];
  const closure = ancestors(target, net.incoming);
  closure.add(target);
  // The virtual source enters every vertex of a source SCC.
  const entries = sourceKeys(net, groups);
  const dom = new Map([...closure].map((key) => [key, entries.has(key) ? new Set([key]) : new Set(closure)]));
  let changed: boolean;
  do {
    changed = false;
    for (const key of closure) {
      if (entries.has(key)) continue;
      const predecessors = net.incoming.get(key)!;
      const previous = dom.get(key)!;
      const next = new Set(
        [...previous].filter((k) => k === key || predecessors.every((e) => dom.get(e.from)!.has(k)))
      );
      if (next.size !== previous.size) {
        dom.set(key, next);
        changed = true;
      }
    }
  } while (changed);
  return sorted([...dom.get(target)!].filter((k) => k !== target));
}

function partition(graph: Graph, net: Network, groups: string[][]) {
  const cyclic = groups.filter((m) => m.length > 1 || net.outgoing.get(m[0])!.some((e) => e.to === m[0]));
  const inCycle = new Set(cyclic.flat());
  const uncertain = new Set(graph.coverage.uncertainKeys);
  const states: Record<string, Readiness> = {};
  const directBlockers: Record<string, string[]> = {};
  for (const key of sorted(graph.issues.map((i) => i.key))) {
    const blockers = sorted((net.incoming.get(key) ?? []).map((e) => e.from));
    directBlockers[key] = blockers;
    if (!net.incoming.has(key)) states[key] = 'DONE';
    else if (inCycle.has(key)) states[key] = 'IN_CYCLE';
    else states[key] = blockers.length || uncertain.has(key) ? 'BLOCKED' : 'READY_NOW';
  }
  return { states, directBlockers, cyclic };
}

export function analyzeGraph(graph: Graph): Analysis {
  const net = network(graph, new Set());
  const groups = components(net);
  const { states, directBlockers, cyclic } = partition(graph, net, groups);
  const cycles = cyclic
    .map((group) => {
      const members = sorted(group);
      return { members, witness: shortestWitness(members, net) };
    })
    .sort((a, b) => compare(a.members[0], b.members[0]));
  const strictDominators = dominators(graph.targetKey, net, groups);
  const before = new Map(net.keys.map((key) => [key, ancestors(key, net.incoming)]));
  const candidateRanking: Candidate[] = net.keys
    .filter((key) => key !== graph.targetKey)
    .map((key) => {
      const children = sorted(
        net.outgoing
          .get(key)!
          .map((e) => e.to)
          .filter((k) => k !== key)
      );
      let transitiveUnblockDelta = 0;
      for (const [other, prerequisites] of before) {
        if (prerequisites.has(key))
          transitiveUnblockDelta += prerequisites.size - ancestors(other, net.incoming, key).size;
      }
      return {
        key,
        isStrictDominator: strictDominators.includes(key),
        newlyReadyCount: children.filter(
          (k) => directBlockers[k].length === 1 && !graph.coverage.uncertainKeys.includes(k)
        ).length,
        transitiveUnblockDelta,
        outDegree: net.outgoing.get(key)!.length,
      };
    })
    .sort(
      (a, b) =>
        Number(b.isStrictDominator) - Number(a.isStrictDominator) ||
        b.newlyReadyCount - a.newlyReadyCount ||
        b.transitiveUnblockDelta - a.transitiveUnblockDelta ||
        b.outDegree - a.outDegree ||
        compare(a.key, b.key)
    );
  return { states, directBlockers, cycles, strictDominators, candidateRanking };
}

export function simulateFix(
  graph: Graph,
  assumeDoneKeys: string[],
  analysis = analyzeGraph(graph)
): Simulation {
  const assumedDone = sorted(assumeDoneKeys);
  const known = new Set(graph.issues.map((i) => i.key));
  if (assumedDone.some((key) => !known.has(key)))
    throw new Error('An assumed issue is outside the visible graph.');
  const base = network(graph, new Set());
  const after = network(graph, new Set(assumedDone));
  const old = analysis;
  const live = partition(graph, after, components(after));
  const reducedBlockers: Simulation['reducedBlockers'] = [];
  for (const key of after.keys) {
    const remainingKeys = live.directBlockers[key];
    const clearedKeys = old.directBlockers[key].filter((k) => !remainingKeys.includes(k));
    if (clearedKeys.length) {
      const edges = base.incoming.get(key)!;
      reducedBlockers.push({
        key,
        clearedKeys,
        remainingKeys,
        linkIds: sorted(edges.filter((e) => clearedKeys.includes(e.from)).map((e) => e.id)),
        remainingLinkIds: sorted(after.incoming.get(key)!.map((e) => e.id)),
      });
    }
  }
  return {
    assumedDone,
    candidateRanking: analysis.candidateRanking,
    newlyReady: after.keys.filter((k) => old.states[k] !== 'READY_NOW' && live.states[k] === 'READY_NOW'),
    cycleReleased: after.keys.filter((k) => old.states[k] === 'IN_CYCLE' && live.states[k] !== 'IN_CYCLE'),
    reducedBlockers,
  };
}
