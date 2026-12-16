import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const resolve = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@gamepilot/core": resolve("./packages/core/src/index.ts"),
      "@gamepilot/browser-runtime": resolve("./packages/browser-runtime/src/index.ts"),
      "@gamepilot/accounts": resolve("./packages/accounts/src/index.ts"),
      "@gamepilot/adapter-magic-campus": resolve("./packages/game-adapters/magic-campus/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
