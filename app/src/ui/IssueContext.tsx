import React, { useEffect, useState } from 'react';
import { invoke, StateBadge } from './Workspace';
import { Button, Heading, Inline, Lozenge, SectionMessage, Spinner, Stack, Text } from '@forge/react';
import { dominatedIssues, simulateFix } from '../engine';
import { gateNames } from '../contracts';
import type { Report } from '../contracts';

export function IssueContext({ issueKey: requested }: { issueKey: string }) {
  const [loaded, setLoaded] = useState<{ requested: string; report: Report } | null>(null);
  const [error, setError] = useState('');
  const [revision, refresh] = useState(0);
  useEffect(() => {
    let active = true;
    setError('');
    setLoaded(null);
    invoke('analyze', { targetKey: requested })
      .then((r) => {
        if (active) setLoaded({ requested, report: r });
      })
      .catch((e) => {
        if (active) setError(e instanceof Error ? e.message : 'Unable to inspect this issue.');
      });
    return () => {
      active = false;
    };
  }, [requested, revision]);
  if (!loaded || loaded.requested !== requested)
    return error ? (
      <SectionMessage appearance="error" title="Issue readiness unavailable">
        <Text>{error}</Text>
        <Button onClick={() => refresh((n) => n + 1)}>Retry</Button>
      </SectionMessage>
    ) : (
      <Spinner label="Checking issue readiness" />
    );
  const { analysis, graph, evidence } = loaded.report;
  const issueKey = graph.targetKey;
  const blockers = analysis.directBlockers[issueKey];
  const top = analysis.candidateRanking.find((c) => blockers.includes(c.key)) ?? analysis.candidateRanking[0];
  const fix = top && simulateFix(graph, [top.key], analysis);
  const dominated = dominatedIssues(graph, issueKey);
  return (
    <Stack space="space.150">
      <Inline space="space.100" alignBlock="center">
        <Heading as="h3">{issueKey}</Heading>
        <StateBadge state={analysis.states[issueKey]} />
      </Inline>
      <Text>Direct blockers · {blockers.join(', ') || 'None'}</Text>
      {dominated.length > 0 && (
        <Lozenge appearance="discovery">Strict bottleneck for {dominated.join(', ')}</Lozenge>
      )}
      <Text>Strict bottlenecks upstream · {analysis.strictDominators.join(', ') || 'None'}</Text>
      {top && fix && (
        <Text>
          Rehearse {top.key} · newly ready {fix.newlyReady.join(', ') || 'none'} ·{' '}
          {fix.reducedBlockers.length} downstream blocker sets reduced.
        </Text>
      )}
      {gateNames.map((g) => (
        <Inline key={g} space="space.100">
          <Text>{g}</Text>
          <StateBadge state={evidence.gates[g].state} />
        </Inline>
      ))}
      {graph.coverage.reasons.concat(evidence.reasons).map((m) => (
        <Text key={m}>{m}</Text>
      ))}
      <Button onClick={() => refresh((n) => n + 1)}>Refresh</Button>
    </Stack>
  );
}
