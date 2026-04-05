import { AgentRunner, type AgentRunnerOptions } from './agent-runner.js';
import { MacOSTerminal } from '../terminal/macos-terminal.js';
import { StateStore } from '../state/store.js';
import { log } from '../utils/logger.js';
import type { Run } from '../parser/types.js';
import type { SettingsStore } from '../state/settings-store.js';

export class RunManager {
  private store: StateStore;
  private agentRunner: AgentRunner;
  private run: Run;
  private settingsStore: SettingsStore;

  // Resolvers for approval/pause — set by the orchestrator via callbacks
  private approvalResolvers: Map<string, () => void> = new Map();
  private runApprovalResolver: (() => void) | null = null;
  private pauseResolver: ((input: string) => void) | null = null;

  constructor(store: StateStore, terminal: MacOSTerminal, run: Run, options: AgentRunnerOptions, settingsStore: SettingsStore) {
    this.store = store;
    this.agentRunner = new AgentRunner(store, terminal, options);
    this.run = run;
    this.settingsStore = settingsStore;
  }

  /**
   * Run the plan phase for all agents in this run (in parallel).
   */
  async planAll(): Promise<void> {
    log.run(this.run.number, `Planning ${this.run.agents.length} agent(s)...`);
    this.store.updateRun(this.run.number, { phase: 'planning' });

    const results = await Promise.all(
      this.run.agents.map((agent) => this.agentRunner.runPlanPhase(agent)),
    );

    const allSucceeded = results.every(Boolean);
    if (!allSucceeded) {
      log.run(this.run.number, 'Some agents failed planning');
    }

    this.store.updateRun(this.run.number, { phase: 'reviewing' });
    log.run(this.run.number, 'All plans ready — waiting for approval in dashboard');
  }

  /**
   * Wait for all agents in this run to be approved via the dashboard.
   * Returns a promise that resolves when all agents are approved.
   */
  async waitForApproval(): Promise<void> {
    return new Promise<void>((resolve) => {
      this.runApprovalResolver = resolve;

      // Also check if all agents are already approved
      this.checkAllApproved();
    });
  }

  /**
   * Called by the orchestrator when an individual agent is approved.
   */
  approveAgent(agentId: string): void {
    this.store.updateAgent(agentId, { phase: 'plan_approved' });
    log.agent(agentId, 'Plan approved');

    const resolver = this.approvalResolvers.get(agentId);
    if (resolver) {
      resolver();
      this.approvalResolvers.delete(agentId);
    }

    this.checkAllApproved();
  }

  /**
   * Called by the orchestrator when a full run is approved.
   */
  approveAll(): void {
    const runState = this.store.getRunState(this.run.number);
    for (const agent of runState.agents) {
      if (agent.phase === 'plan_ready') {
        this.store.updateAgent(agent.agentId, { phase: 'plan_approved' });
        log.agent(agent.agentId, 'Plan approved');
      }
    }
    this.checkAllApproved();
  }

  /**
   * Approve only agents currently in plan_ready phase.
   * Used by the reactive settings listener when autoApprovePlans is toggled on.
   */
  approveAllReady(): void {
    const runState = this.store.getRunState(this.run.number);
    for (const agent of runState.agents) {
      if (agent.phase === 'plan_ready') {
        this.store.updateAgent(agent.agentId, { phase: 'plan_approved' });
        log.agent(agent.agentId, 'Plan auto-approved (settings change)');
      }
    }
    this.checkAllApproved();
  }

  /**
   * Called by the orchestrator when an agent plan is rejected.
   */
  rejectAgent(agentId: string, _feedback?: string): void {
    this.store.updateAgent(agentId, { phase: 'plan_rejected' });
    log.agent(agentId, 'Plan rejected');
  }

  /**
   * Execute all approved agents in parallel (opens Terminal tabs).
   */
  async executeAll(): Promise<void> {
    log.run(this.run.number, 'Starting execution...');
    this.store.updateRun(this.run.number, { phase: 'executing' });

    const runState = this.store.getRunState(this.run.number);
    const approvedAgents = this.run.agents.filter((_agent, i) => {
      return runState.agents[i]?.phase === 'plan_approved';
    });

    // Open Terminal tabs for all approved agents
    for (const agent of approvedAgents) {
      await this.agentRunner.runExecutePhase(agent);
      // Small delay between tab opens to avoid overwhelming Terminal.app
      await new Promise((r) => setTimeout(r, 500));
    }

    // Wait for all agents to complete
    log.run(this.run.number, `Waiting for ${approvedAgents.length} agent(s) to complete...`);
    const results = await Promise.all(
      approvedAgents.map((agent) => this.agentRunner.waitForCompletion(agent.id)),
    );

    const allSucceeded = results.every(Boolean);
    if (allSucceeded) {
      log.run(this.run.number, 'All agents completed successfully');
    } else {
      log.run(this.run.number, 'Some agents failed during execution');
    }
  }

  /**
   * Run the merge agent (if this run has one).
   */
  async runMergeAgent(): Promise<boolean> {
    if (!this.run.mergeAgent) return true;

    log.run(this.run.number, `Running merge agent: ${this.run.mergeAgent.name}`);
    this.store.updateRun(this.run.number, { phase: 'merging' });

    await this.agentRunner.runDirectExecution(this.run.mergeAgent);
    return this.agentRunner.waitForCompletion(this.run.mergeAgent.id);
  }

  /**
   * Handle a pause directive. Blocks until the user provides input,
   * unless autoContinuePauses is enabled and the pause does not require input.
   */
  async handlePause(): Promise<string | null> {
    if (!this.run.pause) return null;

    log.run(this.run.number, `PAUSE: ${this.run.pause.description}`);
    this.store.updateRun(this.run.number, { phase: 'paused' });

    const settings = this.settingsStore.getSettings();
    if (settings.autoContinuePauses && !this.run.pause.requiresInput) {
      log.run(this.run.number, `Auto-continuing pause with: ${settings.defaultPauseResponse}`);
      this.submitPauseInput(settings.defaultPauseResponse);
      return settings.defaultPauseResponse;
    }

    return new Promise<string>((resolve) => {
      this.pauseResolver = resolve;
    });
  }

  /**
   * Called by the orchestrator when the user submits pause input.
   */
  submitPauseInput(input: string): void {
    const runState = this.store.getRunState(this.run.number);
    if (runState.pause) {
      this.store.updateRun(this.run.number, {
        pause: { ...runState.pause, userInput: input },
      });
    }

    if (this.pauseResolver) {
      this.pauseResolver(input);
      this.pauseResolver = null;
    }
  }

  /**
   * Complete the run.
   */
  markComplete(): void {
    this.store.updateRun(this.run.number, { phase: 'completed' });
    log.run(this.run.number, 'Run complete');
  }

  markFailed(): void {
    this.store.updateRun(this.run.number, { phase: 'failed' });
    log.run(this.run.number, 'Run failed');
  }

  /**
   * Stop a single agent by delegating to the AgentRunner.
   */
  stopAgent(agentId: string): boolean {
    return this.agentRunner.stopAgent(agentId);
  }

  /**
   * Send a human-in-the-loop message to a running agent.
   */
  sendMessage(agentId: string, message: string): boolean {
    return this.agentRunner.sendMessage(agentId, message);
  }

  answerQuestion(agentId: string, answers: Record<string, string>): boolean {
    return this.agentRunner.answerQuestion(agentId, answers);
  }

  /**
   * Stop all running agents in this run (including merge agent).
   */
  stopAll(): void {
    const runState = this.store.getRunState(this.run.number);
    for (const agent of runState.agents) {
      if (agent.phase === 'planning' || agent.phase === 'executing') {
        this.agentRunner.stopAgent(agent.agentId);
      }
    }
    if (runState.mergeAgent && (runState.mergeAgent.phase === 'planning' || runState.mergeAgent.phase === 'executing')) {
      this.agentRunner.stopAgent(runState.mergeAgent.agentId);
    }
  }

  private checkAllApproved(): void {
    const runState = this.store.getRunState(this.run.number);
    const allApproved = runState.agents.every(
      (a) => a.phase === 'plan_approved' || a.phase === 'plan_rejected' || a.phase === 'failed',
    );

    if (allApproved && this.runApprovalResolver) {
      this.runApprovalResolver();
      this.runApprovalResolver = null;
    }
  }
}
