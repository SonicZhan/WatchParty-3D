import assert from 'node:assert/strict';
import test from 'node:test';
import { createPglLiveResolver, findPglLiveVideo } from './pgl-live.mjs';

const main = 'CQk4I9M1Fiw';
const secondary = 'CSYGccNRfPw';
const replay = 'iuay8vVYwzg';
const major = 'PGL Major Singapore 2026';

function tile(id, title, status) {
  return { lockupViewModel: {
    contentId: id,
    metadata: { lockupMetadataViewModel: { title: { content: title } } },
    contentImage: { thumbnailViewModel: { overlays: [{
      thumbnailBottomOverlayViewModel: { badges: [{
        thumbnailBadgeViewModel: { badgeStyle: 'THUMBNAIL_OVERLAY_BADGE_STYLE_' + status }
      }] }
    }] } }
  } };
}

function page(...tiles) {
  return `<html><script>var ytInitialData = ${JSON.stringify({ contents: tiles })};</script></html>`;
}

test('only picks a uniquely live Major stream A', () => {
  const live = tile(main, `[A] FURIA vs. THE ONE - ${major}`, 'LIVE');
  const unused = [
    tile(secondary, `[B] ${major}`, 'LIVE'),
    tile(replay, `[A] ${major}`, 'UPCOMING'),
    tile('V8redZgKitA', `[A] ${major}`, 'DEFAULT'),
    tile(secondary, '[A] PGL Dota', 'LIVE')
  ];
  assert.equal(findPglLiveVideo(page(...unused, live)), main);
  assert.equal(findPglLiveVideo(page(...unused)), null);
  assert.equal(findPglLiveVideo(page(live, tile(replay, `[A] ${major}`, 'LIVE'))), null);
  assert.equal(findPglLiveVideo('<html>Sign in</html>'), null);
});

test('shares the fixed upstream request and caches misses', async () => {
  let requests = 0;
  const resolve = createPglLiveResolver(async (url, options) => {
    assert.equal(new URL(url).hostname, 'www.youtube.com');
    assert.equal(options.redirect, 'error');
    assert.ok(options.signal);
    requests++;
    throw new Error('offline');
  });
  assert.deepEqual(await Promise.all([resolve(), resolve()]), [null, null]);
  assert.equal(await resolve(), null);
  assert.equal(requests, 1);
});
