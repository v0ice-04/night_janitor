import { spawn } from 'node:child_process';
import { createShellSubagentProfile, type SubagentProfile } from '@future-agi/omega-core';
import type { SonarIssue } from '../sonarqube.js';

export interface TirionRunResult {
  readonly status: 'success' | 'retryable' | 'failed';
  readonly exitCode: number;
  readonly summary: string;
}

export function createTirionSubagentProfile(
  tirionBin: string,
  cwd: string,
): SubagentProfile {
  return createShellSubagentProfile({
    id: 'tirion-fixer',
    name: 'Tirion Code Fixer',
    command: tirionBin,
    args: ['--format', 'result-json', '--prompt-permission-mode', 'fail-on-ask', '--timeout', '900'],
    cwd,
    timeoutMs: 900_000,
    description: 'Invokes Tirion CLI non-interactively to fix a single SonarQube issue.',
  });
}

export function buildTirionPrompt(issue: SonarIssue): string {
  const location = issue.line !== undefined ? `${issue.component}:${issue.line}` : issue.component;
  return [
    `Fix SonarQube issue ${issue.key} (${issue.rule}, ${issue.severity}, ${issue.type}).`,
    `Location: ${location}`,
    `Message: ${issue.message}`,
    'Make the minimal clean fix, keep existing behavior intact, and run tests before finishing.',
  ].join('\n');
}

export function classifyTirionExitCode(exitCode: number): TirionRunResult['status'] {
  if (exitCode === 0) return 'success';
  if (exitCode === 75) return 'retryable';
  return 'failed';
}

export async function runTirionFix(
  tirionBin: string,
  cwd: string,
  issue: SonarIssue,
): Promise<TirionRunResult> {
  const prompt = buildTirionPrompt(issue);
  const args = [
    '--prompt',
    prompt,
    '--format',
    'result-json',
    '--prompt-permission-mode',
    'fail-on-ask',
    '--timeout',
    '900',
  ];

  return new Promise((resolve) => {
    const child = spawn(tirionBin, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'] });
    let stdout = '';
    let stderr = '';

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString('utf8');
    });
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString('utf8');
    });
    child.on('error', (err) => {
      resolve({
        status: 'failed',
        exitCode: 1,
        summary: err.message,
      });
    });
    child.on('close', (code) => {
      const exitCode = code ?? 1;
      resolve({
        status: classifyTirionExitCode(exitCode),
        exitCode,
        summary: (stdout || stderr || `Exited with code ${exitCode}`).slice(0, 500),
      });
    });
  });
}
