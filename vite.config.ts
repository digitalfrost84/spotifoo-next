import { execSync } from 'node:child_process';
import { defineConfig } from 'vite';
import preact from '@preact/preset-vite';

function readGit(cmd: string, fallback: string): string {
  try {
    const out = execSync(cmd, { encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    return out || fallback;
  } catch {
    return fallback;
  }
}

function resolveBuildInfo() {
  const commit = readGit('git rev-parse --short=7 HEAD', 'dev');
  const envTag = process.env.SPOTIFOO_RELEASE_TAG?.trim();
  const version =
    envTag ||
    readGit('git describe --tags --exact-match', '') ||
    readGit('git describe --tags --always', commit);
  const builtAt = new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  return { version, commit, builtAt };
}

const buildInfo = resolveBuildInfo();

/**
 * Defense-in-depth CSP emitted into production `dist/index.html` (skipped in
 * `vite dev` so HMR inline scripts and WebSockets keep working).
 */
const PRODUCTION_CSP = [
  "default-src 'self'",
  "base-uri 'self'",
  "object-src 'none'",
  "form-action 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "font-src 'self' data:",
  "img-src 'self' blob: data: https://fb2k-routes.invalid",
  "connect-src 'self' https://fb2k-routes.invalid https://coverartarchive.org https://archive.org https://*.archive.org https://itunes.apple.com https://*.mzstatic.com https://www.wikidata.org https://lrclib.net",
].join('; ');

function productionCspPlugin() {
  return {
    name: 'spotifoo-production-csp',
    apply: 'build' as const,
    transformIndexHtml(html: string) {
      const tag = `    <meta http-equiv="Content-Security-Policy" content="${PRODUCTION_CSP}" />\n`;
      if (html.includes('<meta charset="utf-8" />')) {
        return html.replace('<meta charset="utf-8" />\n', `<meta charset="utf-8" />\n${tag}`);
      }
      return html.replace('<head>\n', `<head>\n${tag}`);
    },
  };
}

export default defineConfig({
  base: './',
  plugins: [preact(), productionCspPlugin()],
  define: {
    __APP_VERSION__: JSON.stringify(buildInfo.version),
    __APP_COMMIT__: JSON.stringify(buildInfo.commit),
    __APP_BUILD_TIME__: JSON.stringify(buildInfo.builtAt),
  },
  server: {
    port: 5173,
    strictPort: true,
  },
  build: {
    target: 'es2022',
    outDir: 'dist',
    sourcemap: false,
    minify: 'esbuild',
  },
});
