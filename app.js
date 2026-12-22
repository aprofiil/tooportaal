/* A-Profiil tööportaal */
(function () {
  "use strict";

  // An email invite link opens the app with "type=invite"; an expired link carries an error code.
  const LINK = new URLSearchParams(location.hash.replace(/^#/, ""));
  const INVITED = LINK.get("type") === "invite";
  const LINK_ERROR = LINK.get("error_code") || "";
  const sb = window.supabase.createClient(window.APP_CONFIG.supabaseUrl, window.APP_CONFIG.supabaseKey);
  const main = document.getElementById("main");
  const nav = document.getElementById("mainnav");

  const state = {
    session: null,
    me: null,          // own profile
    people: {},        // id -> profile
    brigades: {},      // id -> brigade
    recovering: false, // password reset in progress
    plan: { brigade: "", past: false, editing: null, adding: false, open: new Set() },
    cal: null,         // { y, m, view: "brigade" | "all", brigade: "", selected: null }
    loginTab: "login",
    created: null,     // last created account, shown once to the manager
    pwFor: null,       // employee whose password form is open
    peopleOpen: new Set(), // people whose row is opened on the Töötajad page
    addingPerson: false,   // new-person form shown
    welcome: INVITED,  // first visit from an invite: choose a password
  };
  if (INVITED) state.recovering = true;

  /* ---------- helpers ---------- */

  const esc = (v) => String(v == null ? "" : v)
    .replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;").replace(/'/g, "&#39;");

  const cap = (s) => s.charAt(0).toUpperCase() + s.slice(1);
  const todayStr = () => new Date().toLocaleDateString("sv-SE");
  const ymd = (d) => d.toLocaleDateString("sv-SE");
  const parseDate = (s) => { const [y, m, d] = s.split("-").map(Number); return new Date(y, m - 1, d); };
  const fmtLong = (s) => cap(parseDate(s).toLocaleDateString("et-EE", { weekday: "long", day: "numeric", month: "long", year: "numeric" }));
  const fmtShort = (s) => parseDate(s).toLocaleDateString("et-EE", { day: "numeric", month: "numeric", year: "numeric" });
  const fmtTime = (t) => (t ? t.slice(0, 5) : "");
  const fmtStamp = (ts) => new Date(ts).toLocaleString("et-EE", { day: "numeric", month: "numeric", year: "numeric", hour: "2-digit", minute: "2-digit" });
  const isAdmin = () => state.me && state.me.role === "admin";
  const personName = (id) => { const p = state.people[id]; return p ? (p.full_name || p.email) : "Eemaldatud kasutaja"; };
  const brigadeName = (id) => (id && state.brigades[id] ? state.brigades[id].name : "");
  const byName = (a, b) => (a.full_name || a.email).localeCompare(b.full_name || b.email, "et");
  const brigadeList = () => Object.values(state.brigades).sort((a, b) => a.name.localeCompare(b.name, "et"));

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

  // Options in the form, in this order. "sick" is kept only so older requests still show a name.
  const KIND_OPTIONS = [["vacation", "Põhipuhkus"], ["unpaid", "Tasustamata puhkus"], ["day_off", "Vaba päev"], ["other", "Muu puudumine"]];
  const KINDS = Object.assign(Object.fromEntries(KIND_OPTIONS), { sick: "Haigusleht" });
  const STATUS = { pending: "Ootel", approved: "Kinnitatud", rejected: "Tagasi lükatud" };
  const statusBadge = (s) => `<span class="status status-${esc(s)}">${esc(STATUS[s] || s)}</span>`;

  function toast(msg) {
    const t = document.getElementById("toast");
    t.textContent = msg; t.hidden = false;
    clearTimeout(toast._t); toast._t = setTimeout(() => { t.hidden = true; }, 4000);
  }

  function friendlyError(err) {
    const m = (err && (err.message || err.error_description || err.error || String(err))) || "";
    if (/Invalid login credentials/i.test(m)) return "Vale e-posti aadress või parool.";
    if (/Email not confirmed/i.test(m)) return "Konto pole veel kinnitatud. Palu juhil kontot kontrollida.";
    if (/already registered|already been registered|already exists/i.test(m)) return "Selle e-posti aadressiga konto on juba olemas.";
    if (/SHORT_PASSWORD|Password should be at least/i.test(m)) return "Parool peab olema vähemalt 8 märki pikk.";
    if (/BAD_INPUT/i.test(m)) return "Sisesta nimi ja korrektne e-posti aadress.";
    if (/NOT_ADMIN/i.test(m)) return "Selleks on vaja juhi õigusi.";
    if (/CANNOT_DELETE_SELF/i.test(m)) return "Iseennast ei saa eemaldada.";
    if (/brigades_name_key|duplicate key.*brigades/i.test(m)) return "Sellise nimega meeskond on juba olemas.";
    if (/not authorized/i.test(m)) return "Kutset ei saanud saata, sest e-kirjade saatmine pole veel seadistatud. Loo konto parooliga või seadista e-post (vaata juhendit).";
    if (/email rate limit/i.test(m)) return "Liiga palju e-kirju lühikese aja jooksul. Proovi tunni aja pärast uuesti.";
    if (/rate limit|too many/i.test(m)) return "Liiga palju katseid. Oota mõni minut ja proovi uuesti.";
    if (/TIMES_OVERLAP/.test(m)) return "Ajad kattuvad. Kontrolli, et ühe töö lõpp poleks hiljem kui teise algus.";
    if (/NO_TIMES|BAD_TIMES/.test(m)) return "Vali, mis kellast mis kellani töötasid.";
    if (/NOT_YOUR_JOB/.test(m)) return "Seda tööd pole sel päeval sinu meeskonnale märgitud. Värskenda lehte.";
    if (/TOO_MANY_HOURS/.test(m)) return "Ühel päeval saab olla kuni 24 tundi.";
    if (/NOTE_REQUIRED/.test(m)) return "Kirjuta lisainfo juhtkonnale.";
    if (/REASON_REQUIRED/.test(m)) return "Kirjuta muu puudumise põhjus.";
    if (/CONFIRM_REQUIRED/.test(m)) return "Kinnita, et oled tingimustega tutvunud.";
    if (/BAD_KIND/.test(m)) return "Vali puudumise liik.";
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

  // Calls the manager-only server function for employee accounts.
  async function employeesFn(body) {
    const { data, error } = await sb.functions.invoke("employees", { body });
    if (error) {
      let detail = error;
      try { const j = await error.context.json(); if (j && j.error) detail = { message: j.error }; } catch (e) { /* keep original */ }
      throw detail;
    }
    return data;
  }

  /* ---------- routing ---------- */

  // Managers start on the main calendar; employees only have their team calendar.
  // Managers also get requests, work plan and employees; employees get colleague names.
  const ROUTES = {
    "kalender": { title: "Kalender", render: () => renderCalendar("all"), admin: true },
    "meeskond": { title: "Kalender", render: () => renderCalendar("team"), employee: true },
    "puhkus": { title: "Minu puhkused", render: renderMyTimeOff },
    "taotlused": { title: "Taotlused", render: renderRequests, admin: true },
    "plaan": { title: "Tööplaan", render: renderPlan, admin: true },
    "tootajad": { title: "Töötajad", render: renderPeople, admin: true },
    "tunnid": { title: "Töötunnid", render: () => (isAdmin() ? renderHoursAdmin() : renderMyHours()) },
    "minutunnid": { title: "Minu töötunnid", render: renderMyHours, admin: true },
  };
  // Managers have one calendar with a team picker; the team calendar page is for employees.
  const NAV_ADMIN = ["kalender", "plaan", "puhkus", "minutunnid", "taotlused", "tunnid", "tootajad"];
  // On phones the managers' bottom bar keeps the daily pages; these go under "Menüü".
  const NAV_MORE = ["taotlused", "puhkus", "minutunnid", "tunnid", "tootajad"];
  const NAV_EMPLOYEE = ["meeskond", "puhkus", "tunnid"];

  const svg = (d) => `<svg viewBox="0 0 24 24" width="22" height="22" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round">${d}</svg>`;
  const BELL_SVG = svg('<path d="M6 8a6 6 0 1 1 12 0c0 7 3 9 3 9H3s3-2 3-9"/><path d="M10.3 21a1.94 1.94 0 0 0 3.4 0"/>');
  const MENU_SVG = svg('<path d="M4 6h16M4 12h16M4 18h16"/>');
  const SHORT = { kalender: "Kalender", meeskond: "Meeskond", puhkus: "Puhkus", taotlused: "Taotlused", plaan: "Tööplaan", tootajad: "Töötajad", tunnid: "Tunnid", minutunnid: "Minu tunnid" };
  const ICONS = {
    kalender: svg('<rect x="3" y="5" width="18" height="16" rx="2"/><path d="M3 10h18M8 3v4M16 3v4"/>'),
    meeskond: svg('<circle cx="9" cy="8" r="3"/><circle cx="17" cy="9" r="2.5"/><path d="M3 20c0-3.3 2.7-6 6-6s6 2.7 6 6M15 14.5c3 0 6 1.8 6 5.5"/>'),
    puhkus: svg('<circle cx="12" cy="12" r="4"/><path d="M12 2v2M12 20v2M4.9 4.9l1.4 1.4M17.7 17.7l1.4 1.4M2 12h2M20 12h2M4.9 19.1l1.4-1.4M17.7 6.3l1.4-1.4"/>'),
    taotlused: svg('<path d="M9 4h6l1 2h3v15H5V6h3z"/><path d="M9 13l2 2 4-4"/>'),
    plaan: svg('<path d="M8 6h13M8 12h13M8 18h13"/><circle cx="4" cy="6" r="1"/><circle cx="4" cy="12" r="1"/><circle cx="4" cy="18" r="1"/>'),
    tootajad: svg('<circle cx="12" cy="8" r="4"/><path d="M4 21c0-4.4 3.6-8 8-8s8 3.6 8 8"/>'),
    tunnid: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
    minutunnid: svg('<circle cx="12" cy="12" r="9"/><path d="M12 7v5l3 2"/>'),
  };

  // For employees the team calendar is their only calendar, so it is just "Kalender".
  const titleOf = (k) => (k === "meeskond" && !isAdmin() ? "Kalender" : ROUTES[k].title);
  const shortOf = (k) => (k === "meeskond" && !isAdmin() ? "Kalender" : SHORT[k]);

  const homeRoute = () => (isAdmin() ? "kalender" : "meeskond");
  const allowed = (r) => (isAdmin() ? NAV_ADMIN : NAV_EMPLOYEE).includes(r);

  function currentRoute() {
    const r = location.hash.replace(/^#\/?/, "").split("?")[0];
    return ROUTES[r] && allowed(r) ? r : homeRoute();
  }

  async function renderNav() {
    if (!state.me) { nav.hidden = true; return; }
    let pending = 0;
    if (isAdmin()) {
      const { count } = await sb.from("time_off_requests").select("id", { count: "exact", head: true }).eq("status", "pending");
      pending = count || 0;
    }
    state.pending = pending;
    const r = currentRoute();
    const more = isAdmin() ? NAV_MORE : [];
    nav.innerHTML = "<ul>" + (isAdmin() ? NAV_ADMIN : NAV_EMPLOYEE).map((k) =>
      `<li${more.includes(k) ? ' class="nav-more-item"' : ""}><a href="#/${k}"${k === r ? ' aria-current="page"' : ""}><span class="nav-icon" aria-hidden="true">${ICONS[k]}</span><span class="nav-long">${esc(titleOf(k))}</span><span class="nav-short" aria-hidden="true">${esc(shortOf(k))}</span>${k === "taotlused" && pending ? `<span class="nav-count" aria-label="${pending} ootel">${pending}</span>` : ""}</a></li>`
    ).join("") + `<li class="nav-bell-li"><button type="button" class="nav-bell" data-bell aria-label="Teavitused" aria-expanded="${notifPanel ? "true" : "false"}">
        <span class="nav-icon" aria-hidden="true">${BELL_SVG}</span><span class="nav-short" aria-hidden="true">Teated</span>
        <span class="nav-count" data-bellcount hidden></span></button></li>${more.length ? `
      <li class="nav-menu-li"><button type="button" class="nav-bell nav-menu-btn${more.includes(r) ? " is-here" : ""}" data-navmenu aria-expanded="${navMenu ? "true" : "false"}" aria-label="Menüü">
        <span class="nav-icon" aria-hidden="true">${MENU_SVG}</span><span class="nav-short" aria-hidden="true">Menüü</span>${pending ? `<span class="nav-count" aria-label="${pending} ootel taotlust">${pending}</span>` : ""}</button></li>` : ""}</ul>`;
    updateBell();
    nav.hidden = false;
  }

  async function route() {
    if (state.recovering) return renderNewPassword();
    if (location.hash.replace(/^#\/?/, "") === "paigalda") {
      document.title = "Paigalda telefoni | A-Profiil tööportaal";
      if (state.session && state.me) renderNav(); else nav.hidden = true;
      return renderInstall();
    }
    if (!state.session) return renderLogin();
    if (!state.me) return renderNoAccess();
    const fromPush = location.hash.match(/^#\/teade\/([0-9a-f-]+)/);
    if (fromPush) {
      history.replaceState(null, "", location.pathname + "#/" + homeRoute());
      await route();
      await loadNotifs();
      return openNotif(fromPush[1]);
    }
    const r = currentRoute();
    document.title = titleOf(r) + " | A-Profiil tööportaal";
    renderNav();
    loadNotifs();
    try { await ROUTES[r].render(); }
    catch (e) { main.innerHTML = `<div class="error">${esc(friendlyError(e))}</div>`; }
  }

  window.addEventListener("hashchange", () => {
    closeSheet();
    state.plan.editing = null; state.plan.adding = false; state.created = null; state.pwFor = null; state.addingPerson = false;
    route().then(() => main.focus());
  });

  /* ---------- auth ---------- */

  async function loadMe() {
    if (!state.session) { state.me = null; state.people = {}; state.brigades = {}; return; }
    const [p, b] = await Promise.all([
      sb.from("profiles").select("*"),
      sb.from("brigades").select("*"),
    ]);
    if (p.error) throw p.error;
    if (b.error) throw b.error;
    // Swap in the new data in one step so other code never sees an empty state.
    const people = {}, brigades = {};
    p.data.forEach((x) => { people[x.id] = x; });
    b.data.forEach((x) => { brigades[x.id] = x; });
    state.people = people; state.brigades = brigades;
    state.me = people[state.session.user.id] || null;
  }

  function updateUserBox() {
    const box = document.getElementById("user-box");
    if (state.session && !state.recovering) {
      let label = state.session.user.email;
      if (state.me) {
        label = state.me.full_name || state.me.email;
        if (isAdmin()) label += " (juht)";
        else if (brigadeName(state.me.brigade_id)) label += ", " + brigadeName(state.me.brigade_id);
      }
      document.getElementById("user-name").textContent = label;
      box.hidden = false;
    } else box.hidden = true;
  }

  document.getElementById("logout").addEventListener("click", async () => {
    try { await pushOff(); } catch (e) { /* signing out still works */ }
    await sb.auth.signOut();
  });

  sb.auth.onAuthStateChange((event, session) => {
    // Run outside the auth callback to avoid blocking the client.
    setTimeout(async () => {
      if (event === "PASSWORD_RECOVERY") state.recovering = true;
      const changedUser = (session && session.user.id) !== (state.session && state.session.user.id);
      state.session = session;
      if (event === "SIGNED_OUT") {
        state.me = null; state.people = {}; state.brigades = {}; state.recovering = false; state.loginTab = "login"; state.cal = null; state.hours = null; state.hoursAdmin = null; state.notifs = []; updateBell(); closeNotifs();
        if (location.hash) history.replaceState(null, "", location.pathname);
      }
      if (changedUser || event === "INITIAL_SESSION" || event === "USER_UPDATED") {
        try { await loadMe(); } catch (e) { main.innerHTML = `<div class="error">${esc(friendlyError(e))}</div>`; return; }
        updateUserBox();
        await route();
      }
    }, 0);
  });

  function renderLogin() {
    nav.hidden = true;
    const linkMsg = LINK_ERROR ? `<div class="error">${/expired/.test(LINK_ERROR) ? "See link on aegunud või juba kasutatud." : "Linki ei saanud avada."} Palu juhilt uus kutse või logi sisse oma parooliga.</div>` : "";
    document.title = "Sisselogimine | A-Profiil tööportaal";
    const reset = state.loginTab === "reset";
    main.innerHTML = `
      <div class="login-wrap">
        <h1>${reset ? "Unustasid parooli?" : "Tere tulemast"}</h1>
        ${linkMsg}
        ${reset ? `
          <p class="lead">Kõige kiirem on küsida juhilt uus parool. Juht saab selle sulle kohe määrata.</p>
          <p>Võid proovida ka e-posti teel. Sisesta oma e-posti aadress ja saadame lingi uue parooli valimiseks.</p>
          <form id="reset-form" novalidate>
            <div class="field"><label for="r-email">E-posti aadress</label>
              <input id="r-email" name="email" type="email" autocomplete="email" required></div>
            <div class="form-msg" hidden></div>
            <div class="actions">
              <button class="btn" type="submit">Saada link</button>
              <button class="plain-link" type="button" id="back-login">Tagasi sisselogimise juurde</button>
            </div>
          </form>` : `
          <p class="lead">A-Profiili tööportaal. Logi sisse e-posti aadressi ja parooliga, mille said juhilt.</p>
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
          </form>
          <p class="hint-block">Kontot pole? Konto loob sulle juht.</p>
          <p><a href="#/paigalda" class="install-link">Paigalda tööportaal telefoni</a></p>`}
      </div>`;

    const forgot = main.querySelector("#forgot");
    if (forgot) forgot.addEventListener("click", () => { state.loginTab = "reset"; renderLogin(); });
    const back = main.querySelector("#back-login");
    if (back) back.addEventListener("click", () => { state.loginTab = "login"; renderLogin(); });

    const lf = main.querySelector("#login-form");
    if (lf) lf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(lf);
      if (!d.email || !d.password) return showError(lf, { message: "Täida mõlemad väljad." });
      busy(lf.querySelector("button[type=submit]"), async () => {
        const { error } = await sb.auth.signInWithPassword({ email: d.email, password: d.password });
        if (error) showError(lf, error);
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
        m.textContent = "Kui see aadress on tööportaalis olemas, saabub sinna mõne minuti jooksul kiri. Kui kirja ei tule, küsi juhilt uus parool.";
      });
    });
  }

  function renderNewPassword() {
    nav.hidden = true; updateUserBox();
    main.innerHTML = `
      <div class="login-wrap">
        <h1>${state.welcome ? "Tere tulemast!" : "Vali uus parool"}</h1>
        ${state.welcome ? '<p class="lead">Sind on kutsutud A-Profiili tööportaali. Vali endale parool. Sellega logid edaspidi sisse.</p>' : ""}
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
      if (!d.password || d.password.length < 8) return showError(f, { message: "SHORT_PASSWORD" });
      busy(f.querySelector("button"), async () => {
        const { error } = await sb.auth.updateUser({ password: d.password });
        if (error) return showError(f, error);
        toast(state.welcome ? "Parool on salvestatud. Tere tulemast!" : "Parool on muudetud.");
        state.recovering = false; state.welcome = false; location.hash = "#/"; updateUserBox(); route();
      });
    });
  }

  function renderNoAccess() {
    nav.hidden = true;
    main.innerHTML = `<h1>Ligipääs puudub</h1>
      <p class="lead">Sinu konto pole tööportaaliga seotud. Palu juhil sulle uus konto luua.</p>`;
  }

  /* ---------- work plan (managers) ---------- */

  async function renderPlan() {
    const p = state.plan;
    let q = sb.from("work_items").select(WORK_SELECT).order("work_date").order("start_time", { nullsFirst: true });
    // A job that started earlier but is still running counts as current.
    if (!p.past) q = q.gte("end_date", todayStr());
    else q = q.gte("end_date", new Date(Date.now() - 1000 * 60 * 60 * 24 * 90).toLocaleDateString("sv-SE"));
    const { data: all, error } = await q;
    if (error) throw error;
    const items = all.filter((it) => !p.brigade || (p.brigade === "none" ? teamsOf(it).length === 0 : teamsOf(it).includes(p.brigade)));
    const [jobHrs, allParts, namesRes] = await Promise.all([
      loadJobHours(items.map((it) => it.id)),
      loadAllJobParts(),
      sb.from("work_items").select("client_name").neq("client_name", ""),
    ]);
    state.plan.hours = jobHrs;
    state.plan.clientTotals = clientTotals(allParts);
    // Existing client names, so the same object is typed the same way every time.
    const seen = {};
    (namesRes.data || []).forEach((r) => { const k = clientKey(r.client_name); if (k && !seen[k]) seen[k] = r.client_name.trim(); });
    state.plan.clientNames = Object.values(seen).sort((a, b) => a.localeCompare(b, "et"));

    const today = todayStr();
    const groups = {};
    // Running jobs are listed under today, the rest under their first day.
    items.forEach((it) => { const k = !p.past && it.work_date < today ? today : it.work_date; (groups[k] = groups[k] || []).push(it); });
    Object.keys(groups).sort();
    const tomorrow = new Date(Date.now() + 864e5).toLocaleDateString("sv-SE");

    main.innerHTML = `
      <div class="page-head">
        <h1>Tööplaan</h1>
        ${!p.adding ? `<button class="btn" data-act="add">Lisa uus töö</button>` : ""}
      </div>
      <p class="lead">Lisa tööd koos kliendi andmete, kuupäeva ja kellaajaga. Vali üks või mitu meeskonda, siis näevad nende töötajad tööd oma kalendris. Mitmepäevase töö puhul märgi ka viimane päev. Töö juures on näha, mitu töötundi sellele on kulunud.</p>
      ${p.adding ? workForm(null) : ""}
      <div class="toolbar">
        <div class="field inline-field"><label for="plan-brigade">Näita</label>
          <select id="plan-brigade" data-act="brigade">
            <option value="">Kõik meeskonnad</option>
            ${brigadeList().map((b) => `<option value="${esc(b.id)}" ${p.brigade === b.id ? "selected" : ""}>${esc(b.name)}</option>`).join("")}
            <option value="none" ${p.brigade === "none" ? "selected" : ""}>Meeskonnata tööd</option>
          </select></div>
        <label class="checkbox"><input type="checkbox" data-act="past" ${p.past ? "checked" : ""}> Näita ka möödunud töid (90 päeva)</label>
      </div>
      ${items.length === 0 ? `<div class="empty">Tööplaanis pole praegu ühtegi tööd.</div>` : ""}
      ${Object.keys(groups).sort().map((date) => `
        <div class="day-head">
          <h2>${esc(fmtLong(date))}</h2>
          ${date === today ? '<span class="day-tag">Täna</span>' : date === tomorrow ? '<span class="day-tag">Homme</span>' : date < today ? '<span class="day-tag past">Möödunud</span>' : ""}
        </div>
        ${groups[date].map((it) => p.editing === it.id ? workForm(it) : workCard(it)).join("")}
      `).join("")}`;
    bindPlan();
  }

  // A job's teams (a job can have several). Older jobs may only have brigade_id.
  const WORK_SELECT = "*, work_comments(*), work_item_teams(brigade_id), work_files(*)";
  function teamsOf(it) {
    const ids = (it.work_item_teams || []).map((t) => t.brigade_id);
    if (!ids.length && it.brigade_id) ids.push(it.brigade_id);
    return ids.filter((id) => state.brigades[id]).sort((a, b) => brigadeName(a).localeCompare(brigadeName(b), "et"));
  }
  const teamNames = (it) => teamsOf(it).map(brigadeName).join(", ");

  // Time as two lists (hour, minute). Phones show their normal list or wheel, not a clock face.
  function timeField(id, value, label, required) {
    const [h, m] = (value ? fmtTime(value) : ":").split(":");
    const mins = ["00", "05", "10", "15", "20", "25", "30", "35", "40", "45", "50", "55"];
    if (m && !mins.includes(m)) mins.push(m), mins.sort();
    return `<div class="time-pick" id="${id}" data-required="${required ? 1 : ""}">
      <select aria-label="${esc(label)}: tund" data-part="h"><option value="">--</option>
        ${Array.from({ length: 24 }, (_, i) => String(i).padStart(2, "0")).map((x) => `<option ${x === h ? "selected" : ""}>${x}</option>`).join("")}
      </select><span aria-hidden="true">:</span>
      <select aria-label="${esc(label)}: minut" data-part="m"><option value="">--</option>
        ${mins.map((x) => `<option ${x === m ? "selected" : ""}>${x}</option>`).join("")}
      </select></div>`;
  }
  function timeOf(el) {
    if (!el) return "";
    const h = el.querySelector('[data-part="h"]').value, m = el.querySelector('[data-part="m"]').value;
    if (!h) return "";
    return h + ":" + (m || "00");
  }
  // Choosing an hour fills in ":00" so one tap is enough for whole hours.
  function bindTimeFields(root, onChange) {
    root.querySelectorAll(".time-pick").forEach((tp) => {
      const hs = tp.querySelector('[data-part="h"]'), ms = tp.querySelector('[data-part="m"]');
      hs.addEventListener("change", () => { if (hs.value && !ms.value) ms.value = "00"; if (!hs.value) ms.value = ""; onChange && onChange(); });
      ms.addEventListener("change", () => { if (ms.value && !hs.value) hs.value = "08"; onChange && onChange(); });
    });
  }

  // Files and pictures on a job.
  const FILE_ICON = '<svg viewBox="0 0 24 24" width="18" height="18" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14 3H6a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V9z"/><path d="M14 3v6h6"/></svg>';
  const CLIP = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 11.5l-8.6 8.6a5.5 5.5 0 0 1-7.8-7.8l8.6-8.6a3.7 3.7 0 0 1 5.2 5.2l-8.6 8.6a1.8 1.8 0 0 1-2.6-2.6l7.9-7.9"/></svg>';
  const isImage = (f) => /^image\//.test(f.mime || "") || /\.(jpe?g|png|gif|webp|heic)$/i.test(f.name || "");
  const fmtSize = (n) => n > 1048576 ? (n / 1048576).toLocaleString("et-EE", { maximumFractionDigits: 1 }) + " MB" : Math.max(1, Math.round(n / 1024)) + " kB";
  const MAX_FILE = 25 * 1024 * 1024;

  function filesBlock(it, canEdit) {
    const files = (it.work_files || []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
    const imgs = files.filter(isImage), docs = files.filter((f) => !isImage(f));
    if (!files.length && !canEdit) return "";
    return `<div class="files" data-files="${esc(it.id)}">
      <h3>Pildid ja failid${files.length ? " (" + files.length + ")" : ""}</h3>
      ${imgs.length ? `<div class="file-grid">${imgs.map((f) => `
        <figure class="file-thumb">
          <a data-path="${esc(f.path)}" target="_blank" rel="noopener" aria-label="Ava pilt ${esc(f.name)}"><img data-path="${esc(f.path)}" alt="${esc(f.name)}"></a>
          ${canEdit ? `<button type="button" class="file-del" data-delfile="${esc(f.id)}" data-path="${esc(f.path)}" aria-label="Kustuta ${esc(f.name)}">&times;</button>` : ""}
        </figure>`).join("")}</div>` : ""}
      ${docs.length ? `<ul class="file-list">${docs.map((f) => `
        <li><a data-path="${esc(f.path)}" download="${esc(f.name)}" target="_blank" rel="noopener">${FILE_ICON}<span>${esc(f.name)}</span><small>${esc(fmtSize(f.size))}</small></a>
          ${canEdit ? `<button type="button" class="plain-link" data-delfile="${esc(f.id)}" data-path="${esc(f.path)}">Kustuta</button>` : ""}</li>`).join("")}</ul>` : ""}
      ${!files.length ? '<p class="muted" style="margin:0 0 8px">Pilte ega faile pole lisatud.</p>' : ""}
      ${canEdit ? `<label class="btn btn-secondary btn-small file-add">Lisa pilt või fail
          <input type="file" multiple data-addfiles="${esc(it.id)}" hidden></label>` : ""}
    </div>`;
  }

  // Files are private: fill in short-lived links after the page is drawn.
  async function hydrateFiles(root) {
    const els = [...root.querySelectorAll("[data-path]")].filter((e) => e.tagName === "IMG" || e.tagName === "A");
    const paths = [...new Set(els.map((e) => e.dataset.path))];
    if (!paths.length) return;
    const { data } = await sb.storage.from("work-files").createSignedUrls(paths, 60 * 60);
    const url = {}; (data || []).forEach((d) => { if (d.signedUrl) url[d.path] = d.signedUrl; });
    els.forEach((e) => { const u = url[e.dataset.path]; if (!u) return; if (e.tagName === "IMG") e.src = u; else e.href = u; });
  }

  async function uploadFiles(workId, files) {
    let done = 0;
    for (const file of files) {
      if (file.size > MAX_FILE) { toast(`${file.name} on liiga suur (üle 25 MB).`); continue; }
      const safe = file.name.normalize("NFKD").replace(/[^\w.\-]+/g, "_").slice(-80) || "fail";
      const path = `${workId}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}-${safe}`;
      const up = await sb.storage.from("work-files").upload(path, file, { contentType: file.type || "application/octet-stream" });
      if (up.error) { toast(`${file.name}: ${friendlyError(up.error)}`); continue; }
      const { error } = await sb.from("work_files").insert({ work_item_id: workId, path, name: file.name, mime: file.type || "", size: file.size });
      if (error) { await sb.storage.from("work-files").remove([path]); toast(friendlyError(error)); continue; }
      done++;
    }
    return done;
  }

  async function deleteFile(id, path) {
    await sb.storage.from("work-files").remove([path]);
    const { error } = await sb.from("work_files").delete().eq("id", id);
    if (error) throw error;
  }

  function workInfoRows(it) {
    const rows = [];
    rows.push([teamsOf(it).length > 1 ? "Meeskonnad" : "Meeskond", teamsOf(it).length ? esc(teamNames(it)) : "Määramata"]);
    if (it.assigned_to) rows.push(["Vastutaja", esc(personName(it.assigned_to))]);
    if (it.client_name) rows.push(["Klient", esc(it.client_name)]);
    if (it.client_phone) rows.push(["Telefon", `<a href="tel:${esc(it.client_phone.replace(/\s/g, ""))}">${esc(it.client_phone)}</a>`]);
    if (it.client_email) rows.push(["E-post", `<a href="mailto:${esc(it.client_email)}">${esc(it.client_email)}</a>`]);
    if (it.address) rows.push(["Aadress", `${esc(it.address)} <a href="https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(it.address)}" target="_blank" rel="noopener">(kaart)</a>`]);
    return `<dl class="info">${rows.map(([k, v]) => `<dt>${k}</dt><dd>${v}</dd>`).join("")}</dl>`;
  }
  const shortDay = (s) => { const d = parseDate(s); return ["P", "E", "T", "K", "N", "R", "L"][d.getDay()] + " " + d.getDate() + "." + (d.getMonth() + 1) + "."; };
  const jobDays = (it) => it.end_date && it.end_date !== it.work_date ? shortDay(it.work_date) + " kuni " + shortDay(it.end_date) : shortDay(it.work_date);

  // Hours employees marked for these jobs: { jobId: [{ user_id, work_date, start, end, hours }] }
  async function loadJobHours(ids) {
    const out = {};
    if (!ids.length || !isAdmin()) return out;
    const { data, error } = await sb.from("work_hour_parts")
      .select("work_item_id, hours, start_time, end_time, work_hours(user_id, work_date)").in("work_item_id", ids);
    if (error) return out;
    data.forEach((r) => {
      if (!r.work_hours) return;
      (out[r.work_item_id] = out[r.work_item_id] || []).push({
        user_id: r.work_hours.user_id, work_date: r.work_hours.work_date,
        start: fmtTime(r.start_time), end: fmtTime(r.end_time), hours: Number(r.hours),
      });
    });
    Object.values(out).forEach((l) => l.sort((a, b) => a.work_date.localeCompare(b.work_date) || personName(a.user_id).localeCompare(personName(b.user_id), "et")));
    return out;
  }
  // Objects are counted by client name: all of a client's jobs add up, whatever the job is called.
  const clientKey = (name) => (name || "").trim().toLowerCase().replace(/\s+/g, " ");
  // Every job time range ever marked, with its job and client: used for object totals over all time.
  async function loadAllJobParts() {
    const { data, error } = await sb.from("work_hour_parts")
      .select("hours, start_time, end_time, work_hours(user_id, work_date), work_items!inner(id, title, client_name, work_date, end_date)");
    if (error) return [];
    return data.filter((r) => r.work_hours && r.work_items).map((r) => ({
      hours: Number(r.hours), start: fmtTime(r.start_time), end: fmtTime(r.end_time),
      user_id: r.work_hours.user_id, work_date: r.work_hours.work_date, job: r.work_items,
    }));
  }
  function clientTotals(allParts) {
    const t = {};
    allParts.forEach((p) => { const k = clientKey(p.job.client_name); if (k) t[k] = (t[k] || 0) + p.hours; });
    return t;
  }
  const sumH = (l) => (l || []).reduce((s, x) => s + x.hours, 0);
  const fmtHrs = (n) => (Math.round(n * 10) / 10).toLocaleString("et-EE") + " h";

  // "Kulunud tunnid" block for a job: total, per person and per day.
  function jobHoursBlock(it, lines, clientTotal) {
    const tot = sumH(lines);
    const byPerson = {};
    (lines || []).forEach((x) => { byPerson[x.user_id] = (byPerson[x.user_id] || 0) + x.hours; });
    const days = new Set((lines || []).map((x) => x.work_date)).size;
    const hasClient = !!clientKey(it.client_name);
    return `<div class="job-hours">
      ${hasClient ? `<div class="client-total client-total-top"><span>Objekt <b>${esc(it.client_name)}</b> kokku<br><span class="small muted">kõik selle kliendi tööd (tootmine, paigaldus jne)</span></span><b>${fmtHrs(clientTotal || 0)}</b></div>` : ""}
      <h3>${hasClient ? "Selle töö tunnid" : "Kulunud tunnid"}</h3>
      ${!tot ? `<p class="muted" style="margin:0">Töötajad pole sellele tööle veel tunde märkinud.</p>` : `
      <div class="jh-stats">
        <div><small>Kokku</small><b>${fmtHrs(tot)}</b></div>
        <div><small>Töötajaid</small><b>${Object.keys(byPerson).length}</b></div>
        <div><small>Päevi</small><b>${days}</b></div>
      </div>
      <table class="jh-table"><tr><th>Töötaja</th><th class="n">Tunnid</th></tr>
        ${Object.entries(byPerson).sort((a, b) => personName(a[0]).localeCompare(personName(b[0]), "et")).map(([u, h]) => `<tr><td>${esc(personName(u))}</td><td class="n"><b>${fmtHrs(h)}</b></td></tr>`).join("")}
      </table>
      <details class="jh-days"><summary>Päevade kaupa</summary>
        <ul>${lines.map((x) => `<li><span>${esc(shortDay(x.work_date))}</span><span>${esc(personName(x.user_id))}, ${esc(x.start)} - ${esc(x.end)}</span><b>${fmtHrs(x.hours)}</b></li>`).join("")}</ul>
      </details>`}
      ${it.end_date >= todayStr() ? '<p class="small muted" style="margin:8px 0 0">Töö on veel käimas või tulemas, tunde tuleb juurde, kui meeskond neid märgib.</p>' : ""}
    </div>`;
  }

  const workTime = (it) => it.start_time ? (fmtTime(it.start_time) + (it.end_time ? " - " + fmtTime(it.end_time) : "")) : "Kellaaeg määramata";

  const CHEVRON = '<svg class="chev" viewBox="0 0 24 24" width="20" height="20" fill="none" stroke="currentColor" stroke-width="2.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M9 6l6 6-6 6"/></svg>';
  const BUBBLE = '<svg viewBox="0 0 24 24" width="16" height="16" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M21 12a8 8 0 0 1-11.6 7.1L4 20l1.1-4.4A8 8 0 1 1 21 12z"/></svg>';

  // One job in the work plan: a compact row that opens to show everything.
  function workCard(it) {
    const comments = (it.work_comments || []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
    const open = state.plan.open.has(it.id);
    const multi = it.end_date && it.end_date !== it.work_date;
    const sub = [multi ? jobDays(it) : "", it.client_name, it.address].filter(Boolean).join(", ");
    const used = sumH((state.plan.hours || {})[it.id]);
    const objTotal = clientKey(it.client_name) ? ((state.plan.clientTotals || {})[clientKey(it.client_name)] || 0) : 0;
    return `
      <article class="card fold${open ? " is-open" : ""}" id="w-${esc(it.id)}">
        <button type="button" class="fold-head" data-toggle="${esc(it.id)}" aria-expanded="${open}" aria-controls="wb-${esc(it.id)}">
          <span class="fold-time">${it.start_time ? esc(fmtTime(it.start_time)) + (it.end_time ? "<br>" + esc(fmtTime(it.end_time)) : "") : "Aeg<br>lahtine"}</span>
          <span class="fold-main"><strong>${esc(it.title)}</strong>${sub ? `<span>${esc(sub)}</span>` : ""}</span>
          <span class="fold-meta">
            ${teamsOf(it).length === 1 ? `<span class="pill">${esc(teamNames(it))}</span>` : teamsOf(it).length > 1 ? `<span class="pill">${teamsOf(it).length} meeskonda</span>` : ""}
            ${clientKey(it.client_name)
              ? (objTotal ? `<span class="pill pill-hours" title="Objekt ${esc(it.client_name)} kokku" aria-label="Objekt ${esc(it.client_name)} kokku ${fmtHrs(objTotal)}">Objekt ${fmtHrs(objTotal)}</span>` : "")
              : (used ? `<span class="pill pill-hours" aria-label="Kulunud ${fmtHrs(used)}">${fmtHrs(used)}</span>` : "")}
            ${(it.work_files || []).length ? `<span class="count" aria-label="${it.work_files.length} faili">${CLIP}${it.work_files.length}</span>` : ""}
            ${comments.length ? `<span class="count" aria-label="${comments.length} kommentaari">${BUBBLE}${comments.length}</span>` : ""}
          </span>
          ${CHEVRON}
        </button>
        ${open ? `<div class="fold-body" id="wb-${esc(it.id)}">
        <div class="actions" style="margin-top:0">
          <button class="btn btn-secondary btn-small" data-act="edit" data-id="${esc(it.id)}">Muuda</button>
          <button class="btn btn-secondary btn-small" data-act="del" data-id="${esc(it.id)}">Kustuta</button></div>
        <div class="work-time" style="margin-top:12px">${esc(jobDays(it))}, ${esc(workTime(it))}</div>
        ${workInfoRows(it)}
        ${it.details ? `<div class="details">${esc(it.details)}</div>` : ""}
        ${jobHoursBlock(it, (state.plan.hours || {})[it.id], (state.plan.clientTotals || {})[clientKey(it.client_name)])}
        ${filesBlock(it, true)}
        <div class="comments">
          <h3>Kommentaarid (${comments.length})</h3>
          ${comments.map((c) => `
            <div class="comment">
              <div class="comment-meta"><strong>${esc(personName(c.author_id))}</strong><span>${esc(fmtStamp(c.created_at))}</span>
                <button class="plain-link" data-act="delc" data-id="${esc(c.id)}">Kustuta</button></div>
              <div class="comment-body">${esc(c.body)}</div>
            </div>`).join("")}
          <form class="comment-form" data-item="${esc(it.id)}">
            <label for="c-${esc(it.id)}" class="field"><span class="label">Lisa kommentaar</span></label>
            <textarea id="c-${esc(it.id)}" name="body" required></textarea>
            <div class="actions" style="margin-top:12px"><button class="btn btn-secondary btn-small" type="submit">Lisa kommentaar</button></div>
          </form>
        </div>
        </div>` : ""}
      </article>`;
  }

  function workForm(it) {
    const v = it || { work_date: todayStr(), end_date: todayStr(), start_time: "", end_time: "", title: "", client_name: "", client_phone: "", client_email: "", address: "", details: "", assigned_to: "" };
    const chosen = it ? teamsOf(it) : (state.plan.brigade && state.plan.brigade !== "none" ? [state.plan.brigade] : []);
    const people = Object.values(state.people).sort(byName);
    return `
      <form class="panel" id="work-form" data-id="${it ? esc(it.id) : ""}" novalidate>
        <h2>${it ? "Muuda tööd" : "Uus töö"}</h2>
        <div class="form-grid">
          <div class="field wide"><label for="wf-title">Töö nimetus</label>
            <input id="wf-title" name="title" value="${esc(v.title)}" required placeholder="Näiteks: talveaia mõõtmine"></div>
          <div class="field"><label for="wf-date">Alates</label>
            <input id="wf-date" name="work_date" type="date" value="${esc(v.work_date)}" required></div>
          <div class="field"><label for="wf-enddate">Kuni (viimane päev)</label>
            <input id="wf-enddate" name="end_date" type="date" value="${esc(v.end_date || v.work_date)}" required>
            <span class="hint">Ühepäevase töö puhul sama kuupäev.</span></div>
          <div class="field"><span class="label">Algus</span>${timeField("wf-start", v.start_time, "Algus")}</div>
          <div class="field"><span class="label">Lõpp</span>${timeField("wf-end", v.end_time, "Lõpp")}</div>
          <fieldset class="field wide team-checks"><legend class="label">Meeskonnad</legend>
            ${brigadeList().length ? brigadeList().map((b) => `<label class="check-chip"><input type="checkbox" name="teams" value="${esc(b.id)}" ${chosen.includes(b.id) ? "checked" : ""}><span>${esc(b.name)}</span></label>`).join("")
              : '<span class="hint">Meeskondi pole veel. Lisa need lehel <a href="#/tootajad">Töötajad</a>.</span>'}
            <span class="hint">Vali üks või mitu. Kui ühtegi ei vali, näevad tööd juhid ja meeskonnata töötajad.</span>
          </fieldset>
          <div class="field"><label for="wf-who">Vastutaja</label>
            <select id="wf-who" name="assigned_to"><option value="">Määramata</option>
              ${people.map((p) => `<option value="${esc(p.id)}" ${p.id === v.assigned_to ? "selected" : ""}>${esc(p.full_name || p.email)}</option>`).join("")}
            </select></div>
          <div class="field"><label for="wf-client">Kliendi nimi (objekt)</label>
            <input id="wf-client" name="client_name" value="${esc(v.client_name)}" list="client-names" autocomplete="off">
            <datalist id="client-names">${(state.plan.clientNames || []).map((n) => `<option value="${esc(n)}">`).join("")}</datalist>
            <span class="hint">Objekti tunnid liidetakse kliendi nime järgi. Vali olemasolev nimi, kui see on sama objekt.</span></div>
          <div class="field"><label for="wf-phone">Kliendi telefon</label>
            <input id="wf-phone" name="client_phone" type="tel" value="${esc(v.client_phone)}"></div>
          <div class="field"><label for="wf-email">Kliendi e-post</label>
            <input id="wf-email" name="client_email" type="email" value="${esc(v.client_email)}"></div>
          <div class="field wide"><label for="wf-addr">Aadress</label>
            <input id="wf-addr" name="address" value="${esc(v.address)}"></div>
          <div class="field wide"><label for="wf-details">Märkused</label>
            <textarea id="wf-details" name="details">${esc(v.details)}</textarea></div>
          <div class="field wide"><label for="wf-files">Pildid ja failid</label>
            <input id="wf-files" type="file" multiple>
            <span class="hint">Näiteks foto objektist, joonis või PDF. Kuni 25 MB faili kohta.${it && (it.work_files || []).length ? " Olemasolevad failid jäävad alles." : ""}</span></div>
        </div>
        <div class="form-msg" hidden></div>
        <div class="actions">
          <button class="btn" type="submit">${it ? "Salvesta muudatused" : "Lisa tööplaani"}</button>
          <button class="btn btn-secondary" type="button" data-act="cancel">Tühista</button>
        </div>
      </form>`;
  }

  function bindPlan() {
    main.querySelectorAll("[data-toggle]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.dataset.toggle, o = state.plan.open;
      o.has(id) ? o.delete(id) : o.add(id);
      await renderPlan();
      const c = document.getElementById("w-" + id); if (c) c.scrollIntoView({ block: "nearest" });
    }));
    main.querySelectorAll("[data-act]").forEach((el) => {
      const act = el.dataset.act;
      if (act === "past") return el.addEventListener("change", () => { state.plan.past = el.checked; renderPlan(); });
      if (act === "brigade") return el.addEventListener("change", () => { state.plan.brigade = el.value; renderPlan(); });
      el.addEventListener("click", async () => {
        if (act === "add") { state.plan.adding = true; state.plan.editing = null; await renderPlan(); main.querySelector("#wf-title").focus(); }
        if (act === "cancel") { state.plan.adding = false; state.plan.editing = null; renderPlan(); }
        if (act === "edit") { state.plan.editing = el.dataset.id; state.plan.adding = false; await renderPlan(); main.querySelector("#wf-title").focus(); }
        if (act === "del") {
          if (!confirm("Kas kustutada see töö koos kommentaaride, piltide ja failidega? Seda ei saa tagasi võtta.")) return;
          const { data: fl } = await sb.from("work_files").select("path").eq("work_item_id", el.dataset.id);
          if (fl && fl.length) await sb.storage.from("work-files").remove(fl.map((f) => f.path));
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
    if (wf) bindTimeFields(wf);
    if (wf) {
      const d1 = wf.querySelector("#wf-date"), d2 = wf.querySelector("#wf-enddate");
      d1.addEventListener("change", () => { if (!d2.value || d2.value < d1.value) d2.value = d1.value; });
    }
    if (wf) wf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(wf);
      delete d.teams;
      d.start_time = timeOf(wf.querySelector("#wf-start"));
      d.end_time = timeOf(wf.querySelector("#wf-end"));
      const teams = [...wf.querySelectorAll('input[name="teams"]:checked')].map((c) => c.value);
      const files = [...wf.querySelector("#wf-files").files];
      if (!d.title) return showError(wf, { message: "Sisesta töö nimetus." }), wf.querySelector("#wf-title").focus();
      if (!d.work_date) return showError(wf, { message: "Vali kuupäev." });
      if (!d.end_date) d.end_date = d.work_date;
      if (d.end_date < d.work_date) return showError(wf, { message: "Viimane päev ei saa olla enne esimest päeva." });
      if (d.start_time && d.end_time && d.end_time < d.start_time) return showError(wf, { message: "Lõpuaeg ei saa olla enne algusaega." });
      busy(wf.querySelector("button[type=submit]"), async () => {
        const id = wf.dataset.id;
        const { data: wid, error } = await sb.rpc("save_work", { p_id: id || null, p_data: d, p_teams: teams });
        if (error) return showError(wf, error);
        let up = 0;
        if (files.length) { toast("Laadin faile üles..."); up = await uploadFiles(wid, files); }
        state.plan.adding = false; state.plan.editing = null;
        state.plan.open.add(wid);
        toast((id ? "Muudatused on salvestatud." : "Töö on lisatud tööplaani.") + (up ? ` Lisatud ${up} ${up === 1 ? "fail" : "faili"}.` : ""));
        if (d.end_date < todayStr()) state.plan.past = true;
        renderPlan();
      });
    });

    hydrateFiles(main);
    main.querySelectorAll("[data-addfiles]").forEach((inp) => inp.addEventListener("change", async () => {
      const files = [...inp.files]; if (!files.length) return;
      toast("Laadin faile üles...");
      const n = await uploadFiles(inp.dataset.addfiles, files);
      if (n) toast(`Lisatud ${n} ${n === 1 ? "fail" : "faili"}.`);
      state.plan.open.add(inp.dataset.addfiles); renderPlan();
    }));
    main.querySelectorAll("[data-delfile]").forEach((b) => b.addEventListener("click", async (e) => {
      e.preventDefault();
      if (!confirm("Kas kustutada see fail? Seda ei saa tagasi võtta.")) return;
      try { await deleteFile(b.dataset.delfile, b.dataset.path); toast("Fail on kustutatud."); }
      catch (err) { return toast(friendlyError(err)); }
      renderPlan();
    }));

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

  /* ---------- my time off (everyone) ---------- */

  async function renderMyTimeOff() {
    const { data: reqs, error } = await sb.from("time_off_requests").select("*").eq("user_id", state.me.id).order("start_date", { ascending: false });
    if (error) throw error;
    main.innerHTML = `
      <h1>Minu puhkused</h1>
      <div class="rules-note">
        <p>Planeeritud vaba päeva või puhkuse taotlus tuleb esitada vähemalt <strong>14 kalendripäeva</strong> enne soovitud puudumise algust.</p>
        <p>Lühema etteteatamisajaga taotlusi käsitletakse erandkorras ja kokkuleppel juhtkonnaga.</p>
        <p>Taotluse esitamine ei tähenda automaatset kinnitamist. Palun oota juhtkonna otsust.</p>
      </div>
      <form class="panel" id="to-form" novalidate>
        <h2>Uus taotlus</h2>
        <p class="muted req-legend">Tärniga <span class="req">*</span> väljad on kohustuslikud.</p>
        <div class="form-grid">
          <div class="field wide"><label for="to-kind">Puudumise liik <span class="req">*</span></label>
            <select id="to-kind" name="kind" required>
              <option value="">Vali liik</option>
              ${KIND_OPTIONS.map(([k, v]) => `<option value="${k}">${v}</option>`).join("")}
            </select></div>
          <div class="field wide" id="to-other-field" hidden><label for="to-other">Muu puudumise põhjus <span class="req">*</span></label>
            <textarea id="to-other" name="other_reason" placeholder="Kirjuta, mis puudumisega on tegu"></textarea></div>
          <div class="field"><label for="to-start">Alates <span class="req">*</span></label><input id="to-start" name="start_date" type="date" required></div>
          <div class="field"><label for="to-end">Kuni (kaasa arvatud) <span class="req">*</span></label><input id="to-end" name="end_date" type="date" required></div>
          <div class="field wide"><label for="to-note">Lisainfo juhtkonnale <span class="req">*</span></label>
            <textarea id="to-note" name="note" required placeholder="Näiteks: puhkuse põhjus, kes asendab, kas oled telefoni teel kättesaadav"></textarea></div>
        </div>
        <div class="days-preview" id="to-days" aria-live="polite"></div>
        <label class="confirm-box"><input type="checkbox" id="to-confirm" name="confirm" required>
          <span>Kinnitan, et taotlus saadetakse juhtkonnale ja et planeeritud puudumise taotlus tuleb esitada vähemalt 14 kalendripäeva enne puudumise algust. <span class="req">*</span></span></label>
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
            ${r.other_reason ? `<p><strong>Põhjus:</strong> ${esc(r.other_reason)}</p>` : ""}
            ${r.note ? `<p><strong>Minu märkus:</strong> ${esc(r.note)}</p>` : ""}
            ${r.decision_note ? `<p><strong>Juhi kommentaar:</strong> ${esc(r.decision_note)}</p>` : ""}
            ${r.status === "pending" ? `<div class="actions"><button class="btn btn-secondary btn-small" data-cancel="${esc(r.id)}">Tühista taotlus</button></div>` : ""}
          </article>`).join("")}
      </section>`;

    const f = main.querySelector("#to-form");
    const s = f.querySelector("#to-start"), en = f.querySelector("#to-end"), out = f.querySelector("#to-days");
    const kindSel = f.querySelector("#to-kind"), otherField = f.querySelector("#to-other-field");
    kindSel.addEventListener("change", () => {
      otherField.hidden = kindSel.value !== "other";
      if (!otherField.hidden) f.querySelector("#to-other").focus();
    });
    const minDate = new Date(Date.now() + 14 * 864e5).toLocaleDateString("sv-SE");
    const upd = () => {
      if (s.value && !en.value) en.value = s.value;
      const ok = s.value && en.value && en.value >= s.value;
      out.innerHTML = ok ? "Kokku: " + esc(daysText(s.value, en.value))
        + (s.value < minDate ? '<br><span class="late-note">Algus on vähem kui 14 päeva pärast. Taotlust käsitletakse erandkorras.</span>' : "") : "";
    };
    s.addEventListener("change", upd); en.addEventListener("change", upd);
    f.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(f);
      const bad = (msg, el) => { showError(f, { message: msg }); if (el) el.focus(); };
      if (!d.kind) return bad("Vali puudumise liik.", kindSel);
      if (d.kind === "other" && !d.other_reason) return bad("Kirjuta muu puudumise põhjus.", f.querySelector("#to-other"));
      if (!d.start_date || !d.end_date) return bad("Vali algus- ja lõppkuupäev.", d.start_date ? en : s);
      if (d.end_date < d.start_date) return showError(f, { message: "dates_in_order" });
      if (!d.note) return bad("Kirjuta lisainfo juhtkonnale.", f.querySelector("#to-note"));
      if (!f.querySelector("#to-confirm").checked) return bad("Kinnita, et oled tingimustega tutvunud.", f.querySelector("#to-confirm"));
      busy(f.querySelector("button[type=submit]"), async () => {
        const { error } = await sb.from("time_off_requests").insert({
          kind: d.kind, start_date: d.start_date, end_date: d.end_date, note: d.note,
          other_reason: d.kind === "other" ? d.other_reason : "", confirmed_at: new Date().toISOString(),
        });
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

  /* ---------- requests (managers) ---------- */

  async function renderRequests() {
    const today = todayStr();
    const [pend, upcoming, done] = await Promise.all([
      sb.from("time_off_requests").select("*").eq("status", "pending").order("start_date"),
      sb.from("time_off_requests").select("*").eq("status", "approved").gte("end_date", today).order("start_date"),
      sb.from("time_off_requests").select("*").neq("status", "pending").order("decided_at", { ascending: false }).limit(30),
    ]);
    for (const r of [pend, upcoming, done]) if (r.error) throw r.error;

    const period = (r) => esc(fmtShort(r.start_date)) + (r.end_date !== r.start_date ? " kuni " + esc(fmtShort(r.end_date)) : "");
    const who = (id) => esc(personName(id)) + (state.people[id] && brigadeName(state.people[id].brigade_id) ? `<span class="muted">, ${esc(brigadeName(state.people[id].brigade_id))}</span>` : "");
    main.innerHTML = `
      <h1>Taotlused</h1>
      <p class="lead">Kinnita või lükka tagasi töötajate puhkusetaotlused. Töötaja näeb otsust ja sinu kommentaari kohe.</p>
      <section>
        <h2>Ootel (${pend.data.length})</h2>
        ${pend.data.length === 0 ? '<div class="empty">Ootel taotlusi pole.</div>' : pend.data.map((r) => `
          <article class="card" data-req="${esc(r.id)}">
            <div class="req-top">
              <div>
                <h3 style="margin:0">${who(r.user_id)}</h3>
                <div class="req-period">${period(r)}</div>
                <div>${esc(KINDS[r.kind])}, <span class="req-days">${esc(daysText(r.start_date, r.end_date))}</span></div>
              </div>
              ${statusBadge(r.status)}
            </div>
            ${r.other_reason ? `<p><strong>Põhjus:</strong> ${esc(r.other_reason)}</p>` : ""}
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
          <div class="table-wrap"><table class="stack t-away">
            <thead><tr><th>Töötaja</th><th>Periood</th><th>Liik</th><th>Päevi</th></tr></thead>
            <tbody>${upcoming.data.map((r) => `<tr><td><strong>${who(r.user_id)}</strong></td><td>${period(r)}</td><td>${esc(KINDS[r.kind])}</td><td>${dayCounts(r.start_date, r.end_date).work} tööpäeva</td></tr>`).join("")}</tbody>
          </table></div>`}
      </section>
      <section>
        <h2>Viimased otsused</h2>
        ${done.data.length === 0 ? '<div class="empty">Otsuseid veel pole.</div>' : `
          <div class="table-wrap"><table class="stack t-done">
            <thead><tr><th>Töötaja</th><th>Periood</th><th>Liik</th><th>Otsus</th><th></th></tr></thead>
            <tbody>${done.data.map((r) => `<tr><td>${who(r.user_id)}</td><td>${period(r)}</td><td>${esc(KINDS[r.kind])}</td><td>${statusBadge(r.status)}</td>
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

  // mode "all": every team. mode "team": employees see their own team, managers pick one.
  async function renderCalendar(mode) {
    const myBrigade = state.me.brigade_id && state.brigades[state.me.brigade_id] ? state.me.brigade_id : null;
    if (!state.cal) {
      const n = new Date();
      state.cal = { y: n.getFullYear(), m: n.getMonth(), brigade: "", day: null };
    }
    const c = state.cal;
    const again = () => renderCalendar(mode);
    let showBrigade = "";
    if (isAdmin()) {
      // "" shows every team; a team id shows only that team.
      if (c.brigade && !state.brigades[c.brigade]) c.brigade = "";
      showBrigade = c.brigade;
    } else if (mode === "team") {
      showBrigade = myBrigade;
      if (!showBrigade) {
        main.innerHTML = `<h1>Kalender</h1>
          <div class="empty">Sind pole veel ühtegi meeskonda lisatud. Küsi juhilt.</div>`;
        return;
      }
    }
    const first = new Date(c.y, c.m, 1), last = new Date(c.y, c.m + 1, 0);
    const from = ymd(first), to = ymd(last);

    // Every job that touches this month, including ones that started earlier or end later.
    const workQ = sb.from("work_items").select("*, work_item_teams(brigade_id)").lte("work_date", to).gte("end_date", from).order("start_time", { nullsFirst: true });
    // Managers see type and pending requests; employees only see who is away.
    const awayQ = isAdmin()
      ? sb.from("time_off_requests").select("id, user_id, start_date, end_date, kind, status").in("status", ["approved", "pending"]).lte("start_date", to).gte("end_date", from)
      : sb.rpc("team_absences", { from_date: from, to_date: to });
    const [work, away] = await Promise.all([workQ, awayQ]);
    if (work.error) throw work.error;
    if (showBrigade) work.data = work.data.filter((w) => teamsOf(w).includes(showBrigade));
    if (away.error) throw away.error;

    const awayRows = away.data.filter((a) => !showBrigade || (state.people[a.user_id] && state.people[a.user_id].brigade_id === showBrigade));
    const workById = {};
    work.data.forEach((w) => { workById[w.id] = w; });

    const byDay = {};
    const add = (day, entry) => { (byDay[day] = byDay[day] || []).push(entry); };
    awayRows.forEach((a) => {
      const d = parseDate(a.start_date < from ? from : a.start_date), end = parseDate(a.end_date > to ? to : a.end_date);
      for (; d <= end; d.setDate(d.getDate() + 1)) {
        const wd = d.getDay(); if (wd === 0 || wd === 6) continue;
        add(ymd(d), { type: a.status === "pending" ? "pending" : "away", a });
      }
    });
    work.data.forEach((w) => {
      const d = parseDate(w.work_date < from ? from : w.work_date), end = parseDate((w.end_date || w.work_date) > to ? to : (w.end_date || w.work_date));
      for (; d <= end; d.setDate(d.getDate() + 1)) add(ymd(d), { type: "work", w });
    });

    const today = todayStr();
    const inMonth = (d) => d && d >= from && d <= to;
    if (!inMonth(c.day)) c.day = inMonth(today) ? today : from;
    const lead = (first.getDay() + 6) % 7; // Monday first
    const cells = [];
    for (let i = 0; i < lead; i++) cells.push('<div class="cal-cell cal-blank" aria-hidden="true"></div>');
    for (let day = 1; day <= last.getDate(); day++) {
      const ds = ymd(new Date(c.y, c.m, day));
      const wd = (new Date(c.y, c.m, day).getDay() + 6) % 7;
      const list = (byDay[ds] || []).sort((a, b) => (a.type === "work") - (b.type === "work"));
      const nWork = list.filter((e) => e.type === "work").length, nAway = list.length - nWork;
      const label = `${WEEKDAYS[wd]}, ${day}. ${MONTHS[c.m]}` + (nWork ? `, ${nWork} tööd` : "") + (nAway ? `, ${nAway} eemal` : "");
      cells.push(`
        <div class="cal-cell${ds === today ? " cal-today" : ""}${ds === c.day ? " cal-picked" : ""}${wd >= 5 ? " cal-weekend" : ""}">
          <button type="button" class="cal-daybtn" data-day="${ds}" aria-label="${esc(label)}" aria-pressed="${ds === c.day}"><span class="cal-num">${day}</span></button>
          <div class="cal-items">
          ${list.map((e) => {
            if (e.type === "work") {
              const w = e.w;
              return `<button type="button" class="cal-item cal-work" data-work="${esc(w.id)}" tabindex="-1">
                ${w.start_time ? `<strong>${esc(fmtTime(w.start_time))}</strong> ` : ""}${esc(w.title)}</button>`;
            }
            return `<span class="cal-item cal-${e.type}">${esc(personName(e.a.user_id))}</span>`;
          }).join("")}
          </div>
        </div>`);
    }

    // The list under the calendar: everything on the chosen day.
    const dayList = (byDay[c.day] || []).sort((a, b) => (a.type === "work") - (b.type === "work") || ((a.w && a.w.start_time) || "").localeCompare((b.w && b.w.start_time) || ""));
    const pickedWd = (parseDate(c.day).getDay() + 6) % 7;
    const agenda = `
      <section class="agenda" aria-live="polite">
        <h2 class="agenda-title">${esc(WEEKDAYS[pickedWd])}, ${parseDate(c.day).getDate()}. ${MONTHS[c.m]}${c.day === today ? ' <span class="day-tag">Täna</span>' : ""}</h2>
        ${dayList.length === 0 ? '<p class="agenda-empty">Sel päeval pole töid ega puhkusi.</p>' : dayList.map((e) => {
          if (e.type === "work") {
            const w = e.w;
            const sub = [w.client_name, w.address, !showBrigade ? teamNames(w) : ""].filter(Boolean).join(" · ");
            return `<button type="button" class="agenda-item agenda-work" data-work="${esc(w.id)}">
              <span class="agenda-time">${w.start_time ? esc(fmtTime(w.start_time)) + (w.end_time ? "<br>" + esc(fmtTime(w.end_time)) : "") : "Aeg<br>lahtine"}</span>
              <span class="agenda-main"><strong>${esc(w.title)}</strong>${sub ? `<span>${esc(sub)}</span>` : ""}</span>
              <span class="agenda-go" aria-hidden="true">&rsaquo;</span></button>`;
          }
          const name = esc(personName(e.a.user_id));
          if (e.type === "pending") return `<a class="agenda-item agenda-pending" href="#/taotlused"><span class="agenda-time">Ootel</span><span class="agenda-main"><strong>${name}</strong><span>${esc(KINDS[e.a.kind])}, vaata taotlust</span></span><span class="agenda-go" aria-hidden="true">&rsaquo;</span></a>`;
          return `<div class="agenda-item agenda-away"><span class="agenda-time">Eemal</span><span class="agenda-main"><strong>${name}</strong><span>${isAdmin() ? esc(KINDS[e.a.kind]) : "Ei ole tööl"}</span></span></div>`;
        }).join("")}
      </section>`;

    main.innerHTML = `
      <div class="cal-top">
        <h1>Kalender</h1>
        ${isAdmin() ? `
          <label class="team-pick"><span class="sr-only">Näita</span>
            <select id="cal-brigade">
              <option value="">Kõik meeskonnad</option>
              ${brigadeList().map((b) => `<option value="${esc(b.id)}" ${c.brigade === b.id ? "selected" : ""}>${esc(b.name)}</option>`).join("")}
            </select></label>` : mode === "team" ? `<span class="team-name">${esc(brigadeName(showBrigade))}</span>` : ""}
      </div>
      <div class="cal-card">
        <div class="cal-bar">
          <button class="icon-btn" data-cal="-1" aria-label="Eelmine kuu">&lsaquo;</button>
          <h2 class="cal-title" aria-live="polite">${cap(MONTHS[c.m])} ${c.y}</h2>
          <button class="icon-btn" data-cal="1" aria-label="Järgmine kuu">&rsaquo;</button>
          <button class="chip-btn" data-cal="0">Täna</button>
        </div>
        <div class="cal">
          ${WEEKDAYS.map((w) => `<div class="cal-head"><span class="wd-long">${w}</span><span class="wd-short">${w.slice(0, 1)}</span></div>`).join("")}
          ${cells.join("")}
        </div>
        <ul class="cal-legend">
          <li><span class="sw cal-work"></span>Töö</li>
          <li><span class="sw cal-away"></span>Eemal</li>
          ${isAdmin() ? '<li><span class="sw cal-pending"></span>Ootel taotlus</li>' : ""}
        </ul>
      </div>
      ${agenda}`;

    main.querySelectorAll("[data-cal]").forEach((b) => b.addEventListener("click", () => {
      const step = Number(b.dataset.cal);
      const d = step === 0 ? new Date() : new Date(c.y, c.m + step, 1);
      c.y = d.getFullYear(); c.m = d.getMonth(); c.day = step === 0 ? todayStr() : null;
      again();
    }));
    maybeSuggestPush();
    const cb = main.querySelector("#cal-brigade");
    if (cb) cb.addEventListener("change", () => { c.brigade = cb.value; again(); });
    main.querySelectorAll("[data-day]").forEach((b) => b.addEventListener("click", () => {
      c.day = b.dataset.day; again().then(() => {
        const a = main.querySelector(".agenda");
        if (a && window.matchMedia("(max-width: 640px)").matches) a.scrollIntoView({ behavior: "smooth", block: "start" });
      });
    }));
    main.querySelectorAll("[data-work]").forEach((b) => b.addEventListener("click", (ev) => {
      ev.stopPropagation(); openWork(b.dataset.work, again);
    }));
  }

  /* ---------- job details sheet (calendar) ---------- */

  async function openWork(id, onChange) {
    const { data: it, error } = await sb.from("work_items").select(WORK_SELECT).eq("id", id).single();
    if (error) return toast(friendlyError(error));
    closeSheet();
    const comments = (it.work_comments || []).slice().sort((a, b) => a.created_at.localeCompare(b.created_at));
    const jobHrs = isAdmin() ? (await loadJobHours([it.id]))[it.id] : null;
    const cTot = isAdmin() && clientKey(it.client_name) ? clientTotals(await loadAllJobParts())[clientKey(it.client_name)] : 0;
    const wrap = document.createElement("div");
    wrap.className = "sheet-backdrop";
    wrap.innerHTML = `
      <div class="sheet" role="dialog" aria-modal="true" aria-labelledby="sheet-title" tabindex="-1">
        <div class="sheet-grip" aria-hidden="true"></div>
        <div class="sheet-head">
          <div>
            <div class="sheet-when">${it.end_date && it.end_date !== it.work_date ? esc(jobDays(it)) : esc(fmtLong(it.work_date))}, ${esc(workTime(it))}</div>
            <h2 id="sheet-title">${esc(it.title)}</h2>
          </div>
          <button class="icon-btn" data-close aria-label="Sulge">&times;</button>
        </div>
        ${workInfoRows(it)}
        ${it.details ? `<div class="details">${esc(it.details)}</div>` : ""}
        ${filesBlock(it, false)}
        ${isAdmin() ? jobHoursBlock(it, jobHrs, cTot) : ""}
        ${isAdmin() ? `<p><a class="plain-link" href="#/plaan" data-close>Muuda tööplaanis</a></p>` : ""}
        <div class="comments">
          <h3>Kommentaarid (${comments.length})</h3>
          ${comments.length === 0 ? '<p class="muted">Kommentaare veel pole.</p>' : comments.map((cm) => `
            <div class="comment">
              <div class="comment-meta"><strong>${esc(personName(cm.author_id))}</strong><span>${esc(fmtStamp(cm.created_at))}</span>
                ${cm.author_id === state.me.id || isAdmin() ? `<button class="plain-link" data-delc="${esc(cm.id)}">Kustuta</button>` : ""}</div>
              <div class="comment-body">${esc(cm.body)}</div>
            </div>`).join("")}
          <form class="comment-form">
            <label for="sheet-c" class="sr-only">Lisa kommentaar</label>
            <textarea id="sheet-c" name="body" placeholder="Kirjuta kommentaar..." required></textarea>
            <button class="btn" type="submit">Saada</button>
          </form>
        </div>
      </div>`;
    document.body.appendChild(wrap);
    hydrateFiles(wrap);
    document.body.classList.add("sheet-open");
    const sheet = wrap.querySelector(".sheet");
    requestAnimationFrame(() => wrap.classList.add("is-open"));
    sheet.focus();
    wrap.addEventListener("click", (e) => { if (e.target === wrap || e.target.closest("[data-close]")) closeSheet(); });
    wrap.addEventListener("keydown", (e) => { if (e.key === "Escape") closeSheet(); });
    const f = wrap.querySelector(".comment-form");
    f.addEventListener("submit", (e) => {
      e.preventDefault(); const body = f.body.value.trim();
      if (!body) return;
      busy(f.querySelector("button"), async () => {
        const { error } = await sb.from("work_comments").insert({ work_item_id: it.id, body });
        if (error) return toast(friendlyError(error));
        toast("Kommentaar on lisatud.");
        openWork(it.id, onChange);
      });
    });
    wrap.querySelectorAll("[data-delc]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("Kas kustutada see kommentaar?")) return;
      const { error } = await sb.from("work_comments").delete().eq("id", b.dataset.delc);
      if (error) return toast(friendlyError(error));
      openWork(it.id, onChange);
    }));
  }

  function closeSheet() {
    document.querySelectorAll(".sheet-backdrop").forEach((s) => s.remove());
    document.body.classList.remove("sheet-open");
  }

  /* ---------- work hours ---------- */

  const fmtH = (n) => Number(n).toLocaleString("et-EE", { maximumFractionDigits: 2 }) + " h";
  // Hours between two "HH:MM" times; an end before the start means the shift ran past midnight.
  const spanHours = (a, b) => {
    if (!a || !b) return 0;
    const [ah, am] = a.split(":").map(Number), [bh, bm] = b.split(":").map(Number);
    let min = (bh * 60 + bm) - (ah * 60 + am);
    if (min <= 0) min += 24 * 60;
    return Math.round(min / 60 * 100) / 100;
  };
  const timeSpan = (r) => r.start_time && r.end_time ? fmtTime(r.start_time) + " - " + fmtTime(r.end_time) : "";
  const daysWord = (n) => n + (n === 1 ? " päev" : " päeva");
  const WD_SHORT = ["P", "E", "T", "K", "N", "R", "L"];
  const dayLabel = (s) => { const d = parseDate(s); return WD_SHORT[d.getDay()] + " " + d.getDate() + "." + (d.getMonth() + 1) + "."; };
  const monthRange = (y, m) => [ymd(new Date(y, m, 1)), ymd(new Date(y, m + 1, 0))];
  const monthBar = (c, label) => `
    <div class="month-bar">
      <button class="icon-btn" data-month="-1" aria-label="Eelmine kuu">&lsaquo;</button>
      <h2 class="month-title" aria-live="polite">${label || cap(MONTHS[c.m]) + " " + c.y}</h2>
      <button class="icon-btn" data-month="1" aria-label="Järgmine kuu">&rsaquo;</button>
    </div>`;
  function bindMonth(c, again) {
    main.querySelectorAll("[data-month]").forEach((b) => b.addEventListener("click", () => {
      const d = new Date(c.y, c.m + Number(b.dataset.month), 1);
      c.y = d.getFullYear(); c.m = d.getMonth(); c.open = null; again();
    }));
  }

  // Employees: add hours for a day, see the month's total.
  async function renderMyHours() {
    if (!state.hours) { const n = new Date(); state.hours = { y: n.getFullYear(), m: n.getMonth(), date: null }; }
    const c = state.hours;
    const [from, to] = monthRange(c.y, c.m);
    const { data: rows, error } = await sb.from("work_hours").select("*, work_hour_parts(*, work_items(title))").eq("user_id", state.me.id)
      .gte("work_date", from).lte("work_date", to).order("work_date", { ascending: false });
    if (error) throw error;
    const total = rows.reduce((s, r) => s + Number(r.hours), 0);
    const inMonth = todayStr() >= from && todayStr() <= to;
    if (!c.date || c.date < from || c.date > to) c.date = inMonth ? todayStr() : from;

    const partsText = (r) => (r.work_hour_parts || []).length
      ? r.work_hour_parts.slice().sort((a, b) => a.start_time.localeCompare(b.start_time))
          .map((p) => `${p.work_items ? esc(p.work_items.title) : "Muu töö"}: ${fmtTime(p.start_time)} - ${fmtTime(p.end_time)} (${fmtH(p.hours)})`).join("<br>")
      : esc(timeSpan(r));

    main.innerHTML = `
      <h1>${isAdmin() ? "Minu töötunnid" : "Töötunnid"}</h1>
      <div class="hours-total card">
        ${monthBar(c)}
        <div class="total-big"><span>${fmtH(total)}</span><small>kokku, ${daysWord(rows.length)}</small></div>
      </div>
      <form class="panel" id="h-form" novalidate>
        <h2>Lisa tunnid</h2>
        <div class="field"><label for="h-date">Kuupäev</label>
          <input id="h-date" name="work_date" type="date" value="${esc(c.date)}" required></div>
        <div id="h-rows" aria-live="polite"><p class="muted">Laadin selle päeva töid...</p></div>
        <div class="span-preview" id="h-span" aria-live="polite"></div>
        <div class="field" style="margin-top:12px"><label for="h-note">Märkus <span class="muted">(ei ole kohustuslik)</span></label>
          <input id="h-note" name="note" placeholder="Näiteks: ületunnid"></div>
        <div class="form-msg" hidden></div>
        <div class="actions"><button class="btn" type="submit">Salvesta</button></div>
      </form>
      <section>
        <h2>${cap(MONTHS[c.m])} ${c.y}</h2>
        ${rows.length === 0 ? '<div class="empty">Selles kuus pole veel tunde lisatud.</div>' : `
        <ul class="hours-list">
          ${rows.map((r) => `
            <li>
              <span class="hl-day">${esc(dayLabel(r.work_date))}</span>
              <span class="hl-main"><strong>${fmtH(r.hours)}</strong><span>${partsText(r)}${r.note ? "<br>" + esc(r.note) : ""}</span></span>
              <span class="hl-acts">
                <button class="plain-link" data-edit="${esc(r.work_date)}">Muuda</button>
                <button class="plain-link" data-del="${esc(r.id)}">Kustuta</button>
              </span>
            </li>`).join("")}
        </ul>`}
      </section>`;

    const f = main.querySelector("#h-form"), dEl = f.querySelector("#h-date"), box = f.querySelector("#h-rows"), out = f.querySelector("#h-span");
    let extraOther = false, drawToken = 0;

    // The team's jobs on a date (a job can last several days and have several teams).
    async function jobsOn(date) {
      const team = state.me.brigade_id;
      if (!team) return [];
      const { data } = await sb.from("work_items").select("id, title, client_name, address, brigade_id, work_item_teams(brigade_id)")
        .lte("work_date", date).gte("end_date", date).order("title");
      return (data || []).filter((w) => teamsOf(w).includes(team));
    }

    async function drawRows() {
      const date = dEl.value, token = ++drawToken;
      c.date = date || c.date;
      if (!date) { box.innerHTML = ""; showSum(); return; }
      const [jobs, existingRes] = await Promise.all([
        jobsOn(date),
        sb.from("work_hours").select("*, work_hour_parts(*)").eq("user_id", state.me.id).eq("work_date", date).maybeSingle(),
      ]);
      if (token !== drawToken) return; // a newer date was picked meanwhile
      const existing = existingRes.data;
      const parts = existing ? (existing.work_hour_parts || []) : [];
      const val = (jobId) => {
        const p = parts.find((x) => (x.work_item_id || null) === jobId);
        if (p) return [p.start_time, p.end_time];
        if (existing && !parts.length && jobId === null) return [existing.start_time, existing.end_time]; // older entry without jobs
        return ["", ""];
      };
      if (jobs.length && (parts.some((x) => !x.work_item_id) || (existing && !parts.length))) extraOther = true;
      f.querySelector("#h-note").value = existing ? existing.note : "";
      const row = (jobId, title, sub, i) => {
        const [st, en] = val(jobId);
        return `<div class="part-box" data-job="${jobId || ""}">
          <div class="part-head"><span><strong>${esc(title)}</strong>${sub ? `<br><span class="muted small">${esc(sub)}</span>` : ""}</span><span class="part-sum muted"></span></div>
          <div class="hours-row">
            <div class="field"><span class="label">Algus</span>${timeField("hp-s" + i, st, title + ": algus")}</div>
            <div class="field"><span class="label">Lõpp</span>${timeField("hp-e" + i, en, title + ": lõpp")}</div>
          </div></div>`;
      };
      box.innerHTML = jobs.length === 0
        ? `<p class="part-info">${esc(dayLabel(date))}: ${state.me.brigade_id ? "sinu meeskonnale pole sel päeval kalendris tööd." : "sa pole üheski meeskonnas."} Märgi lihtsalt oma tööaeg.</p>${row(null, "Tööaeg", "", 0)}`
        : `<p class="part-info">${esc(dayLabel(date))} on sinu meeskonnal kalendris ${jobs.length === 1 ? "üks töö." : `<b>${jobs.length} tööd</b>. Märgi iga töö juurde, mis kellast mis kellani seal olid. Kui mõnel tööl ei käinud, jäta see tühjaks.`}</p>
           ${jobs.map((j, i) => row(j.id, j.title, [j.client_name, j.address].filter(Boolean).join(", "), i)).join("")}
           ${extraOther ? row(null, "Muu töö", "Näiteks töökojas või laos", jobs.length) : '<button type="button" class="plain-link" data-other>+ Lisa muu töö aeg (töökoda, ladu)</button>'}`;
      bindTimeFields(box, showSum);
      const other = box.querySelector("[data-other]");
      if (other) other.addEventListener("click", () => { extraOther = true; drawRows(); });
      showSum();
    }
    const readParts = () => [...box.querySelectorAll(".part-box")].map((el) => {
      const tps = el.querySelectorAll(".time-pick");
      const start = timeOf(tps[0]), end = timeOf(tps[1]);
      return { el, job: el.dataset.job || null, start, end, hours: start && end && start !== end ? spanHours(start, end) : 0 };
    });
    function showSum() {
      const parts = readParts();
      parts.forEach((p) => { const s = p.el.querySelector(".part-sum"); if (s) s.textContent = p.hours ? fmtH(p.hours) : ""; });
      const tot = parts.reduce((s, p) => s + p.hours, 0);
      out.innerHTML = tot ? `${parts.length > 1 ? "Päev kokku" : "Kokku"}: <strong>${fmtH(tot)}</strong>` : "";
    }
    dEl.addEventListener("change", () => { extraOther = false; drawRows(); });
    drawRows();

    bindMonth(c, () => { c.date = null; renderMyHours(); });
    f.addEventListener("submit", (e) => {
      e.preventDefault();
      const date = dEl.value;
      if (!date) return showError(f, { message: "Vali kuupäev." });
      const filled = readParts().filter((p) => p.start || p.end);
      if (!filled.length) return showError(f, { message: "Vali, mis kellast mis kellani töötasid." });
      for (const p of filled) {
        const name = p.el.querySelector("strong").textContent;
        if (!p.start || !p.end) return showError(f, { message: `${name}: vali nii algus kui lõpp.` });
        if (p.start === p.end) return showError(f, { message: `${name}: algus ja lõpp ei saa olla sama kellaaeg.` });
      }
      busy(f.querySelector("button[type=submit]"), async () => {
        const { error } = await sb.rpc("save_day_hours", {
          p_date: date, p_note: f.querySelector("#h-note").value.trim(),
          p_parts: filled.map((p) => ({ job: p.job, start: p.start, end: p.end })),
        });
        if (error) return showError(f, error);
        const tot = filled.reduce((s, p) => s + p.hours, 0);
        toast("Tunnid on salvestatud: " + dayLabel(date) + " " + fmtH(tot));
        const dd = parseDate(date); c.y = dd.getFullYear(); c.m = dd.getMonth(); c.date = date;
        renderMyHours();
      });
    });
    main.querySelectorAll("[data-edit]").forEach((b) => b.addEventListener("click", () => {
      dEl.value = b.dataset.edit; extraOther = false; drawRows();
      f.scrollIntoView({ behavior: "smooth", block: "start" });
    }));
    main.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("Kas kustutada selle päeva tunnid?")) return;
      const { error } = await sb.from("work_hours").delete().eq("id", b.dataset.del);
      if (error) return toast(friendlyError(error));
      toast("Tunnid on kustutatud."); renderMyHours();
    }));
  }

  // One day's time ranges, each with its job (or "Muu töö"). Older days without ranges count as other work.
  function dayParts(r) {
    const parts = (r.work_hour_parts || []).slice().sort((a, b) => a.start_time.localeCompare(b.start_time));
    if (!parts.length) return [{ job: null, title: "Muu töö", start: fmtTime(r.start_time), end: fmtTime(r.end_time), hours: Number(r.hours) }];
    return parts.map((p) => ({ job: p.work_items ? p.work_items.id : null, title: p.work_items ? p.work_items.title : "Muu töö",
      start: fmtTime(p.start_time), end: fmtTime(p.end_time), hours: Number(p.hours) }));
  }
  const dayLinesHtml = (r) => dayParts(r).map((p) => `${esc(p.title)}: ${esc(p.start)} - ${esc(p.end)} (${fmtH(p.hours)})`).join("<br>");

  function personHours(x) {
    if (!x || x.list.length === 0) return '<div class="empty">Selles kuus pole tunde lisatud.</div>';
    return `<ul class="hours-list">
      ${x.list.map((r) => `
        <li>
          <span class="hl-day">${esc(dayLabel(r.work_date))}</span>
          <span class="hl-main"><strong>${fmtH(r.hours)}</strong><span>${dayLinesHtml(r)}${r.note ? "<br>" + esc(r.note) : ""}</span></span>
          <span class="hl-acts"><button class="plain-link" data-del="${esc(r.id)}">Kustuta</button></span>
        </li>`).join("")}
    </ul>`;
  }

  // Managers: each worker's month total (on jobs and other work), and hours per job.
  async function renderHoursAdmin() {
    if (!state.hoursAdmin) { const n = new Date(); state.hoursAdmin = { y: n.getFullYear(), m: n.getMonth(), person: "", open: null, view: "people" }; }
    const c = state.hoursAdmin;
    const [from, to] = monthRange(c.y, c.m);
    const [hoursRes, jobsRes, allParts] = await Promise.all([
      sb.from("work_hours").select("*, work_hour_parts(work_item_id, start_time, end_time, hours, work_items(id, title))")
        .gte("work_date", from).lte("work_date", to).order("work_date"),
      sb.from("work_items").select("id, title, client_name, address, work_date, end_date, brigade_id, work_item_teams(brigade_id)")
        .lte("work_date", to).gte("end_date", from).order("work_date"),
      c.view === "jobs" ? loadAllJobParts() : Promise.resolve([]),
    ]);
    if (hoursRes.error) throw hoursRes.error;
    if (jobsRes.error) throw jobsRes.error;
    const rows = hoursRes.data;
    const byUser = {};
    rows.forEach((r) => { (byUser[r.user_id] = byUser[r.user_id] || []).push(r); });
    const onJobs = (list) => list.reduce((s, r) => s + dayParts(r).filter((p) => p.job).reduce((a, p) => a + p.hours, 0), 0);
    const everyone = Object.values(state.people).filter((p) => p.role !== "admin" || byUser[p.id]).sort(byName);
    if (c.person && !everyone.some((p) => p.id === c.person)) c.person = "";
    const people = everyone
      .filter((p) => !c.person || p.id === c.person)
      .map((p) => {
        const list = byUser[p.id] || [], total = list.reduce((s, r) => s + Number(r.hours), 0), jobs = onJobs(list);
        return { p, list, total, jobs, other: Math.max(0, total - jobs) };
      });
    const grand = people.reduce((s, x) => s + x.total, 0), grandJobs = people.reduce((s, x) => s + x.jobs, 0);

    // Hours per job this month
    const perJob = {};
    rows.forEach((r) => dayParts(r).forEach((p) => {
      if (!p.job) return;
      const o = (perJob[p.job] = perJob[p.job] || { hours: 0, people: {}, lines: [] });
      o.hours += p.hours; o.people[r.user_id] = (o.people[r.user_id] || 0) + p.hours;
      o.lines.push({ user_id: r.user_id, work_date: r.work_date, start: p.start, end: p.end, hours: p.hours });
    }));
    const jobRows = jobsRes.data.map((j) => ({ j, d: perJob[j.id] || { hours: 0, people: {}, lines: [] } }));

    // Objects: all jobs of the same client together. "Sel kuul" = this month, "Kokku" = all time.
    const objects = {};
    const obj = (job) => {
      const k = clientKey(job.client_name) || "job:" + job.id;
      return (objects[k] = objects[k] || { key: k, name: (job.client_name || "").trim() || job.title + " (klient märkimata)",
        month: 0, total: 0, jobs: {}, people: {} });
    };
    const jobEntry = (o, job) => (o.jobs[job.id] = o.jobs[job.id] || { job, month: 0, total: 0 });
    jobsRes.data.forEach((j) => jobEntry(obj(j), j));
    allParts.forEach((p) => {
      const o = obj(p.job), je = jobEntry(o, p.job), inMonth = p.work_date >= from && p.work_date <= to;
      o.total += p.hours; je.total += p.hours; o.people[p.user_id] = (o.people[p.user_id] || 0) + p.hours;
      if (inMonth) { o.month += p.hours; je.month += p.hours; }
    });
    const objectRows = Object.values(objects)
      .filter((o) => o.month > 0 || Object.values(o.jobs).some((je) => je.job.work_date <= to && je.job.end_date >= from))
      .sort((a, b) => b.month - a.month || a.name.localeCompare(b.name, "et"));
    const allOther = rows.reduce((s, r) => s + dayParts(r).filter((p) => !p.job).reduce((a, p) => a + p.hours, 0), 0);

    main.innerHTML = `
      <div class="page-head">
        <h1>Töötunnid</h1>
        ${rows.length ? '<button class="btn btn-secondary btn-small" data-csv>Laadi alla (Excel)</button>' : ""}
      </div>
      <div class="hours-total card">
        ${monthBar(c)}
        <div class="seg view-seg" role="group" aria-label="Vaade">
          <button type="button" data-view="people" aria-pressed="${c.view !== "jobs"}">Töötajad</button>
          <button type="button" data-view="jobs" aria-pressed="${c.view === "jobs"}">Objektid</button>
        </div>
        ${c.view === "jobs" ? "" : `<label class="team-pick hours-team"><span class="sr-only">Töötaja</span>
          <select id="h-person">
            <option value="">Kõik töötajad</option>
            ${everyone.map((p) => `<option value="${esc(p.id)}" ${c.person === p.id ? "selected" : ""}>${esc(p.full_name || p.email)}</option>`).join("")}
          </select></label>`}
        <div class="total-big"><span>${fmtH(c.view === "jobs" ? grandJobs : grand)}</span><small>${c.view === "jobs"
          ? `objektidel sel kuul, lisaks muu töö ${fmtH(allOther)}`
          : c.person ? esc(personName(c.person)) + ", " + daysWord(people[0] ? people[0].list.length : 0) : `kokku, neist töödel ${fmtH(grandJobs)} ja muu töö ${fmtH(grand - grandJobs)}`}</small></div>
      </div>
      ${c.view === "jobs" ? `
        ${objectRows.length === 0 ? '<div class="empty">Sel kuul pole objektidel töid ega tunde.</div>' : `
        <ul class="hours-people">
          ${objectRows.map((o) => `
            <li class="card${c.open === o.key ? " is-open" : ""}">
              <button type="button" class="hp-head" data-open="${esc(o.key)}" aria-expanded="${c.open === o.key}">
                <span class="hp-name"><strong>${esc(o.name)}</strong><span>${Object.keys(o.jobs).length} ${Object.keys(o.jobs).length === 1 ? "töö" : "tööd"}, kokku kõik ajad <b>${fmtH(o.total)}</b></span></span>
                <span class="hp-total${o.month ? "" : " is-zero"}" title="Sel kuul">${fmtH(o.month)}</span>
                <span class="agenda-go" aria-hidden="true">${c.open === o.key ? "&#8964;" : "&rsaquo;"}</span>
              </button>
              ${c.open === o.key ? `
                <div class="obj-body">
                  <h3>Tööd</h3>
                  <table class="jh-table"><tr><th>Töö</th><th class="n">Sel kuul</th><th class="n">Kokku</th></tr>
                    ${Object.values(o.jobs).sort((a, b) => a.job.work_date.localeCompare(b.job.work_date)).map((je) => `
                      <tr><td>${esc(je.job.title)}<div class="muted small">${esc(jobDays(je.job))}</div></td><td class="n">${fmtH(je.month)}</td><td class="n"><b>${fmtH(je.total)}</b></td></tr>`).join("")}
                  </table>
                  ${Object.keys(o.people).length ? `<h3>Töötajad (kokku)</h3>
                  <table class="jh-table">
                    ${Object.entries(o.people).sort((a, b) => b[1] - a[1]).map(([u, h]) => `<tr><td>${esc(personName(u))}</td><td class="n"><b>${fmtH(h)}</b></td></tr>`).join("")}
                  </table>` : '<p class="muted">Tunde pole veel märgitud.</p>'}
                </div>` : ""}
            </li>`).join("")}
          ${allOther ? `<li class="card"><div class="hp-head" style="cursor:default"><span class="hp-name"><strong>Muu töö</strong><span>Töökoda, ladu ja muu aeg ilma kalendri tööta</span></span><span class="hp-total">${fmtH(allOther)}</span><span class="agenda-go"></span></div></li>` : ""}
        </ul>`}
        <p class="muted small">Objekti tunnid liidetakse kliendi nime järgi: kõik selle kliendi tööd (tootmine, paigaldus, mõõdistamine jne) kokku. Paremal on selle kuu tunnid, nime all kõigi aegade kokku.</p>`
      : c.person ? personHours(people[0]) : people.length === 0 ? '<div class="empty">Töötajaid pole veel.</div>' : `
      <ul class="hours-people">
        ${people.map((x) => `
          <li class="card${c.open === x.p.id ? " is-open" : ""}">
            <button type="button" class="hp-head" data-open="${esc(x.p.id)}" aria-expanded="${c.open === x.p.id}">
              <span class="hp-name"><strong>${esc(x.p.full_name || x.p.email)}</strong><span>${daysWord(x.list.length)}${x.total ? `, töödel ${fmtH(x.jobs)}, muu ${fmtH(x.other)}` : ""}</span></span>
              <span class="hp-total${x.total ? "" : " is-zero"}">${fmtH(x.total)}</span>
              <span class="agenda-go" aria-hidden="true">${c.open === x.p.id ? "&#8964;" : "&rsaquo;"}</span>
            </button>
            ${c.open === x.p.id ? (x.list.length === 0 ? '<p class="muted hp-empty">Selles kuus pole tunde.</p>' : `
              <ul class="hours-list">
                ${x.list.map((r) => `
                  <li>
                    <span class="hl-day">${esc(dayLabel(r.work_date))}</span>
                    <span class="hl-main"><strong>${fmtH(r.hours)}</strong><span>${dayLinesHtml(r)}${r.note ? "<br>" + esc(r.note) : ""}</span></span>
                    <span class="hl-acts"><button class="plain-link" data-del="${esc(r.id)}">Kustuta</button></span>
                  </li>`).join("")}
              </ul>`) : ""}
          </li>`).join("")}
      </ul>`}`;

    bindMonth(c, renderHoursAdmin);
    main.querySelectorAll("[data-view]").forEach((b) => b.addEventListener("click", () => { c.view = b.dataset.view; c.open = null; renderHoursAdmin(); }));
    const ps = main.querySelector("#h-person");
    if (ps) ps.addEventListener("change", (e) => { c.person = e.target.value; c.open = null; renderHoursAdmin(); });
    main.querySelectorAll("[data-open]").forEach((b) => b.addEventListener("click", () => {
      c.open = c.open === b.dataset.open ? null : b.dataset.open; renderHoursAdmin();
    }));
    main.querySelectorAll("[data-del]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm("Kas kustutada selle päeva tunnid?")) return;
      const { error } = await sb.from("work_hours").delete().eq("id", b.dataset.del);
      if (error) return toast(friendlyError(error));
      toast("Tunnid on kustutatud."); renderHoursAdmin();
    }));
    const csv = main.querySelector("[data-csv]");
    if (csv) csv.addEventListener("click", () => {
      const q = (v) => '"' + String(v).replace(/"/g, '""') + '"';
      const num = (n) => String(Math.round(Number(n) * 100) / 100).replace(".", ",");
      const lines = [["Töötaja", "Kuupäev", "Töö", "Algus", "Lõpp", "Tunnid", "Märkus"].map(q).join(";")];
      people.forEach((x) => {
        const name = x.p.full_name || x.p.email;
        x.list.forEach((r) => dayParts(r).forEach((p, i) => lines.push([name, r.work_date.split("-").reverse().join("."), p.title, p.start, p.end, num(p.hours), i === 0 ? r.note : ""].map(q).join(";"))));
        if (x.list.length) lines.push([name, "KOKKU", `töödel ${num(x.jobs)}, muu ${num(x.other)}`, "", "", num(x.total), ""].map(q).join(";"));
      });
      lines.push([c.person ? "KOKKU" : "KÕIK KOKKU", "", "", "", "", num(grand), ""].map(q).join(";"));
      if (!c.person) {
        lines.push("");
        lines.push([q("TÖÖDE KAUPA (SEL KUUL)"), q("Kuupäevad"), q("Töö"), q("Klient"), "", q("Tunnid"), ""].join(";"));
        jobRows.forEach(({ j, d }) => lines.push(["", jobDays(j), j.title, j.client_name || "", "", num(d.hours), ""].map(q).join(";")));
        lines.push(["", "", "Muu töö", "", "", num(allOther), ""].map(q).join(";"));
      }
      const blob = new Blob(["\ufeff" + lines.join("\r\n")], { type: "text/csv;charset=utf-8" });
      const a = document.createElement("a");
      a.href = URL.createObjectURL(blob);
      a.download = `tootunnid-${c.y}-${String(c.m + 1).padStart(2, "0")}${c.person ? "-" + (personName(c.person) || "").replace(/[^\p{L}\p{N}]+/gu, "-") : ""}.csv`;
      document.body.appendChild(a); a.click(); a.remove();
      setTimeout(() => URL.revokeObjectURL(a.href), 1000);
    });
  }

  /* ---------- install on a phone ---------- */

  let installPrompt = null; // Android/Chrome lets us show its install dialog from our own button
  window.addEventListener("beforeinstallprompt", (e) => {
    e.preventDefault(); installPrompt = e;
    const b = document.getElementById("install-now"); if (b) b.hidden = false;
  });
  window.addEventListener("appinstalled", () => { installPrompt = null; toast("Rakendus on paigaldatud. Leiad selle avaekraanilt."); });

  const isStandalone = () => window.matchMedia("(display-mode: standalone)").matches || window.navigator.standalone === true;
  const appLink = () => location.origin + location.pathname;

  function renderInstall() {
    const ua = navigator.userAgent;
    const ios = /iPhone|iPad|iPod/.test(ua) || (/Macintosh/.test(ua) && navigator.maxTouchPoints > 1);
    const android = /Android/.test(ua);
    const iosNotSafari = ios && /CriOS|FxiOS|EdgiOS|OPiOS|GSA\//.test(ua);
    const iosSteps = `
      <section class="card install-card">
        <h2>iPhone ja iPad</h2>
        ${iosNotSafari ? '<div class="error">Ava see leht <strong>Safari</strong> brauseris. Teistes brauserites iPhone rakendust paigaldada ei saa.</div>' : ""}
        <ol class="install-steps">
          <li>Ava tööportaal <strong>Safari</strong> brauseris.</li>
          <li>Vajuta all ribal nuppu <strong>Jaga</strong> <span class="kbd" aria-hidden="true">&#8679;</span> (ruut, millest tuleb nool üles).</li>
          <li>Keri alla ja vali <strong>Lisa avaekraanile</strong>.</li>
          <li>Vajuta üleval paremal <strong>Lisa</strong>.</li>
        </ol>
        <p class="muted">Avaekraanile tekib punase A-ga ikoon "Tööportaal".</p>
      </section>`;
    const androidSteps = `
      <section class="card install-card">
        <h2>Android</h2>
        <button class="btn" id="install-now" ${installPrompt ? "" : "hidden"}>Paigalda rakendus</button>
        <ol class="install-steps">
          <li>Ava tööportaal <strong>Chrome</strong> brauseris.</li>
          <li>Vajuta üleval paremal <strong>&#8942;</strong> (kolm täppi).</li>
          <li>Vali <strong>Installi rakendus</strong> või <strong>Lisa avaekraanile</strong>.</li>
          <li>Kinnita <strong>Installi</strong>.</li>
        </ol>
        <p class="muted">Avaekraanile ja rakenduste nimekirja tekib punase A-ga ikoon "Tööportaal".</p>
      </section>`;
    main.innerHTML = `
      <h1>Paigalda telefoni</h1>
      ${isStandalone() ? '<div class="notice">Tööportaal on selles telefonis juba rakendusena avatud. Midagi pole vaja teha.</div>' : `
      <p class="lead">Tööportaali saab panna telefoni nagu tavalise rakenduse. Poest pole vaja midagi alla laadida. Uuendused tulevad ise.</p>`}
      ${ios ? iosSteps + androidSteps : androidSteps + iosSteps}
      ${state.session ? `<section class="card install-card">
        <h2>Teavitused telefoni</h2>
        <p>Kui uus töö lisatakse või puhkus kinnitatakse, tuleb teade telefoni ka siis, kui rakendus on kinni.</p>
        <div class="push-row" id="install-push-row"></div>
      </section>` : ""}
      <section class="card install-card">
        <h2>Link töötajatele</h2>
        <p>Saada see link töötajale. Ta avab selle telefonis ja teeb ülal olevad sammud.</p>
        <div class="copy-row"><input id="install-link" readonly value="${esc(appLink())}#/paigalda" aria-label="Paigaldamise link">
          <button class="btn btn-secondary btn-small" id="copy-link">Kopeeri</button></div>
      </section>
      <p><a href="#/">${state.session ? "Tagasi tööportaali" : "Tagasi sisselogimisse"}</a></p>`;
    drawPushControl(document.getElementById("install-push-row"));
    const now = document.getElementById("install-now");
    if (now) now.addEventListener("click", async () => {
      if (!installPrompt) return;
      installPrompt.prompt();
      await installPrompt.userChoice; installPrompt = null; now.hidden = true;
    });
    document.getElementById("copy-link").addEventListener("click", async () => {
      const i = document.getElementById("install-link");
      try { await navigator.clipboard.writeText(i.value); toast("Link on kopeeritud."); }
      catch (e) { i.select(); toast("Vali link ja kopeeri see."); }
    });
  }

  if ("serviceWorker" in navigator && (location.protocol === "https:" || location.hostname === "127.0.0.1" || location.hostname === "localhost")) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("sw.js").then((reg) => {
        document.addEventListener("visibilitychange", () => { if (!document.hidden) reg.update().catch(() => {}); });
      }).catch(() => {});
    });
  }

  /* ---------- managers' phone menu ("Menüü") ---------- */

  let navMenu = null;
  function openNavMenu() {
    closeNotifs(); closeSheet();
    const r = currentRoute();
    navMenu = document.createElement("div");
    navMenu.className = "notif-panel nav-panel";
    navMenu.setAttribute("role", "dialog");
    navMenu.setAttribute("aria-label", "Menüü");
    navMenu.innerHTML = `<div class="notif-head"><h2>Menüü</h2></div>
      <ul class="nav-panel-list">${NAV_MORE.map((k) => `
        <li><a href="#/${k}"${k === r ? ' aria-current="page"' : ""}><span class="nav-icon" aria-hidden="true">${ICONS[k]}</span>${esc(titleOf(k))}${k === "taotlused" && state.pending ? `<span class="menu-count">${state.pending} ootel</span>` : ""}</a></li>`).join("")}
      </ul>`;
    document.body.appendChild(navMenu);
    document.querySelectorAll("[data-navmenu]").forEach((b) => b.setAttribute("aria-expanded", "true"));
    // Close after the browser has followed the link (a removed link would not navigate).
    navMenu.addEventListener("click", (e) => { if (e.target.closest("a")) setTimeout(closeNavMenu, 0); });
  }
  function closeNavMenu() {
    if (navMenu) { navMenu.remove(); navMenu = null; }
    document.querySelectorAll("[data-navmenu]").forEach((b) => b.setAttribute("aria-expanded", "false"));
  }
  document.addEventListener("click", (e) => {
    if (e.target.closest("[data-navmenu]")) { e.stopPropagation(); navMenu ? closeNavMenu() : openNavMenu(); return; }
    if (navMenu && !navMenu.contains(e.target)) closeNavMenu();
  }, true);
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && navMenu) closeNavMenu(); });
  window.addEventListener("hashchange", closeNavMenu);

  /* ---------- phone notifications (web push) ---------- */

  const isIOS = () => /iPhone|iPad|iPod/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1);
  const pushSupported = () => "serviceWorker" in navigator && "PushManager" in window && "Notification" in window;
  const b64ToBytes = (b64) => {
    const pad = "=".repeat((4 - (b64.length % 4)) % 4);
    const raw = atob((b64 + pad).replace(/-/g, "+").replace(/_/g, "/"));
    return Uint8Array.from(raw, (c) => c.charCodeAt(0));
  };

  // "on", "off", "denied", "install" (iPhone: open from the home screen first) or "unsupported".
  async function pushStatus() {
    if (!pushSupported()) return isIOS() && !isStandalone() ? "install" : "unsupported";
    if (Notification.permission === "denied") return "denied";
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && (await reg.pushManager.getSubscription());
    if (!sub) return "off";
    const { data } = await sb.from("push_subscriptions").select("id").eq("endpoint", sub.endpoint).maybeSingle();
    return data ? "on" : "off";
  }

  async function pushOn() {
    const perm = await Notification.requestPermission();
    if (perm !== "granted") throw new Error(perm === "denied" ? "PUSH_DENIED" : "PUSH_DISMISSED");
    const reg = await navigator.serviceWorker.register("sw.js");
    await navigator.serviceWorker.ready;
    let sub = await reg.pushManager.getSubscription();
    if (!sub) sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(window.APP_CONFIG.pushPublicKey) });
    const j = sub.toJSON();
    const device = (isIOS() ? "iPhone" : /Android/.test(navigator.userAgent) ? "Android" : "Arvuti") + (isStandalone() ? ", rakendus" : ", brauser");
    const { error } = await sb.rpc("save_push_subscription", { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_device: device });
    if (error) throw error;
  }

  async function pushOff() {
    if (!pushSupported()) return;
    const reg = await navigator.serviceWorker.getRegistration();
    const sub = reg && (await reg.pushManager.getSubscription());
    if (!sub) return;
    await sb.from("push_subscriptions").delete().eq("endpoint", sub.endpoint);
    await sub.unsubscribe();
  }

  const PUSH_TEXT = {
    on: "Teavitused tulevad ka telefoni.",
    off: "Saa uued tööd ja puhkuse otsused kohe telefoni.",
    denied: "Teavitused on selle telefoni seadetes keelatud. Luba need telefoni seadetes ja proovi uuesti.",
    install: "iPhone'is tulevad teavitused ainult rakendusse. Paigalda tööportaal avaekraanile ja ava see sealt.",
    unsupported: "See brauser ei toeta teavitusi telefoni.",
  };

  async function drawPushControl(box) {
    if (!box) return;
    const st = await pushStatus();
    box.className = "push-row push-" + st;
    box.innerHTML = `<span>${PUSH_TEXT[st]}</span>
      ${st === "off" ? '<button type="button" class="btn btn-small" data-push="on">Lülita sisse</button>' : ""}
      ${st === "on" ? '<button type="button" class="plain-link" data-push="off">Lülita välja</button>' : ""}
      ${st === "install" ? '<a class="plain-link" href="#/paigalda">Kuidas?</a>' : ""}`;
    const b = box.querySelector("[data-push]");
    if (b) b.addEventListener("click", (e) => {
      e.stopPropagation();
      busy(b, async () => {
        try {
          if (b.dataset.push === "on") { await pushOn(); toast("Teavitused tulevad nüüd telefoni."); }
          else { await pushOff(); toast("Teavitused telefoni on välja lülitatud."); }
        } catch (err) {
          toast(/PUSH_DENIED/.test(err.message) ? PUSH_TEXT.denied : /PUSH_DISMISSED/.test(err.message) ? "Teavitused jäid sisse lülitamata." : friendlyError(err));
        }
        drawPushControl(box);
        document.querySelectorAll("[data-pushcard]").forEach((c) => c.remove());
      });
    });
  }

  // A one-time suggestion on the calendar, until the person turns push on or says "Hiljem".
  async function maybeSuggestPush() {
    if (localStorage.getItem("push-later") === "1") return;
    const st = await pushStatus();
    if (st !== "off" && st !== "install") return;
    const top = main.querySelector(".cal-top");
    if (!top || main.querySelector("[data-pushcard]")) return;
    const card = document.createElement("div");
    card.className = "push-card";
    card.setAttribute("data-pushcard", "");
    card.innerHTML = `<div class="push-row" id="push-card-row"></div>
      <button type="button" class="plain-link push-later">Hiljem</button>`;
    top.after(card);
    drawPushControl(card.querySelector("#push-card-row"));
    card.querySelector(".push-later").addEventListener("click", () => { localStorage.setItem("push-later", "1"); card.remove(); });
  }

  /* ---------- notifications (bell in the header) ---------- */

  state.notifs = [];
  let notifPanel = null;

  async function loadNotifs() {
    if (!state.me) return;
    const { data, error } = await sb.from("notifications").select("*").order("created_at", { ascending: false }).limit(40);
    if (error) return;
    state.notifs = data;
    updateBell();
    if (notifPanel) drawNotifs();
  }

  function updateBell() {
    const n = (state.notifs || []).filter((x) => !x.read_at).length;
    document.querySelectorAll("#bell-count, [data-bellcount]").forEach((c) => {
      c.hidden = n === 0; c.textContent = n > 9 ? "9+" : String(n);
    });
    document.querySelectorAll("#bell, [data-bell]").forEach((b) => b.setAttribute("aria-label", n ? `Teavitused, ${n} lugemata` : "Teavitused"));
  }

  const NOTIF_ICON = { work_new: "work", request_new: "wait", request_approved: "ok", request_rejected: "no" };

  function drawNotifs() {
    const unread = state.notifs.some((x) => !x.read_at);
    notifPanel.innerHTML = `
      <div class="notif-head">
        <h2>Teavitused</h2>
        ${unread ? '<button type="button" class="plain-link" data-readall>Märgi kõik loetuks</button>' : ""}
      </div>
      <div class="push-row" id="push-row"></div>
      ${state.notifs.length === 0 ? '<p class="notif-empty">Teavitusi pole. Siia tulevad uued tööd ja puhkuste otsused.</p>' : `
      <ul class="notif-list">
        ${state.notifs.map((x) => `
          <li><button type="button" class="notif-item${x.read_at ? "" : " is-unread"}" data-notif="${esc(x.id)}">
            <span class="notif-dot n-${NOTIF_ICON[x.kind] || "work"}" aria-hidden="true"></span>
            <span class="notif-text"><strong>${esc(x.title)}</strong><span>${esc(x.body)}</span><small>${esc(fmtStamp(x.created_at))}</small></span>
          </button></li>`).join("")}
      </ul>`}`;
    notifPanel.querySelectorAll("[data-notif]").forEach((b) => b.addEventListener("click", () => openNotif(b.dataset.notif)));
    drawPushControl(notifPanel.querySelector("#push-row"));
    const ra = notifPanel.querySelector("[data-readall]");
    if (ra) ra.addEventListener("click", async () => {
      const now = new Date().toISOString();
      await sb.from("notifications").update({ read_at: now }).is("read_at", null);
      state.notifs.forEach((x) => { if (!x.read_at) x.read_at = now; });
      updateBell(); drawNotifs();
    });
  }

  async function openNotif(id) {
    const x = state.notifs.find((n) => n.id === id);
    if (!x) return;
    if (!x.read_at) {
      x.read_at = new Date().toISOString(); updateBell();
      sb.from("notifications").update({ read_at: x.read_at }).eq("id", id).then(() => {});
    }
    closeNotifs();
    if (x.work_item_id) {
      const target = isAdmin() ? "#/kalender" : "#/meeskond";
      if (location.hash !== target) { location.hash = target; await new Promise((r) => setTimeout(r, 400)); }
      openWork(x.work_item_id, () => {});
    } else if (x.kind === "request_new") location.hash = "#/taotlused";
    else location.hash = "#/puhkus";
  }

  function openNotifs() {
    closeSheet(); closeNavMenu();
    notifPanel = document.createElement("div");
    notifPanel.className = "notif-panel";
    notifPanel.id = "notif-panel";
    notifPanel.setAttribute("role", "dialog");
    notifPanel.setAttribute("aria-label", "Teavitused");
    document.body.appendChild(notifPanel);
    drawNotifs();
    document.querySelectorAll("#bell, [data-bell]").forEach((b) => b.setAttribute("aria-expanded", "true"));
    loadNotifs();
  }

  function closeNotifs() {
    if (notifPanel) { notifPanel.remove(); notifPanel = null; }
    document.querySelectorAll("#bell, [data-bell]").forEach((b) => b.setAttribute("aria-expanded", "false"));
  }

  document.addEventListener("click", (e) => {
    if (!e.target.closest("#bell, [data-bell]")) return;
    e.stopPropagation(); notifPanel ? closeNotifs() : openNotifs();
  }, true);
  document.addEventListener("click", (e) => { if (notifPanel && !notifPanel.contains(e.target) && !e.target.closest("#bell, [data-bell]")) closeNotifs(); });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && notifPanel) closeNotifs(); });
  // Check for new notifications every minute, and when the app comes back to the screen.
  setInterval(() => { if (!document.hidden) loadNotifs(); }, 60000);
  document.addEventListener("visibilitychange", () => { if (!document.hidden) loadNotifs(); });

  /* ---------- employees and brigades (managers) ---------- */

  async function renderPeople() {
    await loadMe();
    const people = Object.values(state.people).sort(byName);
    const { data: invRows } = await sb.from("invites").select("*").order("email");
    const known = new Set(people.map((p) => (p.email || "").toLowerCase()));
    const pending = (invRows || []).filter((i) => !known.has(i.email.toLowerCase()));
    const brigades = brigadeList();
    const link = location.origin + location.pathname;
    const count = (bid) => people.filter((p) => p.brigade_id === bid).length;
    const brigadeOptions = (selected) => `<option value="">Meeskonnata</option>` +
      brigades.map((b) => `<option value="${esc(b.id)}" ${b.id === selected ? "selected" : ""}>${esc(b.name)}</option>`).join("");
    const cr = state.created;

    main.innerHTML = `
      <div class="page-head">
        <h1>Töötajad</h1>
        ${state.addingPerson ? "" : '<button class="btn" data-addperson>Lisa uus töötaja</button>'}
      </div>
      <p class="lead">Vajuta inimesele, et muuta tema meeskonda, rolli või parooli.</p>

      ${cr && cr.invited ? `<div class="notice" id="created-msg" tabindex="-1">
          Kutse on saadetud aadressile ${esc(cr.email)}. ${esc(cr.name)} saab e-kirja lingiga, valib endale parooli ja saab kohe sisse.</div>` : ""}
      ${cr && !cr.invited ? `<div class="notice" id="created-msg" tabindex="-1">
          Konto on loodud. Anna töötajale ${esc(cr.name)} need andmed:<br>
          Aadress: ${esc(link)}<br>
          E-post: ${esc(cr.email)}<br>
          Parool: see, mille just sisestasid.</div>` : ""}

      ${state.addingPerson ? `<form class="panel" id="new-form" novalidate>
        <h2>Uus töötaja</h2>
        <p class="muted" style="margin-top:-6px">Saada kutse e-postiga, siis valib ta ise parooli. Või pane parool ise ja anna see talle edasi.</p>
        <div class="form-grid">
          <div class="field"><label for="n-name">Ees- ja perekonnanimi</label><input id="n-name" name="full_name" required></div>
          <div class="field"><label for="n-email">E-posti aadress</label><input id="n-email" name="email" type="email" autocomplete="off" required></div>
          <div class="field"><label for="n-how">Kuidas ta parooli saab?</label>
            <select id="n-how" name="how">
              <option value="invite">Saadan kutse e-postiga, ta valib ise parooli</option>
              <option value="password">Panen parooli ise</option>
            </select></div>
          <div class="field" id="n-pass-field" hidden><label for="n-pass">Parool</label><input id="n-pass" name="password" type="text" autocomplete="off" minlength="8">
            <span class="hint">Vähemalt 8 märki. Kui töötaja parooli unustab, saad allpool talle uue määrata.</span></div>
          <div class="field"><label for="n-brigade">Meeskond</label><select id="n-brigade" name="brigade_id">${brigadeOptions("")}</select>
            ${brigades.length ? "" : '<span class="hint">Meeskondi pole veel. Lisa need allpool.</span>'}</div>
          <div class="field"><label for="n-role">Roll</label>
            <select id="n-role" name="role"><option value="employee">Töötaja</option><option value="admin">Juht (näeb taotlusi, tööplaani ja töötajaid)</option></select></div>
        </div>
        <div class="form-msg" hidden></div>
        <div class="actions"><button class="btn" type="submit" id="n-submit">Saada kutse</button>
          <button class="btn btn-secondary" type="button" data-addcancel>Tühista</button></div>
      </form>` : ""}

      ${pending.length ? `<section>
        <h2>Ootavad kutsed (${pending.length})</h2>
        <p class="muted">Need inimesed on lisatud, aga pole veel parooli valinud. Nad saavad oma rolli ja meeskonna kohe, kui konto valmib.</p>
        <ul class="invite-list">
          ${pending.map((i) => `<li class="card">
            <div><strong>${esc(i.full_name || i.email)}</strong><br><span class="muted">${esc(i.email)}, ${i.role === "admin" ? "Juht" : "Töötaja"}${i.brigade_id && brigadeName(i.brigade_id) ? ", " + esc(brigadeName(i.brigade_id)) : ""}</span></div>
            <div class="row-actions">
              <button class="btn btn-small" data-resend="${esc(i.email)}">Saada kutse</button>
              <button class="btn btn-secondary btn-small" data-uninvite="${esc(i.email)}">Eemalda</button>
            </div></li>`).join("")}
        </ul>
      </section>` : ""}

      <section>
        <p class="muted">Tööportaali saab panna telefoni nagu rakenduse. Juhend ja link töötajatele: <a href="#/paigalda">Paigalda telefoni</a>.</p>
        <h2>Töötajad (${people.length})</h2>
        <ul class="people-list">
          ${people.map((p) => {
            const open = state.peopleOpen.has(p.id) || state.pwFor === p.id;
            const self = p.id === state.me.id;
            return `<li class="card fold${open ? " is-open" : ""}" id="pp-${esc(p.id)}">
            <button type="button" class="fold-head" data-popen="${esc(p.id)}" aria-expanded="${open}">
              <span class="avatar" aria-hidden="true">${esc((p.full_name || p.email).trim().charAt(0).toUpperCase())}</span>
              <span class="fold-main"><strong>${esc(p.full_name || "Nimi puudub")}${self ? " (sina)" : ""}</strong><span>${esc(p.email)}</span></span>
              <span class="fold-meta">
                ${p.brigade_id && brigadeName(p.brigade_id) ? `<span class="pill">${esc(brigadeName(p.brigade_id))}</span>` : ""}
                ${p.role === "admin" ? '<span class="pill pill-dark">Juht</span>' : ""}
              </span>
              ${CHEVRON}
            </button>
            ${open ? `<div class="fold-body">
              <div class="form-grid">
                <div class="field"><label for="pb-${esc(p.id)}">Meeskond</label>
                  <select id="pb-${esc(p.id)}" data-brigade="${esc(p.id)}">${brigadeOptions(p.brigade_id)}</select></div>
                <div class="field"><label for="pr-${esc(p.id)}">Roll</label>
                  ${self ? '<p style="margin:8px 0 0">Juht (enda rolli ei saa muuta)</p>' : `<select id="pr-${esc(p.id)}" data-role="${esc(p.id)}">
                    <option value="employee" ${p.role === "employee" ? "selected" : ""}>Töötaja</option>
                    <option value="admin" ${p.role === "admin" ? "selected" : ""}>Juht</option></select>`}</div>
              </div>
              ${self ? "" : state.pwFor === p.id ? `
                <form class="pw-form" data-user="${esc(p.id)}" novalidate>
                  <div class="field"><label for="pw-${esc(p.id)}">Uus parool</label>
                    <input id="pw-${esc(p.id)}" name="password" type="text" autocomplete="off" minlength="8" required>
                    <span class="hint">Vähemalt 8 märki. Anna see töötajale edasi.</span></div>
                  <div class="form-msg" hidden></div>
                  <div class="actions"><button class="btn btn-small" type="submit">Salvesta parool</button>
                    <button class="btn btn-secondary btn-small" type="button" data-pwcancel="1">Tühista</button></div>
                </form>` : `
                <div class="actions">
                  <button class="btn btn-secondary btn-small" data-pw="${esc(p.id)}">Uus parool</button>
                  <button class="btn btn-secondary btn-small" data-remove="${esc(p.id)}">Eemalda</button>
                </div>`}
            </div>` : ""}
          </li>`; }).join("")}
        </ul>
      </section>

      <section>
        <h2>Meeskonnad (${brigades.length})</h2>
        <form class="panel" id="brigade-form" novalidate>
          <div class="form-grid">
            <div class="field"><label for="b-name">Uue meeskonna nimi</label><input id="b-name" name="name" placeholder="Näiteks: Meeskond 1" required></div>
          </div>
          <div class="form-msg" hidden></div>
          <div class="actions"><button class="btn" type="submit">Lisa meeskond</button></div>
        </form>
        ${brigades.length === 0 ? '<div class="empty">Meeskondi pole veel lisatud.</div>' : `
          <div class="table-wrap"><table class="stack t-teams">
            <thead><tr><th>Meeskond</th><th>Töötajaid</th><th></th></tr></thead>
            <tbody>${brigades.map((b) => `<tr><td><strong>${esc(b.name)}</strong></td><td>${count(b.id)}</td>
              <td class="row-actions"><button class="btn btn-secondary btn-small" data-rename="${esc(b.id)}">Muuda nime</button>
                <button class="btn btn-secondary btn-small" data-delbrigade="${esc(b.id)}">Kustuta</button></td></tr>`).join("")}</tbody>
          </table></div>`}
      </section>`;

    if (cr) { const m = document.getElementById("created-msg"); m.scrollIntoView({ block: "start" }); m.focus(); }

    const addBtn = main.querySelector("[data-addperson]");
    if (addBtn) addBtn.addEventListener("click", async () => {
      state.addingPerson = true; state.created = null; await renderPeople(); main.querySelector("#n-name").focus();
    });
    const addCancel = main.querySelector("[data-addcancel]");
    if (addCancel) addCancel.addEventListener("click", () => { state.addingPerson = false; renderPeople(); });
    main.querySelectorAll("[data-popen]").forEach((b) => b.addEventListener("click", async () => {
      const id = b.dataset.popen, o = state.peopleOpen;
      if (o.has(id) || state.pwFor === id) { o.delete(id); if (state.pwFor === id) state.pwFor = null; } else o.add(id);
      state.created = null; await renderPeople();
      const c = document.getElementById("pp-" + id); if (c) c.scrollIntoView({ block: "nearest" });
    }));

    const nf = main.querySelector("#new-form");
    if (nf) {
    const how = nf.querySelector("#n-how"), passField = nf.querySelector("#n-pass-field");
    const syncHow = () => {
      const byPw = how.value === "password";
      passField.hidden = !byPw; nf.querySelector("#n-pass").required = byPw;
      nf.querySelector("#n-submit").textContent = byPw ? "Loo konto" : "Saada kutse";
    };
    how.addEventListener("change", syncHow); syncHow();
    nf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(nf);
      d.email = (d.email || "").toLowerCase();
      const invite = d.how !== "password"; delete d.how;
      if (!d.full_name || !/^\S+@\S+\.\S+$/.test(d.email)) return showError(nf, { message: "BAD_INPUT" });
      if (!invite && (!d.password || d.password.length < 8)) return showError(nf, { message: "SHORT_PASSWORD" });
      if (people.some((p) => p.email === d.email)) return showError(nf, { message: "already exists" });
      if (invite) delete d.password;
      busy(nf.querySelector("button[type=submit]"), async () => {
        try { await employeesFn({ action: invite ? "invite" : "create", ...d }); }
        catch (err) { return showError(nf, err); }
        state.created = { name: d.full_name, email: d.email, invited: invite };
        state.addingPerson = false;
        await renderPeople();
      });
    });
    }

    main.querySelectorAll("[data-resend]").forEach((b) => b.addEventListener("click", () => {
      const i = pending.find((x) => x.email === b.dataset.resend);
      busy(b, async () => {
        try { await employeesFn({ action: "invite", email: i.email, full_name: i.full_name || i.email, role: i.role, brigade_id: i.brigade_id || "" }); }
        catch (err) { return toast(friendlyError(err)); }
        state.created = { name: i.full_name || i.email, email: i.email, invited: true };
        renderPeople();
      });
    }));
    main.querySelectorAll("[data-uninvite]").forEach((b) => b.addEventListener("click", async () => {
      if (!confirm(`Kas eemaldada kutse aadressile ${b.dataset.uninvite}?`)) return;
      const { error } = await sb.from("invites").delete().eq("email", b.dataset.uninvite);
      if (error) return toast(friendlyError(error));
      toast("Kutse on eemaldatud."); state.created = null; renderPeople();
    }));

    main.querySelectorAll("[data-brigade]").forEach((s) => s.addEventListener("change", async () => {
      const { error } = await sb.from("profiles").update({ brigade_id: s.value || null }).eq("id", s.dataset.brigade);
      if (error) return toast(friendlyError(error));
      toast("Meeskond on muudetud."); state.created = null; renderPeople();
    }));
    main.querySelectorAll("[data-role]").forEach((s) => s.addEventListener("change", async () => {
      const { error } = await sb.from("profiles").update({ role: s.value }).eq("id", s.dataset.role);
      if (error) return toast(friendlyError(error));
      toast("Roll on muudetud."); state.created = null; renderPeople();
    }));
    main.querySelectorAll("[data-pw]").forEach((b) => b.addEventListener("click", async () => {
      state.pwFor = b.dataset.pw; state.peopleOpen.add(b.dataset.pw); state.created = null; await renderPeople();
      const i = document.getElementById("pw-" + state.pwFor); if (i) i.focus();
    }));
    const pwc = main.querySelector("[data-pwcancel]");
    if (pwc) pwc.addEventListener("click", () => { state.pwFor = null; renderPeople(); });
    const pf = main.querySelector(".pw-form");
    if (pf) pf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(pf);
      if (!d.password || d.password.length < 8) return showError(pf, { message: "SHORT_PASSWORD" });
      busy(pf.querySelector("button[type=submit]"), async () => {
        try { await employeesFn({ action: "set_password", user_id: pf.dataset.user, password: d.password }); }
        catch (err) { return showError(pf, err); }
        toast("Uus parool on salvestatud. Anna see töötajale edasi.");
        state.pwFor = null; renderPeople();
      });
    });
    main.querySelectorAll("[data-remove]").forEach((b) => b.addEventListener("click", async () => {
      const name = personName(b.dataset.remove);
      if (!confirm(`Kas eemaldada ${name} tööportaalist? Konto ja tema puhkusetaotlused kustutatakse. Seda ei saa tagasi võtta.`)) return;
      try { await employeesFn({ action: "delete", user_id: b.dataset.remove }); }
      catch (err) { return toast(friendlyError(err)); }
      toast(name + " on eemaldatud."); state.created = null; renderPeople();
    }));

    const bf = main.querySelector("#brigade-form");
    bf.addEventListener("submit", (e) => {
      e.preventDefault(); const d = formData(bf);
      if (!d.name) return showError(bf, { message: "Sisesta meeskonna nimi." });
      busy(bf.querySelector("button[type=submit]"), async () => {
        const { error } = await sb.from("brigades").insert({ name: d.name });
        if (error) return showError(bf, error);
        toast("Meeskond " + d.name + " on lisatud."); state.created = null; renderPeople();
      });
    });
    main.querySelectorAll("[data-rename]").forEach((b) => b.addEventListener("click", async () => {
      const cur = brigadeName(b.dataset.rename);
      const name = (prompt("Meeskonna uus nimi:", cur) || "").trim();
      if (!name || name === cur) return;
      const { error } = await sb.from("brigades").update({ name }).eq("id", b.dataset.rename);
      if (error) return toast(friendlyError(error));
      toast("Nimi on muudetud."); state.created = null; renderPeople();
    }));
    main.querySelectorAll("[data-delbrigade]").forEach((b) => b.addEventListener("click", async () => {
      const name = brigadeName(b.dataset.delbrigade);
      if (!confirm(`Kas kustutada meeskond ${name}? Töötajad ja tööd jäävad alles, aga ilma meeskonnata.`)) return;
      const { error } = await sb.from("brigades").delete().eq("id", b.dataset.delbrigade);
      if (error) return toast(friendlyError(error));
      toast("Meeskond on kustutatud."); state.created = null; renderPeople();
    }));
  }
})();
