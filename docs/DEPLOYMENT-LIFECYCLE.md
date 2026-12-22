# NOVA BUILDER — Environment & Deployment Lifecycle

## Environments

Every project has three managed environments integrated directly into the Workspace **Deploy** tab (`BuildDeployPanel.tsx`):
- `development`
- `staging`
- `production`

## Secret References

Environments store **secret references** (`{ key, refName, required }`) — never raw secret values.
- `refName` must be an `UPPER_SNAKE_CASE` environment variable name.
- The gateway checks whether `refName` is configured in its server-side environment (`configuredOnGateway: true | false`) without ever returning the value to the frontend, logs, manifests, or exports.

## Versioned Manifests, Health Checks, Promotion & Rollback

- **Manifests:** Each deployment generates a sequential version (`v1`, `v2`, ...) and a deterministic SHA-256 `filesHash` over the deployed project snapshot.
- **Health Checks (`POST /api/deploy/health`):** Probes `deploymentUrl + healthCheckPath` through the gateway SSRF guard (`assertSafeExternalUrl`) with timeout and reports `healthy`, `unhealthy`, `unreachable`, or `not-applicable`.
- **Promotion (`POST /api/deploy/promote`):** Promotes a verified staging/prepared deployment to `production` using its exact versioned snapshot, requiring explicit confirmation for live remote connectors.
- **Rollback (`POST /api/deploy/rollback`):** Redeploys a previously verified version's snapshot and records `rolledBackFromDeploymentId`.
- **Failure Recovery:** Failed deployments never report success and attach actionable `recoveryGuidance`.
