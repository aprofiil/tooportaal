// Sends one notification from the bell to the person's phones (web push).
// Called only by the database trigger on public.notifications, which passes a shared secret.
import { createClient } from "npm:@supabase/supabase-js@2";
import webpush from "npm:web-push@3.6.7";

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return json({ error: "METHOD" }, 405);
  const db = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const { data: keys, error: kErr } = await db.rpc("push_keys").single();
  if (kErr || !keys) return json({ error: "NO_KEYS" }, 500);
  const k = keys as { vapid_public: string; vapid_private: string; vapid_subject: string; hook_secret: string };
  if (req.headers.get("x-push-secret") !== k.hook_secret) return json({ error: "FORBIDDEN" }, 403);

  let id = "";
  try { id = String((await req.json()).notification_id || ""); } catch { /* empty */ }
  if (!id) return json({ error: "BAD_REQUEST" }, 400);

  const { data: n } = await db.from("notifications").select("*").eq("id", id).maybeSingle();
  if (!n) return json({ error: "NOT_FOUND" }, 404);
  const { data: subs } = await db.from("push_subscriptions").select("*").eq("user_id", n.user_id);
  if (!subs || subs.length === 0) return json({ sent: 0 });

  webpush.setVapidDetails(k.vapid_subject, k.vapid_public, k.vapid_private);
  const payload = JSON.stringify({
    title: n.title,
    body: n.body,
    tag: n.id,
    url: "#/teade/" + n.id, // the app opens the right place for this notification
  });

  let sent = 0;
  for (const s of subs) {
    try {
      await webpush.sendNotification({ endpoint: s.endpoint, keys: { p256dh: s.p256dh, auth: s.auth } }, payload, { TTL: 60 * 60 * 24 });
      sent++;
    } catch (e) {
      const code = (e as { statusCode?: number }).statusCode;
      // The phone has turned push off or the app was removed: forget this device.
      if (code === 404 || code === 410) await db.from("push_subscriptions").delete().eq("id", s.id);
      else console.error("push failed", code, (e as Error).message);
    }
  }
  return json({ sent });
});
