import { runPlannerFixer } from './agents/planner-fixer.js';
import { runVerifier } from './agents/verifier.js';
import { CheckpointStore, type NightCheckpoint } from './checkpoint.js';
import type { NightJanitorConfig } from './config.js';
import { CheckoutManager, GitHubClient } from './github.js';
import { RunLogger } from './logger.js';
import { rankIssues } from './ranking.js';
import { buildMorningReportData, sendDiscordSummary, writeMorningReportHtml } from './report.js';
import { SonarQubeClient } from './sonarqube.js';

export interface OrchestratorOptions {
  readonly singleCycle?: boolean;
  readonly sleep?: (ms: number) => Promise<void>;
}

export async function runNightJanitor(
  config: NightJanitorConfig,
  options: OrchestratorOptions = {},
): Promise<NightCheckpoint> {
  const runId = `run-${new Date().toISOString().replace(/[:.]/g, '-')}`;
  const logger = new RunLogger(config.runsDir, undefined, [
    config.sonarToken,
    config.githubToken,
    config.discordWebhookUrl ?? '',
  ]);
  const checkpoints = new CheckpointStore(config.stateDir);
  const sonar = new SonarQubeClient(config.sonarUrl, config.sonarToken, config.sonarProjectKey);
  const github = new GitHubClient(config.githubToken, config.githubOwner, config.githubRepo);
  const checkout = new CheckoutManager(config.checkoutsDir, config.githubOwner, config.githubRepo);

  const { checkpoint: initial, resumed } = checkpoints.loadOrCreate(runId);
  let checkpoint = initial;

  logger.info(
    resumed ? 'run_resumed' : 'run_started',
    resumed
      ? `Resuming Night Janitor from checkpoint (cycle ${checkpoint.cycleCount}, mergesToday=${checkpoint.mergesToday})`
      : `Starting Night Janitor run ${runId}`,
    { dryRun: config.dryRun, maxMergesPerDay: config.maxMergesPerDay },
  );

  let stopRequested = false;
  const handleSignal = (signal: string) => {
    stopRequested = true;
    logger.warn('signal_received', `Received ${signal}; saving checkpoint and stopping cleanly`);
    checkpoints.save(checkpoint);
  };
  process.once('SIGINT', () => handleSignal('SIGINT'));
  process.once('SIGTERM', () => handleSignal('SIGTERM'));

  const deadlineMs = Date.now() + config.runHours * 60 * 60 * 1000;
  const sleep = options.sleep ?? ((ms: number) => new Promise((resolve) => setTimeout(resolve, ms)));

  while (!stopRequested && Date.now() < deadlineMs) {
    checkpoint = checkpoints.save({
      ...checkpoint,
      cycleCount: checkpoint.cycleCount + 1,
      currentPhase: 'idle',
    });

    if (checkpoint.mergesToday >= config.maxMergesPerDay) {
      logger.info('daily_cap_reached', `Daily merge cap (${config.maxMergesPerDay}) reached; ending run`);
      break;
    }

    const openIssues = await sonar.fetchOpenIssues();
    const ranked = rankIssues(
      openIssues,
      checkpoint.attemptsByIssue,
      checkpoint.completedIssues,
    );

    logger.info('issues_ranked', `Fetched ${openIssues.length} open issues, ${ranked.length} eligible`, {
      topIssue: ranked[0]?.key,
    });

    const target = ranked[0];
    if (target) {
      const planResult = await runPlannerFixer(
        { config, logger, checkpoints, github, checkout },
        checkpoint,
        target,
      );
      checkpoint = planResult.checkpoint;

      if (planResult.prNumber !== undefined) {
        checkpoint = await runVerifier(
          { config, logger, checkpoints, sonar, github },
          checkpoint,
          target.key,
          planResult.prNumber,
          sleep,
        );
      }
    }

    if (options.singleCycle || stopRequested) {
      break;
    }

    const remainingMs = deadlineMs - Date.now();
    if (remainingMs <= 0) break;
    const waitMs = Math.min(config.cycleMinutes * 60 * 1000, remainingMs);
    await sleep(waitMs);
  }

  checkpoint = checkpoints.save({
    ...checkpoint,
    currentPhase: 'completed',
    activeIssueKey: undefined,
  });

  const reportData = buildMorningReportData(checkpoint, config.dryRun);
  const reportPath = writeMorningReportHtml(config.runsDir, reportData);
  logger.info('report_written', `Morning report written to ${reportPath}`);

  if (config.discordWebhookUrl) {
    await sendDiscordSummary(config.discordWebhookUrl, reportData);
    logger.info('discord_sent', 'Sent morning summary to Discord webhook');
  }

  return checkpoint;
}
