import type { IssueAttemptRecord } from './checkpoint.js';
import type { SonarIssue, SonarIssueType, SonarSeverity } from './sonarqube.js';

const TYPE_WEIGHT: Record<SonarIssueType, number> = {
  CODE_SMELL: 1,
  BUG: 2,
  VULNERABILITY: 3,
  SECURITY_HOTSPOT: 4,
};

const SEVERITY_WEIGHT: Record<SonarSeverity, number> = {
  INFO: 1,
  MINOR: 2,
  MAJOR: 3,
  CRITICAL: 4,
  BLOCKER: 5,
};

export const MAX_ISSUE_ATTEMPTS = 3;

/**
 * Filters out completed/exhausted issues (>= 3 attempts) and ranks small,
 * well-scoped issues first (smallest effort, then simpler type/severity).
 */
export function rankIssues(
  issues: readonly SonarIssue[],
  attemptsByIssue: Readonly<Record<string, IssueAttemptRecord>>,
  completedIssues: readonly string[] = [],
  maxAttempts = MAX_ISSUE_ATTEMPTS,
): SonarIssue[] {
  const completedSet = new Set(completedIssues);

  const eligible = issues.filter((issue) => {
    if (completedSet.has(issue.key)) return false;
    const record = attemptsByIssue[issue.key];
    if (record && record.attempts >= maxAttempts) return false;
    if (record?.lastOutcome === 'merged') return false;
    return true;
  });

  return [...eligible].sort((a, b) => {
    if (a.effortMinutes !== b.effortMinutes) {
      return a.effortMinutes - b.effortMinutes;
    }
    const typeDiff = TYPE_WEIGHT[a.type] - TYPE_WEIGHT[b.type];
    if (typeDiff !== 0) return typeDiff;

    const sevDiff = SEVERITY_WEIGHT[a.severity] - SEVERITY_WEIGHT[b.severity];
    if (sevDiff !== 0) return sevDiff;

    return a.key.localeCompare(b.key);
  });
}
