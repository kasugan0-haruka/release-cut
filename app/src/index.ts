import { makeResolver } from '@forge/resolver';
import type { BridgeOperations } from './contracts';
import * as service from './service';
import { consentMessage, needsConsent, ProductError } from './adapters/jira';
import { callbackBody, connectionChanged, retryPublication, validateConnection } from './connector';
import type { Callback, Change } from './connector';

export const handler = makeResolver<BridgeOperations>({
  workspace: ({ context }) => service.workspace(context.extension.project?.key, context),
  spaces: ({ context }) => service.spaces(context),
  seed: ({ context, payload }) =>
    service.seed(context.extension.project?.key, payload.spaceId, context, payload.retryPending),
  configureDependency: ({ context, payload }) =>
    service.configureDependency(context.extension.project?.key, payload.mapping, context),
  analyze: ({ context, payload }) => service.analyze(payload, context),
  simulate: ({ context, payload }) => service.simulate(payload, context),
  record: ({ context, payload }) => service.record(payload, context),
  indexStatus: ({ context, payload }) => service.inspectIndex(payload, context),
});

function action<T>(operation: (input: service.Inputs, context?: service.Invocation) => Promise<T>) {
  return async (input: service.Inputs, context?: service.Invocation) => {
    try {
      return await operation(input, context);
    } catch (error) {
      if (needsConsent(error) || (error instanceof ProductError && error.status === 401))
        throw new Error(consentMessage, { cause: error });
      throw error;
    }
  };
}
export const analyzeReleaseCut = action(service.analyze);
export const simulateUnblock = action(service.simulate);
export const recordRehearsal = action(service.record);
export function validateRehearsalConnection(
  event: Parameters<typeof validateConnection>[0],
  invocation?: service.Invocation
) {
  const config = callbackBody(event);
  service.guard(invocation);
  return validateConnection(config);
}
export function onConnectionChange(event: Callback<Change>, invocation?: service.Invocation) {
  if (callbackBody(event)?.action !== 'DELETED') service.guard(invocation);
  return connectionChanged(event);
}
export function syncRehearsal(
  event: Parameters<typeof retryPublication>[0],
  invocation?: service.Invocation
) {
  return retryPublication(event, () => service.guard(invocation));
}
