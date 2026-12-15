// Начало входа через itch.io: уводит на страницу подтверждения itch.io.
// itch.io OAuth использует implicit-поток (response_type=token), поэтому
// client_secret не нужен — только ITCH_CLIENT_ID.
import { ITCH_AUTHORIZE_URL, json, redirect, redirectUri } from "../_itch.js";

export async function onRequestGet({ request, env }) {
  const clientId = String(env.ITCH_CLIENT_ID || "").trim();
  if (!clientId) {
    console.log("[itch] config: нет ITCH_CLIENT_ID");
    return json({ ok: false, error: "config" }, 500);
  }

  const url = new URL(ITCH_AUTHORIZE_URL);
  url.searchParams.set("client_id", clientId);
  url.searchParams.set("scope", "profile:me");
  url.searchParams.set("response_type", "token");
  url.searchParams.set("redirect_uri", redirectUri(request, env));

  return redirect(url.toString());
}
