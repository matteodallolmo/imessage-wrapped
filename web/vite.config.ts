import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

/**
 * One index.html serves every site, so the Open Graph block has to be injected
 * per build. Hardcoding it once shipped one deployment's og:url on another —
 * which invites a scraper to canonicalize a shared link to the wrong group's
 * site, the exact leak separate URLs exist to prevent.
 *
 * SITE is set by refresh.sh; a bare `npm run build` uses config.defaultSite.
 */
// Resolved against this file, not the working directory, so the dev server
// starts the same whether it is launched from web/ or from the repo root.
const all = JSON.parse(
  readFileSync(fileURLToPath(new URL("../config.json", import.meta.url)), "utf8"),
);
const site = process.env.SITE || all.defaultSite;
const config = all.sites[site];
if (!config) throw new Error(`config.json has no site "${site}"`);

const meta = (attr: string, key: string, value: string) =>
  `<meta ${attr}="${key}" content="${value.replace(/"/g, "&quot;")}" />`;

export default defineConfig({
  plugins: [
    react(),
    {
      name: "site-meta",
      transformIndexHtml(html) {
        const { url, og, project } = config;
        return html.replace(
          "<!--SITE-META-->",
          [
            `<title>${og.title}</title>`,
            meta("name", "description", og.description),
            meta("property", "og:type", "website"),
            meta("property", "og:site_name", project),
            meta("property", "og:title", og.title),
            meta("property", "og:description", og.description),
            meta("property", "og:url", `${url}/`),
            meta("property", "og:image", `${url}/og.png`),
            meta("property", "og:image:type", "image/png"),
            meta("property", "og:image:width", "1200"),
            meta("property", "og:image:height", "630"),
            meta("property", "og:image:alt", `The ${og.emoji} emoji`),
            meta("name", "twitter:card", "summary_large_image"),
            `<link rel="icon" href="data:image/svg+xml,<svg xmlns='http://www.w3.org/2000/svg' viewBox='0 0 100 100'><text y='.9em' font-size='90'>${og.emoji}</text></svg>" />`,
          ].join("\n    "),
        );
      },
    },
  ],
  // Lets both sites be previewed at once, each from its own exported data.
  publicDir: process.env.PUBLIC_DIR || "public",
  build: { outDir: "dist" },
});
