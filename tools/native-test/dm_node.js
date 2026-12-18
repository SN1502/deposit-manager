// Loads the app's pure-logic scripts (core, data, ai) into Node for tooling and tests.
const fs = require('fs'), path = require('path'), vm = require('vm');
module.exports = function load(srcDir) {
  const ctx = { window: {}, console, Intl, Date, Math, JSON, setTimeout, clearTimeout, WeakMap, Map, Set };
  ctx.window = ctx;
  vm.createContext(ctx);
  for (const f of ['core.js', 'data.js', 'ai.js']) vm.runInContext(fs.readFileSync(path.join(srcDir, f), 'utf8'), ctx, { filename: f });
  return ctx.DM;
};
