import { logRecord, recordId, type LogId } from "@/lib/logging/safeLog";

export { recordId };

export async function logPersonal(
  _userId: number | null,
  label: string,
  ids: Record<string, LogId>,
  raw?: unknown,
) {
  try {
    logRecord(label, ids, raw);
  } catch { try { console.log(label, ids); } catch { return; } }
}
