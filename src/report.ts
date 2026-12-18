import fs from 'node:fs';
import path from 'node:path';
import type { NightCheckpoint } from './checkpoint.js';
import { HttpStatusError, withRetry } from './retry.js';

export interface MorningReportData {
  readonly runId: string;
  readonly startedAt: string;
  readonly finishedAt: string;
  readonly cyclesRun: number;
  readonly mergesToday: number;
  readonly completedIssues: readonly string[];
  readonly failedIssues: readonly string[];
  readonly dryRun: boolean;
}

export function buildMorningReportData(
  checkpoint: NightCheckpoint,
  dryRun: boolean,
  finishedAt = new Date().toISOString(),
): MorningReportData {
  const failedIssues = Object.entries(checkpoint.attemptsByIssue)
    .filter(([, rec]) => rec.lastOutcome === 'failed' || rec.lastOutcome === 'closed')
    .map(([key]) => key);

  return {
    runId: checkpoint.runId,
    startedAt: checkpoint.startedAt,
    finishedAt,
    cyclesRun: checkpoint.cycleCount,
    mergesToday: checkpoint.mergesToday,
    completedIssues: checkpoint.completedIssues,
    failedIssues,
    dryRun,
  };
}

function escapeHtml(value: string): string {
  return value
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;');
}

export function renderMorningReportHtml(data: MorningReportData): string {
  const completedItems =
    data.completedIssues.length > 0
      ? data.completedIssues.map((k) => `<li><code>${escapeHtml(k)}</code></li>`).join('')
      : '<li>None</li>';
  const failedItems =
    data.failedIssues.length > 0
      ? data.failedIssues.map((k) => `<li><code>${escapeHtml(k)}</code></li>`).join('')
      : '<li>None</li>';

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8" />
  <title>Night Janitor Morning Report - ${escapeHtml(data.runId)}</title>
  <style>
    body { font-family: system-ui, sans-serif; max-width: 720px; margin: 2rem auto; padding: 0 1rem; color: #1f2937; }
    .card { border: 1px solid #e5e7eb; border-radius: 10px; padding: 1.25rem; margin-bottom: 1rem; }
    h1 { margin-top: 0; }
    .stat { display: inline-block; margin-right: 1.5rem; }
  </style>
</head>
<body>
  <h1>Night Janitor Morning Report</h1>
  <div class="card">
    <p><strong>Run ID:</strong> ${escapeHtml(data.runId)} ${data.dryRun ? '(DRY_RUN)' : ''}</p>
    <p><strong>Window:</strong> ${escapeHtml(data.startedAt)} &rarr; ${escapeHtml(data.finishedAt)}</p>
    <div class="stat"><strong>Cycles:</strong> ${data.cyclesRun}</div>
    <div class="stat"><strong>Merged PRs:</strong> ${data.mergesToday}</div>
    <div class="stat"><strong>Failed/Closed:</strong> ${data.failedIssues.length}</div>
  </div>
  <div class="card">
    <h2>Completed Issues</h2>
    <ul>${completedItems}</ul>
  </div>
  <div class="card">
    <h2>Failed / Closed Issues</h2>
    <ul>${failedItems}</ul>
  </div>
</body>
</html>
`;
}

export function writeMorningReportHtml(runsDir: string, data: MorningReportData): string {
  fs.mkdirSync(runsDir, { recursive: true });
  const datePart = data.finishedAt.slice(0, 10);
  const reportPath = path.join(runsDir, `report-${datePart}.html`);
  fs.writeFileSync(reportPath, renderMorningReportHtml(data), 'utf8');
  return reportPath;
}

export async function sendDiscordSummary(
  webhookUrl: string,
  data: MorningReportData,
): Promise<void> {
  const content = [
    `**Night Janitor Report** (\`${data.runId}\`${data.dryRun ? ' - DRY_RUN' : ''})`,
    `• Cycles: ${data.cyclesRun}`,
    `• Merged PRs: ${data.mergesToday}`,
    `• Completed: ${data.completedIssues.length}`,
    `• Failed/Closed: ${data.failedIssues.length}`,
  ].join('\n');

  await withRetry(async () => {
    const res = await fetch(webhookUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ content }),
    });
    if (!res.ok) {
      throw new HttpStatusError(res.status, `Discord webhook failed with ${res.status}`);
    }
  });
}
