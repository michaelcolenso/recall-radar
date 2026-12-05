import { Hono } from "hono";
import { adminDashboard } from "../templates/admin-dashboard";

export const adminRoutes = new Hono<{ Bindings: Env }>();

// Serve the static admin shell without Bearer auth so operators can enter
// their token in the UI; all /api/admin/* endpoints remain strictly protected.
adminRoutes.get("/admin", (c) => {
  c.header("Cache-Control", "no-store");
  c.header("X-Robots-Tag", "noindex, nofollow");
  return c.html(adminDashboard());
});
