#!/usr/bin/env node
/**
 * The agent toolkit is configured and actually works (§126).
 *
 *   node scripts/toolkit-check.mjs            config + a live Context7 read
 *   node scripts/toolkit-check.mjs --offline  config only
 *
 * Checks that the repository carries the settings a fresh session loads
 * (superpowers enabled at project scope, Context7 in `.mcp.json` and approved),
 * then asks Context7 for the documentation of the vitest version this
 * repository pins and requires the answer to be that release line's docs. In a
 * cloud session the Context7 key is a network secret the proxy injects; this
 * script never reads or sends one. Exit 0 only when every check passes.
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (p) => JSON.parse(fs.readFileSync(path.join(root, p), 'utf8'));
const failures = [];
const ok = (cond, what) => {
  console.log(`${cond ? 'PASS' : 'FAIL'}  ${what}`);
  if (!cond) failures.push(what);
};

const settings = read('.claude/settings.json');
ok(settings.enabledPlugins?.['superpowers@claude-plugins-official'] === true, 'superpowers plugin enabled at project scope (.claude/settings.json)');
ok(settings.enabledPlugins?.['context7@claude-plugins-official'] === undefined, 'no second Context7 integration through the OAuth-only plugin endpoint');
const mcp = read('.mcp.json');
const c7 = mcp.mcpServers?.context7;
ok(c7?.type === 'http' && c7?.url === 'https://mcp.context7.com/mcp', 'Context7 server declared in .mcp.json');
ok((settings.enabledMcpjsonServers ?? []).includes('context7'), 'Context7 approved for every session (enabledMcpjsonServers)');
ok(!JSON.stringify(mcp).match(/ctx7sk|api[_-]?key/i), 'no Context7 key committed in .mcp.json');

if (!process.argv.includes('--offline')) {
  const lock = read('package-lock.json');
  const vitest = lock.packages?.['node_modules/vitest']?.version;
  ok(Boolean(vitest), `vitest version pinned in package-lock.json (${vitest})`);
  const call = async (id, method, params) => {
    const res = await fetch(c7.url, {
      method: 'POST',
      headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream' },
      body: JSON.stringify({ jsonrpc: '2.0', id, method, params }),
    });
    const body = await res.text();
    const line = body.split('\n').find((l) => l.startsWith('data: ')) ?? body;
    return JSON.parse(line.replace(/^data: /, ''));
  };
  try {
    const init = await call(1, 'initialize', { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'brain-toolkit-check', version: '1' } });
    ok(init.result?.serverInfo?.name === 'Context7', 'Context7 answers the MCP handshake');
    const docs = await call(2, 'tools/call', {
      name: 'query-docs',
      arguments: { libraryId: '/vitest-dev/vitest', query: 'run a single shard of the test suite with --shard', version: vitest, language: 'TypeScript' },
    });
    const text = (docs.result?.content ?? []).map((c) => c.text ?? '').join('\n');
    if (docs.error || docs.result?.isError) console.log(`      Context7 said: ${(docs.error?.message ?? text).slice(0, 200)}`);
    const line = vitest.split('.').slice(0, 2).join('.');
    ok(text.includes('--shard'), 'Context7 returned the --shard documentation');
    ok(new RegExp(`v${line.replace('.', '\\.')}\\.\\d+`).test(text), `Context7 served the ${line}.x release line's docs, not the latest`);
  } catch (error) {
    ok(false, `Context7 reachable (${String(error?.message ?? error).slice(0, 120)})`);
  }
}

if (failures.length) {
  console.log(`\n${failures.length} check(s) failed.`);
  process.exit(1);
}
console.log('\nAgent toolkit: every check passed.');
