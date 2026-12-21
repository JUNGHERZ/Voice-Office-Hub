import { test } from "node:test";
import assert from "node:assert/strict";
// @ts-expect-error — Browser-Modul ohne Typen
import { preventZoom } from "../webui/js/no-zoom.js";

function fire(target: EventTarget, type: string, scale?: number): boolean {
  const event = new Event(type, { cancelable: true });
  if (scale !== undefined) Object.defineProperty(event, "scale", { value: scale });
  target.dispatchEvent(event);
  return event.defaultPrevented;
}

test("no-zoom: auf Touch-Geräten sind die Safari-Gesten gesperrt", () => {
  const target = new EventTarget();
  assert.equal(preventZoom(target, { maxTouchPoints: 5 }), true);
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    assert.equal(fire(target, type), true, type);
  }
  // Zwei Finger, die vergrößern, ja — ein Finger, der scrollt, bleibt frei.
  assert.equal(fire(target, "touchmove", 1.4), true);
  assert.equal(fire(target, "touchmove", 1), false);
  assert.equal(fire(target, "touchmove"), false);
});

test("no-zoom: ohne Touchscreen (Safari auf dem Mac) bleibt das Trackpad-Vergrößern", () => {
  const target = new EventTarget();
  assert.equal(preventZoom(target, { maxTouchPoints: 0 }), false);
  assert.equal(fire(target, "gesturestart"), false);
  assert.equal(fire(target, "touchmove", 1.4), false);
});
