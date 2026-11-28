import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";

export default defineConfig({
  root: "webview",
  base: "./",
  plugins: [react()],
  build: {
    outDir: "../dist/webview",
    emptyOutDir: true,
    sourcemap: false,
    rollupOptions: {
      input: { index: "webview/index.html", artifacts: "webview/artifacts.html" },
      output: {
        entryFileNames: "assets/[name].js",
        assetFileNames: "assets/[name][extname]"
      }
    }
  }
});
