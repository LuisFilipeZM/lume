'use strict';
// Queda da conexão com o servidor: a sala volta sozinha, com a transmissão e quem estava assistindo.
const test = require('node:test');
const assert = require('node:assert/strict');
const { sleep, startTestServer, launchBrowser, enterRoom, receiveRate } = require('./helpers');

let srv;
let browser;
test.before(async () => {
  srv = await startTestServer();
  browser = await launchBrowser();
});
test.after(async () => {
  await browser.close();
  srv.close();
});

const derruba = (page) => page.evaluate(() => window.__lume.S.ws.close());
const caiu = (page) => page.waitForSelector('#connLost:not(.hidden)');
const voltou = (page) => page.waitForSelector('#connLost', { state: 'hidden', timeout: 20000 });
const assistindo = (page) => page.waitForSelector('.tile:not(.preview) video', { timeout: 20000 });
const rotulo = (page) => page.evaluate(() => document.querySelector(`#tile-${window.__lume.S.myId} .label`).textContent);
// Como quem compartilha está enviando o vídeo (resolução, quadros e bitrate pedidos ao codificador)
const envio = (page) => page.evaluate(() => {
  const pc = [...window.__lume.S.sendPcs.values()][0];
  const e = pc.getSenders().find((s) => s.track.kind === 'video').getParameters().encodings[0];
  return { active: e.active, maxBitrate: e.maxBitrate, maxFramerate: e.maxFramerate, escala: e.scaleResolutionDownBy };
});

async function confereTransmissao(ana, bia, quando) {
  await assistindo(bia);
  // Uma conexão nova começa com menos quadros e resolução, e o WebRTC sobe sozinho em alguns segundos.
  // Aqui basta o vídeo ficar fluido e acima da prévia (até 200 linhas); a configuração é comparada à parte.
  let r;
  for (let i = 0; i < 10; i++) {
    r = await receiveRate(bia);
    if (r.h > 200 && r.fps >= 20 && r.audioPerSec >= 40) break;
  }
  assert.ok(r.h > 200 && r.fps >= 20, `${quando}: vídeo fluido (${r.w}x${r.h}, ${r.fps}/s)`);
  assert.ok(r.audioPerSec >= 40, `${quando}: áudio chegando (${r.audioPerSec}/s)`);
  assert.equal(await bia.locator('.tile').count(), 1, `${quando}: uma tela só, sem sobras`);
  assert.equal(await ana.locator('.tile').count(), 1);
  assert.match(await rotulo(ana), /1 pessoa assistindo/, quando);
  for (const p of [ana, bia]) assert.equal(await p.locator('#peers li').count(), 2, `${quando}: duas pessoas na lista`);
}

test('queda de quem assiste e de quem compartilha: a transmissão volta sozinha', { timeout: 120000 }, async () => {
  const ana = await enterRoom(browser, srv.base, 'queda', 'Ana', { share: true });
  const bia = await enterRoom(browser, srv.base, 'queda', 'Bia');
  await ana.waitForSelector('#app:not(.hidden)');
  await bia.waitForSelector('#app:not(.hidden)');
  await ana.click('#shareBtn');
  await bia.waitForSelector('.tile video');
  await bia.click('.tile .overlay button');
  await confereTransmissao(ana, bia, 'antes');
  const ids = () => Promise.all([ana, bia].map((p) => p.evaluate(() => window.__lume.S.myId)));
  const antes = await ids();
  const envioAntes = await envio(ana);

  await derruba(bia);
  await caiu(bia);
  await voltou(bia);
  await confereTransmissao(ana, bia, 'quem assiste caiu');
  assert.deepEqual(await envio(ana), envioAntes, 'mesma qualidade de envio');

  await derruba(ana);
  await caiu(ana);
  await voltou(ana);
  await confereTransmissao(ana, bia, 'quem compartilha caiu');
  assert.deepEqual(await envio(ana), envioAntes, 'mesma qualidade de envio');

  assert.deepEqual(await ids(), antes, 'cada um voltou com o mesmo id');
  assert.deepEqual([...ana.errors, ...bia.errors], []);
  await ana.context().close();
  await bia.context().close();
});

test('servidor fora do ar por um tempo: todos voltam e a sala continua com (ou sem) senha', { timeout: 90000 }, async () => {
  let s = await startTestServer();
  const ana = await enterRoom(browser, s.base, 'trancada', 'Ana', { password: 'pizza42' });
  await ana.waitForSelector('#app:not(.hidden)');
  const bia = await enterRoom(browser, s.base, 'aberta', 'Bia');
  await bia.waitForSelector('#app:not(.hidden)');
  const caio = await enterRoom(browser, s.base, 'aberta', 'Caio', { password: 'digitada à toa' }); // sala aberta ignora
  await caio.waitForSelector('#app:not(.hidden)');
  await bia.context().close();

  s.close();
  await caiu(ana);
  await caiu(caio);
  await sleep(2500);
  s = await startTestServer(s.port);
  await voltou(ana);
  await voltou(caio);

  const semSenha = await enterRoom(browser, s.base, 'trancada', 'Dani');
  await semSenha.waitForSelector('#joinErr:not(.hidden)');
  assert.match(await semSenha.innerText('#joinErr'), /tem senha/, 'a sala trancada continua trancada');
  const livre = await enterRoom(browser, s.base, 'aberta', 'Edu');
  await livre.waitForSelector('#app:not(.hidden)'); // a sala aberta continua aberta

  for (const p of [ana, caio, semSenha, livre]) await p.context().close();
  s.close();
});

test('volta recusada: para de compartilhar, mostra o motivo e deixa entrar de novo', { timeout: 60000 }, async () => {
  let s = await startTestServer();
  const ana = await enterRoom(browser, s.base, 'trocou', 'Ana', { share: true });
  await ana.waitForSelector('#app:not(.hidden)');
  await ana.click('#shareBtn');
  await ana.waitForSelector('.tile video');
  await ana.evaluate(() => { window.__faixa = window.__lume.S.shareStream.getVideoTracks()[0]; });

  s.close();
  await caiu(ana);
  s = await startTestServer(s.port);
  const bia = await enterRoom(browser, s.base, 'trocou', 'Bia', { password: 'outra' }); // recriou a sala com senha
  await bia.waitForSelector('#app:not(.hidden)');

  await ana.waitForSelector('#joinErr:not(.hidden)', { timeout: 20000 });
  assert.match(await ana.innerText('#joinErr'), /tem senha/);
  assert.equal(await ana.isVisible('#app'), false);
  assert.equal(await ana.evaluate(() => window.__faixa.readyState), 'ended', 'a captura foi encerrada');

  await ana.fill('#pass', 'outra');
  await ana.click('#joinBtn');
  await ana.waitForSelector('#app:not(.hidden)');
  assert.equal(await ana.locator('.tile').count(), 0);
  assert.match(await ana.innerText('#shareBtn'), /Compartilhar/);
  assert.deepEqual(ana.errors, []);
  await ana.context().close();
  await bia.context().close();
  s.close();
});

test('servidor fora do ar na entrada: avisa e deixa tentar de novo', { timeout: 30000 }, async () => {
  let s = await startTestServer();
  const page = await browser.newPage();
  await page.goto(s.base + '/?room=x');
  s.close();
  await page.fill('#name', 'Ana');
  await page.click('#joinBtn');
  await page.waitForSelector('#joinErr:not(.hidden)');
  assert.match(await page.innerText('#joinErr'), /Não foi possível conectar/);
  s = await startTestServer(s.port);
  await page.click('#joinBtn');
  await page.waitForSelector('#app:not(.hidden)');
  await page.close();
  s.close();
});
