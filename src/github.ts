import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import { Octokit } from 'octokit';
import { withRetry } from './retry.js';

const execFileAsync = promisify(execFile);

export interface PullRequestSummary {
  readonly number: number;
  readonly url: string;
  readonly headBranch: string;
  readonly state: string;
  readonly merged: boolean;
}

export interface OpenPrInput {
  readonly title: string;
  readonly body: string;
  readonly headBranch: string;
  readonly baseBranch?: string;
}

export class GitHubClient {
  private readonly octokit: Octokit;

  constructor(
    token: string,
    private readonly owner: string,
    private readonly repo: string,
  ) {
    this.octokit = new Octokit({ auth: token });
  }

  /**
   * Idempotency check: finds an existing open PR for the given branch.
   */
  async findOpenPrForBranch(headBranch: string): Promise<PullRequestSummary | null> {
    return withRetry(async () => {
      const { data } = await this.octokit.rest.pulls.list({
        owner: this.owner,
        repo: this.repo,
        state: 'open',
        head: `${this.owner}:${headBranch}`,
      });
      const match = data[0];
      if (!match) return null;
      return {
        number: match.number,
        url: match.html_url,
        headBranch: match.head.ref,
        state: match.state,
        merged: false,
      };
    });
  }

  /**
   * Idempotency check: returns true if a PR is already merged.
   */
  async isPrMerged(pullNumber: number): Promise<boolean> {
    return withRetry(async () => {
      const { data } = await this.octokit.rest.pulls.get({
        owner: this.owner,
        repo: this.repo,
        pull_number: pullNumber,
      });
      return Boolean(data.merged);
    });
  }

  /**
   * Opens a PR idempotently: returns existing open PR for headBranch if present.
   */
  async openPullRequest(input: OpenPrInput): Promise<{ pr: PullRequestSummary; created: boolean }> {
    const existing = await this.findOpenPrForBranch(input.headBranch);
    if (existing) {
      return { pr: existing, created: false };
    }

    const base = input.baseBranch ?? 'main';
    const createdPr = await withRetry(async () => {
      const { data } = await this.octokit.rest.pulls.create({
        owner: this.owner,
        repo: this.repo,
        title: input.title,
        body: input.body,
        head: input.headBranch,
        base,
      });
      return {
        number: data.number,
        url: data.html_url,
        headBranch: data.head.ref,
        state: data.state,
        merged: Boolean(data.merged),
      };
    });

    return { pr: createdPr, created: true };
  }

  /**
   * Merges a PR idempotently: no-ops and returns merged=true if already merged.
   */
  async mergePullRequest(pullNumber: number, commitTitle?: string): Promise<{ merged: boolean; alreadyMerged: boolean }> {
    const alreadyMerged = await this.isPrMerged(pullNumber);
    if (alreadyMerged) {
      return { merged: true, alreadyMerged: true };
    }

    await withRetry(async () => {
      await this.octokit.rest.pulls.merge({
        owner: this.owner,
        repo: this.repo,
        pull_number: pullNumber,
        merge_method: 'squash',
        ...(commitTitle ? { commit_title: commitTitle } : {}),
      });
    });

    return { merged: true, alreadyMerged: false };
  }

  async closePullRequestWithComment(pullNumber: number, comment: string): Promise<void> {
    await withRetry(async () => {
      await this.octokit.rest.issues.createComment({
        owner: this.owner,
        repo: this.repo,
        issue_number: pullNumber,
        body: comment,
      });
    });

    await withRetry(async () => {
      await this.octokit.rest.pulls.update({
        owner: this.owner,
        repo: this.repo,
        pull_number: pullNumber,
        state: 'closed',
      });
    });
  }
}

export class CheckoutManager {
  readonly repoDir: string;

  constructor(
    checkoutsDir: string,
    private readonly owner: string,
    private readonly repo: string,
  ) {
    fs.mkdirSync(checkoutsDir, { recursive: true });
    this.repoDir = path.resolve(checkoutsDir, `${owner}-${repo}`);
  }

  async ensureCheckout(): Promise<string> {
    const repoUrl = `https://github.com/${this.owner}/${this.repo}.git`;
    if (!fs.existsSync(path.join(this.repoDir, '.git'))) {
      await execFileAsync('git', ['clone', repoUrl, this.repoDir]);
    } else {
      await execFileAsync('git', ['fetch', 'origin'], { cwd: this.repoDir });
      await execFileAsync('git', ['checkout', 'main'], { cwd: this.repoDir });
      await execFileAsync('git', ['pull', '--ff-only', 'origin', 'main'], { cwd: this.repoDir });
    }
    return this.repoDir;
  }

  async createIssueBranch(branchName: string): Promise<void> {
    await execFileAsync('git', ['checkout', '-B', branchName], { cwd: this.repoDir });
  }

  async hasChanges(): Promise<boolean> {
    const { stdout } = await execFileAsync('git', ['status', '--porcelain'], { cwd: this.repoDir });
    return stdout.trim().length > 0;
  }

  async runTests(): Promise<{ passed: boolean; output: string }> {
    try {
      const { stdout, stderr } = await execFileAsync('npm', ['test'], {
        cwd: this.repoDir,
        timeout: 180_000,
      });
      return { passed: true, output: `${stdout}\n${stderr}`.trim() };
    } catch (error) {
      const err = error as { stdout?: string; stderr?: string; message?: string };
      return {
        passed: false,
        output: `${err.stdout ?? ''}\n${err.stderr ?? ''}\n${err.message ?? ''}`.trim(),
      };
    }
  }

  async commitAndPush(branchName: string, message: string): Promise<void> {
    await execFileAsync('git', ['add', '-A'], { cwd: this.repoDir });
    await execFileAsync('git', ['commit', '-m', message], { cwd: this.repoDir });
    await execFileAsync('git', ['push', '-u', 'origin', branchName, '--force-with-lease'], {
      cwd: this.repoDir,
    });
  }
}
