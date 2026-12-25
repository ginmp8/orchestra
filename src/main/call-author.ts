// The agent whose `orchestra …` call the host is running (#1135): the CLI acts with the human's authority, but an agent's send is not the human's answer.

import { AsyncLocalStorage } from 'node:async_hooks';

export const callingAgent = new AsyncLocalStorage<string>();
