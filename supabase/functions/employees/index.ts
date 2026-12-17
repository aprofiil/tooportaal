// Manager-only actions on employee accounts: create, invite by email, set a new password, remove.
// Runs on Supabase with the service key, which never reaches the browser.
import { createClient } from "npm:@supabase/supabase-js@2";

const cors = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: cors });
  if (req.method !== "POST") return json({ error: "METHOD" }, 405);

  const admin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  // Who is calling, and are they a manager?
  const jwt = (req.headers.get("Authorization") ?? "").replace(/^Bearer\s+/i, "");
  const { data: who } = await admin.auth.getUser(jwt);
  if (!who?.user) return json({ error: "NOT_SIGNED_IN" }, 401);
  const { data: me } = await admin.from("profiles").select("role").eq("id", who.user.id).maybeSingle();
  if (me?.role !== "admin") return json({ error: "NOT_ADMIN" }, 403);

  let body: Record<string, unknown>;
  try { body = await req.json(); } catch { return json({ error: "BAD_REQUEST" }, 400); }
  const str = (v: unknown) => (typeof v === "string" ? v.trim() : "");

  if (body.action === "create") {
    const email = str(body.email).toLowerCase();
    const full_name = str(body.full_name);
    const password = typeof body.password === "string" ? body.password : "";
    const role = body.role === "admin" ? "admin" : "employee";
    const brigade_id = str(body.brigade_id) || null;
    if (!full_name || !/^\S+@\S+\.\S+$/.test(email)) return json({ error: "BAD_INPUT" }, 400);
    if (password.length < 8) return json({ error: "SHORT_PASSWORD" }, 400);

    const { error: invErr } = await admin.from("invites").upsert({ email, full_name, role, brigade_id });
    if (invErr) return json({ error: invErr.message }, 400);
    const { data, error } = await admin.auth.admin.createUser({
      email, password, email_confirm: true, user_metadata: { full_name },
    });
    if (error) {
      await admin.from("invites").delete().eq("email", email);
      return json({ error: error.message }, 400);
    }
    return json({ id: data.user?.id });
  }

  // Email a link; the person picks their own password when they open it.
  if (body.action === "invite") {
    const email = str(body.email).toLowerCase();
    const full_name = str(body.full_name);
    const role = body.role === "admin" ? "admin" : "employee";
    const brigade_id = str(body.brigade_id) || null;
    if (!full_name || !/^\S+@\S+\.\S+$/.test(email)) return json({ error: "BAD_INPUT" }, 400);

    const { error: invErr } = await admin.from("invites").upsert({ email, full_name, role, brigade_id });
    if (invErr) return json({ error: invErr.message }, 400);
    const { data, error } = await admin.auth.admin.inviteUserByEmail(email, { data: { full_name } });
    if (error) {
      // Keep nothing half-made if the email could not be sent; the invite row stays so it can be resent.
      const { data: list } = await admin.auth.admin.listUsers({ page: 1, perPage: 1000 });
      const made = list?.users.find((u) => u.email?.toLowerCase() === email && !u.last_sign_in_at && !u.email_confirmed_at);
      if (made) await admin.auth.admin.deleteUser(made.id);
      return json({ error: error.message, code: (error as { code?: string }).code ?? "" }, 400);
    }
    return json({ id: data.user?.id });
  }

  if (body.action === "set_password") {
    const id = str(body.user_id);
    const password = typeof body.password === "string" ? body.password : "";
    if (!id) return json({ error: "BAD_INPUT" }, 400);
    if (password.length < 8) return json({ error: "SHORT_PASSWORD" }, 400);
    const { error } = await admin.auth.admin.updateUserById(id, { password });
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  if (body.action === "delete") {
    const id = str(body.user_id);
    if (!id) return json({ error: "BAD_INPUT" }, 400);
    if (id === who.user.id) return json({ error: "CANNOT_DELETE_SELF" }, 400);
    const { error } = await admin.auth.admin.deleteUser(id);
    if (error) return json({ error: error.message }, 400);
    return json({ ok: true });
  }

  return json({ error: "UNKNOWN_ACTION" }, 400);
});
