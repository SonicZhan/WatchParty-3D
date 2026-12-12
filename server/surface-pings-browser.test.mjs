import {test} from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {existsSync} from 'node:fs';
import {mkdtemp, realpath, rm} from 'node:fs/promises';
import {promisify} from 'node:util';
import os from 'node:os';
import path from 'node:path';

const launch = promisify(execFile);

const modes = process.platform === 'win32' ? ['swiftshader', 'd3d11'] : ['swiftshader'];
for (const mode of modes) test('surface pings fill a diamond and obey receiver occlusion on ' + mode, {timeout:45000}, async t => {
  const executable = process.env.CHROME_BIN || 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe';
  if (!existsSync(executable)) {
    t.skip('Set CHROME_BIN to a Chromium browser');
    return;
  }
  const tmp = await realpath(os.tmpdir());
  const profile = await mkdtemp(path.join(tmp, 'guansai-pings-webgl-'));
  t.after(async () => {
    const resolved = await realpath(profile);
    if (path.dirname(resolved) === tmp && path.basename(resolved).startsWith('guansai-pings-webgl-')) {
      await rm(resolved, {recursive:true, force:true, maxRetries:5, retryDelay:180});
    }
  });

  const fixture = new URL('fixtures/surface-pings-webgl.html', import.meta.url);
  const {stdout} = await launch(executable, [
    '--headless=new', '--use-angle=' + mode, mode === 'd3d11' ? '--enable-gpu' : '--enable-unsafe-swiftshader',
    '--disable-background-networking', '--no-first-run', '--user-data-dir='+profile,
    '--dump-dom', fixture.href
  ], {windowsHide:true, timeout:30000});
  const report = stdout.match(/<pre id="report">([^<]*)<\/pre>/)?.[1];
  assert.ok(report, 'Chromium did not return a WebGL pixel report');
  const samples = JSON.parse(report);
  assert.ok(!samples.error, samples.error);
  t.diagnostic('WebGL renderer: ' + samples.renderer);
  delete samples.renderer;
  t.diagnostic(JSON.stringify(Object.fromEntries(Object.entries(samples).map(([name, p]) => [name, p.total]))));

  const full = samples.flat.total;
  assert.ok(full >= 75, 'flat mark should be a solid diamond');
  for (const name of ['screenGpu','screenDom','slope','chair','chairSide','floor','floorFar','reverseSameSide']) {
    const {total,left,right,top,bottom} = samples[name];
    assert.ok(total >= full * .94, name + ' should show the full diamond');
    assert.ok(Math.min(left,right,top,bottom) >= full * .40, name + ' should retain all sides');
  }
  assert.ok(samples.edge.left >= full * .42 && samples.edge.right === 0, 'wall edge should cover half');
  assert.ok(samples.corner.total > samples.edge.total && samples.corner.total < full, 'near wall should cover one corner');
  for (const name of ['chairPlaque','chairPlaqueSide']) {
    const {total,left,right} = samples[name];
    assert.ok(left < right && total > samples.edge.total && total < full, name + ' should occlude only the left rim');
  }
  for (const name of ['wall','back','backSingleSide','reverseOpposite','thickWall','retreated']) {
    assert.equal(samples[name].total, 0, name + ' should hide the ping from this recipient');
  }
});
