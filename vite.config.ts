import tailwindcss from '@tailwindcss/vite';
import react from '@vitejs/plugin-react';
import {execSync} from 'child_process';
import fs from 'fs';
import path from 'path';
import {defineConfig, loadEnv} from 'vite';

function resolveBuildMeta() {
  let pkgVersion = '0.0.0';
  try {
    const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, 'package.json'), 'utf8')) as {version?: string};
    if (pkg.version) pkgVersion = pkg.version;
  } catch {
    pkgVersion = '0.0.0';
  }
  const envCommit = (process.env.VERCEL_GIT_COMMIT_SHA || process.env.GITHUB_SHA || '').trim();
  let commit = envCommit ? envCommit.slice(0, 7) : '';
  if (!commit) {
    try {
      commit = execSync('git rev-parse --short HEAD', {stdio: ['ignore', 'pipe', 'ignore']}).toString().trim();
    } catch {
      commit = 'uncommitted';
    }
  }
  const buildTime = new Date().toISOString();
  return {
    version: `${pkgVersion}+${commit}.${buildTime.slice(0, 10).replace(/-/g, '')}`,
    commit,
    buildTime,
  };
}

export default defineConfig(({mode}) => {
  const buildMeta = resolveBuildMeta();
  // Ensure VITE_* variables from .env / .env.local / host environment are consistently loaded
  // without ever injecting server-only secrets into the browser bundle.
  const viteEnv = loadEnv(mode, process.cwd(), 'VITE_');
  const resolvedUrl = (viteEnv.VITE_SUPABASE_URL || process.env.VITE_SUPABASE_URL || '').trim();
  const resolvedKey = (
    viteEnv.VITE_SUPABASE_PUBLISHABLE_KEY ||
    viteEnv.VITE_SUPABASE_ANON_KEY ||
    process.env.VITE_SUPABASE_PUBLISHABLE_KEY ||
    process.env.VITE_SUPABASE_ANON_KEY ||
    ''
  ).trim();

  return {
    envPrefix: 'VITE_',
    define: {
      __APP_VERSION__: JSON.stringify(buildMeta.version),
      __APP_COMMIT__: JSON.stringify(buildMeta.commit),
      __BUILD_TIME__: JSON.stringify(buildMeta.buildTime),
      ...(resolvedUrl ? {'import.meta.env.VITE_SUPABASE_URL': JSON.stringify(resolvedUrl)} : {}),
      ...(resolvedKey ? {'import.meta.env.VITE_SUPABASE_PUBLISHABLE_KEY': JSON.stringify(resolvedKey)} : {}),
    },
    plugins: [
      react(),
      tailwindcss(),
      // Copies src/assets into dist/ so root-relative URLs like
      // "/src/assets/images/..." (e.g. generate_image output) still resolve
      // in production builds. Do not remove.
      {
        name: 'copy-unbundled-src-assets',
        apply: 'build',
        closeBundle(error?: Error): void {
          if (error) {
            return;
          }
          const distDir = path.resolve(__dirname, 'dist');
          const srcAssets = path.resolve(__dirname, 'src/assets');
          const distAssets = path.resolve(distDir, 'src/assets');
          if (fs.existsSync(distDir) && fs.existsSync(srcAssets)) {
            fs.cpSync(srcAssets, distAssets, {recursive: true, force: true});
          }
        },
      },
    ],
    // Pre-bundle pre-installed React hook libraries at boot so lazy discovery
    // with HMR disabled cannot split React across mismatched .vite/deps hashes.
    optimizeDeps: {
      include: ['react', 'react-dom', 'react-dom/client', 'lucide-react'],
    },
    resolve: {
      dedupe: ['react', 'react-dom'],
      alias: {
        '@': path.resolve(__dirname, '.'),
      },
    },
    server: {
      // HMR is disabled in AI Studio via DISABLE_HMR env var.
      // Do not modify—file watching is disabled to prevent flickering during agent edits.
      hmr: process.env.DISABLE_HMR !== 'true',
      // Disable file watching when DISABLE_HMR is true to save CPU during agent edits.
      watch: process.env.DISABLE_HMR === 'true' ? null : {},
    },
  };
});
