import React, { useEffect, useMemo, useRef, useState } from 'react';
import { makeInvoke } from '@forge/bridge';
import {
  Box,
  Button,
  DynamicTable,
  Heading,
  Inline,
  Label,
  Lozenge,
  SectionMessage,
  Select,
  Spinner,
  Stack,
  Tab,
  TabList,
  TabPanel,
  Tabs,
  Text,
  Textfield,
} from '@forge/react';
import { analyzeGraph, simulateFix } from '../engine';
import { auditEvidence } from '../evidence';
import { blueprint } from '../scenario';
import { gateNames } from '../contracts';
import type { BridgeOperations, Drift, ProjectView, Receipt, Report, Space } from '../contracts';

export const invoke = makeInvoke<BridgeOperations>();

const list = (keys: string[]) => keys.join(', ') || 'None';
const describe = (e: unknown) => (e instanceof Error ? e.message : 'The request failed.');
export function StateBadge({ state }: { state: string }) {
  const appearance = {
    READY_NOW: 'success',
    DONE: 'information',
    IN_CYCLE: 'danger',
    BLOCKED: 'warning',
    PASS: 'success',
    GAP: 'warning',
    INDETERMINATE: 'default',
    ACCEPTED: 'success',
    FAILED: 'danger',
    QUEUED: 'information',
  } as const;
  return (
    <Lozenge appearance={appearance[state as keyof typeof appearance] ?? 'default'}>
      {state.replace(/_/g, ' ')}
    </Lozenge>
  );
}
function DriftView({ drift }: { drift: Drift }) {
  const edges = (links: Drift['addedBlockers']) => list(links.map((e) => `${e.from} → ${e.to} (#${e.id})`));
  const rows = [
    ['Added blockers', edges(drift.addedBlockers)],
    ['Removed blockers', edges(drift.removedBlockers)],
    ['Blocked again with recorded assumptions', list(drift.newlyBlockedFromUnblockSet)],
    ['Resolved evidence gaps', list(drift.resolvedEvidenceGaps)],
    ['New evidence gaps', list(drift.newEvidenceGaps)],
  ];
  return (
    <Stack space="space.100">
      <DynamicTable
        head={{
          cells: [
            { key: 'change', content: 'Since the baseline' },
            { key: 'result', content: 'Current evidence' },
          ],
        }}
        rows={rows.map(([label, value]) => ({ key: label, cells: [{ content: label }, { content: value }] }))}
      />
      {drift.indeterminate.map((m) => (
        <Text key={m}>{m}</Text>
      ))}
    </Stack>
  );
}
function makePreview(): Report {
  const { graph, pages } = blueprint();
  return {
    graph,
    analysis: analyzeGraph(graph),
    evidence: auditEvidence(pages),
    simulation: simulateFix(graph, []),
    baseline: null,
    drift: null,
  };
}

export function Workspace() {
  const [project, setProject] = useState<ProjectView | null>(null);
  const [target, setTarget] = useState('');
  const [manual, setManual] = useState('');
  const [spaceList, setSpaceList] = useState<Space[]>([]);
  const [space, setSpace] = useState<string | null>(null);
  const [spacesReady, setSpacesReady] = useState(false);
  const [spaceNotice, setSpaceNotice] = useState('');
  const [preview, setPreview] = useState(false);
  const [selected, setSelected] = useState<string[]>([]);
  const [live, setLive] = useState<{ requested: string; report: Report } | null>(null);
  const loadId = useRef(0);
  const [revision, refresh] = useState(0);
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [error, setError] = useState('');
  const [progress, setProgress] = useState('');
  const [seeding, setSeeding] = useState(false);
  const [retryPending, setRetryPending] = useState(false);
  const pauseSeed = useRef(false);
  const [receipt, setReceipt] = useState<Receipt | null>(null);
  const [index, setIndex] = useState('');
  const [tab, setTab] = useState(0);
  const empty = Boolean(project && !project.issues.length && !target);
  const isPreview = empty && preview;
  const previewReport = useMemo(() => (isPreview ? makePreview() : null), [isPreview]);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      pauseSeed.current = true;
    };
  }, []);
  useEffect(() => {
    let active = true;
    invoke('workspace')
      .then((data) => {
        if (!active) return;
        setProject(data);
        if (data.issues.length) {
          setPreview(false);
          setTarget((previous) => previous || data.issues[0].key);
        }
      })
      .catch((e) => {
        if (active) {
          setProject(null);
          setError(describe(e));
        }
      });
    invoke('spaces')
      .then((data) => {
        if (!active) return;
        setSpaceList(data.spaces);
        setSpaceNotice(data.notice ?? '');
        setSpace((previous) =>
          previous === '' || data.spaces.some((s) => s.id === previous)
            ? previous
            : (data.spaces[0]?.id ?? '')
        );
        setSpacesReady(true);
      })
      .catch((e) => {
        if (active) {
          setSpaceNotice(describe(e));
          setSpacesReady(true);
        }
      });
    return () => {
      active = false;
    };
  }, [revision]);
  useEffect(() => {
    const request = ++loadId.current;
    if (!target) return;
    setLive(null);
    invoke('analyze', { targetKey: target })
      .then((data) => {
        if (request === loadId.current) {
          setLive({ requested: target, report: data });
          setSelected((keys) => keys.filter((k) => data.graph.issues.some((i) => i.key === k && !i.done)));
        }
      })
      .catch((e) => {
        if (request === loadId.current) setError(describe(e));
      });
    return () => {
      loadId.current++;
    };
  }, [target, revision]);
  function choose(key: string) {
    if (key !== target) loadId.current++;
    setTarget(key);
    setSelected([]);
    setReceipt(null);
    setIndex('');
    setError('');
  }
  const report = isPreview ? previewReport : project && live?.requested === target ? live.report : null;
  const canonical = report?.graph.targetKey ?? target;
  const assumptions = selected.filter((k) => report?.graph.issues.some((i) => i.key === k));
  const simulation = report ? simulateFix(report.graph, assumptions, report.analysis) : null;
  const options = (project?.issues ?? []).map((i) => ({
    value: i.key,
    label: `${i.key} · ${i.summary}${project?.assignedKeys.includes(i.key) ? ' · assigned to you' : ''}`,
  }));
  if (report && !isPreview && !options.some((o) => o.value === canonical)) {
    const issue = report.graph.issues.find((i) => i.key === canonical);
    options.push({ value: canonical, label: issue ? `${canonical} · ${issue.summary}` : canonical });
  }
  const typeOptions = [
    { value: '', label: 'Automatic dependency directions' },
    ...(project?.customTypes ?? []).flatMap((t) =>
      (['outward', 'inward'] as const).map((side) => ({
        value: `${t.id}/${side}`,
        label: `${t.name} · “${t[side]}” points from prerequisite to dependent`,
      }))
    ),
  ];
  const spaceOptions = [
    { value: '', label: 'Jira only' },
    ...spaceList.map((s) => ({ value: s.id, label: s.name })),
  ];
  const fixOptions = (report?.graph.issues ?? [])
    .filter((i) => !i.done && i.key !== report?.graph.targetKey)
    .map((i) => ({ value: i.key, label: `${i.key} · ${i.summary}` }));
  async function run(operation: () => Promise<void>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      await operation();
    } catch (e) {
      setError(describe(e));
    } finally {
      inFlight.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  async function seed(retry = false) {
    pauseSeed.current = false;
    setSeeding(true);
    setPreview(false);
    setRetryPending(false);
    setProgress('Preparing the Jira scenario…');
    let previous = -1;
    try {
      for (let attempt = 0; attempt < 16 && !pauseSeed.current; attempt++) {
        const result = await invoke('seed', {
          spaceId: space || undefined,
          retryPending: retry && attempt === 0,
        });
        if (!mounted.current) return;
        const progressText = `${result.progress}/${result.total} · ${result.message}`;
        setProgress(progressText);
        if (result.targetKey) choose(result.targetKey);
        if (result.done) {
          refresh((n) => n + 1);
          return;
        }
        if (result.paused) {
          setRetryPending(true);
          return;
        }
        if (pauseSeed.current || result.progress <= previous || result.contended) {
          setProgress(`${progressText} Paused. Click Seed Realistic Demo Scenario to resume.`);
          return;
        }
        previous = result.progress;
      }
      if (mounted.current) setProgress((p) => p + ' Paused. Click Seed Realistic Demo Scenario to resume.');
    } finally {
      if (mounted.current) setSeeding(false);
    }
  }
  async function record() {
    const saved = await invoke('record', { targetKey: canonical, assumedDone: assumptions });
    setReceipt(saved.receipt);
    setIndex('');
    setTab(2);
    refresh((n) => n + 1);
  }
  return (
    <Stack space="space.300">
      <Inline space="space.150" alignBlock="center">
        <Heading as="h1">Release Cut</Heading>
        {project && (
          <Lozenge appearance={isPreview ? 'discovery' : 'information'}>
            {isPreview ? 'Blueprint Preview' : 'Live Jira'}
          </Lozenge>
        )}
        <Button
          isDisabled={busy}
          onClick={() => {
            setError('');
            if (report && !isPreview) setTarget(canonical);
            refresh((n) => n + 1);
          }}
        >
          Refresh
        </Button>
      </Inline>
      {error && (
        <SectionMessage appearance="error" title="Release Cut could not complete this request">
          <Text>{error}</Text>
        </SectionMessage>
      )}
      {!project && !error && <Spinner label="Loading project" />}
      {project && (
        <Stack space="space.150">
          {options.length > 0 && (
            <>
              <Label labelFor="release-target">Release target</Label>
              <Select
                inputId="release-target"
                options={options}
                isDisabled={busy}
                value={options.find((o) => o.value === canonical) ?? { value: canonical, label: canonical }}
                onChange={(option) => {
                  if (option?.value) choose(option.value);
                }}
              />
            </>
          )}
          {project.truncated && (
            <>
              <Label labelFor="other-target">Open another Jira issue by key</Label>
              <Textfield id="other-target" value={manual} onChange={(e) => setManual(e.target.value)} />
              <Button isDisabled={busy || !manual.trim()} onClick={() => choose(manual.trim().toUpperCase())}>
                Open target
              </Button>
            </>
          )}
          {(project.customTypes.length > 0 || project.mapping) && (
            <Stack>
              <Label labelFor="dependency-type">Project dependency link direction</Label>
              <Select
                inputId="dependency-type"
                options={typeOptions}
                isDisabled={busy}
                value={typeOptions.find(
                  (o) =>
                    o.value ===
                    (project.mapping
                      ? `${project.mapping.linkTypeId}/${project.mapping.blockingDirection}`
                      : '')
                )}
                onChange={(option) =>
                  run(async () => {
                    const [linkTypeId, side] = (option?.value ?? '').split('/');
                    const mapping =
                      linkTypeId && (side === 'inward' || side === 'outward')
                        ? ({ linkTypeId, blockingDirection: side } as const)
                        : null;
                    await invoke('configureDependency', { mapping });
                    refresh((n) => n + 1);
                  })
                }
              />
            </Stack>
          )}
          {project.mappingNotice && <Text>{project.mappingNotice}</Text>}
          {project.assignmentNotice && (
            <Text>Assigned-work coverage is partial. {project.assignmentNotice}</Text>
          )}
          {empty && (
            <SectionMessage title="This project has no visible issues">
              <Text>Seed the release scenario or explore an interactive blueprint.</Text>
            </SectionMessage>
          )}
          <Inline space="space.150" alignBlock="end" shouldWrap>
            {spaceList.length > 0 && (
              <Stack>
                <Label labelFor="demo-space">Demo Confluence space</Label>
                <Select
                  inputId="demo-space"
                  options={spaceOptions}
                  isDisabled={busy}
                  value={spaceOptions.find((o) => o.value === space)}
                  onChange={(option) => setSpace(option?.value ?? '')}
                />
              </Stack>
            )}
            <Button
              appearance={empty ? 'primary' : 'default'}
              isDisabled={busy || !spacesReady}
              onClick={() => run(seed)}
            >
              Seed Realistic Demo Scenario
            </Button>
            {seeding && (
              <Button
                onClick={() => {
                  pauseSeed.current = true;
                  setProgress((p) => p + ' Pausing after the current step.');
                }}
              >
                Pause
              </Button>
            )}
            {retryPending && (
              <Button isDisabled={busy} onClick={() => run(() => seed(true))}>
                Retry / Reconcile Interrupted Step
              </Button>
            )}
            {empty && (
              <Button
                isDisabled={busy}
                isSelected={isPreview}
                onClick={() => {
                  setPreview(!preview);
                  setSelected([]);
                }}
              >
                Blueprint Preview
              </Button>
            )}
          </Inline>
          {spaceNotice && <Text>Jira-only seeding is available. {spaceNotice}</Text>}
          {progress && <Text>{progress}</Text>}
        </Stack>
      )}
      {receipt && (
        <Inline space="space.100">
          <StateBadge state={receipt.state} />
          <Text>{receipt.detail}</Text>
        </Inline>
      )}
      {target && project && !report && !error && (
        <Spinner label="Inspecting live dependencies and runbooks" />
      )}
      {report && simulation && (
        <Stack space="space.200">
          <Inline space="space.150" alignBlock="center" shouldWrap>
            <Heading as="h2">
              {report.graph.targetKey} ·{' '}
              {report.graph.issues.find((i) => i.key === report.graph.targetKey)?.summary}
            </Heading>
            <StateBadge state={report.analysis.states[report.graph.targetKey]} />
          </Inline>
          <Text>
            {report.graph.issues.length} visible issues · {report.graph.links.length} dependency links ·{' '}
            {report.analysis.cycles.length} cycles
          </Text>
          {!report.graph.coverage.complete && (
            <SectionMessage appearance="warning" title="Partial graph coverage">
              <Text>{report.graph.coverage.reasons.join(' ')}</Text>
            </SectionMessage>
          )}
          <Tabs id="release-views" selected={tab} onChange={setTab}>
            <TabList>
              <Tab>Unblock &amp; Bottlenecks</Tab>
              <Tab>Runbook &amp; ADR Gates</Tab>
              <Tab>Rehearsal &amp; Teamwork Graph</Tab>
            </TabList>
            <TabPanel>
              <Box paddingBlock="space.200">
                <Stack space="space.150">
                  <Heading as="h3">Counterfactual Unblock Simulator</Heading>
                  <Label labelFor="fix-set">Assume these issues are complete</Label>
                  <Select
                    inputId="fix-set"
                    isMulti
                    closeMenuOnSelect={false}
                    options={fixOptions}
                    isDisabled={busy}
                    value={fixOptions.filter((o) => assumptions.includes(o.value))}
                    onChange={(values) =>
                      setSelected(Array.isArray(values) ? values.map((o) => o.value) : [])
                    }
                  />
                  <Text>Newly ready · {list(simulation.newlyReady)}</Text>
                  <Text>Released from cycles · {list(simulation.cycleReleased)}</Text>
                  {simulation.reducedBlockers.map((r) => (
                    <Text key={r.key}>
                      {r.key} · cleared {list(r.clearedKeys)} ({list(r.linkIds)}) · remaining{' '}
                      {list(r.remainingKeys)} ({list(r.remainingLinkIds)})
                    </Text>
                  ))}
                  <Button appearance="primary" isDisabled={isPreview || busy} onClick={() => run(record)}>
                    Record Rehearsal Baseline
                  </Button>
                  <Heading as="h3">Bottlenecks</Heading>
                  <Text>
                    Strict dominators for {report.graph.targetKey} · {list(report.analysis.strictDominators)}
                  </Text>
                  {report.analysis.cycles.map((c) => (
                    <Text key={c.members[0]}>
                      Cycle · {c.witness.issueKeys.join(' → ')} · links {list(c.witness.linkIds)}
                    </Text>
                  ))}
                  <DynamicTable
                    rowsPerPage={8}
                    head={{
                      cells: [
                        'Candidate',
                        'State',
                        'Strict dominator',
                        'Newly ready',
                        'Transitive reduction',
                        'Downstream',
                      ].map((content) => ({ key: content, content })),
                    }}
                    rows={report.analysis.candidateRanking.map((c) => ({
                      key: c.key,
                      cells: [
                        { content: c.key },
                        { content: <StateBadge state={report.analysis.states[c.key]} /> },
                        { content: c.isStrictDominator ? 'Yes' : 'No' },
                        { content: c.newlyReadyCount },
                        { content: c.transitiveUnblockDelta },
                        { content: c.outDegree },
                      ],
                    }))}
                  />
                </Stack>
              </Box>
            </TabPanel>
            <TabPanel>
              <Box paddingBlock="space.200">
                <Stack space="space.200">
                  {gateNames.map((name) => (
                    <Stack key={name} space="space.050">
                      <Inline space="space.100">
                        <Heading as="h3">{name}</Heading>
                        <StateBadge state={report.evidence.gates[name].state} />
                      </Inline>
                      <Text>
                        {report.evidence.gates[name].sources
                          .map((p) => `${p.title} · page ${p.id}, v${p.version}`)
                          .join(' / ') || 'No qualifying section was observed.'}
                      </Text>
                    </Stack>
                  ))}
                  <Text>
                    Inspected · {list(report.evidence.inspected.map((p) => `${p.title} v${p.version}`))}
                  </Text>
                  {report.evidence.reasons.map((m) => (
                    <Text key={m}>{m}</Text>
                  ))}
                </Stack>
              </Box>
            </TabPanel>
            <TabPanel>
              <Box paddingBlock="space.200">
                <Stack space="space.150">
                  {isPreview ? (
                    <Text>Seed real issues to record this rehearsal.</Text>
                  ) : (
                    <>
                      {report.baseline ? (
                        <>
                          <Text>Recorded {report.baseline.recordedAt}</Text>
                          <Text>Fingerprint · {report.baseline.fingerprint}</Text>
                        </>
                      ) : (
                        <Text>
                          Your first baseline will capture the current gate evidence and assumed fixes.
                        </Text>
                      )}
                      <Text>Assumed complete · {list(assumptions)}</Text>
                      <Button appearance="primary" isDisabled={busy} onClick={() => run(record)}>
                        Record Rehearsal Baseline
                      </Button>

                      {report.baseline && (
                        <Button
                          isDisabled={busy}
                          onClick={() =>
                            run(async () => setIndex(await invoke('indexStatus', { targetKey: canonical })))
                          }
                        >
                          Check live index status
                        </Button>
                      )}
                      {index && <Text>Teamwork Graph index · {index}</Text>}
                      {report.drift && <DriftView drift={report.drift} />}
                    </>
                  )}
                </Stack>
              </Box>
            </TabPanel>
          </Tabs>
        </Stack>
      )}
    </Stack>
  );
}
