const { syncBuiltinESMExports } = require('node:module');
const deny = () => { throw new Error('Network communication is forbidden in this test'); };
for (const [name, methods] of Object.entries({
  'node:http': ['request', 'get', 'createServer'], 'node:https': ['request', 'get', 'createServer'],
  'node:net': ['connect', 'createConnection', 'createServer'], 'node:tls': ['connect', 'createServer'],
  'node:dns': ['lookup', 'resolve', 'resolve4', 'resolve6', 'reverse'],
})) { const module = require(name); for (const method of methods) module[method] = deny; }
require('node:net').Socket.prototype.connect = deny;
globalThis.fetch = deny;
globalThis.WebSocket = class { constructor() { deny(); } };
syncBuiltinESMExports();
