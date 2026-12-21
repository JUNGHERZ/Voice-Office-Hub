/**
 * Kein Vergrößern auf Telefon und Tablet. Der Viewport in index.html sagt `maximum-scale=1,
 * user-scalable=no`; daran halten sich Android und das Vergrößern von iOS beim Tippen in ein
 * Feld. Zwei Finger lässt Safari auf iPhone und iPad seit iOS 10 trotzdem vergrößern, dort
 * fangen es die Safari-eigenen Gesten-Ereignisse ab. Doppeltippen nimmt `touch-action:
 * manipulation` (app.css). Der Zoom der Bedienungshilfen des Systems wirkt weiter.
 *
 * Nur auf Geräten mit Touchscreen: Safari auf dem Mac meldet das Vergrößern am Trackpad mit
 * denselben Ereignissen, und am Schreibtisch soll es bleiben.
 */
export function preventZoom(target = document, nav = navigator) {
  if (!(nav.maxTouchPoints > 0)) return false;
  const stop = (event) => event.preventDefault();
  for (const type of ["gesturestart", "gesturechange", "gestureend"]) {
    target.addEventListener(type, stop, { passive: false });
  }
  // Zweiter Riegel: Solange zwei Finger vergrößern, meldet iOS an den Berührungen eine `scale` ungleich 1.
  target.addEventListener(
    "touchmove",
    (event) => {
      if (typeof event.scale === "number" && event.scale !== 1) event.preventDefault();
    },
    { passive: false },
  );
  return true;
}
