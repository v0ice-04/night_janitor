import type { CheckpointStore, NightCheckpoint } from '../checkpoint.js';
import type { NightJanitorConfig } from '../config.js';
import type { GitHubClient } from '../github.js';
import type { RunLogger } from '../logger.js';
import type { SonarQubeClient } from '../sonarqube.js';

export interface VerifierDeps {
  readonly config: NightJanitorConfig;
  readonly logger: RunLogger;
  readonly checkpoints: CheckpointStore;
  readonly sonar: SonarQubeClient;
  readonly github: GitHubClient;
}

export async function runVerifier(
  deps: VerifierDeps,
  checkpoint: NightCheckpoint,
  issueKey: string,
  prNumber: number,
  sleep: (ms: number) => Promise<void> = (ms) => new Promise((r) => setTimeout(r, ms)),
): Promise<NightCheckpoint> {
  const { config, logger, checkpoints, sonar, github } = deps;

  let nextCheckpoint = checkpoints.save({
    ...checkpoint,
    currentPhase: 'verifying',
    activeIssueKey: issueKey,
  });
  checkpoints.recordEvent({
    runId: nextCheckpoint.runId,
    step: 'verifier_start',
    issueKey,
    payload: { prNumber },
  });

  if (nextCheckpoint.mergesToday >= config.maxMergesPerDay) {
    logger.warn('merge_cap_reached', `MAX_MERGES_PER_DAY (${config.maxMergesPerDay}) reached; skipping merge for PR #${prNumber}`);
    return nextCheckpoint;
  }

  let gateStatus: 'OK' | 'WARN' | 'ERROR' | 'NONE' = 'NONE';
  for (let poll = 0; poll < 5; poll += 1) {
    const result = await sonar.getQualityGateStatus(prNumber);
    gateStatus = result.status;
    if (gateStatus === 'OK' || gateStatus === 'ERROR') {
      break;
    }
    await sleep(3_000);
  }

  const prevRecord = nextCheckpoint.attemptsByIssue[issueKey] ?? {
    attempts: 1,
    lastAttemptAt: new Date().toISOString(),
    lastOutcome: 'pr_opened' as const,
  };

  if (gateStatus === 'OK') {
    if (config.dryRun) {
      logger.info('dry_run_merge', `DRY_RUN: would merge PR #${prNumber} for ${issueKey}`);
      return nextCheckpoint;
    }

    const mergeResult = await github.mergePullRequest(prNumber, `Merge fix for ${issueKey}`);
    const mergesDelta = mergeResult.alreadyMerged ? 0 : 1;
    logger.info('pr_merged', `Merged PR #${prNumber} for ${issueKey}`, {
      alreadyMerged: mergeResult.alreadyMerged,
    });
    checkpoints.recordEvent({
      runId: nextCheckpoint.runId,
      step: 'verifier_merged',
      issueKey,
      payload: { prNumber, alreadyMerged: mergeResult.alreadyMerged },
    });

    return checkpoints.save({
      ...nextCheckpoint,
      mergesToday: nextCheckpoint.mergesToday + mergesDelta,
      completedIssues: nextCheckpoint.completedIssues.includes(issueKey)
        ? nextCheckpoint.completedIssues
        : [...nextCheckpoint.completedIssues, issueKey],
      attemptsByIssue: {
        ...nextCheckpoint.attemptsByIssue,
        [issueKey]: {
          ...prevRecord,
          lastAttemptAt: new Date().toISOString(),
          lastOutcome: 'merged',
          prNumber,
        },
      },
    });
  }

  if (!config.dryRun) {
    await github.closePullRequestWithComment(
      prNumber,
      `Closing PR: SonarQube Quality Gate returned \`${gateStatus}\` for issue \`${issueKey}\`.`,
    );
  }
  logger.warn('pr_closed', `Closed PR #${prNumber} for ${issueKey} (Quality Gate: ${gateStatus})`);
  checkpoints.recordEvent({
    runId: nextCheckpoint.runId,
    step: 'verifier_closed',
    issueKey,
    payload: { prNumber, gateStatus },
  });

  return checkpoints.save({
    ...nextCheckpoint,
    attemptsByIssue: {
      ...nextCheckpoint.attemptsByIssue,
      [issueKey]: {
        ...prevRecord,
        lastAttemptAt: new Date().toISOString(),
        lastOutcome: 'closed',
        prNumber,
      },
    },
  });
}
