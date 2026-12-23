import { cpSync, existsSync, mkdirSync, readdirSync, rmSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const DIST_DIR = path.resolve(__dirname, "dist");
const ANDROID_WWW_DIR = path.resolve(__dirname, "android/app/src/main/assets/www");

function mirrorDistToAndroidAssets(): Plugin {
  return {
    name: "mirror-dist-to-android-assets",
    apply: "build",
    closeBundle() {
      mkdirSync(ANDROID_WWW_DIR, { recursive: true });
      for (const entry of readdirSync(ANDROID_WWW_DIR)) {
        if (entry === ".gitkeep") continue;
        rmSync(path.join(ANDROID_WWW_DIR, entry), { recursive: true, force: true });
      }
      if (existsSync(DIST_DIR)) {
        cpSync(DIST_DIR, ANDROID_WWW_DIR, { recursive: true });
      }
    },
  };
}

export default defineConfig({
  base: "./",
  build: {
    // The API 28 offline system image ships WebView 66.
    target: "chrome66",
    outDir: "dist",
    emptyOutDir: true,
  },
  plugins: [mirrorDistToAndroidAssets()],
});
