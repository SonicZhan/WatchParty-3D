#!/usr/bin/env node
/**
 * Automated CS2 Major Team Jersey Generator (tools/build-jerseys.mjs)
 *
 * Synthesizes 512x512 WebP jersey textures (assets/jerseys/*.webp) from structured
 * HLTV 2025/2026 Major kit specifications combined with team crests in assets/tickets/.
 *
 * UV layout matches the cylindrical LatheGeometry torso jersey in gear-model.js:
 *   u = 0.00 -> rear center (seam)
 *   u = 0.25 -> right side flank
 *   u = 0.50 -> front chest center (logo + chest stripe + collar V)
 *   u = 0.75 -> left side flank
 *   u = 1.00 -> rear center (back wordmark + jersey number + rear collar)
 *   v = 0 (top of canvas) -> ribbed collar & shoulder yoke
 *   v = 1 (bottom of canvas) -> stitched waist hem
 */

import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdir, mkdtemp, readFile, realpath, rm, writeFile } from 'node:fs/promises';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const rootDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const outDir = path.join(rootDir, 'assets', 'jerseys');
const ticketsDir = path.join(rootDir, 'assets', 'tickets');

// HLTV 2025/2026 CS2 Major pro kit visual definitions for all 12 teams + neutral cinema kit.
export const JERSEY_SPECS = [
  {
    slug: 'vitality',
    team: 'Vitality',
    wordmark: 'VITALITY',
    number: '01',
    base: '#121318',
    secondary: '#f6cb1a',
    accent: '#ffffff',
    collar: '#f6cb1a',
    sleeve: '#181a21',
    pattern: 'hive',
    logo: 'vitality.png',
    logoBack: 'none',
    backText: '#f6cb1a'
  },
  {
    slug: 'navi',
    team: 'NAVI',
    wordmark: 'NAVI',
    number: '10',
    base: '#111216',
    secondary: '#f7df1e',
    accent: '#ffffff',
    collar: '#f7df1e',
    sleeve: '#15161b',
    pattern: 'chevrons',
    logo: 'navi.png',
    logoBack: 'none',
    backText: '#f7df1e'
  },
  {
    slug: 'spirit',
    team: 'Team Spirit',
    wordmark: 'SPIRIT',
    number: '07',
    base: '#111518',
    secondary: '#2be0a8',
    accent: '#f2f6f7',
    collar: '#2be0a8',
    sleeve: '#171c20',
    pattern: 'dragon-slash',
    logo: 'spirit.png',
    logoBack: 'none',
    backText: '#f2f6f7'
  },
  {
    slug: 'faze',
    team: 'FaZe',
    wordmark: 'FAZE CLAN',
    number: '23',
    base: '#141216',
    secondary: '#e02437',
    accent: '#ffffff',
    collar: '#e02437',
    sleeve: '#1b1418',
    pattern: 'camo-red',
    logo: 'faze.png',
    logoBack: 'none',
    backText: '#ffffff'
  },
  {
    slug: 'g2',
    team: 'G2',
    wordmark: 'G2 ESPORTS',
    number: '02',
    base: '#121216',
    secondary: '#e6e8ec',
    accent: '#d92836',
    collar: '#d92836',
    sleeve: '#18181e',
    pattern: 'samurai',
    logo: 'g2.png',
    logoBack: 'none',
    backText: '#ffffff'
  },
  {
    slug: 'mouz',
    team: 'MOUZ',
    wordmark: 'MOUZ',
    number: '19',
    base: '#161114',
    secondary: '#d91f2a',
    accent: '#ffffff',
    collar: '#d91f2a',
    sleeve: '#201318',
    pattern: 'speed-lines',
    logo: 'mouz.png',
    logoBack: 'none',
    backText: '#ffffff'
  },
  {
    slug: 'falcons',
    team: 'Falcons',
    wordmark: 'FALCONS',
    number: '09',
    base: '#0e1915',
    secondary: '#00c96f',
    accent: '#eef7f2',
    collar: '#00c96f',
    sleeve: '#11221b',
    pattern: 'wings',
    logo: 'falcons.png',
    logoBack: 'none',
    backText: '#00df7b'
  },
  {
    slug: 'furia',
    team: 'FURIA',
    wordmark: 'FURIA',
    number: '11',
    base: '#101014',
    secondary: '#f0f2f5',
    accent: '#7a8394',
    collar: '#f0f2f5',
    sleeve: '#16171d',
    pattern: 'panther',
    logo: 'furia.png',
    logoBack: 'light',
    backText: '#f4f6f9'
  },
  {
    slug: 'mongolz',
    team: 'The MongolZ',
    wordmark: 'MONGOLZ',
    number: '88',
    base: '#161314',
    secondary: '#d49a3a',
    accent: '#c42e35',
    collar: '#d49a3a',
    sleeve: '#1f1819',
    pattern: 'soyombo',
    logo: 'mongolz.png',
    logoBack: 'light',
    backText: '#f0c46c'
  },
  {
    slug: 'tyloo',
    team: 'TYLOO',
    wordmark: 'TYLOO',
    number: '18',
    base: '#1a1013',
    secondary: '#cf252c',
    accent: '#f0c164',
    collar: '#cf252c',
    sleeve: '#251217',
    pattern: 'scales',
    logo: 'tyloo.png',
    logoBack: 'light',
    backText: '#f5d285'
  },
  {
    slug: 'lynnvision',
    team: 'Lynn Vision',
    wordmark: 'LYNN VISION',
    number: '77',
    base: '#12151e',
    secondary: '#d99c34',
    accent: '#4dc9ff',
    collar: '#d99c34',
    sleeve: '#171d29',
    pattern: 'cyber-grid',
    logo: 'lynnvision.png',
    logoBack: 'light',
    backText: '#f4c66a'
  },
  {
    slug: 'theone',
    team: 'THE ONE',
    wordmark: 'THE ONE',
    number: '01',
    base: '#111a2b',
    secondary: '#4b9bff',
    accent: '#edf4ff',
    collar: '#4b9bff',
    sleeve: '#152238',
    pattern: 'titan-angle',
    logo: 'theone.png',
    logoBack: 'none',
    backText: '#edf4ff'
  },
  {
    slug: 'neutral',
    team: 'none',
    wordmark: 'WATCHPARTY',
    number: '00',
    base: '#1b1418',
    secondary: '#b83244',
    accent: '#d9b574',
    collar: '#d9b574',
    sleeve: '#24181e',
    pattern: 'cinema-deco',
    logo: null,
    logoBack: 'none',
    backText: '#e6c98e'
  }
];

function buildRendererHtml() {
  return `<!doctype html>
<html><body>
<canvas id="c" width="512" height="512"></canvas>
<script>
window.renderJersey = async function(spec) {
  const canvas = document.getElementById('c');
  const ctx = canvas.getContext('2d');
  const W = 512, H = 512;

  // Base jersey fabric gradient (slight shading toward shoulders & waist hem)
  const bg = ctx.createLinearGradient(0, 0, 0, H);
  bg.addColorStop(0, spec.sleeve);
  bg.addColorStop(0.22, spec.base);
  bg.addColorStop(0.84, spec.base);
  bg.addColorStop(1, '#090a0d');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle side flank athletic panels (u=0.25 -> x=128, u=0.75 -> x=384)
  ctx.save();
  ctx.fillStyle = spec.sleeve;
  ctx.globalAlpha = 0.65;
  ctx.fillRect(102, 72, 52, 410);
  ctx.fillRect(358, 72, 52, 410);
  ctx.strokeStyle = spec.secondary;
  ctx.globalAlpha = 0.55;
  ctx.lineWidth = 3;
  for (const x of [102, 154, 358, 410]) {
    ctx.beginPath(); ctx.moveTo(x, 76); ctx.lineTo(x, 476); ctx.stroke();
  }
  ctx.restore();

  // Team-specific sublimated esports graphic patterns
  ctx.save();
  if (spec.pattern === 'hive') {
    ctx.strokeStyle = spec.secondary;
    ctx.globalAlpha = 0.24;
    ctx.lineWidth = 2;
    const r = 18;
    for (let row = 3; row < 15; row++) {
      for (let col = 0; col < 18; col++) {
        const cx = col * r * 1.73 + (row % 2 ? r * 0.86 : 0);
        const cy = row * r * 1.5;
        ctx.beginPath();
        for (let k = 0; k < 6; k++) {
          const a = Math.PI / 3 * k + Math.PI / 6;
          const px = cx + r * 0.88 * Math.cos(a), py = cy + r * 0.88 * Math.sin(a);
          if (k === 0) ctx.moveTo(px, py); else ctx.lineTo(px, py);
        }
        ctx.closePath(); ctx.stroke();
      }
    }
    ctx.fillStyle = spec.secondary; ctx.globalAlpha = 0.88;
    ctx.beginPath(); ctx.moveTo(170, 315); ctx.lineTo(342, 265); ctx.lineTo(342, 294); ctx.lineTo(170, 344); ctx.closePath(); ctx.fill();
  } else if (spec.pattern === 'chevrons') {
    ctx.fillStyle = spec.secondary;
    for (let i = 0; i < 4; i++) {
      ctx.globalAlpha = 0.85 - i * 0.18;
      const y = 265 + i * 38;
      ctx.beginPath();
      ctx.moveTo(156, y); ctx.lineTo(256, y + 42); ctx.lineTo(356, y);
      ctx.lineTo(356, y + 18); ctx.lineTo(256, y + 60); ctx.lineTo(156, y + 18);
      ctx.closePath(); ctx.fill();
    }
  } else if (spec.pattern === 'dragon-slash') {
    ctx.fillStyle = spec.secondary;
    ctx.globalAlpha = 0.22;
    for (let i = 0; i < 6; i++) {
      ctx.beginPath();
      ctx.moveTo(130 + i * 44, 480); ctx.lineTo(220 + i * 34, 80);
      ctx.lineTo(240 + i * 34, 80); ctx.lineTo(156 + i * 44, 480);
      ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = spec.accent; ctx.globalAlpha = 0.9;
    ctx.fillRect(156, 272, 200, 6);
    ctx.fillStyle = spec.secondary; ctx.globalAlpha = 0.9;
    ctx.fillRect(178, 284, 156, 4);
  } else if (spec.pattern === 'camo-red') {
    const shapes = [[180,140,70,40],[290,180,65,38],[195,280,85,48],[285,320,70,44],[210,390,90,42],[40,210,60,36],[430,240,68,40]];
    ctx.fillStyle = spec.secondary;
    for (const [x,y,rw,rh] of shapes) {
      ctx.globalAlpha = 0.34;
      ctx.beginPath(); ctx.moveTo(x,y); ctx.lineTo(x+rw,y-12); ctx.lineTo(x+rw*0.8,y+rh); ctx.lineTo(x-10,y+rh*0.8); ctx.closePath(); ctx.fill();
    }
    ctx.fillStyle = spec.secondary; ctx.globalAlpha = 0.92;
    ctx.fillRect(154, 290, 204, 16);
  } else if (spec.pattern === 'samurai') {
    ctx.strokeStyle = spec.secondary; ctx.globalAlpha = 0.18; ctx.lineWidth = 2;
    for (let y = 100; y < 460; y += 26) {
      ctx.beginPath();
      for (let x = 0; x <= W; x += 32) ctx.arc(x, y, 16, Math.PI, 0);
      ctx.stroke();
    }
    ctx.fillStyle = spec.accent; ctx.globalAlpha = 0.92;
    ctx.beginPath(); ctx.moveTo(154, 295); ctx.lineTo(358, 260); ctx.lineTo(358, 274); ctx.lineTo(154, 309); ctx.closePath(); ctx.fill();
  } else if (spec.pattern === 'speed-lines') {
    for (let i = 0; i < 8; i++) {
      ctx.fillStyle = i % 2 ? spec.secondary : spec.accent;
      ctx.globalAlpha = i % 2 ? 0.52 : 0.16;
      const y = 240 + i * 24;
      ctx.beginPath(); ctx.moveTo(154, y + 26); ctx.lineTo(358, y - 16); ctx.lineTo(358, y - 6); ctx.lineTo(154, y + 36); ctx.closePath(); ctx.fill();
    }
  } else if (spec.pattern === 'wings') {
    ctx.fillStyle = spec.secondary;
    for (let i = 0; i < 4; i++) {
      ctx.globalAlpha = 0.36 - i * 0.06;
      const y = 250 + i * 32;
      ctx.beginPath(); ctx.moveTo(256, y + 24); ctx.lineTo(158, y - 18); ctx.lineTo(158, y - 4); ctx.lineTo(256, y + 38); ctx.closePath(); ctx.fill();
      ctx.beginPath(); ctx.moveTo(256, y + 24); ctx.lineTo(354, y - 18); ctx.lineTo(354, y - 4); ctx.lineTo(256, y + 38); ctx.closePath(); ctx.fill();
    }
  } else if (spec.pattern === 'panther') {
    ctx.strokeStyle = spec.secondary; ctx.globalAlpha = 0.22; ctx.lineWidth = 4;
    for (let i = 0; i < 5; i++) {
      ctx.beginPath(); ctx.moveTo(164 + i * 38, 120); ctx.quadraticCurveTo(220 + i * 16, 260, 174 + i * 34, 440); ctx.stroke();
    }
    ctx.fillStyle = spec.secondary; ctx.globalAlpha = 0.85;
    ctx.fillRect(156, 294, 200, 5);
  } else if (spec.pattern === 'soyombo') {
    ctx.strokeStyle = spec.secondary; ctx.globalAlpha = 0.42; ctx.lineWidth = 3;
    for (const y of [276, 306]) {
      ctx.strokeRect(160, y, 192, 16);
      for (let x = 168; x < 344; x += 16) {
        ctx.strokeRect(x, y + 4, 8, 8);
      }
    }
    ctx.fillStyle = spec.accent; ctx.globalAlpha = 0.65;
    ctx.fillRect(160, 296, 192, 6);
  } else if (spec.pattern === 'scales') {
    ctx.strokeStyle = spec.secondary; ctx.globalAlpha = 0.34; ctx.lineWidth = 2.5;
    for (let row = 4; row < 16; row++) {
      for (let col = 0; col < 17; col++) {
        const cx = col * 32 + (row % 2 ? 16 : 0), cy = row * 26;
        ctx.beginPath(); ctx.arc(cx, cy, 16, 0, Math.PI); ctx.stroke();
      }
    }
    ctx.fillStyle = spec.accent; ctx.globalAlpha = 0.82;
    ctx.fillRect(164, 286, 184, 5);
  } else if (spec.pattern === 'cyber-grid') {
    ctx.strokeStyle = spec.accent; ctx.globalAlpha = 0.22; ctx.lineWidth = 1.5;
    for (let x = 0; x < W; x += 24) { ctx.beginPath(); ctx.moveTo(x, 80); ctx.lineTo(x, 470); ctx.stroke(); }
    for (let y = 80; y < 470; y += 24) { ctx.beginPath(); ctx.moveTo(0, y); ctx.lineTo(W, y); ctx.stroke(); }
    ctx.fillStyle = spec.secondary; ctx.globalAlpha = 0.85;
    ctx.beginPath(); ctx.moveTo(158, 288); ctx.lineTo(354, 288); ctx.lineTo(340, 302); ctx.lineTo(172, 302); ctx.closePath(); ctx.fill();
  } else if (spec.pattern === 'titan-angle') {
    ctx.fillStyle = spec.secondary; ctx.globalAlpha = 0.32;
    ctx.beginPath(); ctx.moveTo(154, 240); ctx.lineTo(358, 170); ctx.lineTo(358, 285); ctx.lineTo(154, 355); ctx.closePath(); ctx.fill();
    ctx.fillStyle = spec.accent; ctx.globalAlpha = 0.88;
    ctx.beginPath(); ctx.moveTo(154, 294); ctx.lineTo(358, 224); ctx.lineTo(358, 236); ctx.lineTo(154, 306); ctx.closePath(); ctx.fill();
  } else {
    // cinema-deco
    ctx.strokeStyle = spec.accent; ctx.globalAlpha = 0.35; ctx.lineWidth = 2;
    for (let i = 0; i < 4; i++) {
      ctx.beginPath(); ctx.moveTo(170, 260 + i * 24); ctx.lineTo(256, 285 + i * 24); ctx.lineTo(342, 260 + i * 24); ctx.stroke();
    }
  }
  ctx.restore();

  // Ribbed athletic V-neck collar at top (y=0..64)
  ctx.fillStyle = '#0e1015';
  ctx.fillRect(0, 0, W, 42);
  ctx.fillStyle = spec.collar;
  ctx.fillRect(0, 36, W, 10);
  // Front V-neck cutout centered at x=256
  ctx.beginPath();
  ctx.moveTo(214, 0); ctx.lineTo(256, 86); ctx.lineTo(298, 0); ctx.closePath();
  ctx.fillStyle = '#0b0c10'; ctx.fill();
  ctx.strokeStyle = spec.collar; ctx.lineWidth = 8;
  ctx.beginPath(); ctx.moveTo(212, 2); ctx.lineTo(256, 84); ctx.lineTo(300, 2); ctx.stroke();
  ctx.strokeStyle = spec.accent; ctx.lineWidth = 2;
  ctx.beginPath(); ctx.moveTo(220, 2); ctx.lineTo(256, 72); ctx.lineTo(292, 2); ctx.stroke();

  // Waist hem trim & double stitching
  ctx.fillStyle = '#0c0d11';
  ctx.fillRect(0, 474, W, 38);
  ctx.fillStyle = spec.secondary;
  ctx.fillRect(0, 470, W, 6);
  ctx.setLineDash([5, 4]);
  ctx.strokeStyle = 'rgba(255,255,255,0.22)'; ctx.lineWidth = 1.5;
  ctx.beginPath(); ctx.moveTo(0, 486); ctx.lineTo(W, 486); ctx.stroke();
  ctx.setLineDash([]);

  // Front chest crest (centered at x=256, y=178)
  if (spec.logo) {
    const img = await new Promise((resolve, reject) => {
      const im = new Image();
      im.onload = () => resolve(im);
      im.onerror = reject;
      im.src = '/tickets/' + spec.logo;
    });
    if (spec.logoBack === 'light') {
      ctx.save();
      ctx.fillStyle = 'rgba(242,245,248,0.92)';
      ctx.beginPath(); ctx.arc(256, 178, 62, 0, Math.PI * 2); ctx.fill();
      ctx.strokeStyle = spec.secondary; ctx.lineWidth = 4; ctx.stroke();
      ctx.restore();
    } else {
      ctx.save();
      ctx.shadowColor = spec.secondary;
      ctx.shadowBlur = 14;
    }
    const maxS = spec.logoBack === 'light' ? 92 : 112;
    const k = Math.min(maxS / img.naturalWidth, maxS / img.naturalHeight);
    const dw = img.naturalWidth * k, dh = img.naturalHeight * k;
    ctx.drawImage(img, 256 - dw / 2, 178 - dh / 2, dw, dh);
    if (spec.logoBack !== 'light') ctx.restore();
  } else {
    // Neutral cinema emblem
    ctx.save();
    ctx.strokeStyle = spec.accent; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(256, 178, 48, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = spec.secondary;
    ctx.beginPath(); ctx.arc(256, 178, 40, 0, Math.PI * 2); ctx.fill();
    ctx.fillStyle = '#fff3d6'; ctx.font = '900 32px Georgia, serif'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillText('WP', 256, 180);
    ctx.restore();
  }

  // Front team wordmark under chest crest
  ctx.save();
  ctx.font = '900 26px "Arial Black", "Microsoft YaHei", sans-serif';
  ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
  ctx.fillStyle = spec.backText;
  ctx.fillText(spec.wordmark, 256, 368, 196);
  ctx.restore();

  // Rear jersey wordmark & big pro number wrapped cleanly across u=0 / u=1 seam!
  function drawRear(offsetX) {
    ctx.save();
    ctx.translate(offsetX, 0);
    ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.fillStyle = spec.backText;
    ctx.font = '900 28px "Arial Black", "Microsoft YaHei", sans-serif';
    ctx.fillText(spec.wordmark, 0, 138, 168);
    ctx.font = '900 132px Impact, "Arial Black", sans-serif';
    ctx.strokeStyle = '#090a0d'; ctx.lineWidth = 8;
    ctx.strokeText(spec.number, 0, 272);
    ctx.fillText(spec.number, 0, 272);
    ctx.fillStyle = spec.secondary;
    ctx.fillRect(-56, 362, 112, 6);
    ctx.restore();
  }
  drawRear(0);
  drawRear(W);

  // Breathable esports mesh micro-weave overlay
  ctx.save();
  ctx.fillStyle = 'rgba(255,255,255,0.032)';
  for (let y = 0; y < H; y += 4) {
    for (let x = (y % 8 ? 2 : 0); x < W; x += 6) ctx.fillRect(x, y, 2, 1);
  }
  ctx.restore();

  return canvas.toDataURL('image/webp', 0.88);
};
</script>
</body></html>`;
}

async function main() {
  await mkdir(outDir, { recursive: true });
  const html = buildRendererHtml();
  const server = http.createServer(async (req, res) => {
    try {
      const p = new URL(req.url, 'http://127.0.0.1').pathname;
      if (p === '/') {
        res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }).end(html);
        return;
      }
      if (p.startsWith('/tickets/')) {
        const file = path.basename(p);
        const data = await readFile(path.join(ticketsDir, file));
        res.writeHead(200, { 'content-type': 'image/png' }).end(data);
        return;
      }
      res.writeHead(404).end();
    } catch (e) { res.writeHead(500).end(String(e)); }
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const port = server.address().port;

  const tmp = await realpath(os.tmpdir());
  const profile = await mkdtemp(path.join(tmp, 'guansai-jersey-gen-'));
  const browser = spawn('C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', [
    '--headless=new', '--window-size=600,600', '--no-first-run',
    '--remote-debugging-port=0', '--user-data-dir=' + profile, 'about:blank'
  ], { stdio: ['ignore', 'ignore', 'ignore'], windowsHide: true });

  const work = new Map(); let session, seq = 0, socket;
  const call = (method, params = {}, sid = session) => new Promise((resolve, reject) => {
    const id = ++seq; work.set(id, { resolve, reject });
    socket.send(JSON.stringify({ id, method, params, sessionId: sid || undefined }));
  });
  const delay = ms => new Promise(r => setTimeout(r, ms));

  try {
    let portFile;
    for (let i = 0; i < 60 && !portFile; i++) {
      portFile = await readFile(path.join(profile, 'DevToolsActivePort'), 'utf8').catch(() => null);
      if (!portFile) await delay(100);
    }
    const [cdpPort, wsPath] = portFile.trim().split(/\r?\n/);
    socket = new WebSocket('ws://127.0.0.1:' + cdpPort + wsPath);
    await once(socket, 'open');
    socket.addEventListener('message', ev => {
      const msg = JSON.parse(ev.data);
      const job = work.get(msg.id); if (!job) return; work.delete(msg.id);
      if (msg.error) job.reject(Error(msg.error.message)); else job.resolve(msg.result);
    });
    const { targetId } = await call('Target.createTarget', { url: 'about:blank' }, null);
    session = (await call('Target.attachToTarget', { targetId, flatten: true }, null)).sessionId;
    await call('Page.enable'); await call('Runtime.enable');
    await call('Page.navigate', { url: `http://127.0.0.1:${port}/` });
    await delay(500);

    let totalBytes = 0;
    for (const spec of JERSEY_SPECS) {
      const r = await call('Runtime.evaluate', {
        expression: `window.renderJersey(${JSON.stringify(spec)})`,
        awaitPromise: true,
        returnByValue: true
      });
      if (r.exceptionDetails) throw Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
      const b64 = r.result.value.replace(/^data:image\/webp;base64,/, '');
      const buf = Buffer.from(b64, 'base64');
      await writeFile(path.join(outDir, spec.slug + '.webp'), buf);
      totalBytes += buf.length;
      console.log(`Generated assets/jerseys/${spec.slug}.webp (${(buf.length / 1024).toFixed(1)} KB)`);
    }
    await writeFile(path.join(outDir, 'manifest.json'), JSON.stringify(
      JERSEY_SPECS.map(({ slug, team, base, secondary, collar, sleeve }) => ({ slug, team, base, secondary, collar, sleeve })),
      null, 2
    ));
    console.log(`Done: ${JERSEY_SPECS.length} jerseys, ${(totalBytes / 1024).toFixed(1)} KB total.`);
  } finally {
    try { socket?.close(); } catch {}
    try { browser.kill(); } catch {}
    server.close();
    await rm(profile, { recursive: true, force: true }).catch(() => {});
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().catch(err => { console.error(err); process.exit(1); });
}
