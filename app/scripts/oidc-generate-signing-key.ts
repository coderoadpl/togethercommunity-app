import { generateOidcSigningKey } from '#adapters/auth/oauth2-signing.js';

if (process.stdout.isTTY) {
  process.stderr.write('Redirect stdout to a private file to generate the OIDC signing key.\n');
  process.exitCode = 1;
} else {
  const key = await generateOidcSigningKey();
  process.stdout.write(`${JSON.stringify([key])}\n`);
}
