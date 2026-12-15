// Текущий пользователь itch.io из подписанной cookie сессии.
import { getItchSession, json } from "../_itch.js";

export async function onRequestGet({ request, env }) {
  const user = await getItchSession(request, env);
  if (!user) return json({ ok: false });
  return json({ ok: true, user: { id: user.id, username: user.username } });
}
