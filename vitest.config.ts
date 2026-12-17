import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const resolve = (p: string): string => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@gamepilot/core": resolve("./packages/core/src/index.ts"),
      "@gamepilot/browser-runtime": resolve("./packages/browser-runtime/src/index.ts"),
      "@gamepilot/accounts": resolve("./packages/accounts/src/index.ts"),
      "@gamepilot/scheduler": resolve("./packages/scheduler/src/index.ts"),
      "@gamepilot/control": resolve("./packages/control/src/index.ts"),
      "@gamepilot/adapter-magic-campus": resolve("./packages/game-adapters/magic-campus/src/index.ts"),
    },
  },
  test: {
    environment: "node",
    include: ["tests/**/*.test.ts"],
    /**
     * `*.slow.test.ts` drives long game flows through a real browser and takes
     * minutes. Those paths are the ones real use exercises constantly, so the
     * day-to-day suite leaves them out and `pnpm test:all` runs everything.
     */
    exclude:
      process.env["GAMEPILOT_TEST_SLOW"] === "1"
        ? ["**/node_modules/**"]
        : ["**/node_modules/**", "tests/**/*.slow.test.ts"],
    testTimeout: 60_000,
    hookTimeout: 60_000,
  },
});
