import { defineConfig } from "vitest/config";
import { fileURLToPath } from "node:url";

// Die Fachtests der App laufen in obsidian-kit; hier stehen die Verdrahtung und die Integration gegen Radicale (`npm run test:integration`).
export default defineConfig({
  test: { environment: "node" },
  resolve: {
    alias: {
      // Mock-Alias gehoert in vitest, NIE in tsconfig.json (PROF-OBS-08):
      obsidian: fileURLToPath(new URL("./tests/__mocks__/obsidian.ts", import.meta.url)),
    },
  },
});
