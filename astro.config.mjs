// @ts-check
import { defineConfig } from 'astro/config';

// Static output by design: every page is pre-rendered to plain HTML/CSS/JS,
// so the CRM deploys to Cloudflare Pages (or any static host) with no server
// functions and no rewrite rules. See README.md, "Routing & hosting".
export default defineConfig({
  output: 'static',
  trailingSlash: 'ignore',
  build: {
    format: 'directory',
    assets: '_assets',
  },
  devToolbar: {
    enabled: false,
  },
});
