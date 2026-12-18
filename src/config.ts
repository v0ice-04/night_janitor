export interface NightJanitorConfig {
  readonly sonarUrl: string;
  readonly sonarToken: string;
  readonly sonarProjectKey: string;
  readonly githubToken: string;
  readonly githubOwner: string;
  readonly githubRepo: string;
  readonly cycleMinutes: number;
  readonly runHours: number;
  readonly maxMergesPerDay: number;
  readonly dryRun: boolean;
  readonly tirionBin: string;
  readonly stateDir: string;
  readonly runsDir: string;
  readonly checkoutsDir: string;
  readonly discordWebhookUrl?: string;
}

export class ConfigError extends Error {
  constructor(
    message: string,
    public readonly missingVars: readonly string[],
  ) {
    super(message);
    this.name = 'ConfigError';
  }
}

const REQUIRED_VARS = [
  'SONAR_URL',
  'SONAR_TOKEN',
  'SONAR_PROJECT_KEY',
  'GITHUB_TOKEN',
  'GITHUB_OWNER',
  'GITHUB_REPO',
] as const;

function parsePositiveNumber(raw: string | undefined, fallback: number, name: string): number {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  const parsed = Number(raw);
  if (!Number.isFinite(parsed) || parsed <= 0) {
    throw new ConfigError(`Invalid positive number for ${name}: "${raw}"`, []);
  }
  return parsed;
}

function parseBoolean(raw: string | undefined, fallback: boolean): boolean {
  if (raw === undefined || raw.trim() === '') {
    return fallback;
  }
  return raw.trim().toLowerCase() === 'true' || raw.trim() === '1';
}

/**
 * Loads and validates configuration from environment variables (process.env only).
 * Does not read .env files from disk.
 */
export function loadConfig(env: NodeJS.ProcessEnv = process.env): NightJanitorConfig {
  const missing = REQUIRED_VARS.filter((key) => {
    const value = env[key];
    return value === undefined || value.trim() === '';
  });

  if (missing.length > 0) {
    throw new ConfigError(
      `Missing required environment variables: ${missing.join(', ')}`,
      missing,
    );
  }

  const discord = env['DISCORD_WEBHOOK_URL']?.trim();

  return {
    sonarUrl: env['SONAR_URL']!.trim().replace(/\/+$/, ''),
    sonarToken: env['SONAR_TOKEN']!.trim(),
    sonarProjectKey: env['SONAR_PROJECT_KEY']!.trim(),
    githubToken: env['GITHUB_TOKEN']!.trim(),
    githubOwner: env['GITHUB_OWNER']!.trim(),
    githubRepo: env['GITHUB_REPO']!.trim(),
    cycleMinutes: parsePositiveNumber(env['CYCLE_MINUTES'], 15, 'CYCLE_MINUTES'),
    runHours: parsePositiveNumber(env['RUN_HOURS'], 8, 'RUN_HOURS'),
    maxMergesPerDay: parsePositiveNumber(env['MAX_MERGES_PER_DAY'], 5, 'MAX_MERGES_PER_DAY'),
    dryRun: parseBoolean(env['DRY_RUN'], false),
    tirionBin: env['TIRION_BIN']?.trim() || 'tirion',
    stateDir: env['STATE_DIR']?.trim() || 'state',
    runsDir: env['RUNS_DIR']?.trim() || 'runs',
    checkoutsDir: env['CHECKOUTS_DIR']?.trim() || 'checkouts',
    ...(discord ? { discordWebhookUrl: discord } : {}),
  };
}
