import { defineConfig, fontProviders, sessionDrivers } from "astro/config";

import tailwindcss from "@tailwindcss/vite";
import Icons from "unplugin-icons/vite";
import mdx from "@astrojs/mdx";

import cloudflare from "@astrojs/cloudflare";

// https://astro.build/config
export default defineConfig({
  fonts: [
    {
      provider: fontProviders.local(),
      name: "GeistMonoNerdFont",
      cssVariable: "--geist-mono-nerd-font",
      options: {
        variants: [
          {
            src: ["./src/assets/fonts/GeistMonoNerdFontMono-Regular.otf"],
            weight: "normal",
            style: "normal",
          },
        ],
      },
    },
  ],

  vite: {
    plugins: [
      tailwindcss(),
      Icons({
        compiler: "astro",
      }),
    ],
  },

  integrations: [mdx()],
  // The site doesn't use Astro.session, so skip the SESSION KV namespace the
  // adapter would otherwise provision.
  session: { driver: sessionDrivers.null() },
  adapter: cloudflare({ imageService: "compile" }),
});
