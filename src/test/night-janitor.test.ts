import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { describe, it } from 'node:test';

import { CheckpointStore } from '../checkpoint.js';
import { ConfigError, loadConfig } from '../config.js';
import { GitHubClient } from '../github.js';
import { RunLogger, redactSecrets } from '../logger.js';
import { rankIssues } from '../ranking.js';
import { buildMorningReportData, renderMorningReportHtml, writeMorningReportHtml } from '../report.js';
import { HttpStatusError, withRetry } from '../retry.js';
import { parseEffortMinutes, type SonarIssue } from '../sonarqube.js';

describe('loadConfig', () => {
  it('loads valid config from process.env without reading .env files', () => {
    const cfg = loadConfig({
      SONAR_URL: 'https://sonarcloud.io/',
      SONAR_TOKEN: 'squ_test_token',
      SONAR_PROJECT_KEY: 'v0ice-04_night_janitor',
      GITHUB_TOKEN: 'ghp_test_token',
      GITHUB_OWNER: 'v0ice-04',
      GITHUB_REPO: 'night_janitor',
      DRY_RUN: 'true',
      MAX_MERGES_PER_DAY: '3',
    });
    assert.equal(cfg.sonarUrl, 'https://sonarcloud.io');
    assert.equal(cfg.dryRun, true);
    assert.equal(cfg.maxMergesPerDay, 3);
  });

  it('throws ConfigError when required env vars are missing', () => {
    assert.throws(() => loadConfig({}), (err: unknown) => {
      assert.ok(err instanceof ConfigError);
      assert.ok(err.missingVars.includes('SONAR_TOKEN'));
      return true;
    });
  });
});

describe('RunLogger & secret redaction', () => {
  it('redacts tokens and writes JSONL + text logs to runs/', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nj-logs-'));
    const logger = new RunLogger(tmpDir, '2026-12-18', ['my-secret-value']);
    logger.info('test_event', 'Using token my-secret-value and sk-or-v1-abcdef12345', {
      githubToken: 'ghp_123456789',
    });

    const jsonl = fs.readFileSync(logger.jsonlPath, 'utf8');
    const text = fs.readFileSync(logger.textPath, 'utf8');
    assert.ok(!jsonl.includes('my-secret-value'));
    assert.ok(!jsonl.includes('ghp_123456789'));
    assert.ok(!text.includes('sk-or-v1-abcdef12345'));
    assert.equal(redactSecrets('Bearer abc.def.ghi'), '[REDACTED]');
  });
});

describe('withRetry backoff', () => {
  it('retries on 429 and 5xx and succeeds', async () => {
    let calls = 0;
    const delays: number[] = [];
    const result = await withRetry(
      async () => {
        calls += 1;
        if (calls === 1) throw new HttpStatusError(429, 'rate limited', 50);
        if (calls === 2) throw new HttpStatusError(503, 'service unavailable');
        return 'ok';
      },
      {
        maxAttempts: 4,
        baseDelayMs: 10,
        jitterRatio: 0,
        sleep: async (ms) => {
          delays.push(ms);
        },
      },
    );
    assert.equal(result, 'ok');
    assert.equal(calls, 3);
    assert.deepEqual(delays, [50, 20]);
  });
});

describe('CheckpointStore', () => {
  it('atomically saves and resumes checkpoint state', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nj-state-'));
    const store = new CheckpointStore(tmpDir);
    const { checkpoint, resumed } = store.loadOrCreate('run-1');
    assert.equal(resumed, false);

    store.save({
      ...checkpoint,
      cycleCount: 2,
      mergesToday: 1,
      completedIssues: ['AX-1'],
    });
    store.recordEvent({ runId: 'run-1', step: 'unit_test', issueKey: 'AX-1' });

    const reloaded = store.loadOrCreate('run-2');
    assert.equal(reloaded.resumed, true);
    assert.equal(reloaded.checkpoint.cycleCount, 2);
    assert.deepEqual(reloaded.checkpoint.completedIssues, ['AX-1']);
    assert.ok(fs.existsSync(store.eventsPath));
  });
});

describe('rankIssues', () => {
  it('ranks smaller well-scoped issues first and skips >= 3 attempts', () => {
    const issues: SonarIssue[] = [
      {
        key: 'ISSUE-LARGE',
        rule: 'ts:S100',
        severity: 'BLOCKER',
        type: 'VULNERABILITY',
        component: 'src/a.ts',
        message: 'Big issue',
        effortMinutes: parseEffortMinutes('2h'),
      },
      {
        key: 'ISSUE-SMALL',
        rule: 'ts:S101',
        severity: 'MINOR',
        type: 'CODE_SMELL',
        component: 'src/b.ts',
        message: 'Small smell',
        effortMinutes: parseEffortMinutes('5min'),
      },
      {
        key: 'ISSUE-EXHAUSTED',
        rule: 'ts:S102',
        severity: 'MINOR',
        type: 'CODE_SMELL',
        component: 'src/c.ts',
        message: 'Too many tries',
        effortMinutes: 5,
      },
    ];

    const ranked = rankIssues(issues, {
      'ISSUE-EXHAUSTED': {
        attempts: 3,
        lastAttemptAt: '2026-12-18T00:00:00.000Z',
        lastOutcome: 'failed',
      },
    });

    assert.equal(ranked.length, 2);
    assert.equal(ranked[0]?.key, 'ISSUE-SMALL');
    assert.equal(ranked[1]?.key, 'ISSUE-LARGE');
  });
});

describe('GitHubClient idempotency', () => {
  it('reuses an existing open PR instead of creating a duplicate', async () => {
    const client = new GitHubClient('fake-token', 'v0ice-04', 'night_janitor');
    const fakePr = {
      number: 42,
      url: 'https://github.com/v0ice-04/night_janitor/pull/42',
      headBranch: 'night-janitor/ISSUE-1',
      state: 'open',
      merged: false,
    };
    client.findOpenPrForBranch = async () => fakePr;

    const result = await client.openPullRequest({
      title: 'Fix',
      body: 'Body',
      headBranch: 'night-janitor/ISSUE-1',
    });
    assert.equal(result.created, false);
    assert.equal(result.pr.number, 42);
  });

  it('no-ops mergePullRequest when PR is already merged', async () => {
    const client = new GitHubClient('fake-token', 'v0ice-04', 'night_janitor');
    client.isPrMerged = async () => true;

    const res = await client.mergePullRequest(42);
    assert.equal(res.merged, true);
    assert.equal(res.alreadyMerged, true);
  });
});

describe('Morning report', () => {
  it('renders and writes HTML report', () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nj-report-'));
    const store = new CheckpointStore(tmpDir);
    const { checkpoint } = store.loadOrCreate('run-report');
    const data = buildMorningReportData(
      { ...checkpoint, cycleCount: 3, mergesToday: 2, completedIssues: ['I-1', 'I-2'] },
      true,
      '2026-12-18T06:00:00.000Z',
    );
    const html = renderMorningReportHtml(data);
    assert.ok(html.includes('Night Janitor Morning Report'));
    assert.ok(html.includes('I-1'));
    const outPath = writeMorningReportHtml(tmpDir, data);
    assert.ok(fs.existsSync(outPath));
  });
});
