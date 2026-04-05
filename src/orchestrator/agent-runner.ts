import path from 'node:path';
import { mkdir } from 'node:fs/promises';
import {
  runPlanMode,
  spawnStreamingExecution,
  sendMessageToAgent,
  respondToQuestion,
  type ManagedProcess,
  type AgentQuestion,
} from '../claude/claude-cli.js';
import { MacOSTerminal } from '../terminal/macos-terminal.js';
import { StateStore } from '../state/store.js';
import { log } from '../utils/logger.js';
import type { Agent } from '../parser/types.js';
import type { SettingsStore } from '../state/settings-store.js';

export interface AgentRunnerOptions {
  projectDir: string;
  model?: string;
  budget?: number;
  skipPlan?: boolean;
  settingsStore?: SettingsStore;
}

export class AgentRunner {
  private store: StateStore;
  private terminal: MacOSTerminal;
  private options: AgentRunnerOptions;
  private managedProcesses: Map<string, ManagedProcess> = new Map();

  constructor(store: StateStore, terminal: MacOSTerminal, options: AgentRunnerOptions) {
    this.store = store;
    this.terminal = terminal;
    this.options = options;
  }

  /**
   * Run the plan phase for an agent. Uses streaming so we can detect
   * and respond to AskUserQuestion during planning.
   */
  async runPlanPhase(agent: Agent): Promise<boolean> {
    log.agent(agent.id, `Starting plan phase: ${agent.name}`);

    this.store.updateAgent(agent.id, {
      phase: 'planning',
      startedAt: Date.now(),
    });

    const settings = this.options.settingsStore?.getSettings();
    const budget = this.options.budget ?? (settings?.budgetCap.enabled ? settings.budgetCap.amountUsd : undefined);

    const result = await runPlanMode(
      agent.prompt,
      {
        projectDir: this.options.projectDir,
        model: this.options.model,
        budget,
      },
      // Question handler for plan phase
      (question) => {
        question.agentId = agent.id;
        this.handleQuestion(agent.id, question);
      },
    );

    if (!result.success) {
      log.agent(agent.id, `Plan failed: ${result.error}`);
      this.store.updateAgent(agent.id, {
        phase: 'failed',
        sessionId: result.sessionId,
        error: result.error ?? 'Plan mode failed',
        planCostUsd: result.costUsd,
      });
      return false;
    }

    log.agent(agent.id, `Plan ready ($${result.costUsd.toFixed(4)})${result.model ? ` [${result.model}]` : ''}`);
    this.store.updateAgent(agent.id, {
      phase: 'plan_ready',
      sessionId: result.sessionId,
      planText: result.planText,
      planCostUsd: result.costUsd,
      model: result.model ?? null,
      pendingQuestion: null,
    });

    return true;
  }

  /**
   * Run the execute phase. Spawns claude as a managed child process,
   * pipes output to a log file, opens a Terminal tab for monitoring.
   */
  async runExecutePhase(agent: Agent): Promise<void> {
    const agentState = this.store.getAgentState(agent.id);

    if (!agentState.sessionId) {
      throw new Error(`Agent ${agent.id} has no session ID — was plan phase run?`);
    }

    log.agent(agent.id, `Starting execution (managed process)`);

    this.store.updateAgent(agent.id, {
      phase: 'executing',
      startedAt: Date.now(),
    });

    // Generate wrapper script for manual-resume fallback
    const statusDir = path.join(this.options.projectDir, '.claudio', 'status');
    const scriptDir = path.join(this.options.projectDir, '.claudio', 'scripts');
    const scriptPath = path.join(scriptDir, `agent-${agent.id}.sh`);

    await MacOSTerminal.writeWrapperScript(scriptPath, {
      agentId: agent.id,
      agentName: agent.name,
      sessionId: agentState.sessionId,
      projectDir: this.options.projectDir,
      statusDir,
    });

    // Spawn managed process
    const logDir = path.join(this.options.projectDir, '.claudio', 'logs');
    await mkdir(logDir, { recursive: true });
    const logPath = path.join(logDir, `agent-${agent.id}.log`);

    const managed = spawnStreamingExecution(
      agentState.sessionId,
      this.options.projectDir,
      logPath,
    );
    this.managedProcesses.set(agent.id, managed);

    // Wire up question handler for execution phase
    managed.onQuestion = (question) => {
      question.agentId = agent.id;
      this.handleQuestion(agent.id, question);
    };

    // Open Terminal tab
    const tabTitle = `Agent ${agent.id}: ${agent.name}`;
    await this.terminal.openLogTab(tabTitle, logPath);

    // Listen for process exit
    managed.process.on('close', (code) => {
      const currentState = this.store.getAgentState(agent.id);
      if (currentState.phase === 'executing' || currentState.phase === 'waiting_input') {
        const exitCode = code ?? 1;
        const phase = exitCode === 0 ? 'completed' as const : 'failed' as const;

        this.store.updateAgent(agent.id, {
          phase,
          exitCode,
          completedAt: Date.now(),
          error: exitCode !== 0 ? `Exited with code ${exitCode}` : null,
          pendingQuestion: null,
        });

        if (exitCode === 0) {
          log.agent(agent.id, 'Completed successfully');
        } else {
          log.agent(agent.id, `Failed with exit code ${exitCode}`);
        }
      }
      this.managedProcesses.delete(agent.id);
    });
  }

  /**
   * Run an agent without a separate plan phase (merge agents, --skip-plan).
   */
  async runDirectExecution(agent: Agent): Promise<void> {
    log.agent(agent.id, `Starting direct execution: ${agent.name}`);

    this.store.updateAgent(agent.id, {
      phase: 'executing',
      startedAt: Date.now(),
    });

    const result = await runPlanMode(agent.prompt, {
      projectDir: this.options.projectDir,
      model: this.options.model,
      budget: this.options.budget,
    });

    if (!result.success) {
      this.store.updateAgent(agent.id, {
        phase: 'failed',
        error: result.error ?? 'Direct execution plan failed',
        planCostUsd: result.costUsd,
      });
      return;
    }

    this.store.updateAgent(agent.id, {
      sessionId: result.sessionId,
      planCostUsd: result.costUsd,
    });

    const statusDir = path.join(this.options.projectDir, '.claudio', 'status');
    const scriptDir = path.join(this.options.projectDir, '.claudio', 'scripts');
    const scriptPath = path.join(scriptDir, `agent-${agent.id}.sh`);

    await MacOSTerminal.writeWrapperScript(scriptPath, {
      agentId: agent.id,
      agentName: agent.name,
      sessionId: result.sessionId,
      projectDir: this.options.projectDir,
      statusDir,
    });

    const logDir = path.join(this.options.projectDir, '.claudio', 'logs');
    await mkdir(logDir, { recursive: true });
    const logPath = path.join(logDir, `agent-${agent.id}.log`);

    const managed = spawnStreamingExecution(
      result.sessionId,
      this.options.projectDir,
      logPath,
    );
    this.managedProcesses.set(agent.id, managed);

    managed.onQuestion = (question) => {
      question.agentId = agent.id;
      this.handleQuestion(agent.id, question);
    };

    const tabTitle = `Agent ${agent.id}: ${agent.name}`;
    await this.terminal.openLogTab(tabTitle, logPath);

    managed.process.on('close', (code) => {
      const currentState = this.store.getAgentState(agent.id);
      if (currentState.phase === 'executing' || currentState.phase === 'waiting_input') {
        const exitCode = code ?? 1;
        const phase = exitCode === 0 ? 'completed' as const : 'failed' as const;

        this.store.updateAgent(agent.id, {
          phase,
          exitCode,
          completedAt: Date.now(),
          error: exitCode !== 0 ? `Exited with code ${exitCode}` : null,
          pendingQuestion: null,
        });

        if (exitCode === 0) {
          log.agent(agent.id, 'Completed successfully');
        } else {
          log.agent(agent.id, `Failed with exit code ${exitCode}`);
        }
      }
      this.managedProcesses.delete(agent.id);
    });
  }

  /**
   * Handle a question from Claude (AskUserQuestion tool).
   * If autoSelectRecommended is on, auto-answer. Otherwise, surface in dashboard.
   */
  private handleQuestion(agentId: string, question: AgentQuestion): void {
    const settings = this.options.settingsStore?.getSettings();

    if (settings?.autoSelectRecommended) {
      // Auto-select the recommended option for each question
      const answers: Record<string, string> = {};
      for (const q of question.questions) {
        answers[q.question] = q.recommended ?? q.options[0]?.label ?? '';
      }

      log.agent(agentId, `Auto-selecting recommended: ${Object.values(answers).join(', ')}`);

      const managed = this.managedProcesses.get(agentId);
      if (managed) {
        respondToQuestion(managed, question.toolUseId, answers);
      }
      return;
    }

    // Surface in dashboard for user to answer
    log.agent(agentId, `Question from Claude: ${question.questions.map(q => q.question).join('; ')}`);

    this.store.updateAgent(agentId, {
      phase: 'waiting_input',
      pendingQuestion: {
        toolUseId: question.toolUseId,
        questions: question.questions,
      },
    });
  }

  /**
   * Respond to a pending question from the dashboard.
   */
  answerQuestion(agentId: string, answers: Record<string, string>): boolean {
    const managed = this.managedProcesses.get(agentId);
    const agentState = this.store.getAgentState(agentId);

    if (!managed || !agentState.pendingQuestion) return false;

    const sent = respondToQuestion(managed, agentState.pendingQuestion.toolUseId, answers);

    if (sent) {
      // Return to previous phase (planning or executing)
      const previousPhase = agentState.planText ? 'executing' : 'planning';
      this.store.updateAgent(agentId, {
        phase: previousPhase as 'planning' | 'executing',
        pendingQuestion: null,
      });
      log.agent(agentId, 'Question answered, resuming');
    }

    return sent;
  }

  /**
   * Wait for agent completion.
   */
  async waitForCompletion(agentId: string, pollIntervalMs = 3000): Promise<boolean> {
    const managed = this.managedProcesses.get(agentId);

    if (managed) {
      return new Promise<boolean>((resolve) => {
        managed.process.on('close', () => {
          const agentState = this.store.getAgentState(agentId);
          resolve(agentState.phase === 'completed');
        });

        if (managed.process.exitCode !== null) {
          const agentState = this.store.getAgentState(agentId);
          resolve(agentState.phase === 'completed');
        }
      });
    }

    // Fallback: poll status files
    const statusDir = path.join(this.options.projectDir, '.claudio', 'status');

    while (true) {
      const status = await MacOSTerminal.checkCompletionStatus(statusDir, agentId);

      if (status?.phase === 'completed') {
        const exitCode = status.exitCode ?? 0;
        const phase = exitCode === 0 ? 'completed' as const : 'failed' as const;

        this.store.updateAgent(agentId, {
          phase,
          exitCode,
          completedAt: status.completedAt ? status.completedAt * 1000 : Date.now(),
          error: exitCode !== 0 ? `Exited with code ${exitCode}` : null,
        });

        return exitCode === 0;
      }

      await new Promise((resolve) => setTimeout(resolve, pollIntervalMs));
    }
  }

  stopAgent(agentId: string): boolean {
    const managed = this.managedProcesses.get(agentId);
    if (!managed || managed.process.killed) return false;

    managed.process.kill('SIGTERM');
    this.store.updateAgent(agentId, {
      phase: 'failed',
      error: 'Stopped by user',
      completedAt: Date.now(),
      pendingQuestion: null,
    });
    this.managedProcesses.delete(agentId);
    log.agent(agentId, 'Stopped by user');
    return true;
  }

  sendMessage(agentId: string, message: string): boolean {
    const managed = this.managedProcesses.get(agentId);
    if (!managed) return false;

    const sent = sendMessageToAgent(managed, message);
    if (sent) {
      log.agent(agentId, `Message sent: ${message.substring(0, 80)}...`);
    }
    return sent;
  }
}
