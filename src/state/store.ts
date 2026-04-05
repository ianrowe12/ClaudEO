import { readFile, writeFile, mkdir, rename, access } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { log } from '../utils/logger.js';
import type {
  AgentState,
  RunState,
  GamePlanState,
  SSEEvent,
} from '../state/types.js';
import type { GamePlan, Run, Agent } from '../parser/types.js';

const STATE_DIR = '.claudio';
const STATE_FILE = 'state.json';

export async function migrateStateDir(projectDir: string): Promise<void> {
  const oldDir = join(projectDir, '.claudeeo');
  const newDir = join(projectDir, '.claudio');
  try {
    await access(oldDir);
    try {
      await access(newDir);
      // Both exist — don't overwrite
      log.warn('Both .claudeeo/ and .claudio/ exist, using .claudio/');
    } catch {
      // Only old exists — rename
      await rename(oldDir, newDir);
      log.info('Migrated .claudeeo/ to .claudio/');
    }
  } catch {
    // Old doesn't exist — nothing to migrate
  }
}

type StateChangeListener = (event: SSEEvent) => void;

function agentFromDefinition(agent: Agent): AgentState {
  return {
    agentId: agent.id,
    name: agent.name,
    phase: 'pending',
    sessionId: null,
    planText: null,
    planCostUsd: 0,
    executeCostUsd: 0,
    startedAt: null,
    completedAt: null,
    error: null,
    exitCode: null,
    useTeam: agent.useTeam,
    isMergeAgent: agent.isMergeAgent,
    model: null,
    pendingQuestion: null,
  };
}

function runFromDefinition(run: Run): RunState {
  const agents = run.agents.map(agentFromDefinition);
  const mergeAgent = run.mergeAgent
    ? agentFromDefinition(run.mergeAgent)
    : null;
  const pause = run.pause
    ? { description: run.pause.description, userInput: null }
    : null;

  return {
    runNumber: run.number,
    title: run.title,
    phase: 'pending',
    agents,
    mergeAgent,
    pause,
  };
}

export class StateStore {
  private state: GamePlanState | null = null;
  private listeners: StateChangeListener[] = [];

  constructor() {
    this.state = null;
  }

  initFromGameplan(
    gameplan: GamePlan,
    gameplanPath: string,
    projectDir: string,
  ): void {
    const runs = gameplan.runs.map(runFromDefinition);

    this.state = {
      id: randomUUID(),
      gameplanPath,
      gameplanTitle: gameplan.title,
      projectDir,
      currentRunNumber: runs.length > 0 ? runs[0]!.runNumber : 0,
      runs,
      totalCostUsd: 0,
      startedAt: Date.now(),
      completedAt: null,
    };

    log.info(`State initialized for "${gameplan.title}" with ${runs.length} run(s)`);

    this.emit({
      type: 'state_update',
      data: this.state,
    });
  }

  getState(): GamePlanState {
    if (!this.state) {
      throw new Error('StateStore not initialized — call initFromGameplan first');
    }
    return this.state;
  }

  getRunState(runNumber: number): RunState {
    const state = this.getState();
    const run = state.runs.find((r) => r.runNumber === runNumber);
    if (!run) {
      throw new Error(`Run ${runNumber} not found`);
    }
    return run;
  }

  getAgentState(agentId: string): AgentState {
    const state = this.getState();

    for (const run of state.runs) {
      const agent = run.agents.find((a) => a.agentId === agentId);
      if (agent) return agent;

      if (run.mergeAgent?.agentId === agentId) {
        return run.mergeAgent;
      }
    }

    throw new Error(`Agent "${agentId}" not found`);
  }

  updateAgent(agentId: string, updates: Partial<AgentState>): void {
    const state = this.getState();

    let found = false;

    for (const run of state.runs) {
      const agentIndex = run.agents.findIndex((a) => a.agentId === agentId);
      if (agentIndex !== -1) {
        run.agents[agentIndex] = { ...run.agents[agentIndex]!, ...updates };
        found = true;
        break;
      }

      if (run.mergeAgent?.agentId === agentId) {
        run.mergeAgent = { ...run.mergeAgent, ...updates };
        found = true;
        break;
      }
    }

    if (!found) {
      throw new Error(`Agent "${agentId}" not found for update`);
    }

    this.recalculateTotalCost();

    const eventType = this.resolveAgentEventType(updates);
    this.emit({ type: eventType, data: { agentId, updates } });
  }

  updateRun(runNumber: number, updates: Partial<RunState>): void {
    const state = this.getState();
    const runIndex = state.runs.findIndex((r) => r.runNumber === runNumber);

    if (runIndex === -1) {
      throw new Error(`Run ${runNumber} not found for update`);
    }

    state.runs[runIndex] = { ...state.runs[runIndex]!, ...updates };

    const eventType = this.resolveRunEventType(updates);
    this.emit({ type: eventType, data: { runNumber, updates } });
  }

  onStateChange(listener: StateChangeListener): void {
    this.listeners.push(listener);
  }

  offStateChange(listener: StateChangeListener): void {
    const index = this.listeners.indexOf(listener);
    if (index !== -1) {
      this.listeners.splice(index, 1);
    }
  }

  async persist(dir: string): Promise<void> {
    const state = this.getState();
    const stateDir = join(dir, STATE_DIR);

    await mkdir(stateDir, { recursive: true });

    const filePath = join(stateDir, STATE_FILE);
    await writeFile(filePath, JSON.stringify(state, null, 2), 'utf-8');

    log.info(`State persisted to ${filePath}`);
  }

  async persistToHistory(dir: string): Promise<void> {
    const state = this.getState();
    const historyDir = join(dir, STATE_DIR, 'history');
    await mkdir(historyDir, { recursive: true });

    // Write full state snapshot
    const filePath = join(historyDir, `${state.id}.json`);
    await writeFile(filePath, JSON.stringify(state, null, 2), 'utf-8');

    // Update history index
    const indexPath = join(historyDir, 'index.json');
    let index: Array<{ id: string; gameplanTitle: string; gameplanPath: string; startedAt: number; completedAt: number | null; totalCostUsd: number; agentCount: number; status: string }> = [];
    try {
      const raw = await readFile(indexPath, 'utf-8');
      index = JSON.parse(raw);
    } catch { /* No existing index */ }

    // Remove existing entry for this run ID if any
    index = index.filter(e => e.id !== state.id);

    // Add/update entry
    const agentCount = state.runs.reduce((sum, r) => sum + r.agents.length + (r.mergeAgent ? 1 : 0), 0);
    const status = state.completedAt ? (state.runs.some(r => r.phase === 'failed') ? 'failed' : 'completed') : 'in_progress';
    index.unshift({
      id: state.id,
      gameplanTitle: state.gameplanTitle,
      gameplanPath: state.gameplanPath,
      startedAt: state.startedAt,
      completedAt: state.completedAt,
      totalCostUsd: state.totalCostUsd,
      agentCount,
      status,
    });

    await writeFile(indexPath, JSON.stringify(index, null, 2), 'utf-8');
    log.info(`History updated: ${filePath}`);
  }

  static async restore(dir: string): Promise<StateStore | null> {
    const filePath = join(dir, STATE_DIR, STATE_FILE);

    let raw: string;
    try {
      raw = await readFile(filePath, 'utf-8');
    } catch {
      return null;
    }

    let parsed: GamePlanState;
    try {
      parsed = JSON.parse(raw) as GamePlanState;
    } catch {
      log.warn(`Corrupt state file at ${filePath}, ignoring`);
      return null;
    }

    // Handle legacy state files that lack an id field
    if (!parsed.id) {
      parsed.id = randomUUID();
    }

    const store = new StateStore();
    store.state = parsed;

    log.info(`State restored from ${filePath}`);
    return store;
  }

  private emit(event: SSEEvent): void {
    for (const listener of this.listeners) {
      try {
        listener(event);
      } catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        log.error(`SSE listener error: ${message}`);
      }
    }
  }

  private recalculateTotalCost(): void {
    const state = this.getState();
    let total = 0;

    for (const run of state.runs) {
      for (const agent of run.agents) {
        total += agent.planCostUsd + agent.executeCostUsd;
      }
      if (run.mergeAgent) {
        total += run.mergeAgent.planCostUsd + run.mergeAgent.executeCostUsd;
      }
    }

    state.totalCostUsd = total;
  }

  private resolveAgentEventType(
    updates: Partial<AgentState>,
  ): SSEEvent['type'] {
    if (updates.phase === 'plan_ready') return 'plan_ready';
    if (updates.phase === 'completed') return 'agent_complete';
    if (updates.phase === 'failed') return 'error';
    return 'state_update';
  }

  private resolveRunEventType(updates: Partial<RunState>): SSEEvent['type'] {
    if (updates.phase === 'completed') return 'run_complete';
    if (updates.phase === 'paused') return 'pause';
    if (updates.phase === 'failed') return 'error';
    return 'state_update';
  }
}
