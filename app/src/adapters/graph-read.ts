import api from '@forge/api';
import { sorted } from '../contracts';
import { json } from './jira';

export const linkedQuery = `query ReleaseCut_linkedPages($id: ID!, $after: String) {
  confluencePageLinkedConfluencePages(id: $id, first: 25, after: $after) {
    edges { node { ... on ConfluencePage { pageId } } }
    pageInfo { hasNextPage endCursor }
  }
}`;
export const assignedQuery = `query ReleaseCut_assignedWork($userId: ID!, $after: String) {
  atlassianUserAssignedJiraWorkItems(userId: $userId, first: 25, after: $after) {
    edges { node { ... on JiraWorkItem { key summary } } }
    pageInfo { hasNextPage endCursor }
  }
}`;

async function query<T>(
  queryText: string,
  field: string,
  variables: Record<string, string>,
  id: (node: T) => string | null | undefined
) {
  type Connection = {
    edges: ({ node: T | null } | null)[] | null;
    pageInfo: { hasNextPage: boolean; endCursor: string | null };
  };
  const values: string[] = [];
  const reasons = new Set<string>();
  const seen = new Set<string>();
  let after: string | null = null;
  for (let page = 0; page < 3; page++) {
    let result: { data?: Record<string, Connection | null>; errors?: unknown[] };
    try {
      result = await json(
        api.asUser().requestTeamworkGraph(queryText, { ...variables, after }),
        'Read Teamwork Graph'
      );
    } catch (error) {
      reasons.add(error instanceof Error ? error.message : 'Teamwork Graph could not be read.');
      break;
    }
    const connection = result.data?.[field];
    if (result.errors?.length || !connection?.edges)
      reasons.add('Teamwork Graph returned incomplete data. Check the graph scopes and caller access.');
    for (const edge of connection?.edges ?? []) {
      const value = edge?.node && id(edge.node);
      if (value) values.push(value);
      else reasons.add('Teamwork Graph returned an unreadable reference.');
    }
    if (!connection?.pageInfo.hasNextPage) break;
    const cursor = connection.pageInfo.endCursor;
    if (!cursor || seen.has(cursor)) {
      reasons.add('Teamwork Graph returned an invalid cursor.');
      break;
    }
    if (page === 2) reasons.add('Teamwork Graph traversal was truncated after three pages.');
    seen.add(cursor);
    after = cursor;
  }
  return { values: sorted(values), reasons: sorted(reasons) };
}
export async function linkedPages(cloudId: string, pageId: string) {
  if (!cloudId) throw new Error('The installation site is unavailable for Teamwork Graph.');
  return query<{ pageId: string | null }>(
    linkedQuery,
    'confluencePageLinkedConfluencePages',
    {
      id: `ari:cloud:confluence:${cloudId}:page/${pageId}`,
    },
    (p) => p.pageId
  );
}
export async function assignedWork(accountId: string) {
  return query<{ key?: string; summary?: string }>(
    assignedQuery,
    'atlassianUserAssignedJiraWorkItems',
    { userId: `ari:cloud:identity::user/${accountId}` },
    (issue) => issue.key
  );
}
