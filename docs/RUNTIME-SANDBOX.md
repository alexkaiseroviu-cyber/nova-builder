# NOVA BUILDER — Containerized Sandbox Runtime

## Overview

NOVA BUILDER preserves the existing local child-process runtime (`RuntimeManager`) and adds an optional Docker/OCI-backed `SandboxRuntime` (`gateway/sandbox/dockerSandboxRuntime.ts`) coordinated by `SandboxManager`.

## Supported Backends

| Backend | Isolation Level | Prerequisites | Behavior |
| --- | --- | --- | --- |
| `local-process` | `local-process-only` | Node.js 22+ | Runs generated frontend/backend workers in scrubbed local child processes bound to `127.0.0.1`. Never claims container isolation. |
| `docker-oci` | `container-oci` | Docker CLI + reachable daemon | Runs generated project inside hardened non-root OCI container with optional isolated PostgreSQL container on a dedicated `--internal` network. |

## Security Controls

- `shell: false` argv execution via `ChildProcessDockerRunner`
- Non-root user (`--user 1000:1000`), `--read-only`, `--cap-drop=ALL`, `--security-opt=no-new-privileges:true`
- Clamped resource limits: CPU (`0.25`–`4.0`), memory (`128`–`4096` MiB), tmpfs disk (`64`–`2048` MiB), PIDs (`32`–`512`), max duration (`10s`–`1h`), concurrent sandbox cap
- Strict path validation rejecting `/`, `/var/run/docker.sock`, `/etc`, `/proc`, `/sys`, `/dev`, `/root`, `/boot`, traversal `..`, and symlinks
- AI provider & deployment credentials stripped from container environment variables

## Honest Degradation & Recovery

When Docker is not installed or the daemon is stopped, `GET /api/sandbox/capabilities` reports `dockerAvailable` / `daemonReachable: false` with the exact reason, disables the Docker option in the Workspace runtime selector, and allows immediate continued use of the local-process runtime. Stale containers and networks labeled `nova-builder.managed=true` can be removed via `POST /api/sandbox/cleanup-stale` or the **Cleanup Stale** UI control.
