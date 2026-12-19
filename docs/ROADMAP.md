# NOVA BUILDER — Development Roadmap

| Phase | Name | Status | Summary |
| --- | --- | --- | --- |
| **Phase 0** | Repository Audit & Architecture | **Completed** | Repo audited, TypeScript/React/Vite/Tailwind/IndexedDB/Vitest stack chosen, core boundaries and contracts defined. |
| **Phase 1** | Platform Foundation | **Completed** | Working Dashboard, Project CRUD with IndexedDB persistence, Workspace (file tree + code editor + export), Settings, AI & Deployment registries, Error handling, Tests, CI, and Docs. |
| **Phase 2** | AI Provider Engine | **Completed** | Lightweight Node.js local gateway, 5 real provider adapters (OpenAI, Anthropic, Google Gemini, Ollama, Generic HTTP with SSRF guard), normalized 10-category error model, SSE streaming with cancellation & timeouts, Settings connection testing & live streaming playground, 30 automated tests. |
| **Phase 3** | Prompt Orchestration & Application Generation | **Completed** | Bounded project context builder, strict untrusted JSON plan parser, line-level diff preview, atomic batch file apply + one-click snapshot rollback, IndexedDB v2 generation history, and tabbed Workspace AI Builder UI (37 automated tests). |
| **Phase 4** | Filesystem & Code Editor | **Next** | Upgrade editor to Monaco or CodeMirror with syntax highlighting, multi-file search, code formatting, and richer file tree operations. |
| **Phase 5** | Local Runtime & Live Preview | Planned | Isolated local execution environment for generated apps, real preview output, runtime error capture, and live reload. |
| **Phase 6** | Full-Stack Generation | Planned | Backend route generation, database adapters, authentication templates, environment config, and service connectors. |
| **Phase 7** | Visual Editor | Planned | Interactive canvas selection, layout/style inspection, responsive preview, and bidirectional source-canonical edits. |
| **Phase 8** | AI Debugging & Testing | Planned | Build/runtime error analysis, AI-assisted repair, test generation, automated verification, and regression protection. |
| **Phase 9** | Deployment Connector Engine | Planned | Live deployment adapters (Vercel, Netlify, Cloudflare, Self-Hosted), build orchestration, logs, status tracking, and domains. |
| **Phase 10** | Git & Portability | Planned | Git operations, import existing repositories, ZIP/archive export, and branch/change management. |
| **Phase 11** | Security, Optimization & Release Readiness | Planned | Security audit, dependency & runtime isolation review, credential hardening, accessibility, performance, and release readiness. |
