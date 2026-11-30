import api, { route } from '@forge/api';
import { body, json } from './jira';
import type { Page, Space } from '../contracts';

interface ApiPage {
  id: string;
  title: string;
  version: { number: number };
  body?: { storage?: { value: string } };
}
function parsePage(p: ApiPage): Page {
  if (typeof p.body?.storage?.value !== 'string')
    throw new Error('Confluence returned a page without its storage body.');
  return { id: p.id, title: p.title, version: p.version.number, storage: p.body.storage.value };
}
export function numericId(value: unknown) {
  if (typeof value !== 'string' || !/^\d+$/.test(value))
    throw new Error('A numeric Confluence ID is required.');
  return value;
}
export async function getPage(id: string) {
  return parsePage(
    await json<ApiPage>(
      api.asUser().requestConfluence(route`/wiki/api/v2/pages/${numericId(id)}?body-format=storage`),
      'Read Confluence storage'
    )
  );
}
export async function listSpaces() {
  const spaces: Space[] = [];
  let cursor = '';
  const seen = new Set<string>();
  do {
    const path = cursor
      ? route`/wiki/api/v2/spaces?limit=100&cursor=${cursor}`
      : route`/wiki/api/v2/spaces?limit=100`;
    const page = await json<{ results: Space[]; _links?: { next?: string } }>(
      api.asUser().requestConfluence(path),
      'List Confluence spaces'
    );
    spaces.push(...page.results.map(({ id, key, name }) => ({ id, key, name })));
    const next = page._links?.next;
    cursor = next ? (new URLSearchParams(next.split('?')[1]).get('cursor') ?? '') : '';
    if (next && !cursor) throw new Error('Confluence returned a next page without a cursor.');
    if (cursor && seen.has(cursor)) throw new Error('Confluence returned a repeated spaces cursor.');
    seen.add(cursor);
  } while (cursor);
  return spaces;
}
export async function findSeedPage(space: string, title: string, marker: string, signal?: AbortSignal) {
  const page = await json<{ results: ApiPage[] }>(
    api
      .asUser()
      .requestConfluence(
        route`/wiki/api/v2/pages?space-id=${numericId(space)}&title=${title}&body-format=storage&status=current`,
        { signal }
      ),
    'Find scenario page'
  );
  const existing = page.results.find((p) => p.title === title);
  if (!existing) return undefined;
  if (!parsePage(existing).storage.includes(marker))
    throw new Error(`A page named “${title}” already exists in this space. Choose a dedicated demo space.`);
  return existing.id;
}
export async function createPage(spaceId: string, title: string, storage: string, signal?: AbortSignal) {
  const result = await json<{ id: string }>(
    api.asUser().requestConfluence(
      route`/wiki/api/v2/pages`,
      body(
        {
          spaceId: numericId(spaceId),
          status: 'current',
          title,
          body: { representation: 'storage', value: storage },
        },
        signal
      )
    ),
    'Create scenario page'
  );
  return result.id;
}
