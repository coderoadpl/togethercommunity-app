import { googleFakeConfigFromEnv, installGoogleFetchFake } from './google-fake.js';

const args = process.argv.slice(2);
const config = googleFakeConfigFromEnv(process.env);
if (args.length === 0) {
  installGoogleFetchFake(config);
  await import('../apps/server/src/entry.node.js');
} else if (args.length === 1 && args[0] === '--entitlement-proof') {
  const appUrl = new URL(process.env['APP_BASE_URL'] ?? '');
  if (process.env['NODE_ENV'] !== 'test' || appUrl.protocol !== 'http:' || !appUrl.hostname.endsWith('.localhost')
    || new URL(config.redirectUri).origin !== appUrl.origin || config.clientId !== process.env['GOOGLE_CLIENT_ID']
    || config.clientSecret !== process.env['GOOGLE_CLIENT_SECRET']) {
    throw new Error('Invalid loopback Google fixture configuration');
  }
  const realFetch = globalThis.fetch;
  const NativeRequest = globalThis.Request;
  globalThis.fetch = async (input, init) => {
    const url = new URL(input instanceof NativeRequest ? input.url : input);
    if (url.origin !== appUrl.origin && url.origin !== `http://127.0.0.1:${appUrl.port}`) {
      throw new Error('Blocked outbound request from the loopback auth E2E server');
    }
    return realFetch(input, { ...init, redirect: 'error' });
  };
  installGoogleFetchFake(config);
  const { startAuthE2eLoopback } = await import('../apps/server/src/auth-e2e-loopback.js');
  await startAuthE2eLoopback();
} else {
  throw new Error('Unsupported Google fixture server arguments');
}
