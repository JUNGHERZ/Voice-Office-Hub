/**
 * Aufbewahrungsfrist für Gesprächsinhalte (0.21.6).
 *
 * Für Aufnahmen gibt es seit 0.10.0 `RECORDING_TTL_DAYS`, der Datensatz des Gesprächs blieb
 * unbefristet. Holt ein anderes System die Gespräche per Ereignis ab und löscht sie dort nach
 * eigener Frist, blieb die Kopie hier trotzdem liegen. `REQUEST_TTL_DAYS` schließt die Lücke.
 * `FUNCTION_CALL_TTL_DAYS` gibt den Daten der Werkzeugaufrufe auf Wunsch eine kürzere Frist:
 * Mit eigenen Werkzeugen stehen dort Angaben aus fremden Programmen, etwa aus einem Kalender.
 *
 * **Geleert, nicht gelöscht.** Es gehen Transkript, Zusammenfassung, Begrüßungstext, die
 * Rufnummern, Argumente und Ergebnisse der Werkzeugaufrufe und eine noch vorhandene Aufnahme.
 * Es bleiben Kennungen, Zeiten, Dauer, Endgrund, Verbrauch (`metrics`) und je Werkzeugaufruf
 * Name, Status und Zeiten. So stimmen Abrechnung und Auswertung weiter. `contentExpiredAt` und
 * `functionCallsExpiredAt` sagen, seit wann; API und Verwaltung erklären damit die leeren Felder.
 *
 * **Was wartet.** Nur beendete Gespräche werden geleert: Ein laufendes Gespräch und ein
 * geplanter Auftrag bleiben unberührt. Ein Gespräch, dessen Ereignis noch in der Zustellung
 * steckt, wartet auf den nächsten Lauf, denn der Empfänger liest nach `call.ended` oft nach.
 * Der Lauf gehört deshalb in den Engine-Prozess, dort liegt die Warteschlange der Ereignisse.
 *
 * Bezugszeit ist das Ende des Gesprächs (`endedAt`), ohne Ende die Anlage (`createdAt`), etwa
 * bei einem Gespräch, das ein Neustart abgebrochen hat. Die Anlage liegt nie nach dem Ende,
 * deshalb grenzt sie über den Index vor, und `endedAt` entscheidet.
 *
 * Wie bei den Aufnahmen kein TTL-Index: Der löschte das ganze Dokument, samt der Zahlen, die
 * stehen bleiben sollen.
 */
import { Types } from "mongoose";

import { config } from "../config.js";
import { logger } from "../util/logger.js";
import { notifier } from "../webhooks/notifier.js";
import { deleteRecording } from "./gridfs.js";
import { RequestModel } from "./models/Request.js";

const log = logger.child({ mod: "retention" });

const DAY_MS = 24 * 60 * 60 * 1000;

/** Beendete Gespräche. `queued`, `preparing` und `in_progress` bleiben unberührt. */
export const ENDED_STATUSES = ["completed", "failed", "abandoned"];

/** Gespräche je Abfrage. */
const BATCH = 200;
/** Gespräche je Lauf und Art. Ein Rückstand, etwa beim ersten Einschalten, folgt stündlich. */
const MAX_PER_RUN = 2000;

/** Wird beim Leeren entfernt. Das Transkript wird zur leeren Liste, nicht entfernt. */
const CONTENT_FIELDS = {
  greetingText: "",
  "summary.text": "",
  callerNumber: "",
  targetNumber: "",
  remoteNumber: "",
  forwardedTo: "",
  "transfer.target": "",
  // Am Ende eines Auftrags schon entfernt. Hier für Dokumente, bei denen das nicht geschah.
  "outbound.overlay": "",
  "outbound.voicemail": "",
  recording: "",
};

/** `$[]` verlangt, dass das Array existiert: nur bei Gesprächen mit Werkzeugaufrufen. */
const FUNCTION_CALL_DATA = {
  "functionCalls.$[].arguments": "",
  "functionCalls.$[].result": "",
};

export type RetentionKind = "content" | "functionCalls";

/** Ein abgelaufenes Gespräch, so weit der Lauf es braucht. */
export interface ExpiredCall {
  _id: Types.ObjectId;
  /** Aufnahme, die noch in GridFS liegt. Sie geht mit dem Inhalt. */
  recordingId?: Types.ObjectId;
  hasFunctionCalls: boolean;
}

/** Naht für Tests. In Produktion `requests`, GridFS und der Notifier dieses Prozesses. */
export interface RequestRetentionDeps {
  pendingCallIds: () => string[];
  findExpired: (kind: RetentionKind, cutoff: Date, exclude: Types.ObjectId[], limit: number) => Promise<ExpiredCall[]>;
  deleteRecording: (id: Types.ObjectId) => Promise<void>;
  clearContent: (calls: ExpiredCall[], now: Date) => Promise<number>;
  clearFunctionCalls: (ids: Types.ObjectId[], now: Date) => Promise<number>;
}

/**
 * Abfrage nach abgelaufenen Gesprächen einer Art: beendet, vor dem Stichtag zu Ende (ohne Ende:
 * angelegt), noch nicht geleert, nicht in `exclude`. Für die Werkzeugdaten nur Gespräche mit
 * Werkzeugaufrufen, so passt die Abfrage zum Teilindex.
 */
export function expiredFilter(kind: RetentionKind, cutoff: Date, exclude: Types.ObjectId[] = []): Record<string, unknown> {
  return {
    ...(kind === "content"
      ? { contentExpiredAt: null }
      : { functionCallsExpiredAt: null, "functionCalls.name": { $exists: true } }),
    createdAt: { $lt: cutoff },
    $or: [{ endedAt: { $lt: cutoff } }, { endedAt: null }],
    status: { $in: ENDED_STATUSES },
    ...(exclude.length ? { _id: { $nin: exclude } } : {}),
  };
}

interface ExpiredRow {
  _id: Types.ObjectId;
  recording?: { gridFsId?: Types.ObjectId };
  functionCalls?: Array<{ name?: string }>;
}

const defaultDeps: RequestRetentionDeps = {
  pendingCallIds: () => notifier.pendingCallIds(),
  findExpired: async (kind, cutoff, exclude, limit) => {
    const rows = await RequestModel.find(expiredFilter(kind, cutoff, exclude), {
      "recording.gridFsId": 1,
      "functionCalls.name": 1,
    })
      .sort({ createdAt: 1 })
      .limit(limit)
      .lean<ExpiredRow[]>();
    return rows.map((r) => ({
      _id: r._id,
      ...(r.recording?.gridFsId ? { recordingId: r.recording.gridFsId } : {}),
      hasFunctionCalls: Array.isArray(r.functionCalls) && r.functionCalls.length > 0,
    }));
  },
  deleteRecording: async (id) => {
    try {
      await deleteRecording(id);
    } catch (err) {
      // Schon weg, etwa durch RECORDING_TTL_DAYS: Der Treiber räumt die Chunks trotzdem ab.
      if (/File not found/i.test(String(err))) return;
      throw err;
    }
  },
  clearContent: async (calls, now) => {
    const guard = { contentExpiredAt: null, status: { $in: ENDED_STATUSES } };
    const set = { transcript: [], contentExpiredAt: now };
    const withCalls = calls.filter((c) => c.hasFunctionCalls).map((c) => c._id);
    const without = calls.filter((c) => !c.hasFunctionCalls).map((c) => c._id);
    let cleared = 0;
    if (withCalls.length) {
      const res = await RequestModel.updateMany(
        { _id: { $in: withCalls }, ...guard },
        // `$min`: Hat die eigene Frist der Werkzeugdaten schon gegriffen, bleibt ihr Datum.
        { $set: set, $min: { functionCallsExpiredAt: now }, $unset: { ...CONTENT_FIELDS, ...FUNCTION_CALL_DATA } },
      );
      cleared += res.modifiedCount ?? 0;
    }
    if (without.length) {
      const res = await RequestModel.updateMany({ _id: { $in: without }, ...guard }, { $set: set, $unset: CONTENT_FIELDS });
      cleared += res.modifiedCount ?? 0;
    }
    return cleared;
  },
  clearFunctionCalls: async (ids, now) => {
    const res = await RequestModel.updateMany(
      {
        _id: { $in: ids },
        functionCallsExpiredAt: null,
        status: { $in: ENDED_STATUSES },
        "functionCalls.name": { $exists: true },
      },
      { $set: { functionCallsExpiredAt: now }, $unset: FUNCTION_CALL_DATA },
    );
    return res.modifiedCount ?? 0;
  },
};

export interface RequestSweepResult {
  /** Gespräche, deren Inhalt geleert wurde. */
  cleared: number;
  /** Gespräche, deren Werkzeugdaten nach der eigenen, kürzeren Frist geleert wurden. */
  functionCalls: number;
  /** Mit dem Inhalt gelöschte Aufnahmen. */
  recordings: number;
  /** Aufnahmen, die sich nicht löschen ließen. Ihr Gespräch bleibt bis zum nächsten Lauf. */
  failed: number;
}

/** Gesprächskennung als ObjectId, sonst nichts (der Notifier kennt nur Zeichenketten). */
function objectIds(ids: string[]): Types.ObjectId[] {
  return ids.filter((id) => /^[0-9a-f]{24}$/i.test(id)).map((id) => new Types.ObjectId(id));
}

/**
 * Einmal aufräumen. Ohne Frist ein No-op, es wird dann nicht einmal gelesen. Die Werkzeugdaten
 * laufen gesondert nur, wenn ihre Frist kürzer ist; sonst gehen sie mit dem Inhalt.
 */
export async function sweepRequests(
  opts: {
    ttlDays?: number;
    functionCallTtlDays?: number;
    now?: Date;
    deps?: Partial<RequestRetentionDeps>;
  } = {},
): Promise<RequestSweepResult> {
  const ttlDays = opts.ttlDays ?? config.requestTtlDays;
  const fcTtlDays = opts.functionCallTtlDays ?? config.functionCallTtlDays;
  const result: RequestSweepResult = { cleared: 0, functionCalls: 0, recordings: 0, failed: 0 };
  const content = ttlDays > 0;
  const functionCalls = fcTtlDays > 0 && (!content || fcTtlDays < ttlDays);
  if (!content && !functionCalls) return result;

  const deps = { ...defaultDeps, ...opts.deps };
  const now = opts.now ?? new Date();
  const pending = objectIds(deps.pendingCallIds());

  if (content) {
    const cutoff = new Date(now.getTime() - ttlDays * DAY_MS);
    // Was dieser Lauf schon gesehen hat, kommt nicht wieder, auch wenn es stehen blieb.
    const seen = [...pending];
    let handled = 0;
    while (handled < MAX_PER_RUN) {
      const limit = Math.min(BATCH, MAX_PER_RUN - handled);
      const batch = await deps.findExpired("content", cutoff, seen, limit);
      handled += batch.length;
      seen.push(...batch.map((c) => c._id));
      const ready: ExpiredCall[] = [];
      for (const call of batch) {
        if (call.recordingId) {
          try {
            await deps.deleteRecording(call.recordingId);
            result.recordings += 1;
          } catch (err) {
            // Inhalt geleert, Aufnahme noch da, das darf es nicht geben: Das Gespräch wartet.
            result.failed += 1;
            log.warn("Aufnahme eines abgelaufenen Gesprächs nicht gelöscht", { id: String(call._id), err: String(err) });
            continue;
          }
        }
        ready.push(call);
      }
      if (ready.length) result.cleared += await deps.clearContent(ready, now);
      if (batch.length < limit) break;
    }
  }

  if (functionCalls) {
    const cutoff = new Date(now.getTime() - fcTtlDays * DAY_MS);
    const seen = [...pending];
    let handled = 0;
    while (handled < MAX_PER_RUN) {
      const limit = Math.min(BATCH, MAX_PER_RUN - handled);
      const batch = await deps.findExpired("functionCalls", cutoff, seen, limit);
      handled += batch.length;
      seen.push(...batch.map((c) => c._id));
      if (batch.length) result.functionCalls += await deps.clearFunctionCalls(batch.map((c) => c._id), now);
      if (batch.length < limit) break;
    }
  }

  if (result.cleared || result.functionCalls || result.recordings || result.failed) {
    log.info("Gesprächsinhalte verfallen", { ...result, ttlDays, functionCallTtlDays: fcTtlDays });
  }
  return result;
}

let running = false;

/** Ein Lauf, der länger braucht als eine Stunde, wird nicht vom nächsten überholt. */
async function runOnce(): Promise<void> {
  if (running) return;
  running = true;
  try {
    await sweepRequests();
  } catch (err) {
    log.warn("Aufräumlauf für Gespräche fehlgeschlagen", { err: String(err) });
  } finally {
    running = false;
  }
}

/** Stündlicher Lauf plus ein Durchgang beim Start. Ohne Frist wird kein Timer gestellt. */
export function startRequestRetention(): void {
  const { requestTtlDays, functionCallTtlDays } = config;
  if (requestTtlDays <= 0 && functionCallTtlDays <= 0) return;
  if (requestTtlDays > 0 && functionCallTtlDays >= requestTtlDays) {
    log.warn("FUNCTION_CALL_TTL_DAYS ist nicht kürzer als REQUEST_TTL_DAYS und wirkt nicht", {
      requestTtlDays,
      functionCallTtlDays,
    });
  }
  log.info("Aufbewahrungsfrist für Gespräche aktiv", { requestTtlDays, functionCallTtlDays });
  void runOnce();
  const timer = setInterval(() => void runOnce(), 60 * 60 * 1000);
  timer.unref?.();
}
