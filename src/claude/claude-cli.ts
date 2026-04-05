import { spawn, type ChildProcess } from 'node:child_process';
import { createWriteStream, type WriteStream } from 'node:fs';
import { randomUUID } from 'node:crypto';
import { log } from '../utils/logger.js';

const CLAUDE_BIN = 'claude';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

export interface PlanModeOptions {
  sessionId?: string;
  projectDir: string;
  model?: string;
  budget?: number;
}

export interface PlanResult {
  sessionId: string;
  planText: string;
  costUsd: number;
  success: boolean;
  error?: string;
  model?: string;
}

export interface ManagedProcess {
  process: ChildProcess;
  sessionId: string;
  logPath: string;
  logStream: WriteStream | null;
  /** Callback invoked when Claude asks a question via AskUserQuestion */
  onQuestion: ((question: AgentQuestion) => void) | null;
}

export interface AgentQuestion {
  agentId: string;
  toolUseId: string;
  questions: Array<{
    question: string;
    options: Array<{ label: string; description: string }>;
    recommended?: string; // label of the recommended option
  }>;
}

// ---------------------------------------------------------------------------
// Core: spawn a Claude process with stream-json I/O (used for both plan & exec)
// ---------------------------------------------------------------------------

export function spawnClaudeStreaming(opts: {
  sessionId: string;
  projectDir: string;
  logPath: string;
  prompt: string;
  model?: string;
  budget?: number;
  resume?: boolean;
  appendSystemPrompt?: string;
}): ManagedProcess {
  const args = [
    '-p',
    '--dangerously-skip-permissions',
    '--output-format', 'stream-json',
    '--verbose',
  ];

  if (opts.resume) {
    args.push('--resume', opts.sessionId);
  } else {
    args.push('--session-id', opts.sessionId);
  }

  if (opts.model) args.push('--model', opts.model);
  if (opts.budget !== undefined) args.push('--max-budget-usd', String(opts.budget));
  if (opts.appendSystemPrompt) args.push('--append-system-prompt', opts.appendSystemPrompt);

  // Read prompt from stdin (Claude reads until EOF)
  args.push('-');

  const child = spawn(CLAUDE_BIN, args, {
    cwd: opts.projectDir,
    stdio: ['pipe', 'pipe', 'pipe'],
  });

  const logStream = createWriteStream(opts.logPath, { flags: 'a' });
  const managed: ManagedProcess = {
    process: child,
    sessionId: opts.sessionId,
    logPath: opts.logPath,
    logStream,
    onQuestion: null,
  };

  // Parse stream-json stdout
  child.stdout?.on('data', (chunk: Buffer) => {
    const lines = chunk.toString('utf-8').split('\n').filter(Boolean);
    for (const line of lines) {
      try {
        const event = JSON.parse(line) as Record<string, unknown>;
        handleStreamEvent(event, managed, logStream);
      } catch {
        logStream.write(line + '\n');
      }
    }
  });

  child.stderr?.on('data', (chunk: Buffer) => {
    logStream.write(`[stderr] ${chunk.toString('utf-8')}`);
  });

  // Send prompt via stdin and close (EOF triggers Claude to process)
  child.stdin?.write(opts.prompt);
  child.stdin?.end();

  log.info(`Spawned claude (session ${opts.sessionId}), log: ${opts.logPath}`);

  return managed;
}

function handleStreamEvent(
  event: Record<string, unknown>,
  managed: ManagedProcess,
  logStream: WriteStream,
): void {
  if (event.type === 'assistant' && event.message && typeof event.message === 'object') {
    const msg = event.message as Record<string, unknown>;
    if (Array.isArray(msg.content)) {
      for (const block of msg.content as Array<Record<string, unknown>>) {
        if (block.type === 'text' && typeof block.text === 'string') {
          logStream.write(block.text + '\n');
        } else if (block.type === 'tool_use' && typeof block.name === 'string') {
          logStream.write(`[Tool: ${block.name}]\n`);

          // Detect AskUserQuestion
          if (block.name === 'AskUserQuestion' && block.input && managed.onQuestion) {
            const input = block.input as Record<string, unknown>;
            const toolUseId = typeof block.id === 'string' ? block.id : '';
            parseAndEmitQuestion(input, toolUseId, managed);
          }
        }
      }
    }
  } else if (event.type === 'result') {
    const costRaw = event.total_cost_usd;
    const cost = typeof costRaw === 'number' ? costRaw.toFixed(4) : '?';
    logStream.write(`\n=== Completed (${String(event.subtype)}) — $${cost} ===\n`);
  }
}

function parseAndEmitQuestion(
  input: Record<string, unknown>,
  toolUseId: string,
  managed: ManagedProcess,
): void {
  if (!Array.isArray(input.questions)) return;

  const questions: AgentQuestion['questions'] = [];
  for (const q of input.questions as Array<Record<string, unknown>>) {
    const question = typeof q.question === 'string' ? q.question : '';
    const options: Array<{ label: string; description: string }> = [];
    let recommended: string | undefined;

    if (Array.isArray(q.options)) {
      for (const opt of q.options as Array<Record<string, unknown>>) {
        const label = typeof opt.label === 'string' ? opt.label : '';
        const desc = typeof opt.description === 'string' ? opt.description : '';
        options.push({ label, description: desc });
        if (label.includes('(Recommended)') || label.includes('(recommended)')) {
          recommended = label;
        }
      }
    }

    // If no option explicitly tagged, first option is typically recommended
    if (!recommended && options.length > 0) {
      recommended = options[0]!.label;
    }

    questions.push({ question, options, recommended });
  }

  if (questions.length > 0 && managed.onQuestion) {
    managed.onQuestion({ agentId: '', toolUseId, questions });
  }
}

// ---------------------------------------------------------------------------
// Send a response to AskUserQuestion via stream-json stdin
// ---------------------------------------------------------------------------

export function respondToQuestion(
  proc: ManagedProcess,
  toolUseId: string,
  answers: Record<string, string>,
): boolean {
  if (!proc.process.stdin || proc.process.killed || proc.process.stdin.destroyed) return false;

  // The stream-json input format for tool results
  const payload = JSON.stringify({
    type: 'tool_result',
    tool_use_id: toolUseId,
    result: JSON.stringify(answers),
  });

  try {
    proc.process.stdin.write(payload + '\n');
    proc.logStream?.write(`[User responded to question]\n`);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Send a free-form message to a running agent
// ---------------------------------------------------------------------------

export function sendMessageToAgent(proc: ManagedProcess, message: string): boolean {
  if (!proc.process.stdin || proc.process.killed || proc.process.stdin.destroyed) return false;

  const payload = JSON.stringify({
    type: 'user_message',
    message: { role: 'user', content: [{ type: 'text', text: message }] },
  });

  try {
    proc.process.stdin.write(payload + '\n');
    proc.logStream?.write(`[User message: ${message.substring(0, 80)}]\n`);
    return true;
  } catch {
    return false;
  }
}

// ---------------------------------------------------------------------------
// Plan mode — uses streaming but collects result into a PlanResult
// ---------------------------------------------------------------------------

const PLAN_SYSTEM_PROMPT = 'You are in PLANNING MODE. Read relevant files to understand the codebase, then output a detailed implementation plan describing exactly what files you will create or modify and what changes you will make. Do NOT create, modify, or delete any files. Do NOT use the Write, Edit, or Bash tools to make changes. Only use Read, Glob, and Grep to understand the code. Your entire response should be the plan text.';

export function runPlanMode(
  prompt: string,
  options: PlanModeOptions,
  onQuestion?: (q: AgentQuestion) => void,
): Promise<PlanResult> {
  const sessionId = options.sessionId ?? randomUUID();
  const logPath = '/dev/null'; // Plan mode doesn't need a visible log

  log.info(`Spawning ${CLAUDE_BIN} in plan mode (session ${sessionId})`);

  const managed = spawnClaudeStreaming({
    sessionId,
    projectDir: options.projectDir,
    logPath,
    prompt,
    model: options.model,
    budget: options.budget,
    resume: false,
    appendSystemPrompt: PLAN_SYSTEM_PROMPT,
  });

  if (onQuestion) {
    managed.onQuestion = onQuestion;
  }

  return new Promise<PlanResult>((resolve) => {
    let resultText = '';
    let costUsd = 0;
    let model: string | undefined;
    let success = false;

    // Collect the result from stream events
    managed.process.stdout?.on('data', (chunk: Buffer) => {
      const lines = chunk.toString('utf-8').split('\n').filter(Boolean);
      for (const line of lines) {
        try {
          const event = JSON.parse(line) as Record<string, unknown>;
          if (event.type === 'result') {
            resultText = typeof event.result === 'string' ? event.result : '';
            costUsd = typeof event.total_cost_usd === 'number' ? event.total_cost_usd : 0;
            model = typeof event.model === 'string' ? event.model : undefined;
            success = event.subtype === 'success';
          }
        } catch { /* ignore non-JSON */ }
      }
    });

    managed.process.on('error', (err) => {
      resolve({
        sessionId,
        planText: '',
        costUsd: 0,
        success: false,
        error: `Process error: ${err.message}`,
      });
    });

    managed.process.on('close', (code) => {
      if (success) {
        log.success(`Plan mode complete (session ${sessionId}), cost: $${costUsd.toFixed(4)}`);
        resolve({ sessionId, planText: resultText, costUsd, success: true, model });
      } else {
        const error = resultText || `Exited with code ${code ?? 'null'}`;
        log.error(`Plan mode failed (session ${sessionId}): ${error}`);
        resolve({ sessionId, planText: '', costUsd, success: false, error });
      }
    });
  });
}

// ---------------------------------------------------------------------------
// Resume execution — spawns a managed streaming process
// ---------------------------------------------------------------------------

export function spawnStreamingExecution(
  sessionId: string,
  projectDir: string,
  logPath: string,
  initialPrompt: string = 'The user has approved your plan. Execute it now.',
): ManagedProcess {
  return spawnClaudeStreaming({
    sessionId,
    projectDir,
    logPath,
    prompt: initialPrompt,
    resume: true,
  });
}

// ---------------------------------------------------------------------------
// Legacy helper
// ---------------------------------------------------------------------------

export function resumeExecution(sessionId: string, _projectDir: string): string {
  return `${CLAUDE_BIN} --dangerously-skip-permissions --resume ${sessionId}`;
}
