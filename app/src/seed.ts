import { Filter, FilterConditions, kvs } from '@forge/kvs';
import { getAppContext } from '@forge/api';
import * as jira from './adapters/jira';
import * as confluence from './adapters/confluence';
import { dependencies, pageStorage, pageTitles, roles, scenarioIssues } from './scenario';
import type { Role } from './scenario';
import type { SeedProgress } from './contracts';

interface Lease {
  owner: string;
  expiresAt: number;
}
interface Checkpoint {
  step: number;
  issues: Partial<Record<Role, string>>;
  pages: string[];
  space: string | null;
  pending?: Role;
}
const jiraSteps = roles.length + dependencies.length;
const allSteps = jiraSteps + pageTitles.length * 2;

export async function seedScenario(
  project: string,
  requestedSpace?: string,
  retryPending = false
): Promise<SeedProgress> {
  const key = `seed:v1:${jira.projectKey(project)}`;
  const lock = `${key}:lock`;
  const invocation = getAppContext();
  const budget = Math.min(18_000, invocation.invocationRemainingTimeInMillis() - 4500);
  if (budget < 2000)
    throw new Error('Insufficient invocation time to start the seeder. Resume it from the workspace.');
  const deadline = Date.now() + budget;
  const signal = AbortSignal.timeout(budget);
  const meta = await jira.seedMetadata(project, signal);
  const selected = requestedSpace ? confluence.numericId(requestedSpace) : null;
  // Compare expiry in the transaction. Forge TTL garbage collection can lag expiration.
  const lease = { owner: invocation.invocationId, expiresAt: Date.now() + 60_000 };
  const available = new Filter<Lease>()
    .or('owner', FilterConditions.notExists())
    .or('expiresAt', FilterConditions.lessThanEqualTo(Date.now()));
  try {
    await kvs.transact().set(lock, lease, { entityName: 'seed-lease', conditions: available }).execute();
  } catch (error) {
    const holder = await kvs.entity<Lease>('seed-lease').get(lock);
    if (!holder || holder.expiresAt <= Date.now() || holder.owner === lease.owner) throw error;
    return {
      done: false,
      contended: true,
      progress: 0,
      total: allSteps,
      message: 'Another invocation is advancing this scenario.',
    };
  }
  try {
    const state: Checkpoint = (await kvs.get<Checkpoint>(key)) ?? {
      step: 0,
      issues: {},
      pages: [],
      space: null,
    };
    if (state.space && selected && state.space !== selected && state.pages.length)
      throw new Error('Resume in the original Confluence space.');
    if (selected && !state.pages.length) state.space = selected;
    const total = selected ? allSteps : jiraSteps;
    const progress = (message: string, done = false, paused = false): SeedProgress => ({
      done,
      paused,
      progress: Math.min(total, state.step),
      total,
      message,
    });
    let target: jira.RawIssue | undefined;
    async function visibleTarget() {
      return (target ??= await jira.getIssue(state.issues.R!, signal));
    }
    async function finishJira(message: string) {
      // Project checkpoints are shared. Return the live canonical key only after checking caller access.
      return { ...progress(message, true), targetKey: (await visibleTarget()).key };
    }
    let count = 0;
    while (state.step < total && count++ < 4 && Date.now() + 1800 < deadline) {
      if (state.step < roles.length) {
        const role = roles[state.step];
        const marker = `release-cut-${meta.projectId}-${role.toLowerCase()}`;
        const summary = `[${role}] ${scenarioIssues[role]}`;
        let found = await jira.findSeedIssue(project, marker, signal, summary, meta.canLabel);
        if (!found) {
          if (state.pending === role && !retryPending)
            return progress(
              `Jira has no visible match for ${summary}. Check the project, then retry the interrupted step if creation did not complete.`,
              false,
              true
            );
          retryPending = false;
          if (Date.now() + 1800 >= deadline) break;
          state.pending = role;
          await kvs.set(key, state);
          if (signal.aborted) {
            delete state.pending;
            await kvs.set(key, state);
            break;
          }
          try {
            found = await jira.createSeedIssue(
              meta.projectId,
              meta.issueTypeId,
              summary,
              marker,
              signal,
              meta.canLabel
            );
          } catch (error) {
            // An explicit client rejection did not create an issue. A lost response might have.
            if (
              error instanceof jira.ProductError &&
              error.status >= 400 &&
              error.status < 500 &&
              error.status !== 408
            ) {
              delete state.pending;
              await kvs.set(key, state);
            }
            throw error;
          }
        }
        state.issues[role] = found;
        delete state.pending;
      } else if (state.step < jiraSteps) {
        const [from, to] = dependencies[state.step - roles.length];
        await jira.ensureDependency(state.issues[from]!, state.issues[to]!, meta.blocks, signal);
      } else if (state.step < jiraSteps + pageTitles.length) {
        await visibleTarget();
        const index = state.step - jiraSteps;
        const title = pageTitles[index],
          marker = `release-cut-${meta.projectId}-page-${index}`;
        try {
          state.pages[index] =
            (await confluence.findSeedPage(state.space!, title, marker, signal)) ??
            (await confluence.createPage(state.space!, title, pageStorage(index, marker), signal));
        } catch (error) {
          const reason = jira.needsConsent(error)
            ? jira.consentMessage
            : error instanceof Error
              ? error.message
              : 'Confluence returned an unclassified error.';
          await kvs.set(key, state);
          return await finishJira(
            `Jira scenario is ready. ${reason} Resume when the Confluence step is available.`
          );
        }
      } else {
        const i = state.step - jiraSteps - pageTitles.length;
        await jira.linkPage(
          state.issues.R!,
          { id: state.pages[i], title: pageTitles[i] },
          await jira.siteOrigin(signal),
          signal
        );
      }
      state.step++;
      await kvs.set(key, state);
    }
    if (state.step >= total)
      return await finishJira(
        selected
          ? 'Jira issues, dependencies and Confluence pages are ready.'
          : 'Jira scenario is ready. Select a Confluence space later to add the runbook.'
      );
    return progress(`Completed ${state.step} of ${total} scenario steps.`);
  } finally {
    const owned = new Filter<Lease>().and('owner', FilterConditions.equalTo(lease.owner));
    await kvs.transact().delete(lock, { entityName: 'seed-lease', conditions: owned }).execute();
  }
}
