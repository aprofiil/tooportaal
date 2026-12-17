/* A-Profiil tööportaal */
(function () {
  "use strict";

  const sb = window.supabase.createClient(window.APP_CONFIG.supabaseUrl, window.APP_CONFIG.supabaseKey);
  const main = document.getElementById("main");
  const nav = document.getElementById("mainnav");

  const state = {
    session: null,
    me: null,          // own profile
    people: {},        // id -> profile
    recovering: false, // password reset in progress
    plan: { mine: false, past: false, editing: null, adding: false },
    loginTab: "login",
  };

  /* ---------- helpers ---------- */

  const esc = (v) => String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const todayStr = () => new Date().toLocaleDateString("sv-SE");
  const parseDate = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const fmtLong = (s) => cap(parseDate(s).toLocaleDateString("et-EE", { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  const fmtShort = (s) => parseDate(s).toLocaleDateString("et-EE", { day: "numeric", month: "numeric", year: "numeric" });
  const fmtTime = (t) => (t ? t.slice(0, 5) : "");
  const fmtStamp = (ts) => new Date(ts).toLocaleString("et-EE", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const isAdmin = () => state.me && state.me.role === "admin";
  const personName = (id) => { const p = state.people[id]; return p ? (p.full_name || p.email) : "Eemaldatud kasutaja"; };

  function dayCounts(start, end) {
    let all = 0, work = 0;
    const d = parseDate(start), e = parseDate(end);
    while (d <= e) { all++; const w = d.getDay(); if (w !== 0 && w !== 6) work++; d.setDate(d.getDate() + 1); }
    return { all, work };
  }
  function daysText(start, end) {
    const { all, work } = dayCounts(start, end);
    return `${all} ${all === 1 ? "päev" : "päeva"}, neist ${work} ${work === 1 ? "tööpäev" : "tööpäeva"}`;
  }

  const KINDS = { vacation: "Puhkus", sick: "Haigusleht", unpaid: "Palgata puhkus", other: "Muu" };
  const STATUS = { pending: "Ootel", approved: "Kinnitatud", rejected: "Tagasi lükatud" };
  const statusBadge = (s) => `<span class="status status-${esc(s)}">${esc(STATUS[s] || s)}</span>`;

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 4000);
  }

  function friendlyError(err) {
    const m = (err && (err.message || err.error_description || String(err))) || "";
    if (/Invalid login credentials/i.test(m)) return "Vale e-posti aadress või parool.";
    if (/Email not confirmed/i.test(m)) return "Konto pole veel kinnitatud. Vaata oma e-posti ja vajuta kinnituslingile.";
    if (/Database error saving new user|NOT_INVITED/i.test(m)) return "Selle e-posti aadressiga ei saa kontot luua. Palu juhil sind enne tööportaali lisada.";
    if (/already registered|already been registered/i.test(m)) return "Selle e-posti aadressiga on konto juba olemas. Logi sisse.";
    if (/Password should be at least/i.test(m)) return "Parool peab olema vähemalt 8 märki pikk.";
    if (/rate limit|too many/i.test(m)) return "Liiga palju katseid. Oota mõni minut ja proovi uuesti.";
    if (/dates_in_order/i.test(m)) return "Lõppkuupäev ei saa olla enne alguskuupäeva.";
    if (/Failed to fetch|NetworkError/i.test(m)) return "Ühendus puudub. Kontrolli internetti ja proovi uuesti.";
    return "Midagi läks valesti. Proovi uuesti. (" + m + ")";
  }

  function formData(form) {
    const o = {}; new FormData(form).forEach((v, k) => { o[k] = typeof v === "string" ? v.trim() : v; }); return o;
  }

  async function busy(btn, fn) {
    if (btn) btn.disabled = true;
    try { await fn(); } finally { if (btn) btn.disabled = false; }
  }

  function showError(container, err) {
    const box = container.querySelector(".form-msg");
    if (box) { box.className = "form-msg error"; box.textContent = friendlyError(err); box.hidden = false; box.scrollIntoView({ block: "nearest" }); }
    else toast(friendlyError(err));
  }

  /* ---------- routing ---------- */

  // Managers: requests and calendar first. Employees: work plan, calendar, team.
  const ROUTES = {
    "taotlused": { title: "Taotlused", render: renderRequests, admin: true },
    "kalender": { title: "Kalender", render: renderCalendar },
    "plaan": { title: "Tööplaan", render: renderPlan },
    "tootajad": { title: "Töötajad", render: () => (isAdmin() ? renderPeople() : renderTeam()) },
    "puhkus": { title: "Minu puhkused", render: renderMyTimeOff },
  };

  const homeRoute = () => (isAdmin() ? "taotlused" : "plaan");

  function currentRoute() {
    const r = location.hash.replace(/^#\/?/, "").split("?")[0];
    return ROUTES[r] ? r : homeRoute();
  }

  async function renderNav() {
    if (!state.me) { nav.hidden = true; return; }
    let pending = 0;
    if (isAdmin()) {
      const { count } = await sb.from("time_off_requests").select("id", { count: "exact", head: true }).eq("status", "pending");
      pending = count || 0;
    }
    const r = currentRoute();
    const order = isAdmin() ? ["taotlused", "kalender", "plaan", "tootajad", "puhkus"] : ["plaan", "kalender", "tootajad", "puhkus"];
    const items = order.map((k) => [k, ROUTES[k]]);
    nav.innerHTML = "<ul>" + items.map(([k, v]) =>
      `<li><a href="#/${k}"${k === r ? ' aria-current="page"' : ""}>${esc(v.title)}${k === "taotlused" && pending ? `<span class="nav-count" aria-label="${pending} ootel">${pending}</span>` : ""}</a></li>`
    ).join("") + "</ul>";
    nav.hidden = false;
  }

  async function route() {
    if (state.recovering) return renderNewPassword();
    if (!state.session) return renderLogin();
    if (!state.me) return renderNoAccess();
    const r = currentRoute();
    if (ROUTES[r].admin && !isAdmin()) { location.hash = "#/"; return; }
    document.title = ROUTES[r].title + " | A-Profiil tööportaal";
    renderNav();
    try { await ROUTES[r].render(); }
    catch (e) { main.innerHTML = `<div class="error">${esc(friendlyError(e))}</div>`; }
  }

  window.addEventListener("hashchange", () => { state.plan.editing = null; state.plan.adding = false; route().then(() => main.focus()); });

  /* ---------- auth ---------- */

  async function loadMe() {
    state.me = null; state.people = {};
    if (!state.session) return;
    const { data, error } = await sb.from("profiles").select("*").order("full_name");
    if (error) throw error;
    data.forEach((p) => { state.people[p.id] = p; });
    state.me = state.people[state.session.user.id] || null;
  }

  function updateUserBox() {
    const box = document.getElementById("user-box");
    if (state.session && !state.recovering) {
      document.getElementById("user-name").textContent = state.me
        ? (state.me.full_name || state.me.email) + (isAdmin() ? " (juht)" : "")
        : state.session.user.email;
      box.hidden = false;
    } else box.hidden = true;
  }

  document.getElementById("logout").addEventListener("click", async () => {
    await sb.auth.signOut();
  });

  sb.auth.onAuthStateChange((event, session) => {
    // Run outside the auth callback to avoid blocking the client.
    setTimeout(async () => {
      if (event === "PASSWORD_RECOVERY") state.recovering = true;
      const changedUser = (session && session.user.id) !== (state.session && state.session.user.id);
      state.session = session;
      if (event === "SIGNED_OUT") { state.me = null; state.recovering = false; state.loginTab = "login"; state.cal = null; if (location.hash) history.replaceState(null, "", location.pathname); }
      if (changedUser || event === "INITIAL_SESSION" || event === "USER_UPDATED") {
        try { await loadMe(); } catch (e) { main.innerHTML = `<div class="error">${esc(friendlyError(e))}</div>`; return; }
        updateUserBox();
        await route();
      }
    }, 0);
  });

  function renderLogin() {
    nav.hidden = true;
    document.title = "Sisselogimine | A-Profiil tööportaal";
    const tab = state.loginTab;
    main.innerHTML = `
      <div class="login-wrap">
        <h1>Tere tulemast</h1>
        <p class="lead">A-Profiili tööportaal: tööplaan ja puhkuste taotlemine.</p>
        <div class="tabs" role="tablist">
          <button type="button" role="tab" data-tab="login" aria-selected="${tab === "login"}">Logi sisse</button>
          <button type="button" role="tab" data-tab="signup" aria-selected="${tab === "signup"}">Loo konto</button>
        </div>
        ${tab === "login" ? `
          <form id="login-form" novalidate>
            <div class="field"><label for="l-email">E-posti aadress</label>
              <input id="l-email" name="email" type="email" autocomplete="email" required></div>
            <div class="field"><label for="l-pass">Parool</label>
              <input id="l-pass" name="password" type="password" autocomplete="current-password" required></div>
            <div class="form-msg" hidden></div>
            <div class="actions">
              <button class="btn" type="submit">Logi sisse</button>
              <button class="plain-link" type="button" id="forgot">Unustasid parooli?</button>
            </div>
          </form>` : tab === "signup" ? `
          <p>Konto saab luua ainult selle e-posti aadressiga, mille juht on tööportaali lisanud.</p>
          <form id="signup-form" novalidate>
            <div class="field"><label for="s-name">Ees- ja perekonnanimi</label>
              <input id="s-name" name="full_name" autocomplete="name" required></div>
            <div class="field"><label for="s-email">E-posti aadress</label>
              <input id="s-email" name="email" type="email" autocomplete="email" required></div>
            <div class="field"><label for="s-pass">Vali parool</label>
              <input id="s-pass" name="password" type="password" autocomplete="new-password" minlength="8" required>
              <span class="hint">Vähemalt 8 märki.</span></div>
            <div class="form-msg" hidden></div>
            <div class="actions"><button class="btn" type="submit">Loo konto</button></div>
          </form>` : `
          <p>Sisesta oma e-posti aadress. Saadame sulle lingi, millega saad uue parooli valida.</p>
          <form id="reset-form" novalidate>
            <div class="field"><label for="r-email">E-posti aadress</label>
              <input id="r-email" name="email" type="email" autocomplete="email" required></div>
            <div class="form-msg" hidden></div>
            <div class="actions">
              <button class="btn" type="submit">Saada link</button>
              <button class="plain-link" type="button" data-tab="login">Tagasi sisselogimise juurde</button>
            </div>
          </form>`}
      </div>`;

    main.querySelectorAll("[data-tab]").forEach((b) => b.addEventListener("click", () => { state.loginTab = b.dataset.tab; renderLogin(); }));
    const forgot = main.querySelector("#forgot");
    if (forgot) forgot.addEventListener("click", () => { state.loginTab = "reset"; renderLogin(); });

    const lf = main.querySelector("#login-form");
    if (lf) lf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(lf);
      if (!d.email || !d.password) return showError(lf, { message: "Täida mõlemad väljad." });
      busy(lf.querySelector("button[type=submit]"), async () => {
        const { error } = await sb.auth.signInWithPassword({ email: d.email, password: d.password });
        if (error) showError(lf, error);
      });
    });

    const sf = main.querySelector("#signup-form");
    if (sf) sf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(sf);
      if (!d.full_name || !d.email || !d.password) return showError(sf, { message: "Täida kõik väljad." });
      if (d.password.length < 8) return showError(sf, { message: "Password should be at least 8" });
      busy(sf.querySelector("button[type=submit]"), async () => {
        const { data, error } = await sb.auth.signUp({
          email: d.email, password: d.password,
          options: { data: { full_name: d.full_name }, emailRedirectTo: location.origin + location.pathname },
        });
        if (error) return showError(sf, error);
        if (!data.session) {
          main.querySelector(".login-wrap").innerHTML = `<h1>Peaaegu valmis</h1>
            <div class="notice">Saatsime aadressile ${esc(d.email)} kinnituskirja. Ava kiri ja vajuta lingile. Seejärel saad sisse logida.</div>`;
        }
      });
    });

    const rf = main.querySelector("#reset-form");
    if (rf) rf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(rf);
      if (!d.email) return showError(rf, { message: "Sisesta e-posti aadress." });
      busy(rf.querySelector("button[type=submit]"), async () => {
        const { error } = await sb.auth.resetPasswordForEmail(d.email, { redirectTo: location.origin + location.pathname });
        if (error) return showError(rf, error);
        const m = rf.querySelector(".form-msg");
        m.className = "form-msg notice"; m.hidden = false;
        m.textContent = "Kui see aadress on tööportaalis olemas, saabub sinna mõne minuti jooksul kiri.";
      });
    });
  }

  function renderNewPassword() {
    nav.hidden = true; updateUserBox();
    main.innerHTML = `
      <div class="login-wrap">
        <h1>Vali uus parool</h1>
        <form id="np-form" novalidate>
          <div class="field"><label for="np">Uus parool</label>
            <input id="np" name="password" type="password" autocomplete="new-password" minlength="8" required>
            <span class="hint">Vähemalt 8 märki.</span></div>
          <div class="form-msg" hidden></div>
          <div class="actions"><button class="btn" type="submit">Salvesta parool</button></div>
        </form>
      </div>`;
    const f = main.querySelector("#np-form");
    f.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(f);
      if (!d.password || d.password.length < 8) return showError(f, { message: "Password should be at least 8" });
      busy(f.querySelector("button"), async () => {
        const { error } = await sb.auth.updateUser({ password: d.password });
        if (error) return showError(f, error);
        state.recovering = false; toast("Parool on muudetud."); location.hash = "#/"; updateUserBox(); route();
      });
    });
  }

  function renderNoAccess() {
    nav.hidden = true;
    main.innerHTML = `<h1>Ligipääs puudub</h1>
      <p class="lead">Sinu konto pole tööportaaliga seotud. Palu juhil sind uuesti lisada.</p>`;
  }

  /* ---------- work plan ---------- */

  async function renderPlan() {
    const p = state.plan;
    let q = sb.from("work_items").select("*, work_comments(*)").order("work_date").order("start_time", { nullsFirst: true });
    if (!p.past) q = q.gte("work_date", todayStr());
    else q = q.gte("work_date", new Date(Date.now() - 1000 * 60 * 60 * 24 * 90).toLocaleDateString("sv-SE"));
    if (p.mine) q = q.eq("assigned_to", state.me.id);
    const { data: items, error } = await q;
    if (error) throw error;

    const groups = {};
    items.forEach((it) => { (groups[it.work_date] = groups[it.work_date] || []).push(it); });
    const today = todayStr();
    const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString("sv-SE");

    main.innerHTML = `
      <div class="page-head">
        <h1>Tööplaan</h1>
        ${isAdmin() && !p.adding ? `<button class="btn" data-act="add">Lisa uus töö</button>` : ""}
      </div>
      <p class="lead">${isAdmin() ? "Lisa tööd koos kliendi andmete, kuupäeva ja kellaajaga. Töötajad näevad plaani ja saavad kommentaare lisada." : "Siin on meeskonna tööd. Igale tööle saad lisada kommentaari."}</p>
      ${p.adding ? workForm(null) : ""}
      <div class="toolbar">
        <div class="seg" role="group" aria-label="Kelle tööd">
          <button type="button" data-act="mine" data-v="0" aria-pressed="${!p.mine}">Kõik tööd</button>
          <button type="button" data-act="mine" data-v="1" aria-pressed="${p.mine}">Minu tööd</button>
        </div>
        <label class="checkbox"><input type="checkbox" data-act="past" ${p.past ? "checked" : ""}> Näita ka möödunud töid (90 päeva)</label>
      </div>
      ${items.length === 0 ? `<div class="empty">${p.mine ? "Sulle pole praegu ühtegi tööd määratud." : "Tööplaanis pole praegu ühtegi tööd."}</div>` : ""}
      ${Object.keys(groups).map((date) => `
        <div class="day-head">
          <h2>${esc(fmtLong(date))}</h2>
          ${date === today ? '<span class="day-tag">Täna</span>' : date === tomorrow ? '<span class="day-tag">Homme</span>' : date < today ? '<span class="day-tag past">Möödunud</span>' : ""}
        </div>
        ${groups[date].map((it) => p.editing === it.id ? workForm(it) : workCard(it)).join("")}
      `).join("")}`;
    bindPlan();
  }

  function workCard(it) {
    const time = it.start_time ? (fmtTime(it.start_time) + (it.end_time ? " - " + fmtTime(it.end_time) : "")) : "Kellaaeg määramata";
    const rows = [];
    if (it.client_name) rows.push(["Klient", esc(it.client_name)]);
    if (it.client_phone) rows.push(["Telefon", `<a href="tel:${esc(it.client_phone.replace(/\s/g, ""))}">${esc(it.client_phone)}</a>`]);
    if (it.client_email) rows.push(["E-post", `<a href="mailto:${esc(it.client_email)}">${esc(it.client_email)}</a>`]);
    if (it.address) rows.push(["Aadress", `${esc(it.address)} <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(it.address)}" target="_blank" rel="noopener">(kaart)</a>`]);
    rows.push(["Tegija", it.assigned_to ? esc(personName(it.assigned_to)) : "Määramata"]);
    const comments = (it.work_comments || []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
    return `
      <article class="card" id="w-${esc(it.id)}">
        <div class="work-top">
          <div>
            <div class="work-time">${esc(time)}</div>
            <div class="work-title">${esc(it.title)}</div>
          </div>
          ${isAdmin() ? `<div class="actions" style="margin-top:0">
            <button class="btn btn-secondary btn-small" data-act="edit" data-id="${esc(it.id)}">Muuda</button>
            <button class="btn btn-secondary btn-small" data-act="del" data-id="${esc(it.id)}">Kustuta</button></div>` : ""}
        </div>
        <dl class="info">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>
        ${it.details ? `<div class="details">${esc(it.details)}</div>` : ""}
        <div class="comments">
          <h3>Kommentaarid (${comments.length})</h3>
          ${comments.map((c) => `
            <div class="comment">
              <div class="comment-meta"><strong>${esc(personName(c.author_id))}</strong><span>${esc(fmtStamp(c.created_at))}</span>
                ${c.author_id === state.me.id || isAdmin() ? `<button class="plain-link" data-act="delc" data-id="${esc(c.id)}">Kustuta</button>` : ""}</div>
              <div class="comment-body">${esc(c.body)}</div>
            </div>`).join("")}
          <form class="comment-form" data-item="${esc(it.id)}">
            <label for="c-${esc(it.id)}" class="field"><span class="label">Lisa kommentaar</span></label>
            <textarea id="c-${esc(it.id)}" name="body" required></textarea>
            <div class="actions" style="margin-top:12px"><button class="btn btn-secondary btn-small" type="submit">Lisa kommentaar</button></div>
          </form>
        </div>
      </article>`;
  }

  function workForm(it) {
    const v = it || { work_date: todayStr(), start_time: "", end_time: "", title: "", client_name: "", client_phone: "", client_email: "", address: "", details: "", assigned_to: "" };
    const people = Object.values(state.people).sort((a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email, "et"));
    return `
      <form class="panel" id="work-form" data-id="${it ? esc(it.id) : ""}" novalidate>
        <h2>${it ? "Muuda tööd" : "Uus töö"}</h2>
        <div class="form-grid">
          <div class="field wide"><label for="wf-title">Töö nimetus</label>
            <input id="wf-title" name="title" value="${esc(v.title)}" required placeholder="Näiteks: talveaia mõõtmine"></div>
          <div class="field"><label for="wf-date">Kuupäev</label>
            <input id="wf-date" name="work_date" type="date" value="${esc(v.work_date)}" required></div>
          <div class="field"><label for="wf-start">Algus</label>
            <input id="wf-start" name="start_time" type="time" value="${esc(fmtTime(v.start_time))}"></div>
          <div class="field"><label for="wf-end">Lõpp</label>
            <input id="wf-end" name="end_time" type="time" value="${esc(fmtTime(v.end_time))}"></div>
          <div class="field"><label for="wf-who">Tegija</label>
            <select id="wf-who" name="assigned_to"><option value="">Määramata</option>
              ${people.map((p) => `<option value="${esc(p.id)}" ${p.id === v.assigned_to ? "selected" : ""}>${esc(p.full_name || p.email)}</option>`).join("")}
            </select></div>
          <div class="field"><label for="wf-client">Kliendi nimi</label>
            <input id="wf-client" name="client_name" value="${esc(v.client_name)}"></div>
          <div class="field"><label for="wf-phone">Kliendi telefon</label>
            <input id="wf-phone" name="client_phone" type="tel" value="${esc(v.client_phone)}"></div>
          <div class="field"><label for="wf-email">Kliendi e-post</label>
            <input id="wf-email" name="client_email" type="email" value="${esc(v.client_email)}"></div>
          <div class="field wide"><label for="wf-addr">Aadress</label>
            <input id="wf-addr" name="address" value="${esc(v.address)}"></div>
          <div class="field wide"><label for="wf-details">Märkused</label>
            <textarea id="wf-details" name="details">${esc(v.details)}</textarea></div>
        </div>
        <div class="form-msg" hidden></div>
        <div class="actions">
          <button class="btn" type="submit">${it ? "Salvesta muudatused" : "Lisa tööplaani"}</button>
          <button class="btn btn-secondary" type="button" data-act="cancel">Tühista</button>
        </div>
      </form>`;
  }

  function bindPlan() {
    main.querySelectorAll("[data-act]").forEach((el) => {
      const act = el.dataset.act;
      if (act === "past") return el.addEventListener("change", () => { state.plan.past = el.checked; renderPlan(); });
      el.addEventListener("click", async () => {
        if (act === "add") { state.plan.adding = true; state.plan.editing = null; await renderPlan(); main.querySelector("#wf-title").focus(); }
        if (act === "cancel") { state.plan.adding = false; state.plan.editing = null; renderPlan(); }
        if (act === "mine") { state.plan.mine = el.dataset.v === "1"; renderPlan(); }
        if (act === "edit") { state.plan.editing = el.dataset.id; state.plan.adding = false; await renderPlan(); main.querySelector("#wf-title").focus(); }
        if (act === "del") {
          if (!confirm("Kas kustutada see töö koos kommentaaridega? Seda ei saa tagasi võtta.")) return;
          const { error } = await sb.from("work_items").delete().eq("id", el.dataset.id);
          if (error) return toast(friendlyError(error));
          toast("Töö on kustutatud."); renderPlan();
        }
        if (act === "delc") {
          if (!confirm("Kas kustutada see kommentaar?")) return;
          const { error } = await sb.from("work_comments").delete().eq("id", el.dataset.id);
          if (error) return toast(friendlyError(error));
          renderPlan();
        }
      });
    });

    const wf = main.querySelector("#work-form");
    if (wf) wf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(wf);
      if (!d.title) return showError(wf, { message: "Sisesta töö nimetus." }), wf.querySelector("#wf-title").focus();
      if (!d.work_date) return showError(wf, { message: "Vali kuupäev." });
      if (d.start_time && d.end_time && d.end_time < d.start_time) return showError(wf, { message: "Lõpuaeg ei saa olla enne algusaega." });
      d.start_time = d.start_time || null; d.end_time = d.end_time || null; d.assigned_to = d.assigned_to || null;
      busy(wf.querySelector("button[type=submit]"), async () => {
        const id = wf.dataset.id;
        const { error } = id ? await sb.from("work_items").update(d).eq("id", id) : await sb.from("work_items").insert(d);
        if (error) return showError(wf, error);
        state.plan.adding = false; state.plan.editing = null;
        toast(id ? "Muudatused on salvestatud." : "Töö on lisatud tööplaani.");
        if (d.work_date < todayStr()) state.plan.past = true;
        renderPlan();
      });
    });

    main.querySelectorAll(".comment-form").forEach((f) => f.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(f);
      if (!d.body) return;
      busy(f.querySelector("button"), async () => {
        const { error } = await sb.from("work_comments").insert({ work_item_id: f.dataset.item, body: d.body });
        if (error) return toast(friendlyError(error));
        await renderPlan();
        const card = document.getElementById("w-" + f.dataset.item); if (card) card.scrollIntoView({ block: "nearest" });
      });
    }));
  }

  /* ---------- my time off ---------- */

  async function renderMyTimeOff() {
    const { data: reqs, error } = await sb.from("time_off_requests").select("*").eq("user_id", state.me.id).order("start_date", { ascending: false });
    if (error) throw error;
    main.innerHTML = `
      <h1>Minu puhkused</h1>
      <p class="lead">Taotle siin puhkust või teavita haiguslehest. Juht vaatab taotluse üle ja sa näed otsust allpool.</p>
      <form class="panel" id="to-form" novalidate>
        <h2>Uus taotlus</h2>
        <div class="form-grid">
          <div class="field"><label for="to-kind">Liik</label>
            <select id="to-kind" name="kind">${Object.entries(KINDS).map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}</select></div>
          <div class="field"><label for="to-start">Alates</label><input id="to-start" name="start_date" type="date" required></div>
          <div class="field"><label for="to-end">Kuni (kaasa arvatud)</label><input id="to-end" name="end_date" type="date" required></div>
          <div class="field wide"><label for="to-note">Lisainfo juhile</label>
            <textarea id="to-note" name="note" placeholder="Ei ole kohustuslik"></textarea></div>
        </div>
        <div class="days-preview" id="to-days" aria-live="polite"></div>
        <div class="form-msg" hidden></div>
        <div class="actions"><button class="btn" type="submit">Saada taotlus</button></div>
      </form>
      <section>
        <h2>Minu taotlused</h2>
        ${reqs.length === 0 ? '<div class="empty">Sul pole veel ühtegi taotlust.</div>' : reqs.map((r) => `
          <article class="card">
            <div class="req-top">
              <div>
                <div class="req-period">${esc(fmtShort(r.start_date))}${r.end_date !== r.start_date ? " kuni " + esc(fmtShort(r.end_date)) : ""}</div>
                <div>${esc(KINDS[r.kind])}, <span class="req-days">${esc(daysText(r.start_date, r.end_date))}</span></div>
              </div>
              ${statusBadge(r.status)}
            </div>
            ${r.note ? `<p><strong>Minu märkus:</strong> ${esc(r.note)}</p>` : ""}
            ${r.decision_note ? `<p><strong>Juhi kommentaar:</strong> ${esc(r.decision_note)}</p>` : ""}
            ${r.status === "pending" ? `<div class="actions"><button class="btn btn-secondary btn-small" data-cancel="${esc(r.id)}">Tühista taotlus</button></div>` : ""}
          </article>`).join("")}
      </section>`;

    const f = main.querySelector("#to-form");
    const s = f.querySelector("#to-start"), en = f.querySelector("#to-end"), out = f.querySelector("#to-days");
    const upd = () => {
      if (s.value && !en.value) en.value = s.value;
      out.textContent = s.value && en.value && en.value >= s.value ? "Kokku: " + daysText(s.value, en.value) : "";
    };
    s.addEventListener("change", upd); en.addEventListener("change", upd);
    f.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(f);
      if (!d.start_date || !d.end_date) return showError(f, { message: "Vali algus- ja lõppkuupäev." });
      if (d.end_date < d.start_date) return showError(f, { message: "dates_in_order" });
      busy(f.querySelector("button[type=submit]"), async () => {
        const { error } = await sb.from("time_off_requests").insert({ kind: d.kind, start_date: d.start_date, end_date: d.end_date, note: d.note });
        if (error) return showError(f, error);
        toast("Taotlus on saadetud juhile."); renderMyTimeOff();
      });
    });
    main.querySelectorAll("[data-cancel]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("Kas tühistada see taotlus?")) return;
      const { error } = await sb.from("time_off_requests").delete().eq("id", b.dataset.cancel);
      if (error) return toast(friendlyError(error));
      toast("Taotlus on tühistatud."); renderMyTimeOff();
    }));
  }

  /* ---------- requests (admin) ---------- */

  async function renderRequests() {
    const today = todayStr();
    const [pend, upcoming, done] = await Promise.all([
      sb.from("time_off_requests").select("*").eq("status", "pending").order("start_date"),
      sb.from("time_off_requests").select("*").eq("status", "approved").gte("end_date", today).order("start_date"),
      sb.from("time_off_requests").select("*").neq("status", "pending").order("decided_at", { ascending: false }).limit(30),
    ]);
    for (const r of [pend, upcoming, done]) if (r.error) throw r.error;

    const period = (r) => esc(fmtShort(r.start_date)) + (r.end_date !== r.start_date ? " kuni " + esc(fmtShort(r.end_date)) : "");
    main.innerHTML = `
      <h1>Taotlused</h1>
      <p class="lead">Kinnita või lükka tagasi töötajate puhkusetaotlused. Töötaja näeb otsust ja sinu kommentaari kohe.</p>
      <section>
        <h2>Ootel (${pend.data.length})</h2>
        ${pend.data.length === 0 ? '<div class="empty">Ootel taotlusi pole.</div>' : pend.data.map((r) => `
          <article class="card" data-req="${esc(r.id)}">
            <div class="req-top">
              <div>
                <h3 style="margin:0">${esc(personName(r.user_id))}</h3>
                <div class="req-period">${period(r)}</div>
                <div>${esc(KINDS[r.kind])}, <span class="req-days">${esc(daysText(r.start_date, r.end_date))}</span></div>
              </div>
              ${statusBadge(r.status)}
            </div>
            ${r.note ? `<p><strong>Töötaja märkus:</strong> ${esc(r.note)}</p>` : ""}
            <div class="field" style="margin-top:14px"><label for="dn-${esc(r.id)}">Kommentaar töötajale</label>
              <input id="dn-${esc(r.id)}" name="decision_note" placeholder="Ei ole kohustuslik"></div>
            <div class="actions">
              <button class="btn btn-ok" data-decide="approved">Kinnita</button>
              <button class="btn" data-decide="rejected">Lükka tagasi</button>
            </div>
          </article>`).join("")}
      </section>
      <section>
        <h2>Kes on eemal</h2>
        ${upcoming.data.length === 0 ? '<div class="empty">Kinnitatud puhkusi lähiajal pole.</div>' : `
          <div class="table-wrap"><table>
            <thead><tr><th>Töötaja</th><th>Periood</th><th>Liik</th><th>Päevi</th></tr></thead>
            <tbody>${upcoming.data.map((r) => `<tr><td><strong>${esc(personName(r.user_id))}</strong></td><td>${period(r)}</td><td>${esc(KINDS[r.kind])}</td><td>${dayCounts(r.start_date, r.end_date).work} tööpäeva</td></tr>`).join("")}</tbody>
          </table></div>`}
      </section>
      <section>
        <h2>Viimased otsused</h2>
        ${done.data.length === 0 ? '<div class="empty">Otsuseid veel pole.</div>' : `
          <div class="table-wrap"><table>
            <thead><tr><th>Töötaja</th><th>Periood</th><th>Liik</th><th>Otsus</th><th></th></tr></thead>
            <tbody>${done.data.map((r) => `<tr><td>${esc(personName(r.user_id))}</td><td>${period(r)}</td><td>${esc(KINDS[r.kind])}</td><td>${statusBadge(r.status)}</td>
              <td><button class="plain-link" data-undo="${esc(r.id)}">Muuda ootel olekusse</button></td></tr>`).join("")}</tbody>
          </table></div>`}
      </section>`;

    main.querySelectorAll("[data-decide]").forEach((b) => b.addEventListener("click", () => {
      const card = b.closest("[data-req]");
      const note = card.querySelector("input[name=decision_note]").value.trim();
      busy(b, async () => {
        const { error } = await sb.from("time_off_requests").update({ status: b.dataset.decide, decision_note: note }).eq("id", card.dataset.req);
        if (error) return toast(friendlyError(error));
        toast(b.dataset.decide === "approved" ? "Taotlus on kinnitatud." : "Taotlus on tagasi lükatud.");
        renderNav(); renderRequests();
      });
    }));
    main.querySelectorAll("[data-undo]").forEach((b) => b.addEventListener("click", async () => {
      const { error } = await sb.from("time_off_requests").update({ status: "pending", decision_note: "" }).eq("id", b.dataset.undo);
      if (error) return toast(friendlyError(error));
      toast("Taotlus on uuesti ootel."); renderNav(); renderRequests();
    }));
  }

  /* ---------- calendar (everyone) ---------- */

  const MONTHS = ["jaanuar", "veebruar", "märts", "aprill", "mai", "juuni", "juuli", "august", "september", "oktoober", "november", "detsember"];
  const WEEKDAYS = ["Esmaspäev", "Teisipäev", "Kolmapäev", "Neljapäev", "Reede", "Laupäev", "Pühapäev"];
  const ymd = (d) => d.toLocaleDateString("sv-SE");

  async function renderCalendar() {
    if (!state.cal) { const n = new Date(); state.cal = { y: n.getFullYear(), m: n.getMonth() }; }
    const { y, m } = state.cal;
    const first = new Date(y, m, 1), last = new Date(y, m + 1, 0);
    const from = ymd(first), to = ymd(last);

    const workQ = sb.from("work_items").select("id, work_date, start_time, end_time, title, client_name, assigned_to")
      .gte("work_date", from).lte("work_date", to).order("start_time", { nullsFirst: true });
    // Managers see type and pending requests; employees only see who is away.
    const awayQ = isAdmin()
      ? sb.from("time_off_requests").select("id, user_id, start_date, end_date, kind, status").in("status", ["approved", "pending"]).lte("start_date", to).gte("end_date", from)
      : sb.rpc("team_absences", { from_date: from, to_date: to });
    const [work, away] = await Promise.all([workQ, awayQ]);
    if (work.error) throw work.error;
    if (away.error) throw away.error;

    const byDay = {};
    const add = (day, entry) => { (byDay[day] = byDay[day] || []).push(entry); };
    away.data.forEach((a) => {
      const d = parseDate(a.start_date < from ? from : a.start_date), end = parseDate(a.end_date > to ? to : a.end_date);
      for (; d <= end; d.setDate(d.getDate() + 1)) {
        const wd = d.getDay(); if (wd === 0 || wd === 6) continue;
        add(ymd(d), { type: a.status === "pending" ? "pending" : "away", a });
      }
    });
    work.data.forEach((w) => add(w.work_date, { type: "work", w }));

    const today = todayStr();
    const lead = (first.getDay() + 6) % 7; // Monday first
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push('<div class="cal-cell cal-blank" aria-hidden="true"></div>');
    for (let day = 1; day <= last.getDate(); day++) {
      const ds = ymd(new Date(y, m, day));
      const wd = (new Date(y, m, day).getDay() + 6) % 7;
      const list = (byDay[ds] || []).sort((a, b) => (a.type === "work") - (b.type === "work"));
      cells.push(`
        <div class="cal-cell${ds === today ? " cal-today" : ""}${wd >= 5 ? " cal-weekend" : ""}${list.length ? "" : " cal-empty"}">
          <div class="cal-day"><span class="cal-num">${day}</span><span class="cal-full">${esc(WEEKDAYS[wd])}, ${day}. ${MONTHS[m]}</span>${ds === today ? '<span class="day-tag">Täna</span>' : ""}</div>
          ${list.map((e) => {
            if (e.type === "work") {
              const w = e.w;
              const who = w.assigned_to ? personName(w.assigned_to) : "tegija määramata";
              return `<a class="cal-item cal-work" href="#/plaan" title="${esc(w.title)}${w.client_name ? ", " + esc(w.client_name) : ""}">
                ${w.start_time ? `<strong>${esc(fmtTime(w.start_time))}</strong> ` : ""}${esc(w.title)}<span class="cal-who">${esc(who)}</span></a>`;
            }
            const name = personName(e.a.user_id);
            if (e.type === "pending") return `<a class="cal-item cal-pending" href="#/taotlused">${esc(name)}<span class="cal-who">Ootel: ${esc(KINDS[e.a.kind])}</span></a>`;
            return `<div class="cal-item cal-away">${esc(name)}<span class="cal-who">${isAdmin() ? esc(KINDS[e.a.kind]) : "Eemal"}</span></div>`;
          }).join("")}
        </div>`);
    }

    main.innerHTML = `
      <div class="page-head">
        <h1>Kalender</h1>
      </div>
      <p class="lead">Tööd ja puhkused ühes vaates. ${isAdmin() ? "Kollased on ootel taotlused, vajuta neile otsustamiseks." : "Näed, kes on eemal, ja millised tööd on plaanis."}</p>
      <div class="cal-bar">
        <button class="btn btn-secondary btn-small" data-cal="-1">Eelmine kuu</button>
        <h2 class="cal-title" aria-live="polite">${cap(MONTHS[m])} ${y}</h2>
        <button class="btn btn-secondary btn-small" data-cal="1">Järgmine kuu</button>
        <button class="btn btn-secondary btn-small" data-cal="0">Tänane kuu</button>
      </div>
      <ul class="cal-legend">
        <li><span class="sw cal-work"></span>Töö</li>
        <li><span class="sw cal-away"></span>Eemal (kinnitatud)</li>
        ${isAdmin() ? '<li><span class="sw cal-pending"></span>Ootel taotlus</li>' : ""}
      </ul>
      <div class="cal">
        ${WEEKDAYS.map((w) => `<div class="cal-head">${w}</div>`).join("")}
        ${cells.join("")}
      </div>
      ${work.data.length + away.data.length === 0 ? '<div class="empty" style="margin-top:20px">Selles kuus pole töid ega puhkusi.</div>' : ""}`;

    main.querySelectorAll("[data-cal]").forEach((b) => b.addEventListener("click", () => {
      const step = Number(b.dataset.cal);
      if (step === 0) { const n = new Date(); state.cal = { y: n.getFullYear(), m: n.getMonth() }; }
      else { const d = new Date(state.cal.y, state.cal.m + step, 1); state.cal = { y: d.getFullYear(), m: d.getMonth() }; }
      renderCalendar();
    }));
  }

  /* ---------- team (employees, read only) ---------- */

  async function renderTeam() {
    await loadMe();
    const today = todayStr();
    const { data: away, error } = await sb.rpc("team_absences", { from_date: today, to_date: today });
    if (error) throw error;
    const awayIds = new Set(away.map((a) => a.user_id));
    const people = Object.values(state.people).sort((a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email, "et"));
    main.innerHTML = `
      <h1>Töötajad</h1>
      <p class="lead">Meeskonna kontaktid. Vajuta e-posti aadressile, et kirjutada.</p>
      <div class="table-wrap"><table>
        <thead><tr><th>Nimi</th><th>E-post</th><th>Roll</th><th>Täna</th></tr></thead>
        <tbody>${people.map((p) => `<tr>
          <td><strong>${esc(p.full_name || "Nimi puudub")}</strong>${p.id === state.me.id ? " (sina)" : ""}</td>
          <td><a href="mailto:${esc(p.email)}">${esc(p.email)}</a></td>
          <td>${p.role === "admin" ? "Juht" : "Töötaja"}</td>
          <td>${awayIds.has(p.id) ? '<span class="status status-pending">Eemal</span>' : "Tööl"}</td>
        </tr>`).join("")}</tbody>
      </table></div>`;
  }

  /* ---------- people (admin) ---------- */

  async function renderPeople() {
    await loadMe();
    const { data: invites, error } = await sb.from("invites").select("*").order("created_at");
    if (error) throw error;
    const people = Object.values(state.people).sort((a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email, "et"));
    const link = location.origin + location.pathname;

    main.innerHTML = `
      <h1>Töötajad</h1>
      <p class="lead">Lisa siia iga töötaja e-posti aadress. Seejärel saada talle tööportaali aadress. Ta valib seal "Loo konto" ja kasutab sama e-posti aadressi.</p>
      <form class="panel" id="inv-form" novalidate>
        <h2>Lisa töötaja</h2>
        <div class="form-grid">
          <div class="field"><label for="i-name">Ees- ja perekonnanimi</label><input id="i-name" name="full_name" required></div>
          <div class="field"><label for="i-email">E-posti aadress</label><input id="i-email" name="email" type="email" required></div>
          <div class="field"><label for="i-role">Roll</label>
            <select id="i-role" name="role"><option value="employee">Töötaja</option><option value="admin">Juht (saab kinnitada ja tööplaani muuta)</option></select></div>
        </div>
        <div class="form-msg" hidden></div>
        <div class="actions"><button class="btn" type="submit">Lisa töötaja</button></div>
        <p style="margin-bottom:0">Tööportaali aadress, mida töötajale saata: <strong>${esc(link)}</strong></p>
      </form>
      <section>
        <h2>Ootavad konto loomist (${invites.length})</h2>
        ${invites.length === 0 ? '<div class="empty">Kõik lisatud töötajad on konto loonud.</div>' : `
          <div class="table-wrap"><table>
            <thead><tr><th>Nimi</th><th>E-post</th><th>Roll</th><th></th></tr></thead>
            <tbody>${invites.map((i) => `<tr><td>${esc(i.full_name)}</td><td>${esc(i.email)}</td><td>${i.role === "admin" ? "Juht" : "Töötaja"}</td>
              <td><button class="btn btn-secondary btn-small" data-uninvite="${esc(i.email)}">Eemalda</button></td></tr>`).join("")}</tbody>
          </table></div>`}
      </section>
      <section>
        <h2>Meeskond (${people.length})</h2>
        <div class="table-wrap"><table>
          <thead><tr><th>Nimi</th><th>E-post</th><th>Roll</th><th></th></tr></thead>
          <tbody>${people.map((p) => `<tr>
            <td><strong>${esc(p.full_name || "Nimi puudub")}</strong>${p.id === state.me.id ? " (sina)" : ""}</td>
            <td>${esc(p.email)}</td>
            <td>${p.id === state.me.id ? "Juht" : `<select id="r-${esc(p.id)}" data-role="${esc(p.id)}" aria-label="Roll: ${esc(p.full_name || p.email)}">
                <option value="employee" ${p.role === "employee" ? "selected" : ""}>Töötaja</option>
                <option value="admin" ${p.role === "admin" ? "selected" : ""}>Juht</option></select>`}</td>
            <td>${p.id === state.me.id ? "" : `<button class="btn btn-secondary btn-small" data-remove="${esc(p.id)}">Eemalda</button>`}</td>
          </tr>`).join("")}</tbody>
        </table></div>
      </section>`;

    const f = main.querySelector("#inv-form");
    f.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(f);
      if (!d.full_name || !d.email || !/^\S+@\S+\.\S+$/.test(d.email)) return showError(f, { message: "Sisesta nimi ja korrektne e-posti aadress." });
      d.email = d.email.toLowerCase();
      if (Object.values(state.people).some((p) => p.email === d.email)) return showError(f, { message: "Sellise e-posti aadressiga töötaja on juba olemas." });
      busy(f.querySelector("button[type=submit]"), async () => {
        const { error } = await sb.from("invites").upsert(d);
        if (error) return showError(f, error);
        toast(d.full_name + " on lisatud. Saada talle tööportaali aadress."); renderPeople();
      });
    });
    main.querySelectorAll("[data-uninvite]").forEach((b) => b.addEventListener("click", async () => {
      const { error } = await sb.from("invites").delete().eq("email", b.dataset.uninvite);
      if (error) return toast(friendlyError(error));
      renderPeople();
    }));
    main.querySelectorAll("[data-role]").forEach((s) => s.addEventListener("change", async () => {
      const { error } = await sb.from("profiles").update({ role: s.value }).eq("id", s.dataset.role);
      if (error) return toast(friendlyError(error));
      toast("Roll on muudetud."); renderPeople();
    }));
    main.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", async () => {
      const name = personName(b.dataset.remove);
      if (!confirm(`Kas eemaldada ${name} tööportaalist? Tema puhkusetaotlused kustutatakse ja ta ei pääse enam sisse.`)) return;
      const { error } = await sb.from("profiles").delete().eq("id", b.dataset.remove);
      if (error) return toast(friendlyError(error));
      toast(name + " on eemaldatud."); renderPeople();
    }));
  }
})();
