import fs from 'node:fs';
import path from 'node:path';
import {
  readJsonFileSoft,
  writeFileAtomicSync,
  writeJsonFileGuarded,
} from '@future-agi/omega-core';

export interface IssueAttemptRecord {
  readonly attempts: number;
  readonly lastAttemptAt: string;
  readonly lastOutcome: 'pr_opened' | 'merged' | 'closed' | 'failed' | 'dry_run';
  readonly prNumber?: number;
  readonly branch?: string;
}

export interface NightCheckpoint {
  readonly runId: string;
  readonly startedAt: string;
  readonly updatedAt: string;
  readonly cycleCount: number;
  readonly mergesToday: number;
  readonly mergesDate: string;
  readonly attemptsByIssue: Record<string, IssueAttemptRecord>;
  readonly completedIssues: readonly string[];
  readonly currentPhase: 'idle' | 'planning_fixing' | 'verifying' | 'completed';
  readonly activeIssueKey?: string;
}

export interface OmegaCheckpointEvent {
  readonly timestamp: string;
  readonly runId: string;
  readonly step: string;
  readonly issueKey?: string;
  readonly payload?: Record<string, unknown>;
}

export function createInitialCheckpoint(runId: string, now = new Date()): NightCheckpoint {
  const iso = now.toISOString();
  return {
    runId,
    startedAt: iso,
    updatedAt: iso,
    cycleCount: 0,
    mergesToday: 0,
    mergesDate: iso.slice(0, 10),
    attemptsByIssue: {},
    completedIssues: [],
    currentPhase: 'idle',
  };
}

export class CheckpointStore {
  readonly checkpointPath: string;
  readonly eventsPath: string;

  constructor(stateDir: string) {
    fs.mkdirSync(stateDir, { recursive: true });
    this.checkpointPath = path.join(stateDir, 'checkpoint.json');
    this.eventsPath = path.join(stateDir, 'omega-events.json');
  }

  /**
   * Loads an existing checkpoint using omega-core's crash-safe reader,
   * or creates a fresh checkpoint if none exists.
   */
  loadOrCreate(runId: string): { checkpoint: NightCheckpoint; resumed: boolean } {
    const { value } = readJsonFileSoft(this.checkpointPath);
    if (value && typeof value === 'object' && 'runId' in value) {
      const loaded = value as NightCheckpoint;
      const today = new Date().toISOString().slice(0, 10);
      if (loaded.mergesDate !== today) {
        return {
          checkpoint: {
            ...loaded,
            mergesToday: 0,
            mergesDate: today,
          },
          resumed: true,
        };
      }
      return { checkpoint: loaded, resumed: true };
    }
    return { checkpoint: createInitialCheckpoint(runId), resumed: false };
  }

  /**
   * Atomically persists checkpoint to state/checkpoint.json (temp + fsync + rename).
   */
  save(checkpoint: NightCheckpoint): NightCheckpoint {
    const updated: NightCheckpoint = {
      ...checkpoint,
      updatedAt: new Date().toISOString(),
    };
    writeJsonFileGuarded(this.checkpointPath, updated, 2);
    return updated;
  }

  /**
   * Atomically appends an Omega checkpoint event to state/omega-events.json.
   */
  recordEvent(event: Omit<OmegaCheckpointEvent, 'timestamp'>): void {
    const { value } = readJsonFileSoft(this.eventsPath);
    const existing = Array.isArray(value) ? (value as OmegaCheckpointEvent[]) : [];
    const next: OmegaCheckpointEvent[] = [
      ...existing,
      {
        ...event,
        timestamp: new Date().toISOString(),
      },
    ];
    writeFileAtomicSync(this.eventsPath, JSON.stringify(next, null, 2));
  }
}
