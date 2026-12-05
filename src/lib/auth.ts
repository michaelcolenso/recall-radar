import type { Context } from "hono";

/**
 * Validates `Authorization: Bearer <ADMIN_TOKEN>` with constant-time comparison.
 */
export function requireAdminAuth(c: Context<{ Bindings: Env }> | Context): Response | null {
  const auth = c.req.header("Authorization");
  const token = (c.env as Env | undefined)?.ADMIN_TOKEN;
  if (!auth || !token) {
    return c.text("Unauthorized", 401);
  }
  const expected = `Bearer ${token}`;
  if (auth.length !== expected.length) {
    return c.text("Unauthorized", 401);
  }
  const encoder = new TextEncoder();
  const a = encoder.encode(auth);
  const b = encoder.encode(expected);
  let mismatch = 0;
  for (let i = 0; i < a.length; i++) {
    mismatch |= a[i] ^ b[i];
  }
  if (mismatch !== 0) {
    return c.text("Unauthorized", 401);
  }
  return null;
}
