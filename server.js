#!/usr/bin/env node

import { loadConfig, validateConfig } from "./src/config.js";
import { runBridge } from "./src/bridge.js";

try {
  const config = loadConfig();
  validateConfig(config);
  runBridge(config);
} catch (error) {
  console.error(`ERROR: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
}
