#!/usr/bin/env node

import { Command } from 'commander';
import path from 'node:path';
import { Orchestrator } from './orchestrator/orchestrator.js';
import { log } from './utils/logger.js';

const program = new Command();

program
  .name('claudio')
  .description('Claudio — the executive officer that manages your Claude Code agents')
  .version('0.1.0');

program
  .command('run')
  .description('Execute a gameplan file')
  .argument('<gameplan>', 'Path to GAMEPLAN.md file')
  .option('--project-dir <path>', 'Target project directory (default: directory containing gameplan)')
  .option('--port <number>', 'Dashboard port', '3141')
  .option('--budget <usd>', 'Max budget per agent in USD')
  .option('--model <model>', 'Override model for all agents (e.g., sonnet, opus)')
  .option('--skip-plan', 'Skip plan phase, go straight to execution', false)
  .option('--auto-approve', 'Auto-approve all plans (no review step)', false)
  .option('--start-run <number>', 'Resume from a specific run number')
  .option('--dry-run', 'Parse and display structure only, don\'t execute', false)
  .action(async (gameplanArg: string, opts: {
    projectDir?: string;
    port: string;
    budget?: string;
    model?: string;
    skipPlan: boolean;
    autoApprove: boolean;
    startRun?: string;
    dryRun: boolean;
  }) => {
    try {
      const gameplanPath = path.resolve(gameplanArg);
      const projectDir = opts.projectDir
        ? path.resolve(opts.projectDir)
        : path.dirname(gameplanPath);

      const orchestrator = new Orchestrator({
        gameplanPath,
        projectDir,
        port: parseInt(opts.port, 10),
        model: opts.model,
        budget: opts.budget ? parseFloat(opts.budget) : undefined,
        skipPlan: opts.skipPlan,
        autoApprove: opts.autoApprove,
        startRun: opts.startRun ? parseInt(opts.startRun, 10) : undefined,
        dryRun: opts.dryRun,
      });

      await orchestrator.run();
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      log.error(message);
      process.exit(1);
    }
  });

program.parse();
