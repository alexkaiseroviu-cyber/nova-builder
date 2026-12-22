import { defineConfig } from "vite";
import react from "@vitejs/plugin-react";
import tailwindcss from "@tailwindcss/vite";

const gatewayTarget =
  process.env.VITE_AI_GATEWAY_URL || "http://127.0.0.1:8787";

export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    proxy: {
      "/api": {
        target: gatewayTarget,
        changeOrigin: true,
      },
    },
  },
  build: {
    rollupOptions: {
      output: {
        manualChunks(id) {
          if (id.includes("node_modules/@lezer/")) {
            return "vendor-lezer";
          }
          if (
            id.includes("node_modules/@codemirror/") ||
            id.includes("node_modules/style-mod/") ||
            id.includes("node_modules/w3c-keyname/") ||
            id.includes("node_modules/crelt/")
          ) {
            return "vendor-codemirror";
          }
          if (id.includes("node_modules/lucide-react")) {
            return "vendor-icons";
          }
          if (
            id.includes("node_modules/react/") ||
            id.includes("node_modules/react-dom/") ||
            id.includes("node_modules/scheduler/")
          ) {
            return "vendor-react";
          }
          return undefined;
        },
      },
    },
  },
});
