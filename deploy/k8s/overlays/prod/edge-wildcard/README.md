# Wildcard DNS-01 with Caddy and deSEC

This opt-in overlay is for non-production rehearsal under the current signed
bootstrap. The production signed-pin guard selects the standard edge path and
rejects a wildcard artifact. Publishing the variant does not authorize its
activation. Both modes use the release-built Caddy 2.11.9 image; the wildcard
mode needs the pinned deSEC module and cannot use the stock image.

- Rehearse on separate non-production DNS. Restrict the DNS token to TXT writes
  on the dedicated challenge name, with no other record-set permissions.
  Verify the permitted TXT write and refusal for an unrelated test name.
- The 1Password operator token Secret is
  `together-secret-operator/together-edge-onepassword`, scoped to the
  `together--prod-edge` vault. Its ClusterSecretStore serves only
  `together-edge`, where `together-edge-desec` supplies the DNS token. The
  `together-edge/together-acme-dns` ConfigMap supplies `challenge-target` as the
  exact CNAME destination without a trailing dot. No secret goes in Git or a
  workflow.
- Verify wildcard issuance, renewal, SNI, recovery after volume loss, and
  on-demand TLS for a tenant-owned custom domain. The wildcard does not cover
  the apex or nested names. Issuing a certificate does not move application
  traffic.

Production would require a separately approved delivery baseline that assigns
credentials to a privileged secrets reconciler without expanding the signed
edge reconcilers' RBAC. Do not change production delegation or route traffic
from this rehearsal overlay.
