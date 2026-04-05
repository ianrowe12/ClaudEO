export interface DashboardSettings {
  budgetCap: {
    enabled: boolean;
    amountUsd: number;
  };
  autoApprovePlans: boolean;
  autoContinuePauses: boolean;
  autoSelectRecommended: boolean;
  defaultPauseResponse: string;
}

export interface SettingsLocks {
  budgetCap?: boolean;
  autoApprovePlans?: boolean;
}

export interface SettingsResponse {
  settings: DashboardSettings;
  locks: SettingsLocks;
}

export const DEFAULT_SETTINGS: DashboardSettings = {
  budgetCap: { enabled: false, amountUsd: 5.0 },
  autoApprovePlans: false,
  autoContinuePauses: false,
  autoSelectRecommended: false,
  defaultPauseResponse: 'continue',
};
