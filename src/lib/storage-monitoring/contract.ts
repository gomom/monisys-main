/** Contract between the console and the storage-monitoring backend (live or mock). */
import type {
  ConnectionTest, EventFilters, EventPage, HistoryEntry, PolicyOption, SensorOption, StorageTarget, TargetInput,
} from "./types";

export interface StorageMonitoringApi {
  readonly mode: "live" | "mock";
  listTargets(): Promise<StorageTarget[]>;
  eventCounts(from: string, to: string): Promise<{ eventsInPeriod: number; policyMatchesInPeriod: number; lastEventAt: string | null }>;
  createTarget(input: TargetInput): Promise<StorageTarget>;
  updateTarget(id: string, expectedVersion: number, input: TargetInput): Promise<StorageTarget>;
  setEnabled(id: string, expectedVersion: number, enabled: boolean): Promise<StorageTarget>;
  removeTarget(id: string): Promise<void>;
  requestTest(input: TargetInput, targetId: string | null): Promise<string>;
  getTest(testId: string): Promise<ConnectionTest>;
  listEvents(filters: EventFilters): Promise<EventPage>;
  targetHistory(targetId: string): Promise<HistoryEntry[]>;
  listPolicies(): Promise<PolicyOption[]>;
  listSensors(): Promise<SensorOption[]>;
  /** Records an export in the audit log. Exports must not proceed if this fails. */
  logExport(rows: number, from: string, to: string): Promise<void>;
}

/** Raised when a row changed since it was loaded (optimistic concurrency). */
export class ConflictError extends Error {
  constructor() {
    super("This target was changed by someone else. Reload and try again.");
    this.name = "ConflictError";
  }
}

/** Tests without an answer after this are shown as expired (no sensor picked them up). */
export const TEST_EXPIRY_MS = 120_000;
