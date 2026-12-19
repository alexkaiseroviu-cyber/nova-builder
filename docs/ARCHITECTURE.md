# NOVA BUILDER — Architecture

## 1. Architectural Style

NOVA BUILDER is structured as a **TypeScript-first modular monolith**. All domain logic, persistence abstractions, and integration registries live in framework-independent modules under `src/core/`, while the React interface under `src/components/` and `src/state/` acts as a thin, composable presentation layer.

```
src/
├── core/
│   ├── projects/      # Project, ProjectFile, templates, validation, ProjectService
│   ├── storage/       # NovaStorageAdapter, IndexedDBStorageAdapter, MemoryStorageAdapter
│   ├── settings/      # AppSettings, SettingsService
│   ├── ai/            # AIProviderAdapter contracts, AIProviderRegistry, descriptors
│   └── deployment/    # DeploymentConnector contracts, DeploymentConnectorRegistry, descriptors
├── state/
│   ├── appServices.ts # Service composition & React context hook (useApp)
│   └── AppContext.tsx # AppProvider state orchestration
├── components/
│   ├── common/        # ErrorBoundary, ErrorBanner, ConfirmDialog, LoadingSpinner
│   ├── layout/        # TopNav
│   ├── dashboard/     # DashboardView, ProjectCard, CreateProjectModal, RenameProjectModal
│   ├── workspace/     # WorkspaceView, FileTree, CodeEditor, CapabilitiesPanel
│   └── settings/      # SettingsView
└── test/              # Vitest unit, IndexedDB persistence, registry, and UI tests
```

## 2. Core Data Models

- **`Project`**: `id`, `name`, `description`, `createdAt`, `updatedAt`, `metadata` (`templateId`, `framework`, `schemaVersion`, `tags`), and `files: ProjectFile[]`.
- **`ProjectFile`**: `path` (validated against directory traversal and unsafe characters), `content`, `language`, and `updatedAt`.
- **`AppSettings`**: `defaultAIProviderId`, `defaultAIModel`, `localInferenceEndpoint`, `defaultDeploymentConnectorId`, `editorFontSize`, and `updatedAt`.
- **`ProjectExportBundle`**: Versioned JSON format (`nova-builder-project`, v1) ensuring users always retain portable ownership of their code.

## 3. Persistence Abstraction

All persistence flows through `NovaStorageAdapter` (`ProjectStorageAdapter & SettingsStorageAdapter`):

- **`IndexedDBStorageAdapter`** (default in browsers): Persists projects and settings in IndexedDB (`nova-builder-db`, schema v1) across reloads.
- **`MemoryStorageAdapter`**: Deterministic in-memory implementation used for automated tests and environments where `indexedDB` is unavailable.
- **Future Backend Persistence:** A server or local filesystem daemon can implement `NovaStorageAdapter` without changing `ProjectService`, `SettingsService`, or React components.

## 4. Pluggable Integration Contracts

### AI Provider Engine (`src/core/ai/`)
- `AIProviderAdapter` defines `id`, `name`, `kind`, `defaultModels`, `capabilities`, `getStatus()`, `testConnection()`, and `generate()`.
- `AIProviderRegistry` manages registration, duplicate-ID protection, lookup, removal, and `discoverCapabilities()`.
- Phase 1 registers 5 contract descriptors (`openai`, `anthropic`, `google-gemini`, `ollama-local`, `generic-http`). Their status is honestly reported as `contract-only` (planned for Phase 2), and calling `generate()` throws `ProviderNotImplementedError` instead of returning fake output.
- Local inference (`ollama-local`) explicitly documents hardware, memory, and energy resource requirements.

### Deployment Connector Engine (`src/core/deployment/`)
- `DeploymentConnector` defines `id`, `name`, `kind`, `capabilities`, `getStatus()`, `validateConfig()`, and `planDeployment()`.
- `DeploymentConnectorRegistry` manages registration, duplicate-ID protection, lookup, removal, and `discoverCapabilities()`.
- Phase 1 registers `self-hosted-export` (availability: `ready` via JSON export) alongside `vercel`, `netlify`, and `cloudflare` (`contract-only`, planned for Phase 9).

## 5. Security & Safety Boundaries

- File paths are strictly validated (`validateFilePath`) to reject `..` traversal, empty segments, and unsafe characters.
- No API keys or secrets are stored in project files; `AIProviderConfig` reserves `credentialRef` for isolated credential handling in Phase 2.
- Generated code and user prompts will be treated as untrusted inputs when AI generation (Phase 3) and isolated local runtime preview (Phase 5) are introduced.
