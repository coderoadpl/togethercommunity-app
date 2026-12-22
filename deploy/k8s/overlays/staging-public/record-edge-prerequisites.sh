#!/usr/bin/env bash
set -euo pipefail

here=$(cd "$(dirname "$0")" && pwd)
evidence="$here/.env.edge-prerequisites"
site_addresses="$here/../staging/app/.env.site-addresses"
namespace=together
overlay_policies="staging-default-deny staging-dns staging-database-client staging-database-ingress staging-mail-client staging-mail-sink-ingress staging-app-ingress"

rm -f "$evidence"

fail() {
  printf 'Edge prerequisite not met: %s\n' "$1" >&2
  exit 1
}

contains() {
  case " $1 " in *" $2 "*) return 0 ;; *) return 1 ;; esac
}

[ -f "$site_addresses" ] || fail "$site_addresses is missing; prepare the site addresses first"
base_domain=$(sed -n 's/^APP_BASE_DOMAIN=//p' "$site_addresses")
[ -n "$base_domain" ] || fail "APP_BASE_DOMAIN is empty in $site_addresses"

traefik_config=$(kubectl -n kube-system get deployment traefik \
  -o jsonpath='{.spec.template.spec.containers[*].args} {.spec.template.spec.containers[*].env}')
[ -n "${traefik_config// /}" ] || fail "the traefik Deployment shows no arguments to inspect"
if grep -Eiq 'forwardedheaders|proxyprotocol|configfile' <<<"$traefik_config"; then
  fail "traefik trusts client forwarded headers or reads a configuration file this check cannot inspect"
fi

traefik_service=$(kubectl -n kube-system get service traefik -o jsonpath='{.spec.type}/{.spec.externalTrafficPolicy}')
[ "$traefik_service" = "LoadBalancer/Local" ] \
  || fail "the traefik Service is $traefik_service instead of LoadBalancer/Local, so traefik would see a node address instead of the client"

traefik_addresses=$(kubectl -n kube-system get service traefik -o jsonpath='{.status.loadBalancer.ingress[*].ip}')
[ -n "$traefik_addresses" ] || fail "the traefik Service has no load-balancer address"
for host in "$base_domain" "acme.$base_domain" "start.$base_domain"; do
  resolved=$(dig +short A "$host")
  [ -n "$resolved" ] || fail "$host does not resolve"
  for address in $resolved; do
    contains "$traefik_addresses" "$address" \
      || fail "$host resolves to $address, which is not a traefik load-balancer address, so another proxy may stand in front"
  done
done

policies=$(kubectl -n "$namespace" get networkpolicy -o jsonpath='{.items[*].metadata.name}')
for policy in $policies; do
  contains "$overlay_policies" "$policy" \
    || fail "NetworkPolicy $policy is not part of the staging overlay and may admit other clients to the app port"
done
for policy in staging-default-deny staging-app-ingress; do
  contains "$policies" "$policy" || fail "NetworkPolicy $policy is not applied; apply the staging overlay first"
done
[ -n "$(kubectl -n kube-system get pods -l app.kubernetes.io/name=traefik -o name)" ] \
  || fail "no traefik pod carries app.kubernetes.io/name=traefik, so staging-app-ingress would admit nobody"

probe_image=$(kubectl -n "$namespace" get deployment together-app -o jsonpath='{.spec.template.spec.containers[0].image}')
probe_script='
const net = require("node:net");
const reach = (host, port) => new Promise((resolve) => {
  const socket = net.connect({ host, port, timeout: 3000 });
  socket.on("connect", () => { socket.destroy(); resolve(true); });
  socket.on("timeout", () => { socket.destroy(); resolve(false); });
  socket.on("error", () => resolve(false));
});
(async () => {
  const control = await reach("kube-dns.kube-system.svc.cluster.local", 53);
  const app = await reach("together-app.together.svc.cluster.local", 48730);
  console.log(JSON.stringify({ control, app }));
  process.exit(control && !app ? 0 : 1);
})();'
kubectl -n default run "together-edge-probe-$(date +%s)" --rm -i --quiet --restart=Never \
  --image="$probe_image" --command -- node -e "$probe_script" \
  || fail "a pod outside the together namespace reached the app port, or the probe could not prove it was blocked"

issuer=$(kubectl get clusterissuer letsencrypt -o jsonpath='{.status.conditions[?(@.type=="Ready")].status}')
[ "$issuer" = "True" ] || fail "ClusterIssuer letsencrypt is not Ready"

recorded="verified $(date -u +%Y-%m-%dT%H:%M:%SZ)"
cat >"$evidence" <<EVIDENCE
TRAEFIK_IGNORES_CLIENT_FORWARDED_HEADERS=$recorded
TRAEFIK_RECEIVES_CLIENT_ADDRESS=$recorded
HOSTS_RESOLVE_TO_TRAEFIK=$recorded
APP_PORT_REACHABLE_ONLY_FROM_TRAEFIK=$recorded
CLUSTER_ISSUER_READY=$recorded
EVIDENCE
printf 'Recorded every edge prerequisite in %s\n' "$evidence"
