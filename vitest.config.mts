import path from "node:path";
import { fileURLToPath } from "node:url";
import { defineConfig } from "vitest/config";

const root = fileURLToPath(new URL(".", import.meta.url));

export default defineConfig({
  resolve: {
    alias: {
      "@shared": path.resolve(root, "shared"),
      "@worker": path.resolve(root, "worker"),
      "@agent": path.resolve(root, "agent"),
      "@": path.resolve(root, "src"),
    },
  },
  test: {
    environment: "node",
    maxWorkers: 2,
    include: ["shared/**/*.test.ts", "worker/**/*.test.ts", "src/**/*.test.ts", "agent/**/*.test.ts"],
  },
});
