/**
 * Leerer JSON-Body (0.20.1).
 *
 * Viele HTTP-Clients setzen `content-type: application/json` bei jeder Anfrage, auch bei
 * einem POST ohne Nutzlast wie `POST /api/calls/:id/cancel`. Fastify lehnt einen leeren Body
 * mit diesem Typ ab (400, FST_ERR_CTP_EMPTY_JSON_BODY). Die Absicht des Aufrufers ist aber
 * eindeutig, ein leerer Body gilt hier deshalb als fehlender Body.
 *
 * Alles andere bleibt beim Standardparser, auch der Schutz vor `__proto__` und `constructor`
 * mit denselben Einstellungen wie in Fastifys Vorgabe. Routen mit Body-Schema lehnen einen
 * fehlenden Body weiterhin selbst ab.
 */
import type { FastifyInstance } from "fastify";

export function acceptEmptyJsonBody(app: FastifyInstance): void {
  const parseJson = app.getDefaultJsonParser("error", "error");
  app.removeContentTypeParser("application/json");
  app.addContentTypeParser("application/json", { parseAs: "string" }, (req, body, done) => {
    // parseAs "string" liefert einen String, die Typen lassen auch einen Buffer zu.
    const text = typeof body === "string" ? body : body.toString("utf8");
    if (text.trim() === "") {
      done(null, undefined);
      return;
    }
    parseJson(req, text, done);
  });
}
