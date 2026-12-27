export type AnnouncementDigest = {
  version?: unknown;
  until?: string;
  ticketIds?: number[];
  runAt?: string;
};

export function announcementDigest(body: unknown): AnnouncementDigest | null {
  if (!body || typeof body !== "object") return null;
  const digest = (body as { digest?: unknown }).digest;
  if (!digest || typeof digest !== "object") return null;
  return digest as AnnouncementDigest;
}

export function isOutdatedDigest(body: unknown, currentVersion: number): boolean {
  const digest = announcementDigest(body);
  if (!digest) return false;
  const version = typeof digest.version === "number" ? digest.version : 0;
  return version < currentVersion;
}

export function digestUntil(body: unknown): Date | null {
  const until = announcementDigest(body)?.until;
  if (typeof until !== "string") return null;
  const parsed = new Date(until);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}
