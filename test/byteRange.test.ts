import "./helpers/env.js"; // MUSS erster Import bleiben (ENV-Pinning vor config-Load)

import assert from "node:assert/strict";
import { test } from "node:test";

import { parseByteRange } from "../src/admin/byteRange.js";

// Safari fragt zuerst genau zwei Bytes ab und spielt nur, wenn `206` kommt.
test("Range: der erste Abruf von Safari (bytes=0-1)", () => {
  assert.deepEqual(parseByteRange("bytes=0-1", 96_044), { start: 0, end: 1 });
});

test("Range: offenes Ende und Ende hinter der Datei werden auf die Größe gekürzt", () => {
  assert.deepEqual(parseByteRange("bytes=1000-", 96_044), { start: 1000, end: 96_043 });
  assert.deepEqual(parseByteRange("bytes=0-999999", 96_044), { start: 0, end: 96_043 });
});

test("Range: die letzten n Bytes, auch mehr als die Datei hat", () => {
  assert.deepEqual(parseByteRange("bytes=-500", 96_044), { start: 95_544, end: 96_043 });
  assert.deepEqual(parseByteRange("bytes=-200000", 96_044), { start: 0, end: 96_043 });
});

test("Range: Einheit ohne Rücksicht auf Groß- und Kleinschreibung, Leerraum erlaubt", () => {
  assert.deepEqual(parseByteRange("Bytes = 10 - 20", 100), { start: 10, end: 20 });
});

test("Range: hinter dem Dateiende oder leerer Rest → 416", () => {
  assert.equal(parseByteRange("bytes=96044-", 96_044), "unsatisfiable");
  assert.equal(parseByteRange("bytes=-0", 96_044), "unsatisfiable");
  assert.equal(parseByteRange("bytes=0-1", 0), "unsatisfiable");
  assert.equal(parseByteRange("bytes=-5", 0), "unsatisfiable");
});

// Unlesbares und mehrere Bereiche: übergehen und die ganze Datei schicken, wie RFC 9110 es erlaubt.
test("Range: ohne Angabe, unlesbar, verkehrt herum oder mehrere Bereiche → ganze Datei", () => {
  for (const header of [undefined, "", "bytes=-", "items=0-1", "bytes=5-2", "bytes=0-1,4-5", "bytes=abc-", "bytes=99999999999999999999-"]) {
    assert.equal(parseByteRange(header, 96_044), undefined, String(header));
  }
});
