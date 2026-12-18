import fs from 'node:fs';
import path from 'node:path';

export type LogLevel = 'info' | 'warn' | 'error' | 'debug';

export interface LogEntry {
  readonly timestamp: string;
  readonly level: LogLevel;
  readonly event: string;
  readonly message: string;
  readonly data?: Record<string, unknown>;
}

const SECRET_PATTERNS: readonly RegExp[] = [
  /sk-or-v1-[A-Za-z0-9]+/g,
  /gh[pousr]_[A-Za-z0-9_]+/g,
  /squ_[A-Za-z0-9]+/g,
  /Bearer\s+[A-Za-z0-9._\-]+/gi,
  /Basic\s+[A-Za-z0-9+/=]+/gi,
];

export function redactSecrets(input: string, extraSecrets: readonly string[] = []): string {
  let output = input;
  for (const secret of extraSecrets) {
    if (secret && secret.length >= 4) {
      output = output.split(secret).join('[REDACTED]');
    }
  }
  for (const pattern of SECRET_PATTERNS) {
    output = output.replace(pattern, '[REDACTED]');
  }
  return output;
}

function redactUnknown(value: unknown, extraSecrets: readonly string[]): unknown {
  if (typeof value === 'string') {
    return redactSecrets(value, extraSecrets);
  }
  if (Array.isArray(value)) {
    return value.map((item) => redactUnknown(item, extraSecrets));
  }
  if (value !== null && typeof value === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      const lower = k.toLowerCase();
      if (lower.includes('token') || lower.includes('secret') || lower.includes('password') || lower.includes('apikey')) {
        out[k] = '[REDACTED]';
      } else {
        out[k] = redactUnknown(v, extraSecrets);
      }
    }
    return out;
  }
  return value;
}

export class RunLogger {
  readonly jsonlPath: string;
  readonly textPath: string;
  private readonly extraSecrets: readonly string[];

  constructor(runsDir: string, runId?: string, extraSecrets: readonly string[] = []) {
    fs.mkdirSync(runsDir, { recursive: true });
    const stamp = runId ?? new Date().toISOString().slice(0, 10);
    this.jsonlPath = path.join(runsDir, `night-${stamp}.jsonl`);
    this.textPath = path.join(runsDir, `night-${stamp}.log`);
    this.extraSecrets = extraSecrets;
  }

  log(level: LogLevel, event: string, message: string, data?: Record<string, unknown>): void {
    const safeMessage = redactSecrets(message, this.extraSecrets);
    const safeData = data
      ? (redactUnknown(data, this.extraSecrets) as Record<string, unknown>)
      : undefined;

    const entry: LogEntry = {
      timestamp: new Date().toISOString(),
      level,
      event,
      message: safeMessage,
      ...(safeData ? { data: safeData } : {}),
    };

    fs.appendFileSync(this.jsonlPath, `${JSON.stringify(entry)}\n`, 'utf8');
    const dataSuffix = safeData ? ` ${JSON.stringify(safeData)}` : '';
    const line = `[${entry.timestamp}] [${level.toUpperCase()}] [${event}] ${safeMessage}${dataSuffix}\n`;
    fs.appendFileSync(this.textPath, line, 'utf8');
  }

  info(event: string, message: string, data?: Record<string, unknown>): void {
    this.log('info', event, message, data);
  }

  warn(event: string, message: string, data?: Record<string, unknown>): void {
    this.log('warn', event, message, data);
  }

  error(event: string, message: string, data?: Record<string, unknown>): void {
    this.log('error', event, message, data);
  }
}
