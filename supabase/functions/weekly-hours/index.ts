// Every Sunday: emails info@aprofiil.ee a sheet (CSV for Excel) of everyone's work hours for that week (Mon to Sun).
// Started by pg_cron through the database, which passes a shared secret.
// Sending uses Resend; its key is set by the owner as the Edge Function secret RESEND_API_KEY.
import { createClient } from "npm:@supabase/supabase-js@2";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

const TZ = "Europe/Tallinn";
const ymd = (d: Date) => d.toLocaleDateString("sv-SE", { timeZone: TZ });
const dmy = (s: string) => s.split("-").reverse().join(".");
const num = (n: number) => String(Math.round(n * 100) / 100).replace(".", ",");
const q = (v: unknown) => '"' + String(v ?? "").replace(/"/g, '""') + '"';
// Base64 in chunks, so a long sheet cannot overflow the call stack.
const b64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let bin = "";
  for (let i = 0; i < bytes.length; i += 8192) bin += String.fromCharCode(...bytes.subarray(i, i + 8192));
  return btoa(bin);
};
const esc = (v: unknown) => String(v ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]!));

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "METHOD" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const { data: keys } = await db.rpc("push_keys").single();
  if (!keys || req.headers.get("x-push-secret") !== (keys as { hook_secret: string }).hook_secret) return json({ error: "FORBIDDEN" }, 403);

  let body: Record<string, unknown> = {};
  try { body = await req.json(); } catch { /* empty body is fine */ }

  // The week (Monday to Sunday) that contains today, in Estonian time; or a given end date.
  const end = typeof body.week_end === "string" ? new Date(body.week_end + "T12:00:00Z") : new Date();
  const local = new Date(ymd(end) + "T12:00:00Z");
  const dow = (local.getUTCDay() + 6) % 7; // Monday = 0
  const monday = new Date(local); monday.setUTCDate(local.getUTCDate() - dow);
  const sunday = new Date(monday); sunday.setUTCDate(monday.getUTCDate() + 6);
  const from = monday.toISOString().slice(0, 10), to = sunday.toISOString().slice(0, 10);

  const [{ data: rows }, { data: people }, { data: teams }] = await Promise.all([
    db.from("work_hours").select("*").gte("work_date", from).lte("work_date", to).order("work_date"),
    db.from("profiles").select("id, full_name, email, role, brigade_id"),
    db.from("brigades").select("id, name"),
  ]);
  const teamName: Record<string, string> = {};
  (teams || []).forEach((t) => { teamName[t.id] = t.name; });
  const byUser: Record<string, typeof rows> = {};
  (rows || []).forEach((r) => { (byUser[r.user_id] = byUser[r.user_id] || []).push(r); });
  const list = (people || [])
    .filter((p) => p.role !== "admin" || byUser[p.id])
    .map((p) => ({ p, rows: byUser[p.id] || [], total: (byUser[p.id] || []).reduce((s, r) => s + Number(r.hours), 0) }))
    .sort((a, b) => (a.p.full_name || a.p.email).localeCompare(b.p.full_name || b.p.email, "et"));
  const grand = list.reduce((s, x) => s + x.total, 0);

  const lines = [["Töötaja", "Meeskond", "Kuupäev", "Algus", "Lõpp", "Tunnid", "Märkus"].map(q).join(";")];
  for (const x of list) {
    const name = x.p.full_name || x.p.email, team = teamName[x.p.brigade_id] || "";
    for (const r of x.rows) {
      lines.push([name, team, dmy(r.work_date), (r.start_time || "").slice(0, 5), (r.end_time || "").slice(0, 5), num(Number(r.hours)), r.note].map(q).join(";"));
    }
    lines.push([name, team, "KOKKU", "", "", num(x.total), ""].map(q).join(";"));
  }
  lines.push(["KÕIK KOKKU", "", "", "", "", num(grand), ""].map(q).join(";"));
  const csv = "\ufeff" + lines.join("\r\n");
  const filename = `tootunnid-${from}-${to}.csv`;

  const html = `<div style="font-family:Arial,sans-serif;color:#1f1f1f">
    <h2 style="margin:0 0 6px">Töötunnid ${dmy(from)} kuni ${dmy(to)}</h2>
    <p style="margin:0 0 14px">Kokku <strong>${num(grand)} h</strong>. Päevade kaupa on kõik tunnid lisatud failis ${esc(filename)}, mis avaneb Excelis.</p>
    <table style="border-collapse:collapse;font-size:14px">
      <tr><th style="text-align:left;padding:6px 14px 6px 0;border-bottom:2px solid #1f1f1f">Töötaja</th>
          <th style="text-align:left;padding:6px 14px 6px 0;border-bottom:2px solid #1f1f1f">Meeskond</th>
          <th style="text-align:right;padding:6px 14px 6px 0;border-bottom:2px solid #1f1f1f">Päevi</th>
          <th style="text-align:right;padding:6px 0;border-bottom:2px solid #1f1f1f">Tunnid</th></tr>
      ${list.map((x) => `<tr>
          <td style="padding:6px 14px 6px 0;border-bottom:1px solid #ddd">${esc(x.p.full_name || x.p.email)}</td>
          <td style="padding:6px 14px 6px 0;border-bottom:1px solid #ddd">${esc(teamName[x.p.brigade_id] || "")}</td>
          <td style="text-align:right;padding:6px 14px 6px 0;border-bottom:1px solid #ddd">${x.rows.length}</td>
          <td style="text-align:right;padding:6px 0;border-bottom:1px solid #ddd"><strong>${num(x.total)} h</strong></td></tr>`).join("")}
    </table>
    <p style="margin:16px 0 0;color:#666;font-size:12px">Saadetud automaatselt A-Profiili tööportaalist igal pühapäeval.</p></div>`;

  if (body.dry_run) return json({ from, to, people: list.length, total: grand, filename, csv });

  const key = Deno.env.get("RESEND_API_KEY");
  if (!key) return json({ error: "NO_EMAIL_KEY" }, 500);
  const res = await fetch("https://api.resend.com/emails", {
    method: "POST",
    headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      from: Deno.env.get("REPORT_FROM") || "A-Profiil tööportaal <onboarding@resend.dev>",
      to: [Deno.env.get("REPORT_TO") || "info@aprofiil.ee"],
      subject: `Töötunnid ${dmy(from)} kuni ${dmy(to)}`,
      html,
      attachments: [{ filename, content: b64(csv) }],
    }),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) { console.error("email failed", res.status, out); return json({ error: "EMAIL_FAILED", status: res.status, detail: out }, 502); }
  return json({ sent: true, from, to, total: grand, id: (out as { id?: string }).id });
});
