import { createSignInClientApi, signInClientActions as bindSignInClientActions } from '#core/client/sign-in-clients.js';

import { bindOnDemand } from './api.js';

export const signInClientActions = bindOnDemand((api, connect) => bindSignInClientActions(api, connect(createSignInClientApi)));
