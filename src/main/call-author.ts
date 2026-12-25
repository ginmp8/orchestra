// Is the running code an agent's `orchestra …` call (#1135)? The CLI acts with the human's authority, but what an agent sends is not the human's answer.

import { AsyncLocalStorage } from 'node:async_hooks';

const agentCall = new AsyncLocalStorage<{ over: boolean }>();

/** Run an agent's call. The mark holds only while the call runs: a handle it creates (a sidecar, a timer) keeps the context, never the mark. */
export async function asAgentCall<T>(fn: () => T | Promise<T>): Promise<Awaited<T>> {
  const mark = { over: false };
  try {
    return await agentCall.run(mark, fn);
  } finally {
    mark.over = true;
  }
}

export const agentIsCalling = (): boolean => agentCall.getStore()?.over === false;
