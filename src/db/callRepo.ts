/**
 * Repository mit Ereignis-Zustellung (0.9.0).
 *
 * Die `requests`-Schreibpfade liegen alle in `repository.ts` — genau eine Stelle, an der
 * sich beobachten lässt, was einem Anruf widerfährt. Deshalb hängen die Ereignisse hier
 * und nicht im callHandler: kein Aufrufer muss daran denken, und `passthrough` (das das
 * Repo direkt benutzt) ist ohne Sonderfall mit abgedeckt.
 *
 * | Ereignis          | ausgelöst durch                                        |
 * | ----------------- | ------------------------------------------------------ |
 * | `call.started`    | createRequest, ausgehend markDialing (0.20.0)          |
 * | `call.ringing`    | markRinging (0.20.0, nur ausgehend)                    |
 * | `call.answered`   | markAnswered (0.20.0, nur ausgehend)                   |
 * | `call.ended`      | finalizeRequest mit "completed"/"abandoned"            |
 * | `call.failed`     | finalizeRequest mit "failed", failOrder, Boot-Sweep    |
 * | `recording.ready` | setRecording                                           |
 * | `tool.called`     | appendFunctionCall                                     |
 *
 * Kein Ereignis für `appendTranscript` — die Turns kommen gesammelt in `call.ended`.
 * Ein ausgehender Auftrag, der nie gewählt wurde, meldet nur `call.failed` — ohne
 * vorheriges `call.started`, denn ein Gespräch gab es nie.
 * Ohne `WEBHOOK_URL` ist der Dekorator ein reiner Durchreicher (auch ohne den Nachlesevorgang
 * beim Finalisieren).
 */
import type { Types } from "mongoose";

import { config } from "../config.js";
import { logger } from "../util/logger.js";
import { notifier, type Notifier } from "../webhooks/notifier.js";
import { RequestModel } from "./models/Request.js";
import * as repo from "./repository.js";

const log = logger.child({ mod: "callRepo" });

/** Nach dieser Zeit gilt ein Anruf-Kontext als Leiche (Absturz zwischen Start und Ende). */
const CONTEXT_TTL_MS = 6 * 60 * 60 * 1000;

/** Was die kleinen Ereignisse brauchen, ohne dafür die Datenbank zu lesen. */
interface CallContext {
  id: string;
  channelId?: string;
  mode: "agent" | "passthrough";
  /** Richtung (0.20.0) — steht in jedem Umschlag. */
  direction: "inbound" | "outbound";
  /** `from`/`to` folgen der Richtung: `from` ist, wer anruft — ausgehend die eigene Nummer. */
  from?: string;
  to?: string;
  /** Nummer der Gegenseite (0.20.0), in beiden Richtungen. */
  remoteNumber?: string;
  agentId?: string;
  agentRef?: string;
  externalRef?: string;
  resolverStatus?: "ok" | "unavailable";
  createdAt: Date;
  /** Fehlt bei einem Auftrag, der nie gewählt wurde. */
  startedAt?: Date;
  answeredAt?: Date;
  idempotencyKey?: string;
  /** Testsitzung (0.21.0) — steht dann in jedem Ereignis. */
  test?: boolean;
  seq: number;
}

export interface EventRepoOptions {
  enabled?: boolean;
  /** Nur beim Finalisieren: das fertige Dokument für die volle Nutzlast. */
  loadRequest?: (id: string) => Promise<Record<string, any> | null>;
}

function loadRequestDoc(id: string): Promise<Record<string, any> | null> {
  return RequestModel.findById(id).lean() as Promise<Record<string, any> | null>;
}

export function createEventRepo(
  base: typeof repo,
  sink: Notifier,
  opts: EventRepoOptions = {},
): typeof repo {
  const enabled = opts.enabled ?? !!config.webhooks.url;
  if (!enabled) return base;

  const loadRequest = opts.loadRequest ?? loadRequestDoc;
  const contexts = new Map<string, CallContext>();

  function sweep(now: number): void {
    for (const [id, ctx] of contexts) {
      if (now - ctx.createdAt.getTime() > CONTEXT_TTL_MS) contexts.delete(id);
    }
  }

  /** Umschlag bauen und `seq` weiterzählen. `call.id` steht in JEDEM Ereignis. */
  function envelope(
    ctx: CallContext,
    call: Record<string, unknown>,
    rest: Record<string, unknown> = {},
  ): Record<string, unknown> {
    return {
      seq: ctx.seq++,
      ...(ctx.agentId ? { agentId: ctx.agentId } : {}),
      ...(ctx.agentRef ? { agentRef: ctx.agentRef } : {}),
      ...(ctx.externalRef ? { externalRef: ctx.externalRef } : {}),
      call: {
        id: ctx.id,
        ...(ctx.channelId ? { channelId: ctx.channelId } : {}),
        mode: ctx.mode,
        direction: ctx.direction,
        ...(ctx.from ? { from: ctx.from } : {}),
        ...(ctx.to ? { to: ctx.to } : {}),
        ...(ctx.remoteNumber ? { remoteNumber: ctx.remoteNumber } : {}),
        ...(ctx.startedAt ? { startedAt: ctx.startedAt.toISOString() } : {}),
        ...(ctx.resolverStatus ? { resolverStatus: ctx.resolverStatus } : {}),
        // Testsitzung (0.21.0): in JEDEM Ereignis, damit der Empfänger es nicht abrechnet.
        ...(ctx.test ? { test: true } : {}),
        ...call,
      },
      ...rest,
    };
  }

  function fromDocument(id: string, doc: Record<string, any>): CallContext {
    const startedAt = doc.startedAt ? new Date(doc.startedAt) : undefined;
    return {
      id,
      channelId: doc.channelId,
      mode: doc.mode ?? "agent",
      direction: doc.direction === "outbound" ? "outbound" : "inbound",
      from: doc.callerNumber,
      to: doc.targetNumber,
      remoteNumber: doc.remoteNumber ?? (doc.direction === "outbound" ? undefined : doc.callerNumber),
      agentId: doc.agentId ? String(doc.agentId) : undefined,
      agentRef: doc.agentRef,
      externalRef: doc.externalRef,
      resolverStatus: doc.resolverStatus,
      createdAt: doc.createdAt ? new Date(doc.createdAt) : (startedAt ?? new Date()),
      startedAt,
      answeredAt: doc.answeredAt ? new Date(doc.answeredAt) : undefined,
      idempotencyKey: doc.outbound?.idempotencyKey,
      ...(doc.test === true ? { test: true } : {}),
      seq: 0,
    };
  }

  /** Kontext eines laufenden Anrufs — nach einem Neustart aus dem Dokument rekonstruiert. */
  function context(id: string, doc?: Record<string, any> | null): CallContext | undefined {
    const known = contexts.get(id);
    if (known) return known;
    if (!doc) return undefined;
    const rebuilt = fromDocument(id, doc);
    contexts.set(id, rebuilt);
    return rebuilt;
  }

  async function readDoc(id: string): Promise<Record<string, any> | null> {
    return loadRequest(id).catch((err) => {
      log.warn("Request für Ereignis nicht lesbar", { id, err: String(err) });
      return null;
    });
  }

  /**
   * Abschluss-Ereignis: `call.failed` bei einem Fehlschlag, sonst `call.ended`. Trägt seit
   * 0.20.0 alle Zeitpunkte (`createdAt`, `startedAt` falls gewählt, `answeredAt` falls
   * angenommen) und den `idempotencyKey` — ein verspätetes oder verlorenes `call.started`
   * schadet dann nicht, und ein Auftrag bleibt zuordenbar, auch wenn die Antwort auf
   * `POST /api/calls` den Aufrufer nie erreicht hat.
   */
  function emitEnd(
    ctx: CallContext,
    failed: boolean,
    doc: Record<string, any> | null,
    endedReason?: string,
    metrics?: repo.CallMetrics,
  ): void {
    const endReason = doc?.endedReason ?? endedReason;
    const answeredAt = doc?.answeredAt ? new Date(doc.answeredAt) : ctx.answeredAt;
    const idempotencyKey = doc?.outbound?.idempotencyKey ?? ctx.idempotencyKey;
    sink.emit(
      failed ? "call.failed" : "call.ended",
      envelope(
        ctx,
        {
          createdAt: (doc?.createdAt ? new Date(doc.createdAt) : ctx.createdAt).toISOString(),
          ...(answeredAt ? { answeredAt: answeredAt.toISOString() } : {}),
          ...(doc?.endedAt ? { endedAt: new Date(doc.endedAt).toISOString() } : {}),
          ...(doc?.durationSec !== undefined ? { durationSec: doc.durationSec } : {}),
          ...(doc?.ringSec !== undefined ? { ringSec: doc.ringSec } : {}),
          ...(doc?.language ? { language: doc.language } : {}),
          // Freier String, absichtlich ohne Aufzählung: Ein künftig ergänzter Grund darf
          // beim Empfänger nicht als Validierungsfehler landen.
          ...(endReason ? { endedReason: endReason } : {}),
          // Testsitzung (0.21.0): an welchen Feldern sie scheiterte — Name und Art, nie Wert.
          ...(doc?.fieldErrors?.length ? { errors: doc.fieldErrors } : {}),
          ...(idempotencyKey ? { idempotencyKey } : {}),
        },
        {
          // Inhalt, nicht Metadatum — deshalb neben dem Transkript und nicht im `call`-Block.
          ...(doc?.greetingText ? { greetingText: doc.greetingText } : {}),
          transcript: doc?.transcript ?? [],
          functionCalls: doc?.functionCalls ?? [],
          ...(doc?.transfer ? { transfer: doc.transfer } : {}),
          recording: {
            available: !!doc?.recording?.gridFsId,
            ...(doc?.recording?.durationSec !== undefined
              ? { durationSec: doc.recording.durationSec }
              : {}),
          },
          ...(doc?.metrics ? { metrics: doc.metrics } : metrics ? { metrics } : {}),
        },
      ),
    );
  }

  return {
    ...base,

    async createRequest(input: repo.NewRequestInput): Promise<string> {
      const id = await base.createRequest(input);
      const now = Date.now();
      sweep(now);
      const ctx: CallContext = {
        id,
        channelId: input.channelId,
        mode: input.mode,
        direction: "inbound",
        from: input.callerNumber,
        to: input.targetNumber,
        remoteNumber: input.remoteNumber ?? input.callerNumber,
        agentId: input.agentId ? String(input.agentId) : undefined,
        agentRef: input.agentRef,
        externalRef: input.externalRef,
        resolverStatus: input.resolverStatus,
        createdAt: new Date(now),
        startedAt: new Date(now),
        ...(input.test ? { test: true } : {}),
        seq: 0,
      };
      contexts.set(id, ctx);
      sink.emit("call.started", envelope(ctx, {}));
      return id;
    },

    async markDialing(id: string, channelId: string): Promise<Date | null> {
      const startedAt = await base.markDialing(id, channelId);
      if (!startedAt) return null;
      sweep(Date.now());
      const doc = await readDoc(id);
      // Ohne Dokument trotzdem melden: Das Wählen findet statt, und ein `call.started`
      // ohne Nummern ist besser als keins.
      const ctx = doc
        ? fromDocument(id, { ...doc, startedAt, channelId })
        : ({ id, channelId, mode: "agent", direction: "outbound", createdAt: startedAt, startedAt, seq: 0 } as CallContext);
      contexts.set(id, ctx);
      sink.emit("call.started", envelope(ctx, {}));
      return startedAt;
    },

    async markRinging(id: string): Promise<boolean> {
      const first = await base.markRinging(id);
      const ctx = first ? context(id) : undefined;
      if (ctx) sink.emit("call.ringing", envelope(ctx, { ringingAt: new Date().toISOString() }));
      return first;
    },

    async markAnswered(id: string): Promise<Date> {
      const answeredAt = await base.markAnswered(id);
      const ctx = context(id);
      if (ctx) {
        ctx.answeredAt = answeredAt;
        sink.emit("call.answered", envelope(ctx, { answeredAt: answeredAt.toISOString() }));
      }
      return answeredAt;
    },

    async failOrder(id: string, endedReason: string): Promise<boolean> {
      const done = await base.failOrder(id, endedReason);
      if (!done) return false;
      const doc = await readDoc(id);
      const ctx = context(id, doc);
      if (!ctx) return true;
      contexts.delete(id);
      emitEnd(ctx, true, doc, endedReason);
      return true;
    },

    async failOrphanedRequests(): Promise<string[]> {
      const ids = await base.failOrphanedRequests();
      for (const id of ids) {
        const doc = await readDoc(id);
        const ctx = context(id, doc);
        if (!ctx) continue;
        contexts.delete(id);
        emitEnd(ctx, true, doc, "engine_restart");
      }
      return ids;
    },

    async appendFunctionCall(id: string, call: repo.FunctionCallRecord): Promise<void> {
      await base.appendFunctionCall(id, call);
      const ctx = context(id);
      if (!ctx) return;
      sink.emit(
        "tool.called",
        envelope(ctx, {}, {
          tool: {
            name: call.name,
            arguments: call.arguments,
            result: call.result,
            status: call.status,
            requestedAt: call.requestedAt?.toISOString?.() ?? call.requestedAt,
            completedAt: call.completedAt?.toISOString?.() ?? call.completedAt,
          },
        }),
      );
    },

    async setRecording(
      id: string,
      recording: {
        gridFsId: Types.ObjectId;
        filename: string;
        durationSec?: number;
        channels?: "mixed" | "separate";
      },
    ): Promise<void> {
      await base.setRecording(id, recording);
      const ctx = context(id);
      if (!ctx) return;
      sink.emit(
        "recording.ready",
        envelope(ctx, {}, {
          recording: { available: true, durationSec: recording.durationSec ?? 0 },
        }),
      );
    },

    async finalizeRequest(
      id: string,
      status: repo.CallEndStatus,
      metrics?: repo.CallMetrics,
      endedReason?: string,
      endedAt?: Date,
    ): Promise<void> {
      await base.finalizeRequest(id, status, metrics, endedReason, endedAt);
      // Der einzige Nachlesevorgang: Transkript, Tool-Aufrufe, Transfer, Aufnahme und
      // Metriken stehen erst jetzt vollständig — und er liegt hinter dem Anrufende.
      const doc = await readDoc(id);
      const ctx = context(id, doc);
      if (!ctx) return;
      contexts.delete(id);
      // Nur ein echter Fehlschlag meldet `call.failed`. Ein vor der Annahme aufgelegter
      // Anruf ist ein regulärer Ausgang und kommt als `call.ended` mit
      // `endedReason: "abandoned"` — sonst löste jeder Klingelabbrecher beim Empfänger
      // eine Störungsmeldung aus. Das Ereignis entfällt nicht, weil `call.started` bereits
      // draußen ist und sonst unbeantwortet bliebe.
      emitEnd(ctx, status === "failed", doc, endedReason, metrics);
    },
  };
}

/** Prozessweites Repo inklusive Ereignis-Zustellung — von callHandler und passthrough genutzt. */
export const callRepo: typeof repo = createEventRepo(repo, notifier);
