const CHANNEL_STREAMS = 'https://www.youtube.com/@PGL/streams?hl=en';
const REQUEST_TIMEOUT = 3200;
const MAX_PAGE_BYTES = 4 * 1024 * 1024;
const FOUND_TTL = 45_000;
const UNAVAILABLE_TTL = 90_000;
const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
const MAIN_MAJOR_TITLE = /^\s*\[A\].*\bPGL\s+(?:CS2\s+)?Major\b/i;

export function findPglLiveVideo(html) {
  const source = html.match(/(?:^|[>;\s])(?:var\s+)?ytInitialData\s*=\s*(\{[^]*?\})\s*;?\s*<\/script>/);
  if (!source) return null;

  let channel;
  try {
    channel = JSON.parse(source[1]);
  } catch {
    return null;
  }

  const videoIds = new Set();
  const pending = [channel?.contents];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== 'object') continue;

    const lockup = node.lockupViewModel;
    const metadata = lockup?.metadata?.lockupMetadataViewModel;
    const video = node.videoRenderer ?? node.gridVideoRenderer;
    const title = metadata?.title?.content ?? video?.title?.simpleText ??
      video?.title?.runs?.map(run => run.text).join('') ?? '';
    const id = lockup?.contentId ?? video?.videoId;
    const imageBadge = lockup?.contentImage?.thumbnailViewModel?.overlays?.some(overlay =>
      overlay.thumbnailBottomOverlayViewModel?.badges?.some(badge =>
        badge.thumbnailBadgeViewModel?.badgeStyle === 'THUMBNAIL_OVERLAY_BADGE_STYLE_LIVE'
      )
    );
    const liveBadge = video?.badges?.some(badge =>
      badge.metadataBadgeRenderer?.style === 'BADGE_STYLE_TYPE_LIVE_NOW'
    );
    const liveOverlay = video?.thumbnailOverlays?.some(overlay =>
      overlay.thumbnailOverlayTimeStatusRenderer?.style === 'LIVE'
    );
    if (VIDEO_ID.test(id ?? '') && MAIN_MAJOR_TITLE.test(title) && !video?.upcomingEventData &&
        (liveBadge || liveOverlay || imageBadge)) {
      videoIds.add(id);
    }

    pending.push(...Object.values(node));
  }

  return videoIds.size === 1 ? videoIds.values().next().value : null;
}

async function fetchPglVideo(fetchPage) {
  const response = await fetchPage(CHANNEL_STREAMS, {
    redirect: 'error',
    headers: { accept: 'text/html', 'accept-language': 'en-US,en;q=0.9' },
    signal: AbortSignal.timeout(REQUEST_TIMEOUT)
  });
  if (!response.ok || !response.body || !response.headers.get('content-type')?.includes('text/html')) {
    await response.body?.cancel();
    return null;
  }

  const decoder = new TextDecoder();
  let size = 0;
  let html = '';
  for await (const chunk of response.body) {
    size += chunk.byteLength;
    if (size > MAX_PAGE_BYTES) return null;
    html += decoder.decode(chunk, { stream: true });
  }
  return findPglLiveVideo(html + decoder.decode());
}

export function createPglLiveResolver(fetchPage = fetch) {
  let result = null;
  let expires = 0;
  let pending;
  return async function resolvePglLive() {
    if (Date.now() < expires) return result;
    pending ??= fetchPglVideo(fetchPage).catch(() => null).then(id => {
      result = id;
      expires = Date.now() + (id ? FOUND_TTL : UNAVAILABLE_TTL);
      pending = undefined;
      return id;
    });
    return pending;
  };
}

export const resolvePglLive = createPglLiveResolver();
