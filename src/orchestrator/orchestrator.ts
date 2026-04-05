import { execFile } from 'node:child_process';
import { basename } from 'node:path';
import { parseGameplanFile } from '../parser/gameplan-parser.js';
import { StateStore, migrateStateDir } from '../state/store.js';
import { MacOSTerminal } from '../terminal/macos-terminal.js';
import { startDashboard, dashboardAuthToken, type ApprovalCallbacks } from '../dashboard/server.js';
import { RunManager } from './run-manager.js';
import { log } from '../utils/logger.js';
import { SettingsStore } from '../state/settings-store.js';
import { RepoStore } from '../state/repo-store.js';
import type { DashboardSettings } from '../state/settings-types.js';
import type { SSEEvent, AgentState, RunState, GamePlanState } from '../state/types.js';
import type { GamePlan } from '../parser/types.js';
import type { AgentRunnerOptions } from './agent-runner.js';
import type { RepoEntry, RunHistoryEntry, RepoRegistry } from '../state/repo-types.js';

export interface OrchestratorOptions {
  gameplanPath: string;
  projectDir: string;
  port: number;
  model?: string;
  budget?: number;
  skipPlan: boolean;
  autoApprove: boolean;
  startRun?: number;
  dryRun: boolean;
}

export class Orchestrator {
  private options: OrchestratorOptions;
  private store: StateStore;
  private terminal: MacOSTerminal;
  private runManagers: Map<number, RunManager> = new Map();
  private settingsStore!: SettingsStore;
  private repoStore!: RepoStore;

  constructor(options: OrchestratorOptions) {
    this.options = options;
    this.store = new StateStore();
    this.terminal = new MacOSTerminal();
  }

  async run(): Promise<void> {
    // Register SIGINT handler for graceful shutdown
    process.on('SIGINT', async () => {
      log.warn('Shutting down... marking running agents as interrupted');

      try {
        const state = this.store.getState();
        const runningSessionIds: string[] = [];

        for (const run of state.runs) {
          const allAgents = [...run.agents];
          if (run.mergeAgent) allAgents.push(run.mergeAgent);

          for (const agent of allAgents) {
            if (agent.phase === 'planning' || agent.phase === 'executing') {
              if (agent.sessionId) {
                runningSessionIds.push(agent.sessionId);
              }
              this.store.updateAgent(agent.agentId, {
                phase: 'failed',
                error: 'Interrupted by user',
              });
            }
          }
        }

        if (runningSessionIds.length > 0) {
          log.info('Running agent session IDs (for manual resume):');
          for (const sid of runningSessionIds) {
            log.info(`  ${sid}`);
          }
        }

        await this.store.persist(this.options.projectDir);
      } catch {
        // State may not be initialized yet — ignore errors during shutdown
      }

      process.exit(0);
    });

    // Step 0: Migrate state directory, load settings, and load repo registry
    await migrateStateDir(this.options.projectDir);
    this.settingsStore = await SettingsStore.load();
    this.repoStore = await RepoStore.load();

    // Auto-register the current project and set it as active
    const repoEntry = this.repoStore.registerRepo(basename(this.options.projectDir), this.options.projectDir);
    this.repoStore.setActiveRepo(repoEntry.id);

    // Apply CLI locks: CLI flags lock the corresponding settings
    if (this.options.autoApprove) {
      this.settingsStore.setLocks({ ...this.settingsStore.getLocks(), autoApprovePlans: true });
      this.settingsStore.updateSettings({ autoApprovePlans: true });
    }
    if (this.options.budget !== undefined) {
      this.settingsStore.setLocks({ ...this.settingsStore.getLocks(), budgetCap: true });
      this.settingsStore.updateSettings({ budgetCap: { enabled: true, amountUsd: this.options.budget } });
    }

    // Step 1: Parse the gameplan
    log.info(`Parsing gameplan: ${this.options.gameplanPath}`);
    const gameplan = await parseGameplanFile(this.options.gameplanPath);

    log.success(`Parsed "${gameplan.title}": ${gameplan.runs.length} runs, ${gameplan.overview.totalAgents} agents`);

    // Dry run: just print structure and exit
    if (this.options.dryRun) {
      this.printGameplanSummary(gameplan);
      return;
    }

    // Step 2: Initialize state
    this.store.initFromGameplan(gameplan, this.options.gameplanPath, this.options.projectDir);

    // Step 3: Create run managers
    const runnerOptions: AgentRunnerOptions = {
      projectDir: this.options.projectDir,
      model: this.options.model,
      budget: this.options.budget,
      skipPlan: this.options.skipPlan,
      settingsStore: this.settingsStore,
    };

    for (const run of gameplan.runs) {
      const manager = new RunManager(this.store, this.terminal, run, runnerOptions, this.settingsStore);
      this.runManagers.set(run.number, manager);
    }

    // Step 4: Start dashboard
    const approvalCallbacks = this.createApprovalCallbacks();

    // Wire settings change listener: auto-approve pending agents when setting toggles on
    this.settingsStore.onSettingsChange((settings) => {
      if (settings.autoApprovePlans) {
        for (const [, manager] of this.runManagers) {
          manager.approveAllReady();
        }
      }
    });

    const stateProvider = {
      getState: () => this.store.getState(),
      getAgentState: (agentId: string) => this.store.getAgentState(agentId),
      onStateChange: (listener: (event: SSEEvent) => void) => this.store.onStateChange(listener),
      offStateChange: (listener: (event: SSEEvent) => void) => this.store.offStateChange(listener),
      updateAgent: (agentId: string, updates: Partial<AgentState>) => this.store.updateAgent(agentId, updates),
      updateRun: (runNumber: number, updates: Partial<RunState>) => this.store.updateRun(runNumber, updates),
      getSettings: () => this.settingsStore.getSettings(),
      getLocks: () => this.settingsStore.getLocks(),
      getRepoRegistry: () => this.repoStore.getRegistry(),
      getRunHistory: (repoId: string) => this.repoStore.getRunHistory(repoId),
      getHistoricState: (repoId: string, runId: string) => this.repoStore.getHistoricState(repoId, runId),
    };
    await startDashboard(stateProvider, approvalCallbacks, this.options.port);

    // Open browser
    const dashboardUrl = `http://127.0.0.1:${this.options.port}`;
    execFile('open', [dashboardUrl]);
    log.info(`Dashboard: ${dashboardUrl}`);
    log.info('Dashboard auth token: ' + dashboardAuthToken);

    // Step 5: Execute runs sequentially
    const startIndex = this.options.startRun !== undefined
      ? gameplan.runs.findIndex((r) => r.number === this.options.startRun)
      : 0;

    if (startIndex === -1) {
      log.error(`Run ${this.options.startRun} not found in gameplan`);
      return;
    }

    // Group parallel runs together
    const runGroups = this.groupParallelRuns(gameplan);

    for (let gi = 0; gi < runGroups.length; gi++) {
      const group = runGroups[gi]!;

      // Skip groups before startRun
      const groupRunNumbers = group.map((r) => r.number);
      if (this.options.startRun !== undefined && !groupRunNumbers.some((n) => n >= this.options.startRun!)) {
        continue;
      }

      if (group.length === 1) {
        await this.executeRun(group[0]!.number);
      } else {
        // Parallel runs
        log.info(`Executing ${group.length} parallel runs: ${groupRunNumbers.join(', ')}`);
        await Promise.all(group.map((run) => this.executeRun(run.number)));
      }
    }

    // Step 6: Done
    const state = this.store.getState();
    state.completedAt = Date.now();
    await this.store.persist(this.options.projectDir);
    await this.store.persistToHistory(this.options.projectDir);

    const elapsed = ((state.completedAt - state.startedAt) / 1000 / 60).toFixed(1);
    log.success(`Gameplan complete! ${elapsed} minutes, $${state.totalCostUsd.toFixed(2)} total`);
    log.info('Dashboard still running — Ctrl+C to exit');
  }

  private async executeRun(runNumber: number): Promise<void> {
    const manager = this.runManagers.get(runNumber);
    if (!manager) {
      log.error(`No RunManager for run ${runNumber}`);
      return;
    }

    const state = this.store.getState();
    state.currentRunNumber = runNumber;

    log.run(runNumber, '--- Starting ---');

    // Plan phase
    if (!this.options.skipPlan) {
      await manager.planAll();

      // Auto-approve or wait for dashboard approval
      if (this.options.autoApprove || this.settingsStore.getSettings().autoApprovePlans) {
        manager.approveAll();
      } else {
        await manager.waitForApproval();
      }
    } else {
      // Skip plan: approve all directly
      manager.approveAll();
    }

    // Execute phase
    await manager.executeAll();

    // Merge phase
    const mergeOk = await manager.runMergeAgent();

    // Pause phase
    const pauseInput = await manager.handlePause();
    if (pauseInput !== null) {
      log.run(runNumber, `User decision: ${pauseInput}`);
    }

    if (mergeOk) {
      manager.markComplete();
    } else {
      manager.markFailed();
    }

    // Persist after each run
    await this.store.persist(this.options.projectDir);
  }

  private createApprovalCallbacks(): ApprovalCallbacks {
    return {
      onApproveAgent: (id: string) => {
        // Find which run this agent belongs to
        for (const [, manager] of this.runManagers) {
          try {
            manager.approveAgent(id);
            return;
          } catch {
            // Agent not in this run, try next
          }
        }
      },

      onRejectAgent: (id: string, feedback?: string) => {
        for (const [, manager] of this.runManagers) {
          try {
            manager.rejectAgent(id, feedback);
            return;
          } catch {
            // Agent not in this run, try next
          }
        }
      },

      onApproveRun: (run: number) => {
        const manager = this.runManagers.get(run);
        if (manager) {
          manager.approveAll();
        }
      },

      onPauseContinue: (run: number, input: string) => {
        const manager = this.runManagers.get(run);
        if (manager) {
          manager.submitPauseInput(input);
        }
      },

      onStopAgent: (id: string) => {
        for (const [, manager] of this.runManagers) {
          const stopped = manager.stopAgent(id);
          if (stopped) return true;
        }
        return false;
      },

      onStopAll: () => {
        for (const [, manager] of this.runManagers) {
          manager.stopAll();
        }
      },

      onSendMessage: (id: string, message: string) => {
        for (const [, manager] of this.runManagers) {
          const sent = manager.sendMessage(id, message);
          if (sent) return true;
        }
        return false;
      },

      onAnswerQuestion: (id: string, answers: Record<string, string>) => {
        for (const [, manager] of this.runManagers) {
          const answered = manager.answerQuestion(id, answers);
          if (answered) return true;
        }
        return false;
      },

      onSettingsUpdate: (partial: Partial<DashboardSettings>) => {
        return this.settingsStore.updateSettings(partial);
      },

      onRegisterRepo: (name: string, path: string) => {
        return this.repoStore.registerRepo(name, path);
      },

      onRemoveRepo: (id: string) => {
        this.repoStore.removeRepo(id);
      },

      onActivateRepo: (id: string) => {
        this.repoStore.setActiveRepo(id);
      },
    };
  }

  /**
   * Group runs that should execute in parallel (e.g., Run 0 parallel with Run 1).
   */
  private groupParallelRuns(gameplan: GamePlan): Array<typeof gameplan.runs> {
    const groups: Array<typeof gameplan.runs> = [];
    const assigned = new Set<number>();

    for (const run of gameplan.runs) {
      if (assigned.has(run.number)) continue;

      const group = [run];
      assigned.add(run.number);

      // Check if any other run is parallel with this one
      if (run.parallelWith !== undefined && !assigned.has(run.parallelWith)) {
        const parallel = gameplan.runs.find((r) => r.number === run.parallelWith);
        if (parallel) {
          group.push(parallel);
          assigned.add(parallel.number);
        }
      }

      // Also check if other runs reference this run as parallel
      for (const other of gameplan.runs) {
        if (!assigned.has(other.number) && other.parallelWith === run.number) {
          group.push(other);
          assigned.add(other.number);
        }
      }

      groups.push(group);
    }

    return groups;
  }

  private printGameplanSummary(gameplan: GamePlan): void {
    console.log(`\nGameplan: ${gameplan.title}`);
    console.log(`Generated: ${gameplan.generated}`);
    console.log(`Runs: ${gameplan.overview.totalRuns} | Agents: ${gameplan.overview.totalAgents}`);
    console.log(`Parallelism: ${gameplan.overview.estimatedParallelism}`);
    console.log(`Dependencies: ${gameplan.overview.keyDependencies}\n`);

    for (const run of gameplan.runs) {
      const worktreeTag = run.useWorktrees ? ' [worktrees]' : '';
      const parallelTag = run.parallelWith !== undefined ? ` [parallel with Run ${run.parallelWith}]` : '';
      console.log(`  Run ${run.number}: ${run.title}${worktreeTag}${parallelTag}`);
      console.log(`    Prerequisite: ${run.prerequisite}`);

      for (const agent of run.agents) {
        const teamTag = agent.useTeam ? ' [/team]' : '';
        const branchTag = agent.worktreeBranch ? ` -> ${agent.worktreeBranch}` : '';
        console.log(`    Agent ${agent.id}: ${agent.name}${teamTag}${branchTag}`);
        console.log(`      Service: ${agent.service} | Files: ${agent.keyFiles.join(', ') || 'N/A'}`);
        console.log(`      Prompt: ${agent.prompt.length} chars`);
      }

      if (run.mergeAgent) {
        console.log(`    Merge Agent ${run.mergeAgent.id}: ${run.mergeAgent.name}`);
      }

      if (run.pause) {
        console.log(`    PAUSE: ${run.pause.description}`);
      }

      console.log();
    }

    if (gameplan.postCompletionChecklist.length > 0) {
      console.log('  Post-Completion Checklist:');
      for (const item of gameplan.postCompletionChecklist) {
        console.log(`    ${item}`);
      }
    }
  }
}
