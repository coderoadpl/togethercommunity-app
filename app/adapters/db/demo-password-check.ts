import { countDemoPasswordAccountsOfProcess } from './demo-password-accounts.js';

// Ends itself inside the 30 s request timeout the publisher gives kubectl exec.
const DEADLINE_MS = 25_000;

setTimeout(() => {
  process.stderr.write(`The demo password check did not finish within ${String(DEADLINE_MS / 1000)} s\n`);
  process.exit(2);
}, DEADLINE_MS).unref();

countDemoPasswordAccountsOfProcess('/proc/1').then((answer) => {
  process.stdout.write(`${JSON.stringify(answer)}\n`);
}, () => {
  // The cause can carry the database address, which must not leave the pod.
  process.stderr.write('The demo password check could not count the seeded accounts\n');
  process.exitCode = 1;
});
