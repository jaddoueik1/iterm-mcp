#!/usr/bin/env node
import { startServer } from './server.js';

startServer().catch(() => {
  process.stderr.write('GLM agent monitor could not start; check configuration and private directory permissions.\n');
  process.exitCode = 1;
});
