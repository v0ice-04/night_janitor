import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { CheckpointStore } from '../checkpoint.js';
import { RunLogger } from '../logger.js';

const DEMO_STATE_DIR = path.resolve('state', 'demo-crash');
const DEMO_RUNS_DIR = path.resolve('runs');

async function runWorker(): Promise<void> {
  const store = new CheckpointStore(DEMO_STATE_DIR);
  const logger = new RunLogger(DEMO_RUNS_DIR, 'demo-crash');
  const { checkpoint: initial, resumed } = store.loadOrCreate('demo-crash-run');
  let checkpoint = initial;

  logger.info(
    resumed ? 'demo_resumed' : 'demo_started',
    resumed
      ? `Worker resumed at cycle ${checkpoint.cycleCount}, completed=${checkpoint.completedIssues.join(',')}`
      : 'Worker started fresh',
  );

  const simulatedIssues = ['ISSUE-1', 'ISSUE-2', 'ISSUE-3'];
  for (const issueKey of simulatedIssues) {
    if (checkpoint.completedIssues.includes(issueKey)) {
      logger.info('demo_skip', `Skipping already-completed ${issueKey}`);
      continue;
    }

    checkpoint = store.save({
      ...checkpoint,
      cycleCount: checkpoint.cycleCount + 1,
      currentPhase: 'planning_fixing',
      activeIssueKey: issueKey,
    });
    store.recordEvent({
      runId: checkpoint.runId,
      step: 'demo_step_saved',
      issueKey,
    });
    logger.info('demo_progress', `Checkpoint saved for ${issueKey}`);

    await new Promise((r) => setTimeout(r, 250));

    checkpoint = store.save({
      ...checkpoint,
      completedIssues: [...checkpoint.completedIssues, issueKey],
      currentPhase: 'idle',
    });
  }

  checkpoint = store.save({ ...checkpoint, currentPhase: 'completed' });
  logger.info('demo_finished', `Demo complete: ${checkpoint.completedIssues.length} issues done`);
}

async function runCoordinator(): Promise<void> {
  fs.rmSync(DEMO_STATE_DIR, { recursive: true, force: true });
  fs.mkdirSync(DEMO_STATE_DIR, { recursive: true });

  console.log('[demo:crash] 1) Spawning worker process...');
  const worker1 = spawn(process.execPath, [process.argv[1]!, '--worker'], {
    stdio: 'inherit',
  });

  // Wait until at least one checkpoint is written, then SIGKILL.
  const checkpointFile = path.join(DEMO_STATE_DIR, 'checkpoint.json');
  for (let i = 0; i < 40; i += 1) {
    if (fs.existsSync(checkpointFile)) {
      const raw = JSON.parse(fs.readFileSync(checkpointFile, 'utf8')) as {
        completedIssues?: string[];
      };
      if ((raw.completedIssues?.length ?? 0) >= 1) {
        break;
      }
    }
    await new Promise((r) => setTimeout(r, 80));
  }

  console.log('[demo:crash] 2) Sending SIGKILL to simulate sudden crash...');
  worker1.kill('SIGKILL');
  await new Promise((resolve) => worker1.once('exit', resolve));

  console.log('[demo:crash] 3) Restarting worker to verify atomic checkpoint resume...');
  const worker2 = spawn(process.execPath, [process.argv[1]!, '--worker'], {
    stdio: 'inherit',
  });
  const exitCode = await new Promise<number | null>((resolve) => worker2.once('exit', resolve));

  const store = new CheckpointStore(DEMO_STATE_DIR);
  const { checkpoint, resumed } = store.loadOrCreate('demo-crash-run');
  console.log(
    `[demo:crash] 4) Verified: resumed=${resumed}, phase=${checkpoint.currentPhase}, completed=${checkpoint.completedIssues.join(', ')}`,
  );

  if (!resumed || checkpoint.completedIssues.length !== 3 || exitCode !== 0) {
    process.exitCode = 1;
  }
}

if (process.argv.includes('--worker')) {
  runWorker().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
} else {
  runCoordinator().catch((err) => {
    console.error(err);
    process.exitCode = 1;
  });
}
