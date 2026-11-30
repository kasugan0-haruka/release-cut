import { describe, expect, it } from 'vitest';
import { analyzeGraph, simulateFix } from '../src/engine';
import { blueprint } from '../src/scenario';
import type { Graph } from '../src/contracts';

function graph(keys: string, pairs: string[], targetKey = keys.at(-1)!): Graph {
  return {
    targetKey,
    issues: [...keys].map((key) => ({ key, id: key, summary: key, done: false, secured: false })),
    links: pairs.map(([from, to], i) => ({ from, to, id: String(i) })),
    coverage: { complete: true, reasons: [], uncertainKeys: [] },
  };
}
describe('release dependency engine', () => {
  it('partitions open work, preserves parallel prerequisites and ranks the strict bottleneck first', () => {
    const { graph } = blueprint(),
      a = analyzeGraph(graph);
    expect(a.states).toEqual({
      A: 'READY_NOW',
      B: 'READY_NOW',
      W: 'BLOCKED',
      R: 'BLOCKED',
      C: 'IN_CYCLE',
      D: 'IN_CYCLE',
      Z: 'READY_NOW',
    });
    expect(a.strictDominators).toEqual(['W']);
    expect(a.candidateRanking[0]).toEqual({
      key: 'W',
      isStrictDominator: true,
      newlyReadyCount: 1,
      transitiveUnblockDelta: 3,
      outDegree: 1,
    });
    expect(a.candidateRanking.map((c) => c.key)).toEqual(['W', 'C', 'D', 'A', 'B', 'Z']);
    expect(a.cycles).toEqual([
      {
        members: ['C', 'D'],
        witness: { issueKeys: ['C', 'D', 'C'], linkIds: ['preview-C-D', 'preview-D-C'] },
      },
    ]);
  });
  it('simulates cooperative fixes, with exact cleared and remaining link evidence', () => {
    const { graph } = blueprint();
    const a = simulateFix(graph, ['A']);
    expect(a.newlyReady).toEqual([]);
    expect(a.reducedBlockers).toEqual([
      {
        key: 'W',
        clearedKeys: ['A'],
        remainingKeys: ['B'],
        linkIds: ['preview-A-W'],
        remainingLinkIds: ['preview-B-W'],
      },
    ]);
    expect(simulateFix(graph, ['B', 'A', 'A'])).toMatchObject({
      assumedDone: ['A', 'B'],
      newlyReady: ['W'],
      cycleReleased: [],
    });
    expect(simulateFix(graph, ['C'])).toMatchObject({ cycleReleased: ['D'], newlyReady: ['D'] });
    expect(a.candidateRanking).toEqual(analyzeGraph(graph).candidateRanking);
    expect(simulateFix(graph, []).reducedBlockers).toEqual([]);
    expect(() => simulateFix(graph, ['unknown'])).toThrow(/visible/);
  });
  it('separates cycle release from immediate readiness and excludes already-completed issues', () => {
    const g = graph('ABCR', ['AB', 'BA', 'CB', 'BR']);
    expect(simulateFix(g, ['A'])).toMatchObject({ newlyReady: [], cycleReleased: ['B'] });
    g.issues[0].done = true;
    expect(analyzeGraph(g)).toMatchObject({
      states: { A: 'DONE', B: 'BLOCKED' },
      cycles: [],
      strictDominators: ['B', 'C'],
    });
    g.issues.at(-1)!.done = true;
    expect(analyzeGraph(g).strictDominators).toEqual([]);
  });
  it('chooses the shortest canonical directed witness with deterministic parallel link IDs', () => {
    const g = graph('ABCDEF', ['AB', 'BC', 'CA', 'AD', 'DA', 'AE', 'EA', 'FF', 'DA']);
    g.links[8].id = '00';
    expect(analyzeGraph(g).cycles.map((c) => c.witness)).toEqual([
      { issueKeys: ['A', 'D', 'A'], linkIds: ['3', '00'] },
      { issueKeys: ['F', 'F'], linkIds: ['7'] },
    ]);
    const reversed = { ...g, issues: [...g.issues].reverse(), links: [...g.links].reverse() };
    expect(analyzeGraph(reversed)).toEqual(analyzeGraph(g));
    expect(simulateFix(reversed, ['D', 'C'])).toEqual(simulateFix(g, ['C', 'D']));
  });
  it('keeps uncertain incoming coverage blocked throughout a counterfactual', () => {
    const g = graph('AB', ['AB']);
    g.coverage = { complete: false, reasons: ['Some linked work is inaccessible.'], uncertainKeys: ['B'] };
    expect(simulateFix(g, ['A']).newlyReady).toEqual([]);
    expect(analyzeGraph(g).candidateRanking[0].newlyReadyCount).toBe(0);
  });
  it('matches an independent vertex-deletion oracle on every five-vertex ordered DAG', () => {
    const keys = 'ABCDE';
    const possible = [...keys].flatMap((a, i) => [...keys.slice(i + 1)].map((b) => a + b));
    for (let mask = 0; mask < 2 ** possible.length; mask++) {
      const g = graph(
        keys,
        possible.filter((_, i) => Boolean(mask & (1 << i)))
      );
      const sources = [...keys].filter((k) => !g.links.some((e) => e.to === k));
      const reachable = (without: string) => {
        const seen = new Set(sources.filter((k) => k !== without));
        for (const k of seen) for (const e of g.links) if (e.from === k && e.to !== without) seen.add(e.to);
        return seen.has('E');
      };
      expect(analyzeGraph(g).strictDominators).toEqual([...keys.slice(0, -1)].filter((k) => !reachable(k)));
    }
  });
  it('enters every vertex of a root SCC from the virtual source', () => {
    const g = graph('ABCR', ['AB', 'BA', 'AC', 'BC', 'CR']);
    expect(analyzeGraph(g).strictDominators).toEqual(['C']);
    g.links = g.links.filter((e) => !(e.from === 'B' && e.to === 'C'));
    expect(analyzeGraph(g).strictDominators).toEqual(['A', 'C']);
  });
});
