// Начало входа через itch.io: уводит на страницу подтверждения itch.io.
// Если задан ITCH_CLIENT_SECRET — authorization code flow, иначе implicit
// (response_type=token). client_id публичный и всегда есть (fallback).
import { ITCH_AUTHORIZE_URL, itchClientId, itchClientSecret, redirect, redirectUri } from "../_itch.js";

export async function onRequestGet({ request, env }) {
  const url = new URL(ITCH_AUTHORIZE_URL);
  url.searchParams.set("client_id", itchClientId(env));
  url.searchParams.set("scope", "profile:me");
  url.searchParams.set("response_type", itchClientSecret(env) ? "code" : "token");
  url.searchParams.set("redirect_uri", redirectUri(request, env));

  return redirect(url.toString());
}
