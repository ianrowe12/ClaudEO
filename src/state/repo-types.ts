export interface RepoEntry {
  id: string;
  name: string;
  path: string;
  addedAt: number;
  lastActiveAt: number;
}

export interface RunHistoryEntry {
  id: string;
  gameplanTitle: string;
  gameplanPath: string;
  startedAt: number;
  completedAt: number | null;
  totalCostUsd: number;
  agentCount: number;
  status: 'completed' | 'failed' | 'in_progress';
}

export interface RepoRegistry {
  repos: RepoEntry[];
  activeRepoId: string | null;
}
