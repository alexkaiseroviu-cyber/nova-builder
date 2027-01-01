# Phase 14 — Portfolio Agent Skills Manager

**Status:** Foundation / design baseline  
**Repository:** `alexkaiseroviu-cyber/nova-builder`  
**Target:** Extend NOVA BUILDER's existing Plugin Studio and marketplace infrastructure. Do not create a second plugin system.

## Objective

Create a centralized, project-aware manager for importing, auditing, pinning, assigning, updating, and removing Agent Skills across the user's GitHub portfolio. The first curated catalog contains eight upstream repositories and is defined in `config/agent-skills/registry.json`.

This phase is not complete merely because the registry exists. The registry is catalog metadata; the functional manager and its verification remain subsequent deliverables.

## Verified baseline

- NOVA BUILDER is React 19, TypeScript strict, Vite 6, and Node gateway based.
- The repository already contains a Plugin Studio, plugin SDK, capability enforcement, isolated plugin runtime, package integrity checks, local/remote marketplace abstractions, and project Git integration.
- Phase 13's verification report records 176 unit tests and four Chromium browser tests passing at the time of that report. Those are historical recorded results, not a claim that the current branch has been rerun.
- The Phase 13 security review states that no production publisher root keyring or public remote marketplace backend is operated yet.
- README status is internally inconsistent: its summary says Phase 12 is awaiting CI while Phase 13 is described as implemented. Reconcile README/roadmap against actual main-branch files and checks before marking any phase complete.

## Architecture

### 1. Registry and source model

Use `config/agent-skills/registry.json` as the seed catalog. Normalize each source to:
- canonical repository URL and owner/repository;
- pinned branch/tag/commit (commit SHA required before a reproducible install);
- discovered skill names and exact `SKILL.md` paths;
- repository and per-skill license metadata, attribution, and review state;
- source type: Skills CLI repository or plugin marketplace;
- project compatibility tags and curated recommendations;
- last audit, source digest, and installed version metadata.

Do not infer a license from a repository's popularity or from another repository in the same organization. Unknown license means blocked pending review.

### 2. Audit pipeline

Before installation, fetch source metadata and skill files as data. Inspect:
- SKILL.md frontmatter and required name/description;
- scripts, hooks, binaries, network calls, shell commands, dependency manifests, and external references;
- credential access, environment reads, destructive operations, privilege escalation, prompt-injection instructions, and data exfiltration patterns;
- license, attribution, upstream commit, content digest, and update history.

Treat skill content as untrusted instructions. Never execute repository scripts during discovery or audit. Produce findings with severity, file path, evidence, and a human-readable reason. Do not label a skill safe solely because automated checks find no match.

### 3. Installation backends

- **Skills CLI backend:** use the official `skills` package manager for compatible repositories. The CLI supports project scope, agent targeting, lockfiles, list/check/update, and explicit source selection. Require Node.js 22.20+ for the current CLI. Use `npx skills add`, not the older `npx skills@latest add` form.
- **Trail of Bits backend:** treat `trailofbits/skills` as a Codex plugin marketplace; do not force it through the plain Skills CLI backend.
- **GitHub portfolio backend:** for repository distribution, use authenticated GitHub App/API operations to create a reviewed change on a dedicated branch and open a draft PR. Never push directly to a project's default branch.
- Keep each target repository's lockfile and source metadata local to that project. Do not silently install skills into every repository.

### 4. User interface

Add a dedicated **Agent Skills** section inside the existing Plugin Studio:
- Catalog: curated and discovered sources, filters, compatibility labels, license status.
- Skill detail: source, pinned version, full audit findings, permissions/risk, exact files, attribution.
- Project assignments: selected repository, assigned skills, platform compatibility, drift status.
- Install preview: exact file changes, scope, target branch, lockfile delta, and risk summary.
- Updates: check-only by default; show diffs and require explicit approval before replacing local content.
- Activity: audit/install/update/remove history and verification evidence.

### 5. Portfolio mapping

The initial mappings in the registry are recommendations, not installed state. In particular:
- AVIRA is Apple-only and must not receive Android/Kotlin skills.
- Android/Compose skills belong only on Android targets.
- C/C++ security and testing skills should be selected for systems and tuning-engine projects.
- Projects that are inaccessible or not currently verified must remain marked pending; never report a successful installation for them.

## Security requirements

1. Skills are untrusted prompt/code inputs, not privileged plugins.
2. Discovery is read-only. Installation requires explicit approval.
3. Never execute skill-provided scripts, hooks, package lifecycle commands, or shell instructions automatically.
4. Never expose secrets, environment variables, tokens, or credentials to skill content.
5. Pin exact upstream commit and SHA-256 content digest; retain provenance and license metadata.
6. Show diffs before updates; preserve user edits and refuse destructive overwrite by default.
7. Install into project scope by default. Global installation is a separate explicit choice.
8. No skill may grant GitHub permissions, deployment access, or execution privileges.
9. Audit logs must be redacted and must not contain secret values.
10. Provide uninstall/rollback and verify the resulting project state.

## Delivery sequence

- **14A — Foundation:** registry schema, source models, license/provenance rules, project mapping, docs. This branch starts 14A.
- **14B — Read-only discovery:** source adapters, skill parser, repository tree discovery, security/license audit report.
- **14C — Install planning:** compatibility engine, exact diff preview, source pinning, lockfile generation.
- **14D — Controlled installation:** project-scoped GitHub PR workflow and Skills CLI adapter; no default-branch writes.
- **14E — Manager UI:** integrate catalog, detail, audit, project assignments, and activity into Plugin Studio.
- **14F — Lifecycle:** check-only updates, approved update diffs, rollback, removal, drift detection.
- **14G — Verification:** unit tests, API contract tests, browser tests, security regression tests, real GitHub PR smoke test, current preview.

## Acceptance criteria

- Registry validates against a versioned schema and rejects unknown fields where safety-critical.
- Every install is pinned to an immutable upstream commit and records SHA-256 digests.
- Unknown or incompatible licenses are blocked until reviewed.
- Discovery never executes upstream code.
- Installation always previews exact file changes and requires explicit approval.
- Distribution creates a branch and draft PR in the target repository; no direct default-branch mutation.
- Project mapping prevents cross-platform mistakes.
- Updates are check-only until explicitly approved; local edits are preserved or surfaced as conflicts.
- Uninstall and rollback are tested.
- UI is verified in a live browser against the current implementation.
- No completion claim without fresh test/build/CI evidence.

## Current registry caveats

- `anthropics/skills` did not expose a declared repository license in the GitHub metadata inspected while creating this baseline; it is marked manual-review-required and must not be auto-installed until license notices are reviewed.
- `trailofbits/skills` reports CC-BY-SA-4.0 and uses a plugin-marketplace integration path.
- The seed list does not imply that any skill is installed in NOVA BUILDER or in portfolio repositories.
