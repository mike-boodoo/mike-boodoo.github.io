/* The top bar every app page shares: logo, sections, and the Google sign-in button. */
import { backend } from "./backend.js";

export const esc = (s) =>
  String(s ?? "").replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

export function toast(msg, ms = 2600) {
  const t = document.createElement("div");
  t.className = "toast";
  t.textContent = msg;
  document.body.append(t);
  setTimeout(() => t.remove(), ms);
}

const LOGO = `<svg viewBox="0 0 32 32" width="24" height="24" aria-hidden="true">
  <polygon points="16,2 29,9.5 29,22.5 16,30 3,22.5 3,9.5" fill="none" stroke="currentColor" stroke-width="1.5" />
  <path d="M9 16h2l2-5 3 10 3-8 2 3h2" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" /></svg>`;

const GOOGLE = `<svg width="16" height="16" viewBox="0 0 48 48" aria-hidden="true"><path fill="#FFC107" d="M43.6 20.5H42V20H24v8h11.3C33.7 32.7 29.2 36 24 36c-6.6 0-12-5.4-12-12s5.4-12 12-12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 12.9 4 4 12.9 4 24s8.9 20 20 20 20-8.9 20-20c0-1.3-.1-2.4-.4-3.5z"/><path fill="#FF3D00" d="m6.3 14.7 6.6 4.8C14.7 15.1 19 12 24 12c3 0 5.8 1.1 7.9 3l5.7-5.7C34 6.1 29.3 4 24 4 16.3 4 9.7 8.3 6.3 14.7z"/><path fill="#4CAF50" d="M24 44c5.2 0 9.9-2 13.4-5.2l-6.2-5.2c-2 1.5-4.5 2.4-7.2 2.4-5.2 0-9.6-3.3-11.3-8l-6.5 5C9.5 39.6 16.2 44 24 44z"/><path fill="#1976D2" d="M43.6 20.5H42V20H24v8h11.3c-.8 2.2-2.2 4.2-4.1 5.6l6.2 5.2C37 39.2 44 34 44 24c0-1.3-.1-2.4-.4-3.5z"/></svg>`;

const SECTIONS = [
  ["/sessions/", "Public sessions"],
  ["/engineers/", "Find an engineer"],
  ["/mixer/", "Web mixer"],
  ["/studio/", "DAW agent"],
  ["/dashboard/", "Dashboard"],
  ["/my-sessions/", "My farwire"],
];

export function mountShell() {
  const top = document.getElementById("top");
  const here = location.pathname.replace(/index\.html$/, "");
  top.className = "top";
  top.innerHTML = `
    <a class="logo" href="/">${LOGO}<span>Nanofax</span></a>
    <nav aria-label="Sections">${SECTIONS.map(([href, label]) => `<a href="${href}"${here.startsWith(href) ? ' aria-current="page"' : ""}>${label}</a>`).join("")}</nav>
    <div class="auth" id="auth"></div>`;
  if (backend.mode === "demo") {
    const b = document.createElement("div");
    b.className = "banner";
    b.style.cssText = "margin:0;border-radius:0;border-width:0 0 1px;text-align:center";
    b.innerHTML = "Demo mode: no accounts backend is connected yet, so sign-in, listings and requests stay in this browser. Sample listings are not real engineers.";
    top.after(b);
  }
  const render = (u) => {
    const el = document.getElementById("auth");
    if (!u) {
      el.innerHTML = `<button class="btn small ghost" id="signin">${GOOGLE}<span>Sign in with Google</span></button>`;
      el.querySelector("#signin").onclick = () => backend.signIn().catch((e) => toast(e.message));
      return;
    }
    const initial = esc((u.name || "?").trim()[0]?.toUpperCase() || "?");
    el.innerHTML = `<span class="avatar">${u.avatar ? `<img src="${esc(u.avatar)}" alt="" referrerpolicy="no-referrer">` : initial}</span>
      <span class="muted">${esc(u.name)}</span>
      <button class="btn small ghost" id="signout">Sign out</button>`;
    el.querySelector("#signout").onclick = () => backend.signOut().catch((e) => toast(e.message));
  };
  render(backend.user());
  backend.onAuth(render);
}

export const money = (n) => (n == null || n === "" ? null : `$${Number(n).toLocaleString()}`);
