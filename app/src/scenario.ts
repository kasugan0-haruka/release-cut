import type { Graph, Page } from './contracts';

export const scenarioIssues = {
  A: 'Validate the ledger backfill',
  B: 'Approve the security fallback',
  W: 'Expand the worker canary',
  R: 'Cut over production traffic',
  C: 'Publish the new routing map',
  D: 'Activate the matching configuration',
  Z: 'Check independent release telemetry',
} as const;
export type Role = keyof typeof scenarioIssues;
export const roles = Object.keys(scenarioIssues) as Role[];
export const dependencies: [Role, Role][] = [
  ['A', 'W'],
  ['B', 'W'],
  ['W', 'R'],
  ['C', 'D'],
  ['D', 'C'],
];
export const pageTitles = ['Release Architecture & ADR', 'Cutover Runbook'] as const;
export function pageStorage(index: number, marker: string) {
  const anchor = `<ac:structured-macro ac:name="anchor"><ac:parameter ac:name="">${marker}</ac:parameter></ac:structured-macro>`;
  const architecture =
    '<h2>Architecture &amp; ADR</h2><p>Split the ledger backfill from the worker rollout. Route traffic through the canary before cutover.</p>';
  const verification =
    '<h2>Verification Steps</h2><ol><li>Compare the canary ledger totals with the control.</li><li>Check the worker error rate before moving traffic.</li></ol>';
  const other = pageTitles[1 - index].replace(/&/g, '&amp;');
  return (
    anchor +
    (index === 0 ? architecture : verification) +
    `<p><ac:link><ri:page ri:content-title="${other}"/></ac:link></p>`
  );
}
export function blueprint(): { graph: Graph; pages: Page[] } {
  return {
    graph: {
      targetKey: 'R',
      issues: roles.map((key) => ({
        key,
        id: key,
        summary: scenarioIssues[key],
        done: false,
        secured: false,
      })),
      links: dependencies.map(([from, to]) => ({ from, to, id: `preview-${from}-${to}` })),
      coverage: { complete: true, reasons: [], uncertainKeys: [] },
    },
    pages: pageTitles.map((title, index) => ({
      id: String(index + 1),
      title,
      version: 1,
      storage: pageStorage(index, 'blueprint'),
    })),
  };
}
