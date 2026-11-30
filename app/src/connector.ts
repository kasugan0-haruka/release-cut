import { kvs, WhereConditions } from '@forge/kvs';
import { Queue, InvocationError, InvocationErrorCode } from '@forge/events';
import { graph, types } from '@forge/teamwork-graph';
import type { Receipt } from './contracts';
import { getIssue, restricted } from './adapters/jira';
import { digest, type Baseline } from './rehearsal';

const prefix = 'connection:';
const latest = 'rehearsal-connection-slot';
const registration = (id: string) => prefix + digest(id);
const documentType = 'atlassian:document';
const relation = 'external-document-works-on-jira-work-item';
type Config = { publishRehearsals?: string | boolean };
export interface ConnectionConfig {
  name?: string;
  configProperties?: Config;
}
export interface Change extends ConnectionConfig {
  action: 'CREATED' | 'UPDATED' | 'DELETED';
  connectionId: string;
}
export type Callback<T> = T | { body: T };
export function callbackBody<T extends object>(event: Callback<T> | null | undefined): T | undefined {
  if (!event || typeof event !== 'object') return undefined;
  if ('body' in event && event.body && typeof event.body === 'object' && !Array.isArray(event.body))
    return event.body;
  return event as T;
}
export function validateConnection(
  event: Callback<ConnectionConfig> | undefined
): types.ValidateConnectionResponse {
  const consent = callbackBody(event)?.configProperties?.publishRehearsals;
  return consent === true || consent === 'true'
    ? { success: true }
    : {
        success: false,
        reasonCode: 'INVALID_CONFIGURATION',
        message: 'Acknowledge workspace-wide publication to connect.',
      };
}
export async function connectionChanged(event: Callback<Change>) {
  const body = callbackBody(event);
  if (!body?.connectionId) throw new Error('Missing connector connection ID.');
  const key = registration(body.connectionId);
  if (body.action === 'DELETED') await kvs.delete(key);
  else if (body.action === 'CREATED' || body.action === 'UPDATED') {
    if (!validateConnection(body).success) {
      await kvs.delete(key);
      throw new Error('Connector publication acknowledgement is required.');
    }
    await kvs.set(key, { id: body.connectionId, publishRehearsals: true });
    await kvs.set(latest, key);
  } else throw new Error('Unsupported connection change.');
  return { success: true };
}
async function consentedId(key: string) {
  // Older registrations stored only an ID and cannot demonstrate publication consent.
  const value = await kvs.get<{ id: string; publishRehearsals: boolean } | string>(key);
  return value &&
    typeof value === 'object' &&
    value.publishRehearsals === true &&
    typeof value.id === 'string' &&
    key === registration(value.id)
    ? value.id
    : undefined;
}
async function activeConnection() {
  const selected = await kvs.get<string>(latest);
  if (!selected) return undefined;
  // Direct KVS reads see a registration immediately after its callback completes.
  const active = await consentedId(selected);
  if (active) return active;
  // Disconnecting the latest instance can leave another configured instance.
  const query = kvs.query().where('key', WhereConditions.beginsWith(prefix));
  let cursor: string | undefined;
  do {
    const page = await (cursor ? query.cursor(cursor) : query).getMany<string>();
    for (const row of page.results) {
      const id = await consentedId(row.key);
      if (id) return id;
    }
    cursor = page.nextCursor;
  } while (cursor);
  return undefined;
}
export const externalId = (baseline: Baseline) => `rehearsal-${baseline.fingerprint}`;

export function publication(base: Baseline, origin: string, recorder: string) {
  return {
    root: externalId(base),
    at: base.recordedAt,
    origin,
    recorder,
    target: base.targetKey,
    assumed: base.assumedDone,
    ready: base.newlyReady,
    gates: base.gates.map(({ name, state }) => ({ name, state })),
  };
}
type Intent = ReturnType<typeof publication>;
type Pending = { connectionId: string; intent: Intent; state: 'PENDING' };
type Final = { connectionId: string; state: 'ACCEPTED' | 'FAILED'; detail: string };
type Task = { key: string };
const queue = new Queue<Task>({ key: 'rehearsal-sync' });
const retention = { ttl: { value: 7, unit: 'DAYS' as const } };
const jobKey = (connectionId: string, root: string) => 'publication:' + digest([connectionId, root]);

async function verifiedPacket(intent: Intent, offline: boolean) {
  const safe = new Map<string, { key: string; summary: string; id: string }>();
  const checked = new Set<string>();
  async function verify(keys: string[]) {
    const missing = [...new Set(keys)].filter((key) => !checked.has(key));
    for (let i = 0; i < missing.length; i += 8) {
      await Promise.all(
        missing.slice(i, i + 8).map(async (key) => {
          checked.add(key);
          try {
            const issue = await getIssue(key, undefined, offline ? intent.recorder : undefined);
            if (!restricted(issue.fields))
              safe.set(key, { key: issue.key, summary: issue.fields.summary, id: issue.id });
          } catch (error) {
            if (transient(error)) throw error;
            // A denied, deleted or unverifiable issue has no publishable label, URL or association.
          }
        })
      );
    }
  }
  await verify([intent.target, ...intent.assumed, ...intent.ready]);
  const target = safe.get(intent.target);
  let title = 'Restricted release rehearsal';
  if (target) {
    const mentions = target.summary.match(/\b[A-Z][A-Z0-9_]*-[1-9]\d*\b/gi) ?? [];
    await verify(mentions.map((key) => key.toUpperCase()));
    const summary = target.summary.replace(
      /\b[A-Z][A-Z0-9_]*-[1-9]\d*\b/gi,
      (key) => safe.get(key.toUpperCase())?.key ?? 'restricted issue'
    );
    title = `${target.key} · ${summary}`;
  }
  const label = (key: string) => safe.get(key)?.key ?? 'restricted issue';
  return {
    root: intent.root,
    at: intent.at,
    issueId: target?.id,
    title,
    url: target ? `${intent.origin}/browse/${target.key}` : intent.origin,
    text: `Assumed complete: ${intent.assumed.map(label).join(', ') || 'none'}. Newly ready: ${intent.ready.map(label).join(', ') || 'none'}.`,
    gates: intent.gates,
  };
}
function check(result: { success: boolean; originalError?: unknown; error?: string }) {
  if (!result.success)
    throw result.originalError ?? new Error(result.error || 'Teamwork Graph rejected the request.');
}
function transient(error: unknown) {
  const e = error as {
    status?: number;
    statusCode?: number;
    response?: { status?: number };
    code?: string;
    name?: string;
    cause?: { code?: string };
  };
  const status = e?.status ?? e?.statusCode ?? e?.response?.status;
  if (status !== undefined) return status === 408 || status === 429 || (status >= 500 && status < 600);
  return (
    [
      'NETWORK_ERROR',
      'ECONNRESET',
      'ETIMEDOUT',
      'ENETUNREACH',
      'UND_ERR_CONNECT_TIMEOUT',
      'EAI_AGAIN',
    ].includes(e?.code ?? e?.cause?.code ?? '') ||
    e?.name === 'TimeoutError' ||
    e?.name === 'AbortError'
  );
}
function errorDetail(error: unknown) {
  if (error instanceof Error) return error.message;
  const status = (error as { status?: number })?.status;
  return status
    ? `Teamwork Graph returned HTTP ${status}.`
    : 'Teamwork Graph returned an unclassified error.';
}
async function ingest(job: Pending, offline: boolean) {
  const { connectionId, intent } = job;
  const packet = await verifiedPacket(intent, offline);
  if (!(await consentedId(registration(connectionId)))) return undefined;
  const sequence = Date.now();
  function doc(id: string, displayName: string, text: string): types.DocumentObject {
    return {
      schemaVersion: '2.0',
      id,
      displayName,
      createdAt: packet.at,
      lastUpdatedAt: packet.at,
      updateSequenceNumber: sequence,
      url: packet.url,
      permissions: [{ accessControls: [{ principals: [{ type: 'ATLASSIAN_WORKSPACE' }] }] }],
      'atlassian:document': { type: { category: 'DOCUMENT' }, content: { mimeType: 'text/plain', text } },
    };
  }
  const root = doc(packet.root, packet.title, packet.text);
  const parentKey = { type: documentType, value: { entityId: root.id } };
  const children = packet.gates.map((g) => ({
    ...doc(`${root.id}-${g.name}`, `${g.name} · ${g.state}`, `${g.name} gate: ${g.state}.`),
    parentKey,
  }));
  const objects = [root, ...children];
  const written = await graph.setObjects({ connectionId, objects });
  check(written);
  const accepted = new Set(
    written.results?.accepted
      ?.filter((row) => row.entityType === documentType)
      .map((row) => row.entityId.id ?? row.entityId.entityId)
  );
  if (written.results?.rejected?.length || objects.some((o) => !accepted.has(o.id))) {
    throw new Error(
      'Teamwork Graph did not accept every rehearsal document. Inspect the connector configuration.'
    );
  }
  if (!packet.issueId)
    return 'Four documents accepted. The target association was withheld because its restrictions could not be cleared.';
  const relationship = {
    from: parentKey,
    to: { type: 'issueId', value: { issueId: packet.issueId } },
    type: relation,
    updateSequenceNumber: sequence,
    updatedAt: packet.at,
    createdAt: packet.at,
  };
  const linked = await graph.setRelationships({ connectionId, relationships: [relationship] });
  check(linked);
  if (
    !linked.results?.[relation]?.some(
      (r) => r.from.value.entityId === root.id && r.to.value.issueId === packet.issueId
    )
  ) {
    throw new Error('Teamwork Graph did not acknowledge the Jira relationship.');
  }
  return 'Four documents and the Jira relationship were accepted for indexing.';
}

async function deliver(key: string, job: Pending, offline: boolean): Promise<Receipt> {
  try {
    const detail = await ingest(job, offline);
    if (!detail) {
      await kvs.delete(key);
      return { state: 'DISCONNECTED', detail: 'The connection was removed.' };
    }
    await kvs.set(key, { connectionId: job.connectionId, state: 'ACCEPTED', detail }, retention);
    return { state: 'ACCEPTED', detail };
  } catch (error) {
    if (transient(error)) return { state: 'QUEUED', detail: 'Publication is pending a Forge queue retry.' };
    const detail = errorDetail(error);
    await kvs.set(key, { connectionId: job.connectionId, state: 'FAILED', detail }, retention);
    return { state: 'FAILED', detail };
  }
}
export async function publish(intent: Intent): Promise<Receipt> {
  const connectionId = await activeConnection();
  if (!connectionId)
    return { state: 'DISCONNECTED', detail: 'Baseline saved. Connect Release Cut Rehearsals to publish it.' };
  const key = jobKey(connectionId, intent.root);
  const job: Pending = { intent, connectionId, state: 'PENDING' };
  // Arm recovery before the first graph request. The delayed consumer is a no-op after success.
  await kvs.set(key, job, retention);
  try {
    await queue.push({ body: { key }, delayInSeconds: 30, concurrency: { key, limit: 1 } });
  } catch (error) {
    return {
      state: 'FAILED',
      detail: `Baseline saved. Retry queue failed: ${errorDetail(error)}. Record again to resume pending publication.`,
    };
  }
  return deliver(key, job, false);
}
export async function retryPublication(event: { body: Task }, authorize?: () => unknown) {
  const key = event.body?.key;
  if (!key || !/^publication:[a-f0-9]{64}$/.test(key)) return { state: 'DISCONNECTED' };
  const job = await kvs.get<Pending | Final>(key);
  if (!job || !(await consentedId(registration(job.connectionId)))) return { state: 'DISCONNECTED' };
  if (job.state !== 'PENDING') return { state: job.state };
  try {
    authorize?.();
  } catch (error) {
    await kvs.set(
      key,
      { connectionId: job.connectionId, state: 'FAILED', detail: errorDetail(error) },
      retention
    );
    return { state: 'FAILED' };
  }
  const result = await deliver(key, job, true);
  if (result.state === 'QUEUED')
    return new InvocationError({ retryAfter: 15, retryReason: InvocationErrorCode.FUNCTION_RETRY_REQUEST });
  return { state: result.state };
}
export async function indexStatus(base: Baseline) {
  const connectionId = await activeConnection();
  if (!connectionId) return 'DISCONNECTED';
  const job = await kvs.get<Pending | Final>(jobKey(connectionId, externalId(base)));
  if (job?.state === 'FAILED') return `FAILED · ${job.detail}`;
  if (job?.state === 'PENDING') return 'PENDING · Publication is awaiting delivery. Record again to resume.';
  const result = await graph.getObjectIndexStatusByExternalId({
    connectionId,
    objectType: documentType,
    externalId: externalId(base),
  });
  if (!result.success) throw result.originalError ?? new Error(result.error);
  return result.status;
}
