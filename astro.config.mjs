import { defineConfig, sessionDrivers } from "astro/config";

import cloudflare from "@astrojs/cloudflare";

// https://astro.build/config
export default defineConfig({
  // The site doesn't use Astro.session, so skip the SESSION KV namespace the
  // adapter would otherwise provision.
  session: { driver: sessionDrivers.null() },
  adapter: cloudflare({ imageService: "compile" }),
});
