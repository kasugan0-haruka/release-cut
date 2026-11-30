export type Readiness = 'DONE' | 'READY_NOW' | 'BLOCKED' | 'IN_CYCLE';

export interface Issue {
  key: string;
  id: string;
  summary: string;
  done: boolean;
  secured: boolean;
}

export interface Link {
  from: string;
  to: string;
  id: string;
}

export interface Coverage {
  complete: boolean;
  reasons: string[];
  // A visible issue whose incoming dependencies could not all be inspected.
  uncertainKeys: string[];
}

export interface Graph {
  targetKey: string;
  issues: Issue[];
  links: Link[];
  coverage: Coverage;
}

export interface Cycle {
  issueKeys: string[]; // Closed walk, including the starting key at the end.
  linkIds: string[];
}

export interface Candidate {
  key: string;
  isStrictDominator: boolean;
  newlyReadyCount: number;
  transitiveUnblockDelta: number;
  outDegree: number;
}

export interface Simulation {
  assumedDone: string[];
  candidateRanking: Candidate[];
  newlyReady: string[];
  cycleReleased: string[];
  reducedBlockers: {
    key: string;
    clearedKeys: string[];
    remainingKeys: string[];
    linkIds: string[];
    remainingLinkIds: string[];
  }[];
}

export interface Analysis {
  states: Record<string, Readiness>;
  directBlockers: Record<string, string[]>;
  cycles: { members: string[]; witness: Cycle }[];
  strictDominators: string[];
  candidateRanking: Candidate[];
}

export const gateNames = ['architecture', 'verification', 'rollback'] as const;
export type GateName = (typeof gateNames)[number];
export interface PageRef {
  id: string;
  title: string;
  version: number;
}
export interface Page extends PageRef {
  storage: string;
}
export interface Gate {
  state: 'PASS' | 'GAP' | 'INDETERMINATE';
  sources: PageRef[];
}
export interface Evidence {
  gates: Record<GateName, Gate>;
  inspected: PageRef[];
  reasons: string[];
}
export interface Drift {
  addedBlockers: Link[];
  removedBlockers: Link[];
  newlyBlockedFromUnblockSet: string[];
  resolvedEvidenceGaps: GateName[];
  newEvidenceGaps: GateName[];
  indeterminate: string[];
}

export interface Report {
  graph: Graph;
  analysis: Analysis;
  evidence: Evidence;
  simulation: Simulation;
  drift: Drift | null;
  baseline: { fingerprint: string; recordedAt: string } | null;
}

export interface DependencyMapping {
  linkTypeId: string;
  blockingDirection: 'outward' | 'inward';
}
export interface LinkType {
  id: string;
  name: string;
  inward: string;
  outward: string;
}
export interface ProjectView {
  customTypes: LinkType[];
  mapping: DependencyMapping | null;
  mappingNotice: string | null;
  issues: Issue[];
  truncated: boolean;
  assignedKeys: string[];
  assignmentNotice: string | null;
}
export interface Space {
  id: string;
  key: string;
  name: string;
}
export interface SeedProgress {
  paused?: boolean;
  contended?: boolean;
  done: boolean;
  progress: number;
  total: number;
  message: string;
  targetKey?: string;
}
export interface Receipt {
  state: 'ACCEPTED' | 'QUEUED' | 'DISCONNECTED' | 'FAILED';
  detail: string;
}
export const compare = (a: string, b: string) => (a < b ? -1 : a > b ? 1 : 0);
export const sorted = (values: Iterable<string>) => [...new Set(values)].sort(compare);

type TargetInput = { targetKey: string; assumedDone?: string[] };
export type BridgeOperations = {
  workspace: () => ProjectView;
  spaces: () => { spaces: Space[]; notice: string | null };
  configureDependency: (input: { mapping: DependencyMapping | null }) => { saved: boolean };
  seed: (input: { spaceId?: string; retryPending?: boolean }) => SeedProgress;
  analyze: (input: TargetInput) => Report;
  simulate: (
    input: TargetInput
  ) => Simulation & { targetKey: string; coverage: Coverage; candidateRanking: Candidate[] };
  record: (input: TargetInput) => { fingerprint: string; recordedAt: string; receipt: Receipt };
  indexStatus: (input: TargetInput) => string;
};
