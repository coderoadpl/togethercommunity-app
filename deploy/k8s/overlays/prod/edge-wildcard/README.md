# Wildcard DNS-01 with Caddy and deSEC

This opt-in overlay is not in the existing production reconciliation path. The signed release uses the current edge configuration unless the publishing dispatch explicitly chooses `wildcard`. Both modes use the same release-built Caddy 2.11.9 image; the wildcard mode needs the pinned deSEC module. Never run the wildcard Caddyfile with the stock Caddy image.

## Before the approved issuance window

- Configure a separate deSEC challenge name. Restrict its token to writing TXT at exactly that subname, with no other record-set permissions; add an outbound IP restriction where supported. Prove an allowed TXT write and refusal for an unrelated test name before loading a production credential. Do not use a domain-wide token or enable the new mode without confirmation of the provider's acceptable use terms.
- Store the deSEC token in the dedicated 1Password vault `together--prod-edge`, item `together-edge-desec`, field `token`. The edge SecretStore's 1Password service account must have read access only to that vault. In the owner delivery repository, supply the bootstrap `together-edge/together-edge-onepassword` Secret via the existing owner secret path, and provide ConfigMap `together-edge/together-acme-dns` with key `challenge-target` set to the **exact** CNAME destination without a trailing dot. No credential belongs in Git or a workflow.
- Rehearse on separate non-production DNS before touching the delegation or signed production pin. Confirm the apex and wildcard challenge select deSEC, TLS for a tenant name uses the cached wildcard, and a tenant-owned custom domain still uses Caddy's existing `ask` endpoint rather than deSEC. The wildcard does not cover the apex or nested names; the apex is included as a separate subject.

## Issuance and parallel period

1. About two days before the approved cutover, replace the Vercel `_acme-challenge` delegation with a CNAME to the exact deSEC challenge name. Do not publish both routes at once. Check the CNAME at the authoritative servers and confirm the Vercel certificate expiry gives enough room. No changes to application A/AAAA records are needed just to issue the DNS-01 certificate.
2. Reconcile the verified wildcard release from the owner repository. Wait for successful issuance on the nonpublic/new edge; verify certificate identity, not-before and not-after for the apex and a tenant name using SNI against that edge. The PVC carries the issued certificates across restarts. Stop before moving traffic if either certificate is absent or Caddy still falls back to on-demand issuance for first-party names.
3. If parallel Vercel operation is required, restore its `_acme-challenge` delegation immediately after verifying issuance. Caddy keeps serving from the PVC but cannot renew the wildcard while the challenge points at Vercel. Treat about 60 days as an upper planning bound, not a promise: end the parallel period before the earliest certificate reaches its renewal window and restore the deSEC CNAME with room to renew. Alert on impending expiry, failed renewal or loss of the certificate volume.
4. If the PVC is lost or the rollout is aborted, do not rely on the cached certificate. Restore the previously verified edge artifact pin and delegation through the owner-controlled rollback procedure, or restore the authorised deSEC challenge and verify fresh issuance before sending traffic. Never let both providers race for `_acme-challenge`.

No zone record, token, certificate, registry publishing or production change is performed by preparing these manifests.
