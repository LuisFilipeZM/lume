'use strict';
// Servidor da sala nesta máquina e o túnel público (opcional, via cloudflared).
const fs = require('fs');
const path = require('path');
const { spawn } = require('child_process');
const { startServer } = require('../server');
const state = require('./state');
const { ROOT } = require('./paths');

let serverHandle = null;
let tunnelProc = null;
let publicUrl = null;
let tunnelLost = () => {}; // avisa quando o link público cai sozinho (ligado em index.js)

function findCloudflared() {
  const names = ['cloudflared.exe', 'cloudflared'];
  const dirs = [path.dirname(process.execPath), ROOT, process.cwd()];
  for (const d of dirs) {
    for (const n of names) {
      const p = path.join(d, n);
      if (fs.existsSync(p)) return p;
    }
  }
  return 'cloudflared'; // procura no PATH
}

// Desliga o túnel de propósito. tunnelProc é zerado antes, para o 'exit' não ser tratado como queda.
function stopTunnel() {
  const proc = tunnelProc;
  tunnelProc = null;
  publicUrl = null;
  try { if (proc) proc.kill(); } catch {}
}

function startTunnel(local) {
  return new Promise((resolve) => {
    let finished = false;
    let timer = null;
    const finish = (r) => {
      if (finished) return;
      finished = true;
      clearTimeout(timer);
      resolve(r);
    };
    timer = setTimeout(() => {
      stopTunnel(); // senão o link poderia surgir depois de avisarmos que não há link
      finish({ error: 'O túnel demorou demais para responder.' });
    }, 30000);

    let proc;
    try {
      proc = spawn(findCloudflared(), ['tunnel', '--url', local], { windowsHide: true });
    } catch (e) {
      return finish({ error: e.message });
    }
    tunnelProc = proc;

    const onData = (buf) => {
      if (tunnelProc !== proc) return; // já desligado
      for (const m of buf.toString().matchAll(/https:\/\/([a-z0-9-]+)\.trycloudflare\.com/gi)) {
        if (m[1].toLowerCase() !== 'api') {
          publicUrl = m[0];
          return finish({ url: m[0] });
        }
      }
    };
    proc.stdout.on('data', onData);
    proc.stderr.on('data', onData);
    proc.on('error', (/** @type {NodeJS.ErrnoException} */ e) => finish({
      error: e.code === 'ENOENT'
        ? 'cloudflared não encontrado. Instale com: winget install --id Cloudflare.cloudflared (e reabra o app).'
        : e.message,
    }));
    proc.on('exit', () => {
      if (tunnelProc === proc) {
        const caiu = publicUrl !== null;
        tunnelProc = null;
        publicUrl = null;
        if (caiu) tunnelLost();
      }
      finish({ error: 'O cloudflared encerrou antes de criar o link.' });
    });
  });
}

// Inicia o servidor (uma vez) e deixa o túnel como pedido: ligado ou desligado. opts: { port, tunnel }
async function start(opts = {}) {
  const port = Number(opts.port) || 3000;
  if (!serverHandle) {
    try {
      serverHandle = await startServer(port);
    } catch (err) {
      return {
        ok: false,
        error: err.code === 'EADDRINUSE'
          ? `A porta ${port} já está em uso. Feche outro Lume/servidor ou use outra porta.`
          : err.message,
      };
    }
  }
  state.localUrl = `http://127.0.0.1:${serverHandle.port}`;
  state.allowedOrigin = new URL(state.localUrl).origin;

  let warning = null;
  if (!opts.tunnel) {
    stopTunnel(); // pode ter ficado ligado de uma sala criada antes
  } else if (!publicUrl) {
    if (state.win) state.win.webContents.send('status', 'Criando link público…');
    const r = await startTunnel(state.localUrl);
    if (r.error) warning = r.error;
  }
  return { ok: true, publicUrl, warning };
}

// A sala aberta na janela é a deste computador? Pode ser a de outra pessoa, com a minha ainda no ar.
function isOwnRoomOpen() {
  return !!state.localUrl && state.allowedOrigin === new URL(state.localUrl).origin;
}

// Link público da sala aberta na janela (a sala de outra pessoa não recebe o endereço da minha)
function getPublicUrl() {
  return isOwnRoomOpen() ? publicUrl : null;
}

/** @param {() => void} cb */
function onTunnelLost(cb) {
  tunnelLost = cb;
}

function shutdown() {
  stopTunnel();
  try { if (serverHandle) serverHandle.close(); } catch {}
}

module.exports = { start, getPublicUrl, isOwnRoomOpen, onTunnelLost, shutdown };
