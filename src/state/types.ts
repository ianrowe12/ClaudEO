export type AgentPhase =
  | 'pending'
  | 'planning'
  | 'waiting_input'
  | 'plan_ready'
  | 'plan_approved'
  | 'plan_rejected'
  | 'executing'
  | 'completed'
  | 'failed';

export type RunPhase =
  | 'pending'
  | 'planning'
  | 'reviewing'
  | 'executing'
  | 'merging'
  | 'paused'
  | 'completed'
  | 'failed';

export interface AgentState {
  agentId: string;
  name: string;
  phase: AgentPhase;
  sessionId: string | null;
  planText: string | null;
  planCostUsd: number;
  executeCostUsd: number;
  startedAt: number | null;
  completedAt: number | null;
  error: string | null;
  exitCode: number | null;
  useTeam: boolean;
  isMergeAgent: boolean;
  model: string | null;
  pendingQuestion: {
    toolUseId: string;
    questions: Array<{
      question: string;
      options: Array<{ label: string; description: string }>;
      recommended?: string;
    }>;
  } | null;
}

export interface RunState {
  runNumber: number;
  title: string;
  phase: RunPhase;
  agents: AgentState[];
  mergeAgent: AgentState | null;
  pause: { description: string; userInput: string | null } | null;
}

export interface GamePlanState {
  id: string;
  gameplanPath: string;
  gameplanTitle: string;
  projectDir: string;
  currentRunNumber: number;
  runs: RunState[];
  totalCostUsd: number;
  startedAt: number;
  completedAt: number | null;
}

export interface SSEEvent {
  type: 'state_update' | 'plan_ready' | 'agent_complete' | 'run_complete' | 'pause' | 'error' | 'settings_update';
  data: unknown;
}
