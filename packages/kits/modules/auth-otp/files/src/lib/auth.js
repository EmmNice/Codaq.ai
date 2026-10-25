// Sign in with a one-time code (phone first, email fallback). Codaq module: auth-otp.
import { api } from "./api.js";
import { clearSession, setSession } from "./session.js";

export const requestCode = ({ phone, email, channel }) => api("/api/auth/code", { method: "POST", body: phone ? { phone, channel } : { email } });

export async function verifyCode({ challengeId, code }) {
  const r = await api("/api/auth/verify", { method: "POST", body: { challengeId, code } });
  setSession({ token: r.token, expiresAt: r.expiresAt, user: r.user });
  return r.user;
}

export async function signOut() {
  await api("/api/auth/logout", { method: "POST" }).catch(() => {});
  clearSession();
}
