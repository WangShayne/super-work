# `super-work` Engineering Guidelines (`AGENTS.md`)

All human contributors and autonomous coding agents (Claude Code, Codex, OpenCode, Gemini CLI, Antigravity, and `super-work` workers) MUST strictly follow these repository guardrails.

---

## 1. Versioning & Release Discipline (版本与发版护栏)

1. **Decouple Commits from Releases (提交与发版打 Tag 严格解耦)**:
   - Ordinary feature development, refactors, and bug fixes are committed to `main` (or feature worktrees) **without bumping `package.json` versions or creating Git tags**.
   - Bump `package.json` versions and create annotated Git tags **ONLY** when the user explicitly requests cutting a release.
2. **Restrained `v0.x.y` SemVer Cadence (克制型 `0.x.y` 三级阀门，严禁跳号与乱升主版本)**:
   - `super-work` follows strict integer `MAJOR.MINOR.PATCH` SemVer on the `0.x.y` track until the user explicitly declares `1.0.0` GA.
   - **Never skip numbers** (e.g., `0.5.0 -> 0.5.1 -> 0.5.2`, never `.0 -> .5`).
   - **No base-10 ceiling**: `.` is a separator, not a decimal point — after `0.9.x` comes `0.10.0`, `0.11.0`, `0.25.0`; after `1.9.x` comes `1.10.0`, `1.96.0`. Never jump a major version without deliberate incompatible breaking changes.
   - **Three-Valve Release Cadence**:
     - **Daily work**: `git commit` & `git push` to `main` with **zero version change** and **zero Git tags**.
     - **Routine releases**: increment `PATCH` (`+0.0.1`, e.g., `0.5.0 -> 0.5.1 -> 0.5.2`) for incremental features, polish, and bug-fix batches.
     - **Major milestones**: increment `MINOR` (`+0.1.0`, e.g., `0.5.0 -> 0.6.0`) **only** when consolidating a substantial multi-pillar milestone.

---

## 2. Domain-Driven Naming — Zero Version-Prefixed Files (去版本号命名硬护栏)

1. **Never name source files, route modules, domain types, or test files after version numbers**:
   - Forbidden: `v050-*.ts`, `v195-routes.ts`, `domain-types/v200.ts`, `registerV200Routes`.
   - Required: name every file and exported symbol after its **business domain responsibility** (e.g., `cross-repo-pocket-routes.ts`, `align-preview-mcp-routes.ts`, `playbook-hygiene.test.ts`).
2. Enforced automatically by `packages/web/test/repo-guardrails-and-qr-ui.test.ts` — any `v<digits>*` filename under `packages/*/{src,test}` fails `bun test`.

---

## 3. Architecture & Quality Invariants (架构与质量底线)

1. **Monorepo Boundaries**:
   - `@super-work/core` has zero UI or concrete driver runtime dependencies.
   - `@super-work/web` imports `@super-work/core/types` via `import type` ONLY (`0` runtime `@super-work/core` imports in browser bundles; every Vite JS chunk `< 500 kB`).
2. **Modularity & UX**:
   - Keep every `.ts` / `.tsx` file under `1,500` lines.
   - Maintain 100% key parity between `packages/web/src/locales/zh.ts` and `en.ts`.
   - Never use blocking `window.confirm` or `window.alert` in Web UI components.
   - Never expose plaintext API keys, GitLab tokens, IM bot secrets, or Pocket device tokens in public API responses or logs.
