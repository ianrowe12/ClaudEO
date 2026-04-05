# Claudio Tutorial

Claudio automates the `/gameplan` workflow. Instead of manually copying prompts into terminal tabs, Claudio parses your GAMEPLAN.md, runs each agent through a plan-then-execute lifecycle, and gives you a dashboard to review everything before any code changes happen.

---

## Prerequisites

- Node.js installed
- Claude Code CLI installed and authenticated (`claude` on your PATH)
- macOS (Terminal.app is used for execution tabs)
- A project with a GAMEPLAN.md file (generated via `/gameplan` in Claude Code)

---

## Quick Start

```bash
cd ~/git/Claudio
npm run dev -- run <path-to-gameplan> --project-dir <path-to-project>
```

That's it. Claudio will parse, plan, open a dashboard, and wait for you.

---

## The Lifecycle

Every Claudio run follows this flow:

```
GAMEPLAN.md
    │
    ▼
┌─────────────────────────────────────────────┐
│  For each Run (sequential):                  │
│                                              │
│  1. PLAN PHASE                               │
│     Each agent runs `claude -p` in plan      │
│     mode (background, no code changes).      │
│     Plans are captured as text.              │
│     Cost: ~$0.30-$1.00 per agent             │
│                                              │
│  2. REVIEW PHASE                             │
│     Dashboard shows all plans.               │
│     You approve or reject each one.          │
│     Nothing executes until you say so.       │
│                                              │
│  3. EXECUTE PHASE                            │
│     A Terminal.app tab opens per agent.      │
│     Each runs `claude --dangerously-skip-    │
│     permissions --resume <session>`.         │
│     You can watch them work in real-time.    │
│                                              │
│  4. COMPLETION                               │
│     Claudio polls for completion.           │
│     When all agents finish → next Run.       │
│                                              │
│  5. MERGE (if worktrees)                     │
│     Merge agent combines branches.           │
│                                              │
│  6. PAUSE (if present)                       │
│     Dashboard shows the pause directive.     │
│     You provide input before continuing.     │
└─────────────────────────────────────────────┘
```

**Key insight**: The plan phase and execute phase are separate. Planning only reads files and generates a plan (~$0.30-$1.00 per agent). Execution is where the real work (and tokens) happen. You always get to review before execution starts.

---

## Commands

### `run` — Execute a gameplan

```bash
npm run dev -- run <gameplan.md> [options]
```

**Required:**
- `<gameplan.md>` — Path to your GAMEPLAN.md file

**Options:**

| Flag | Description | Default |
|------|-------------|---------|
| `--project-dir <path>` | The project the agents will work in | Directory containing the gameplan |
| `--port <number>` | Dashboard port | 3141 |
| `--model <model>` | Override model for all agents (e.g., `sonnet`, `haiku`) | Default model |
| `--budget <usd>` | Max spend per agent in USD | No limit |
| `--dry-run` | Parse and print structure only — no API calls, no cost | |
| `--skip-plan` | Skip the plan phase, go straight to execution | false |
| `--auto-approve` | Auto-approve all plans (no review step) | false |
| `--start-run <n>` | Resume from a specific run number | 0 (first run) |

---

## Workflow Examples

### 1. Preview a gameplan (free)

```bash
npm run dev -- run ~/git/MyProject/GAMEPLAN.md --dry-run
```

This parses the gameplan and prints its structure: runs, agents, prompt lengths, /team flags, worktree branches. **No API calls, no cost.**

Use this to:
- Verify the gameplan parsed correctly
- See how many agents/runs there are
- Estimate cost before committing

### 2. Normal run with review

```bash
npm run dev -- run ~/git/MyProject/GAMEPLAN.md --project-dir ~/git/MyProject
```

This is the standard flow:
1. Agents plan in the background (you'll see progress in the terminal)
2. Dashboard opens at http://localhost:3141
3. Review plans in the dashboard
4. Click "Approve All" or approve individual agents
5. Terminal tabs open and agents execute
6. Repeat for each Run

### 3. Budget-capped run

```bash
npm run dev -- run ~/git/MyProject/GAMEPLAN.md --project-dir ~/git/MyProject --budget 2.00
```

Each agent is capped at $2.00. If an agent hits the limit, Claude stops and the agent is marked as failed. Good for controlling costs on experimental runs.

### 4. Use a cheaper model

```bash
npm run dev -- run ~/git/MyProject/GAMEPLAN.md --project-dir ~/git/MyProject --model sonnet
```

Runs all agents with Sonnet instead of the default model. Significantly cheaper for simpler tasks.

### 5. Skip planning, just execute

```bash
npm run dev -- run ~/git/MyProject/GAMEPLAN.md --project-dir ~/git/MyProject --skip-plan --auto-approve
```

Skips the plan-and-review cycle entirely. Agents go straight to execution in Terminal tabs. **Use with caution** — you won't see what they'll do before they do it.

### 6. Resume from a specific run

```bash
npm run dev -- run ~/git/MyProject/GAMEPLAN.md --project-dir ~/git/MyProject --start-run 2
```

If Run 0 and Run 1 already completed (maybe in a previous session), start from Run 2. Useful for resuming after a crash or partial completion.

### 7. Full auto mode (unattended)

```bash
npm run dev -- run ~/git/MyProject/GAMEPLAN.md --project-dir ~/git/MyProject --auto-approve --budget 5.00
```

Plans are auto-approved. Agents execute as soon as plans are ready. Budget cap prevents runaway spending. Check the dashboard for progress.

---

## The Dashboard

The dashboard runs at **http://localhost:3141** (configurable with `--port`).

### Layout

- **Header**: Gameplan title, elapsed time, total cost
- **Sidebar**: List of Runs with color-coded status dots
  - Gray = pending
  - Blue = planning
  - Yellow = reviewing (needs your attention)
  - Green = executing
  - Checkmark = completed
  - Red = failed
- **Main area**: Agents in the selected Run
  - Each agent card shows: name, service, status, cost
  - Expandable plan text (click to view the full plan)
  - Approve / Reject buttons during review phase

### Actions

- **Approve All** (on a run): Approves every agent in that run and triggers execution
- **Approve** (on an agent): Approves just that agent
- **Reject** (on an agent): Rejects with optional feedback — the agent won't execute
- **Continue** (on a pause): Submit your decision to continue past a PAUSE directive

### Tips

- Plans show up as they complete — you don't have to wait for all of them
- The dashboard auto-updates via Server-Sent Events (no refresh needed)
- You can approve agents one at a time if you want to stagger execution
- Rejected agents are skipped — the run continues with approved agents only

---

## Understanding Costs

| Phase | What happens | Typical cost per agent |
|-------|-------------|----------------------|
| **Plan** | Claude reads project files, creates a plan file. No code changes. | $0.30 — $1.50 |
| **Execute** | Claude implements the plan. Reads/writes files, runs commands. | $1.00 — $10.00+ |

Cost depends on:
- **Project size**: Larger codebases = more tokens to read during planning
- **Task complexity**: A simple rename vs. building a full feature
- **Model**: Opus > Sonnet > Haiku in cost
- **/team agents**: When an agent uses `/team`, it spawns 6+ sub-agents internally — that single agent's cost can multiply significantly

### Cost control strategies

1. **Always `--dry-run` first** to understand the gameplan structure
2. **Use `--budget`** to cap per-agent spend
3. **Use `--model sonnet`** for simpler tasks
4. **Review plans** — reject agents whose plans look wrong before they execute
5. **Start small** — use `--start-run` to execute one run at a time

---

## Terminal Tabs

During the execute phase, Claudio opens **native macOS Terminal.app tabs** — one per agent. Each tab:

- Is titled "Agent {id}: {name}" (e.g., "Agent 1.1: Backend API")
- Runs `claude --dangerously-skip-permissions --resume <session-id>`
- Shows real-time Claude output as the agent works
- Prints a completion banner when done

You can:
- Switch between tabs to watch different agents
- See the full Claude Code output (tool calls, file edits, etc.)
- The agents run completely independently — they're top-level Claude processes, not sub-agents

**If an agent uses `/team`**: That agent will itself spawn sub-agents within its Terminal tab. This is normal — the `/team` skill manages its own multi-agent workflow. Claudio treats it as a single (longer-running) agent.

---

## Pause Directives

Some gameplans include `PAUSE` steps where you need to make a decision before the next run can start. For example:

> "Review the 3 positioning angles. Choose which angle to proceed with (1, 2, or 3)."

When a pause is reached:
1. The dashboard shows the pause description
2. A text input appears for your decision
3. Type your decision and click "Continue"
4. Your input gets injected into the next run's prompts (replacing `[PLACEHOLDER]` tokens)

---

## File Structure

Claudio creates a `.claudio/` directory in your **project directory** (not in Claudio itself):

```
your-project/
  .claudio/
    state.json          # Execution state (for resume)
    status/
      agent-0.1.json    # Completion status per agent
      agent-1.1.json
    scripts/
      agent-0.1.sh      # Wrapper scripts for Terminal tabs
      agent-1.1.sh
```

Add `.claudio/` to your project's `.gitignore`.

---

## Troubleshooting

**Dashboard won't load**: Check if port 3141 is in use (`lsof -ti:3141`). Use `--port 3142` for a different port.

**Agent plan fails**: The terminal will show the error. Common causes:
- Claude API rate limits (too many parallel agents)
- Invalid API key
- Project directory doesn't exist

**Terminal tabs don't open**: macOS may prompt for accessibility permissions for Terminal.app. Grant them in System Settings > Privacy & Security > Accessibility.

**Agent gets stuck**: The wrapper script in `.claudio/scripts/agent-{id}.sh` can be run manually. You can also resume any session directly: `claude --dangerously-skip-permissions --resume <session-id>`.

**Want to abort**: Kill the Claudio process (Ctrl+C in its terminal). Running Terminal tabs will continue independently — close them manually or kill claude processes: `pkill -f "claude.*resume"`.
