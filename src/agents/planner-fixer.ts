import type { CheckpointStore, NightCheckpoint } from '../checkpoint.js';
import type { NightJanitorConfig } from '../config.js';
import type { CheckoutManager, GitHubClient } from '../github.js';
import type { RunLogger } from '../logger.js';
import type { SonarIssue } from '../sonarqube.js';
import { createTirionSubagentProfile, runTirionFix } from './tirion-runner.js';

export interface PlannerFixerDeps {
  readonly config: NightJanitorConfig;
  readonly logger: RunLogger;
  readonly checkpoints: CheckpointStore;
  readonly github: GitHubClient;
  readonly checkout: CheckoutManager;
}

export function issueBranchName(issueKey: string): string {
  const safe = issueKey.replace(/[^a-zA-Z0-9_-]/g, '-').slice(0, 60);
  return `night-janitor/${safe}`;
}

export async function runPlannerFixer(
  deps: PlannerFixerDeps,
  checkpoint: NightCheckpoint,
  issue: SonarIssue,
): Promise<{ checkpoint: NightCheckpoint; prNumber?: number }> {
  const { config, logger, checkpoints, github, checkout } = deps;
  const branch = issueBranchName(issue.key);
  const prevAttempts = checkpoint.attemptsByIssue[issue.key]?.attempts ?? 0;

  let nextCheckpoint = checkpoints.save({
    ...checkpoint,
    currentPhase: 'planning_fixing',
    activeIssueKey: issue.key,
  });
  checkpoints.recordEvent({
    runId: nextCheckpoint.runId,
    step: 'planner_fixer_start',
    issueKey: issue.key,
    payload: { branch, attempt: prevAttempts + 1, dryRun: config.dryRun },
  });

  // Idempotency: if a PR is already open for this issue branch, reuse it.
  const existingPr = await github.findOpenPrForBranch(branch);
  if (existingPr) {
    logger.info('pr_exists', `Reusing existing PR #${existingPr.number} for ${issue.key}`, {
      prNumber: existingPr.number,
      branch,
    });
    nextCheckpoint = checkpoints.save({
      ...nextCheckpoint,
      attemptsByIssue: {
        ...nextCheckpoint.attemptsByIssue,
        [issue.key]: {
          attempts: prevAttempts,
          lastAttemptAt: new Date().toISOString(),
          lastOutcome: 'pr_opened',
          prNumber: existingPr.number,
          branch,
        },
      },
    });
    return { checkpoint: nextCheckpoint, prNumber: existingPr.number };
  }

  if (config.dryRun) {
    logger.info('dry_run_plan', `DRY_RUN: would fix ${issue.key} on branch ${branch} and open PR`, {
      issueKey: issue.key,
      rule: issue.rule,
      effortMinutes: issue.effortMinutes,
    });
    nextCheckpoint = checkpoints.save({
      ...nextCheckpoint,
      attemptsByIssue: {
        ...nextCheckpoint.attemptsByIssue,
        [issue.key]: {
          attempts: prevAttempts + 1,
          lastAttemptAt: new Date().toISOString(),
          lastOutcome: 'dry_run',
          branch,
        },
      },
    });
    return { checkpoint: nextCheckpoint };
  }

  const repoDir = await checkout.ensureCheckout();
  createTirionSubagentProfile(config.tirionBin, repoDir);
  await checkout.createIssueBranch(branch);

  const tirionResult = await runTirionFix(config.tirionBin, repoDir, issue);
  logger.info('tirion_finished', `Tirion finished ${issue.key} with ${tirionResult.status}`, {
    exitCode: tirionResult.exitCode,
  });

  if (tirionResult.status !== 'success') {
    nextCheckpoint = checkpoints.save({
      ...nextCheckpoint,
      attemptsByIssue: {
        ...nextCheckpoint.attemptsByIssue,
        [issue.key]: {
          attempts: prevAttempts + 1,
          lastAttemptAt: new Date().toISOString(),
          lastOutcome: 'failed',
          branch,
        },
      },
    });
    return { checkpoint: nextCheckpoint };
  }

  const changed = await checkout.hasChanges();
  const testResult = changed ? await checkout.runTests() : { passed: false, output: 'No changes made' };
  if (!changed || !testResult.passed) {
    logger.warn('fix_rejected', `Skipping PR for ${issue.key}: changed=${changed}, testsPassed=${testResult.passed}`);
    nextCheckpoint = checkpoints.save({
      ...nextCheckpoint,
      attemptsByIssue: {
        ...nextCheckpoint.attemptsByIssue,
        [issue.key]: {
          attempts: prevAttempts + 1,
          lastAttemptAt: new Date().toISOString(),
          lastOutcome: 'failed',
          branch,
        },
      },
    });
    return { checkpoint: nextCheckpoint };
  }

  await checkout.commitAndPush(branch, `Fix SonarQube ${issue.rule} (${issue.key})`);
  const { pr } = await github.openPullRequest({
    title: `Fix SonarQube ${issue.rule}: ${issue.message.slice(0, 60)}`,
    body: `Resolves SonarQube issue \`${issue.key}\` (\`${issue.rule}\`, ${issue.severity}).\n\nComponent: \`${issue.component}\``,
    headBranch: branch,
  });

  logger.info('pr_opened', `Opened PR #${pr.number} for ${issue.key}`, { prNumber: pr.number, url: pr.url });
  checkpoints.recordEvent({
    runId: nextCheckpoint.runId,
    step: 'planner_fixer_pr_opened',
    issueKey: issue.key,
    payload: { prNumber: pr.number, branch },
  });

  nextCheckpoint = checkpoints.save({
    ...nextCheckpoint,
    attemptsByIssue: {
      ...nextCheckpoint.attemptsByIssue,
      [issue.key]: {
        attempts: prevAttempts + 1,
        lastAttemptAt: new Date().toISOString(),
        lastOutcome: 'pr_opened',
        prNumber: pr.number,
        branch,
      },
    },
  });

  return { checkpoint: nextCheckpoint, prNumber: pr.number };
}
