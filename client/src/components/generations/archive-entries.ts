import type {
  PublicJob,
  ReleaseHistoryItem,
} from "../../../../src/shared/contracts";

export interface ActivityArchiveEntry {
  kind: "activity";
  key: `job:${string}`;
  jobId: string;
  job: PublicJob;
  phase: "building" | "queued";
  queuePosition?: number;
}

export interface ReleaseArchiveEntry {
  kind: "release";
  key: `release:${string}`;
  jobId: string;
  release: ReleaseHistoryItem;
}

export type ArchiveEntry = ActivityArchiveEntry | ReleaseArchiveEntry;

function compareJobs(left: PublicJob, right: PublicJob): number {
  return Date.parse(left.createdAt) - Date.parse(right.createdAt)
    || left.id.localeCompare(right.id);
}

export function archiveEntryTitle(entry: ArchiveEntry): string {
  if (entry.kind === "release") return entry.release.title;
  const normalized = entry.job.prompt.trim().replace(/\s+/gu, " ");
  const points = Array.from(normalized);
  return points.length <= 80 ? normalized : `${points.slice(0, 79).join("")}…`;
}

export function composeArchiveEntries(
  jobs: PublicJob[],
  releases: ReleaseHistoryItem[],
): ArchiveEntry[] {
  const releasedJobs = new Set(releases.map((release) => release.jobId));
  const running = jobs
    .filter((job) => job.status === "running" && !releasedJobs.has(job.id))
    .toSorted(compareJobs);
  const queued = jobs
    .filter((job) => job.status === "queued" && !releasedJobs.has(job.id))
    .toSorted(compareJobs);

  return [
    ...running.map((job): ActivityArchiveEntry => ({
      kind: "activity",
      key: `job:${job.id}`,
      jobId: job.id,
      job,
      phase: "building",
    })),
    ...queued.map((job, index): ActivityArchiveEntry => ({
      kind: "activity",
      key: `job:${job.id}`,
      jobId: job.id,
      job,
      phase: "queued",
      queuePosition: index + 1,
    })),
    ...releases.map((release): ReleaseArchiveEntry => ({
      kind: "release",
      key: `release:${release.releaseId}`,
      jobId: release.jobId,
      release,
    })),
  ];
}
