# Claudio — Claude Executive Officer

Orchestrator for Claude Code agents. Parses GAMEPLAN.md files and runs each agent as an independent top-level Claude Code CLI process.

## Tech Stack
- TypeScript + Node.js (ESM)
- Hono for dashboard HTTP server
- Commander for CLI
- Vanilla HTML/JS/CSS for dashboard UI (no build step)

## Architecture
- `src/parser/` — GAMEPLAN.md parser
- `src/orchestrator/` — Run loop, agent runners
- `src/terminal/` — macOS Terminal.app tab management via AppleScript
- `src/claude/` — Claude CLI wrapper and stream parser
- `src/state/` — State management with file persistence
- `src/dashboard/` — Hono server + vanilla frontend
- `src/cli/` — CLI command definitions
- `src/utils/` — Logger

## Key Conventions
- ESM modules (import/export, .js extensions in imports)
- File extensions in imports: use `.js` (TypeScript resolves them)
- State persisted to `.claudio/` in the target project directory
- Dashboard on port 3141 by default

## Commands
- `npm run dev -- run <gameplan.md>` — Run a gameplan in dev mode
- `npm run build` — Compile TypeScript
- `npm start -- run <gameplan.md>` — Run compiled version
