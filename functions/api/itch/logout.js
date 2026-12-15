// Выход из сессии itch.io: сбрасывает cookie.
import { clearSessionCookie, json } from "../_itch.js";

export async function onRequestPost({ request }) {
  return json({ ok: true }, 200, {
    "Set-Cookie": clearSessionCookie(request),
  });
}
