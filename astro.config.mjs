import { defineConfig, sessionDrivers } from "astro/config";
import node from "@astrojs/node";

export default defineConfig({
  // Orchard assigns the public host at deploy time. Middleware checks the exact origin.
  security: { allowedDomains: [{ protocol: "https" }] },
  session: { driver: sessionDrivers.null() },
  adapter: node({ mode: "standalone" }),
});
