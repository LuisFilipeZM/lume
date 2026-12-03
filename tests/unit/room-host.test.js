'use strict';
// Túnel público: liga e desliga conforme a escolha e avisa quando cai. O cloudflared é simulado.
const test = require('node:test');
const assert = require('node:assert/strict');
const net = require('net');
const child = require('child_process');
const { EventEmitter } = require('events');

const procs = [];
child.spawn = /** @type {any} */ (() => {
  const p = /** @type {any} */ (new EventEmitter());
  p.stdout = new EventEmitter();
  p.stderr = new EventEmitter();
  p.killed = false;
  p.kill = () => { p.killed = true; setImmediate(() => p.emit('exit')); };
  p.link = (nome) => p.stderr.emit('data', Buffer.from(`INF |  https://${nome}.trycloudflare.com  |`));
  procs.push(p);
  if (procs.responder !== false) setImmediate(() => p.link('sala-' + procs.length));
  return p;
});
const host = require('../../app/room-host'); // depois da troca do spawn
const state = require('../../app/state');

const tick = () => new Promise((r) => setTimeout(r, 20));
let quedas = 0;
host.onTunnelLost(() => { quedas++; });
let port;
const criar = (tunnel) => host.start({ port, tunnel });

test.before(async () => {
  const s = net.createServer().listen(0, '127.0.0.1');
  await new Promise((r) => s.once('listening', r));
  port = /** @type {net.AddressInfo} */ (s.address()).port;
  await new Promise((r) => s.close(r));
});
test.after(() => host.shutdown());

test('desmarcar o link público desliga o túnel que estava aberto', async () => {
  assert.equal((await criar(true)).publicUrl, 'https://sala-1.trycloudflare.com');
  assert.equal(host.getPublicUrl(), 'https://sala-1.trycloudflare.com');
  assert.equal((await criar(false)).publicUrl, null);
  await tick();
  assert.equal(procs[0].killed, true);
  assert.equal(host.getPublicUrl(), null);
  assert.equal(quedas, 0, 'desligar de propósito não é queda');
});

test('túnel que cai sozinho: avisa uma vez e a próxima sala ganha outro link', async () => {
  await criar(true);
  procs.at(-1).emit('exit');
  assert.equal(quedas, 1);
  assert.equal(host.getPublicUrl(), null);
  assert.match((await criar(true)).publicUrl, /sala-3/);
});

test('a sala de outra pessoa não recebe o link público da minha', () => {
  const minha = state.allowedOrigin;
  state.allowedOrigin = 'https://outra.trycloudflare.com';
  assert.equal(host.isOwnRoomOpen(), false);
  assert.equal(host.getPublicUrl(), null);
  state.allowedOrigin = minha;
  assert.match(host.getPublicUrl(), /sala-3/);
});

test('túnel que demora demais é desligado, e um link atrasado é ignorado', async (t) => {
  await criar(false);
  t.mock.timers.enable({ apis: ['setTimeout'] });
  procs.responder = false;
  const r = criar(true);
  while (procs.length < 4) await new Promise((ok) => setImmediate(ok));
  t.mock.timers.tick(30000);
  assert.match((await r).warning, /demorou/);
  assert.equal(procs[3].killed, true);
  procs[3].link('atrasado');
  assert.equal(host.getPublicUrl(), null);
});
