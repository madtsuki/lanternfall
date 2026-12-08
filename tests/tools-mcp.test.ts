// The MCP server (tools/mcp.ts, AGENTS.md §5): start it over stdio with the SDK's own client, list its tools
// and play a few ticks through it.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';
import { z } from 'zod';
import { Session, observeAsciiAs } from '../tools/session';
import { hashState, B } from '../src/sim/sim';

const ASCII_BUDGET_BYTES = 3072;
const VERBS = [
  'match_new',
  'match_step',
  'match_observe',
  'match_act',
  'replay_load',
  'replay_seek',
  'replay_diff',
  'replay_render',
  'bots_tournament',
  'tune_sweep',
];
const toolResultSchema = z.object({
  isError: z.boolean().optional(),
  content: z.array(z.object({ type: z.string(), text: z.string().optional() })),
});

test('mcp: initialize, list tools, match_new -> match_act -> match_step -> match_observe', async () => {
  const root = path.join(import.meta.dirname, '..');
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: ['--import', 'tsx', path.join(root, 'tools', 'mcp.ts')],
    cwd: root,
    stderr: 'pipe',
  });
  const client = new Client({ name: 'lanternfall-test', version: '0' });

  /** call a tool; returns its first text block and whether the server flagged an error */
  const callTool = async (name: string, args: Record<string, unknown> = {}) => {
    const result = toolResultSchema.parse(await client.callTool({ name, arguments: args }));
    return { text: result.content[0]?.text ?? '', isError: result.isError === true };
  };
  /** call a tool that must succeed; returns its text */
  const call = async (name: string, args: Record<string, unknown> = {}) => {
    const result = await callTool(name, args);
    assert.equal(result.isError, false, `${name}: ${result.text}`);
    return result.text;
  };

  try {
    await client.connect(transport);
    assert.equal(client.getServerVersion()?.name, 'lanternfall');
    assert.ok(client.getServerCapabilities()?.tools, 'the server offers tools');
    await client.ping();

    const { tools } = await client.listTools();
    const names = tools.map((tool) => tool.name);
    for (const verb of VERBS) {
      assert.ok(names.includes(verb), `no ${verb} tool`);
    }
    const stepTool = tools.find((tool) => tool.name === 'match_step');
    assert.deepEqual(stepTool?.inputSchema.required, ['ticks'], 'the zod schema reaches the client');

    const slots = 'dusk:bot/forager,dusk:human,dawn:bot,dawn:bot';
    const created = JSON.parse(await call('match_new', { map: 'firefly_steps', seed: 4, slots }));
    assert.equal(created.tick, 0);
    assert.equal(created.slots[1].kind, 'human');
    await call('match_act', { slot: 1, mask: 'R' });
    const stepped = JSON.parse(await call('match_step', { ticks: 240 }));
    const ascii = await call('match_observe', { format: 'ascii', as: 1 });

    const expected = Session.create({ map: 'firefly_steps', seed: 4, slots });
    expected.act(1, B.R);
    expected.step(240);
    assert.equal(stepped.tick, 240);
    assert.equal(stepped.hash, hashState(expected.state), 'the server ran the same match');
    assert.equal(ascii, observeAsciiAs(expected.state, expected.world, 1));
    assert.match(ascii, /^tick 240 /m);
    const asciiBytes = Buffer.byteLength(ascii);
    assert.ok(asciiBytes <= ASCII_BUDGET_BYTES, `ASCII observation is ${asciiBytes} bytes, over ~3 KB`);
    const asJson = JSON.parse(await call('match_observe', { format: 'json' }));
    assert.equal(asJson.state.tick, 240);

    // a tool that fails, and input the schema rejects, both come back as tool errors
    const notHuman = await callTool('match_act', { slot: 0, mask: 1 });
    assert.equal(notHuman.isError, true);
    assert.match(notHuman.text, /not a human slot/);
    const badInput = await callTool('match_step', { ticks: 'many' });
    assert.equal(badInput.isError, true);
  } finally {
    await client.close();
  }
});
