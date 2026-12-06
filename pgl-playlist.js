(function () {
  'use strict';

  const VIDEO_ID = /^[A-Za-z0-9_-]{11}$/;
  const STREAM_A = /^\s*\[A\].*\bPGL\s+(?:CS2\s+)?Major\b/i;
  const MAX_CANDIDATES = 5;
  const TOTAL_TIMEOUT = 16_000;

  async function waitFor(read, until, signal) {
    while (!signal?.aborted && performance.now() < until) {
      const value = read();
      if (value) return value;
      await new Promise(resolve => setTimeout(resolve, 150));
    }
    return null;
  }

  // Call once for a dedicated, muted playlist iframe after the YouTube READY event.
  // The caller should destroy that iframe and show the returned ID in a single-video player.
  window.selectPglLiveFromPlaylist = async function (player, { signal } = {}) {
    if (signal?.aborted) return null;
    const until = performance.now() + TOTAL_TIMEOUT;
    try {
      player.mute();
      const ids = await waitFor(() => {
        const playlist = player.getPlaylist();
        return Array.isArray(playlist) && playlist.length ? playlist : null;
      }, Math.min(until, performance.now() + 3500), signal);
      if (!ids) return null;

      for (const id of new Set(ids.slice(0, MAX_CANDIDATES))) {
        if (signal?.aborted || performance.now() >= until) return null;
        if (!VIDEO_ID.test(id)) continue;
        player.cueVideoById(id);
        const candidate = await waitFor(() => {
          // This metadata is exposed by the web player. Missing fields fail closed.
          const data = player.getVideoData?.();
          return player.getPlayerState() === 5 && data?.video_id === id && data.title ? data : null;
        }, Math.min(until, performance.now() + 2200), signal);
        if (!candidate || !STREAM_A.test(candidate.title) || signal?.aborted) continue;

        // The cued video does not report isLive until playback starts.
        player.mute();
        player.playVideo();
        const playing = await waitFor(() => {
          const data = player.getVideoData?.();
          return player.getPlayerState() === 1 && data?.video_id === id &&
            STREAM_A.test(data.title) && player.getDuration() > 0 ? data : null;
        }, Math.min(until, performance.now() + 6500), signal);
        player.pauseVideo();
        if (playing?.isLive === true && !signal?.aborted) return id;
      }
      return null;
    } catch {
      return null;
    } finally {
      try {
        player.pauseVideo();
      } catch {
        // The caller can destroy the player while cancelling discovery.
      }
    }
  };
})();
