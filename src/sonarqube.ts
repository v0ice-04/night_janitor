import { HttpStatusError, withRetry } from './retry.js';

export type SonarSeverity = 'INFO' | 'MINOR' | 'MAJOR' | 'CRITICAL' | 'BLOCKER';
export type SonarIssueType = 'CODE_SMELL' | 'BUG' | 'VULNERABILITY' | 'SECURITY_HOTSPOT';

export interface SonarIssue {
  readonly key: string;
  readonly rule: string;
  readonly severity: SonarSeverity;
  readonly type: SonarIssueType;
  readonly component: string;
  readonly line?: number;
  readonly message: string;
  readonly effortMinutes: number;
}

export type QualityGateStatus = 'OK' | 'WARN' | 'ERROR' | 'NONE';

export interface QualityGateResult {
  readonly status: QualityGateStatus;
  readonly conditions: ReadonlyArray<{
    readonly metricKey: string;
    readonly status: string;
    readonly actualValue?: string;
  }>;
}

export function parseEffortMinutes(effort: string | undefined): number {
  if (!effort) return 30;
  let minutes = 0;
  const days = effort.match(/(\d+)d/);
  const hours = effort.match(/(\d+)h/);
  const mins = effort.match(/(\d+)min/);
  if (days?.[1]) minutes += Number(days[1]) * 8 * 60;
  if (hours?.[1]) minutes += Number(hours[1]) * 60;
  if (mins?.[1]) minutes += Number(mins[1]);
  return minutes > 0 ? minutes : 30;
}

export class SonarQubeClient {
  private readonly authHeader: string;

  constructor(
    private readonly baseUrl: string,
    token: string,
    private readonly projectKey: string,
  ) {
    this.authHeader = `Basic ${Buffer.from(`${token}:`).toString('base64')}`;
  }

  private async getJson<T>(pathname: string): Promise<T> {
    return withRetry(async () => {
      const response = await fetch(`${this.baseUrl}${pathname}`, {
        headers: {
          Authorization: this.authHeader,
          Accept: 'application/json',
        },
      });
      if (!response.ok) {
        const retryAfter = response.headers.get('retry-after');
        const retryAfterMs = retryAfter ? Number(retryAfter) * 1000 : undefined;
        throw new HttpStatusError(
          response.status,
          `SonarQube API ${response.status} on ${pathname}`,
          Number.isFinite(retryAfterMs) ? retryAfterMs : undefined,
        );
      }
      return (await response.json()) as T;
    });
  }

  async fetchOpenIssues(pageSize = 50): Promise<SonarIssue[]> {
    const query = new URLSearchParams({
      componentKeys: this.projectKey,
      resolved: 'false',
      ps: String(pageSize),
    });

    const data = await this.getJson<{
      issues?: Array<{
        key: string;
        rule: string;
        severity: SonarSeverity;
        type: SonarIssueType;
        component: string;
        line?: number;
        message: string;
        effort?: string;
      }>;
    }>(`/api/issues/search?${query.toString()}`);

    return (data.issues ?? []).map((raw) => ({
      key: raw.key,
      rule: raw.rule,
      severity: raw.severity,
      type: raw.type,
      component: raw.component,
      ...(raw.line !== undefined ? { line: raw.line } : {}),
      message: raw.message,
      effortMinutes: parseEffortMinutes(raw.effort),
    }));
  }

  async getQualityGateStatus(pullRequestNumber?: number): Promise<QualityGateResult> {
    const query = new URLSearchParams({
      projectKey: this.projectKey,
      ...(pullRequestNumber !== undefined ? { pullRequest: String(pullRequestNumber) } : {}),
    });

    const data = await this.getJson<{
      projectStatus?: {
        status?: QualityGateStatus;
        conditions?: Array<{
          metricKey: string;
          status: string;
          actualValue?: string;
        }>;
      };
    }>(`/api/qualitygates/project_status?${query.toString()}`);

    return {
      status: data.projectStatus?.status ?? 'NONE',
      conditions: data.projectStatus?.conditions ?? [],
    };
  }
}
