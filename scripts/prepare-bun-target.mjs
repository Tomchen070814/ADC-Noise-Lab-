import { copyFileSync, mkdirSync } from "node:fs";

const cacheDirectory = "node_modules/.cache";
const runtimeSource =
  "node_modules/@oven/bun-windows-x64-baseline/bin/bun.exe";
const runtimeTarget = `${cacheDirectory}/bun-windows-x64-baseline-v1.3.14`;

mkdirSync(cacheDirectory, { recursive: true });
copyFileSync(runtimeSource, runtimeTarget);
