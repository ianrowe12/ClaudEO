# ClaudEO

**Meet Claudio -- the executive officer that manages your Claude Code agents.**

ClaudEO automates the Claude Code `/gameplan` workflow. Instead of manually copying prompts into separate terminal tabs, Claudio parses your GAMEPLAN.md, runs each agent through a plan-review-execute lifecycle, and gives you a real-time dashboard to manage everything.

---

## How It Works

```
GAMEPLAN.md -> Parse -> Plan (background) -> Review (dashboard) -> Execute (Terminal tabs)
```

1. You generate a `GAMEPLAN.md` using the `/gameplan` skill in Claude Code
2. Claudio parses it into structured runs and agents
3. Each agent creates a plan in the background (read-only, no code changes)
4. You review all plans in the web dashboard
5. After approval, agents execute in native macOS Terminal.app tabs
6. You watch them work in real-time

Each agent is a **top-level Claude Code process** -- not a subagent. Agents that use `/team` spawn their own subagent teams independently.

## Features

- **Gameplan parser** -- Handles complex markdown with nested code fences, pause directives, and worktree branches
- **Plan-then-execute lifecycle** -- Review every plan before any code changes happen. Planning costs ~$0.30-$1.00 per agent; execution only starts after your approval.
- **Real-time dashboard** -- Monitor agents, approve plans, and track costs at `localhost:3141`
- **Budget controls** -- Set per-agent budget caps, adjustable from the dashboard mid-run
- **Auto-approve and auto-continue** -- Configurable toggles with safety guardrails
- **Native Terminal tabs** -- Each agent runs in its own macOS Terminal.app tab via AppleScript
- **Pause directives** -- Gameplans can include pause points where you provide decisions before continuing
- **Worktree and merge support** -- Agents can work on separate branches with automatic merge steps
- **Graceful shutdown** -- Ctrl+C preserves state and logs session IDs for resume

## Quick Start

```bash
# Clone and install
git clone https://github.com/ianrowe/ClaudEO.git
cd ClaudEO
npm install

# Preview a gameplan (free, no API calls)
npm run dev -- run ~/git/my-project/GAMEPLAN.md --dry-run

# Run a gameplan
npm run dev -- run ~/git/my-project/GAMEPLAN.md --project-dir ~/git/my-project
```

## CLI Reference

```bash
claudio run <gameplan.md> [options]

Options:
  --project-dir <path>   Target project directory (default: gameplan's directory)
  --port <number>        Dashboard port (default: 3141)
  --model <model>        Override model for all agents (sonnet, opus, haiku)
  --budget <usd>         Max spend per agent in USD
  --skip-plan            Skip plan phase, execute immediately
  --auto-approve         Auto-approve all plans (no review step)
  --start-run <n>        Resume from a specific run number
  --dry-run              Parse and show structure only (no cost)
```

## The Lifecycle

Every Claudio run follows this flow:

```
For each Run (sequential):

  1. PLAN PHASE
     Each agent runs claude -p in plan mode
     (background, read-only, no code changes).
     Plans are captured as text.

  2. REVIEW PHASE
     Dashboard shows all plans.
     You approve or reject each one.
     Nothing executes until you say so.

  3. EXECUTE PHASE
     A Terminal.app tab opens per agent.
     Each runs claude --resume <session>.
     You can watch them work in real-time.

  4. COMPLETION
     Claudio polls for completion.
     When all agents finish, the next Run begins.

  5. MERGE (if worktrees)
     Merge agent combines branches.

  6. PAUSE (if present)
     Dashboard shows the pause directive.
     You provide input before continuing.
```

## Dashboard

The web dashboard at `localhost:3141` provides:

- **Run overview** -- See all runs and their status at a glance
- **Plan review** -- Read each agent's plan, approve or reject individually
- **Settings panel** -- Toggle budget caps, auto-approve, auto-continue pauses
- **Cost tracking** -- Real-time cost per agent and total spend
- **Pause handling** -- Submit decisions for gameplan pause directives

## Architecture

```
src/
  cli/            CLI command definitions (Commander)
  parser/         GAMEPLAN.md parser
  orchestrator/   Run loop and agent runners
  terminal/       macOS Terminal.app tab management (AppleScript)
  claude/         Claude CLI wrapper and stream parser
  state/          State management with file persistence
  dashboard/      Hono HTTP server + vanilla HTML/JS/CSS frontend
  utils/          Logger and helpers
```

```
                  Claudio Orchestrator
                         |
          +--------------+--------------+
          |              |              |
       Agent          Agent          Agent
       Runner         Runner         Runner
          |              |              |
    Terminal.app   Terminal.app   Terminal.app
    claude ...     claude ...     claude ...
```

## Requirements

- **Node.js** 18+
- **macOS** (Terminal.app integration via AppleScript)
- **Claude Code CLI** installed and authenticated (`claude` on your PATH)

## Tech Stack

- TypeScript + Node.js (ESM)
- [Hono](https://hono.dev) for the dashboard server
- [Commander](https://github.com/tj/commander.js) for CLI
- Vanilla HTML/JS/CSS dashboard (zero build step)

## Development

```bash
# Run in dev mode (uses tsx for live TypeScript execution)
npm run dev -- run <gameplan.md> --project-dir <path>

# Build to dist/
npm run build

# Run compiled version
npm start -- run <gameplan.md> --project-dir <path>
```

## License

MIT
