import { startServer } from '../dist/server.js';
import { readConfig } from '../dist/config.js';
import { FakeIterm } from './fake-iterm.mjs';
await startServer({ ...readConfig({}), dataDir: process.argv[2] }, new FakeIterm());
