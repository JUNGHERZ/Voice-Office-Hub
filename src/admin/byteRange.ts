/**
 * Teilabrufe für Aufnahmen (0.21.5).
 *
 * Safari auf iPhone und iPad spielt Audio nur ab, wenn der Server Teilabrufe beantwortet: Es fragt
 * zuerst `Range: bytes=0-1` und erwartet `206` mit `Content-Range`. Bekommt es die ganze Datei mit
 * `200` und ohne Länge, zeigt der Player ein Ausrufezeichen. Chrome und Firefox spielen auch dann.
 *
 * Unterstützt wird genau ein Bereich in den drei Formen aus RFC 9110 (`a-b`, `a-`, `-n`). Mehrere
 * Bereiche und unlesbare Angaben werden übergangen, dann kommt die ganze Datei — das erlaubt die
 * RFC ausdrücklich, und kein Browser fragt eine Aufnahme in mehreren Stücken auf einmal an.
 */

/** Ein Byte-Bereich, beide Enden eingeschlossen — so, wie er in `Content-Range` steht. */
export interface ByteRange {
  start: number;
  end: number;
}

/**
 * `undefined` = ganze Datei senden, `"unsatisfiable"` = 416, sonst der Bereich, auf die Dateigröße
 * gekürzt.
 */
export function parseByteRange(header: string | undefined, size: number): ByteRange | "unsatisfiable" | undefined {
  if (!header) return undefined;
  const match = /^\s*bytes\s*=\s*(\d*)\s*-\s*(\d*)\s*$/i.exec(header);
  if (!match) return undefined;
  const [, first, last] = match;
  if (!first && !last) return undefined;

  if (!first) {
    // Die letzten n Bytes.
    const suffix = Number(last);
    if (!Number.isSafeInteger(suffix)) return undefined;
    if (suffix === 0 || size === 0) return "unsatisfiable";
    return { start: Math.max(0, size - suffix), end: size - 1 };
  }

  const start = Number(first);
  const end = last ? Number(last) : size - 1;
  if (!Number.isSafeInteger(start) || !Number.isSafeInteger(end)) return undefined;
  if (last && end < start) return undefined;
  if (start >= size) return "unsatisfiable";
  return { start, end: Math.min(end, size - 1) };
}
