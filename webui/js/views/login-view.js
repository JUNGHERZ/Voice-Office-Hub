/*
 * Login-Gate: Passwort → POST /api/login. Bei Erfolg feuert "auth-changed", worauf app.js
 * die App lädt. Eigenständiger Screen ohne Navigation, im Look der übrigen Ansichten.
 */
import { define, html } from "hybrids";

import { api } from "../api.js";

async function submit(host, e) {
  e.preventDefault();
  if (host.busy) return;
  const input = host.querySelector("#login-pw");
  host.error = "";
  host.busy = true;
  try {
    await api.login(input ? input.value : "");
    host.dispatchEvent(new CustomEvent("auth-changed", { bubbles: true, composed: true }));
  } catch (err) {
    host.error = err && err.status === 401 ? "Falsches Passwort." : "Anmeldung fehlgeschlagen.";
    input?.focus();
  } finally {
    host.busy = false;
  }
}

export default define({
  tag: "login-view",
  busy: false,
  error: "",
  render: {
    value: ({ busy, error }) => html`
      <div class="vo-login vo-app">
        <form class="vo-login__card glass-card" onsubmit="${submit}" novalidate>
          <span class="vo-logo vo-logo--lg" aria-hidden="true"><svg viewBox="0 0 512 512"><path d="M150 150v60M203 120v120M256 96v168M309 120v120M362 150v60"></path><text x="256" y="430">HUB</text></svg></span>
          <h1 class="vo-login__title">Voice-Office-Hub</h1>
          <p class="vo-login__sub">Admin-Anmeldung</p>
          <div class="glass-input-group" style="text-align:start">
            <label class="glass-label" for="login-pw">Passwort</label>
            <input class="glass-input" id="login-pw" type="password" autocomplete="current-password" placeholder="••••••••" aria-describedby="login-err" required />
          </div>
          ${error && html`<p class="vo-error" id="login-err" role="alert">${error}</p>`}
          <button class="glass-btn glass-btn--primary" type="submit" disabled="${busy}">
            ${busy ? "Anmelden …" : "Anmelden"}
          </button>
        </form>
      </div>
    `,
    shadow: false,
  },
});
