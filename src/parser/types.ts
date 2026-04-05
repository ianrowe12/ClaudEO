export interface GamePlan {
  title: string;
  generated: string;
  overview: {
    totalRuns: number;
    totalAgents: number;
    estimatedParallelism: string;
    keyDependencies: string;
  };
  dependencyGraph: string;
  runs: Run[];
  postCompletionChecklist: string[];
}

export interface Run {
  number: number;
  title: string;
  prerequisite: string;
  parallelWith?: number;
  agentCount: number;
  useWorktrees: boolean;
  whyParallel?: string;
  agents: Agent[];
  mergeAgent?: Agent;
  pause?: PauseDirective;
}

export interface Agent {
  id: string;
  name: string;
  service: string;
  keyFiles: string[];
  worktreeBranch: string | null;
  useTeam: boolean;
  prompt: string;
  isMergeAgent: boolean;
}

export interface PauseDirective {
  description: string;
  userInputPlaceholders: string[];
  requiresInput: boolean;
}
