(() => {
  'use strict';
  const canvas = document.querySelector('#game');
  // The same raw-input request is used for entry and every return from a modal.
  window.cinemaPointerLock = element => element.requestPointerLock({unadjustedMovement:true});
  const stage = document.querySelector('#stage');
  const failure = document.querySelector('#failure');
  function fail(message) {
    failure.hidden = false;
    failure.textContent = message;
  }
  let renderer;
  try {
    renderer = new THREE.WebGLRenderer({
      canvas,
      alpha: true,
      antialias: true,
      powerPreference: 'high-performance',
    });
  } catch (error) {
    fail('无法启动 3D 画面。请在 Edge 或 Chrome 中启用图形加速后刷新。');
    return;
  }
  const plan = window.CINEMA_PLAN;
  const spectatorScale = plan.spectatorScale;
  const { bounds } = plan;
  const scene = new THREE.Scene();
  const gl = renderer.getContext();
  const maxBufferSide = gl.getParameter(gl.MAX_RENDERBUFFER_SIZE);
  const maxViewport = gl.getParameter(gl.MAX_VIEWPORT_DIMS);
  const maxPixels = 3840 * 2160;
  renderer.shadowMap.enabled = true;
  renderer.shadowMap.type = THREE.PCFSoftShadowMap;
  renderer.toneMapping = THREE.ACESFilmicToneMapping;
  renderer.toneMappingExposure = 0.88;
  scene.add(new THREE.HemisphereLight(0xa0b4ce, 0x523d42, 0.28));
  // Light faces the audience from the screen. 3-zone spill lights dynamically track broadcast color
  // while keeping the cinema authentically dark and immersive.
  const keyLight = new THREE.DirectionalLight(0xc4d6ec, 0.32);
  const screenCenter = plan.screen;
  keyLight.position.set(screenCenter.x - 2, screenCenter.y + 2, screenCenter.z - 1);
  keyLight.target.position.set(0, 1.4, 9.5);
  const screenSpill = new THREE.PointLight(0xd0e0f5, 40, 26, 2);
  screenSpill.position.set(screenCenter.x, screenCenter.y - 0.2, screenCenter.z + 0.65);
  scene.add(screenSpill);
  const screenSpillLeft = new THREE.PointLight(0xbad2f0, 16, 20, 2);
  screenSpillLeft.position.set(screenCenter.x - screenCenter.width * 0.34, screenCenter.y - 0.7, screenCenter.z + 1.15);
  scene.add(screenSpillLeft);
  const screenSpillRight = new THREE.PointLight(0xbad2f0, 16, 20, 2);
  screenSpillRight.position.set(screenCenter.x + screenCenter.width * 0.34, screenCenter.y - 0.7, screenCenter.z + 1.15);
  scene.add(screenSpillRight);
  // Subtle low rear bounce preserves seat silhouettes without washing out dark cinema atmosphere.
  const rearBounce = new THREE.DirectionalLight(0xffd2ab, 0.24);
  rearBounce.position.set(-8, 7.5, bounds.maxZ);
  scene.add(rearBounce);
  scene.add(keyLight.target);
  keyLight.castShadow = true;
  keyLight.shadow.mapSize.set(2048, 2048);
  keyLight.shadow.radius = 2.5;
  Object.assign(keyLight.shadow.camera, { left: -14, right: 14, top: 13, bottom: -13, near: 0.5, far: 30 });
  keyLight.shadow.camera.updateProjectionMatrix();
  keyLight.shadow.normalBias = 0.022;
  keyLight.shadow.bias = -0.00018;
  scene.add(keyLight);
  window.cinemaVisuals.setQuality(window.cinemaSettings.get().visuals.material);
  const { seats, screen, floorHeight, projectorBeam, dustMotes, stageReflection, updateSeatDrinks } = buildLounge(scene);
  // Capture a dim indoor PMREM reflection probe of the real auditorium (zero runtime GPU cost).
  {
    const prevScreenColor = screen.material.color.clone();
    const prevBeamVis = projectorBeam.visible;
    const prevDustVis = dustMotes.visible;
    screen.material.color.set(0x6484aa);
    projectorBeam.visible = false;
    dustMotes.visible = false;
    const cubeRT = new THREE.WebGLCubeRenderTarget(256, {
      type: THREE.HalfFloatType,
      generateMipmaps: true,
      minFilter: THREE.LinearMipmapLinearFilter
    });
    const cubeCam = new THREE.CubeCamera(0.25, 38, cubeRT);
    cubeCam.position.set(0, 3.2, 8.2);
    cubeCam.update(renderer, scene);
    const pmrem = new THREE.PMREMGenerator(renderer);
    const indoorReflection = pmrem.fromCubemap(cubeRT.texture);
    scene.environment = indoorReflection.texture;
    pmrem.dispose();
    cubeRT.dispose();
    screen.material.color.copy(prevScreenColor);
    projectorBeam.visible = prevBeamVis;
    dustMotes.visible = prevDustVis;
  }
  const avatar = createAvatar();
  avatar.setGear(window.ticketInventory.gear());
  window.addEventListener('cinemagearchange', ({detail}) => avatar.setGear(detail));
  scene.add(avatar.root);
  const camera = new THREE.PerspectiveCamera(44, 1, 0.045*spectatorScale, 85);
  scene.add(camera);
  const fpPropRoot = new THREE.Group();
  camera.add(fpPropRoot);
  const fpPropCache = new Map();
  let fpPropId = '', fpPropView = null, fpPropRaised = 0;
  function selectFpProp(id) {
    const next = (id === 'artboard' || id === 'lightboard' || id === 'flashlight' || id === 'binoculars') ? id : '';
    if (next === fpPropId) return;
    if (fpPropView) {
      fpPropView.updateLight?.(0, 0, true);
      fpPropView.root.visible = false;
    }
    fpPropId = next;
    fpPropRaised = 0;
    if (next) {
      if (!fpPropCache.has(next)) {
        const created = window.spectatorProps.create(next, window.cinemaPropEditor?.getDesign() || {});
        avatar.mountPropHands(next, created.root);
        fpPropRoot.add(created.root);
        fpPropCache.set(next, created);
      }
      fpPropView = fpPropCache.get(next);
      fpPropView.root.visible = true;
    } else {
      fpPropView = null;
    }
  }
  function updateFirstPersonProp(dt, active, item, raised) {
    if (!active) {
      fpPropRoot.visible = false;
      fpPropView?.updateLight?.(clock, 0, true);
      return;
    }
    selectFpProp(item);
    if (!fpPropView) {
      fpPropRoot.visible = false;
      return;
    }
    fpPropRoot.visible = true;
    fpPropRaised = fpPropId === 'flashlight' ? Number(Boolean(raised))
      : lerp(fpPropRaised, Number(Boolean(raised)), ease(14, dt));
    const breath = feelEnabled() ? Math.sin(clock * 2.1) * 0.0018 : 0;
    if (fpPropId === 'flashlight') {
      fpPropRoot.scale.setScalar(0.42);
      fpPropRoot.position.set(0.18, -0.15 + breath, -0.34);
      fpPropRoot.rotation.set(0.03, Math.PI + 0.08, 0, 'YXZ');
      fpPropView.root.visible = true;
      fpPropView.updateLight?.(clock, fpPropRaised, true);
    } else if (fpPropId === 'binoculars') {
      fpPropRoot.scale.setScalar(0.56);
      fpPropRoot.position.set(0, lerp(-0.18, -0.02, fpPropRaised) + breath, lerp(-0.34, -0.19, fpPropRaised));
      fpPropRoot.rotation.set(0, Math.PI, 0, 'YXZ');
      fpPropView.root.visible = fpPropRaised <= 0.62;
    } else {
      fpPropRoot.scale.setScalar(0.42);
      fpPropRoot.position.set(0, lerp(-0.22, -0.06, fpPropRaised) + breath, lerp(-0.46, -0.40, fpPropRaised));
      const waveRot = feelEnabled() ? Math.sin(clock * 4.2) * 0.04 * fpPropRaised : 0;
      fpPropRoot.rotation.set(lerp(-0.14, 0.04, fpPropRaised), 0, waveRot, 'YXZ');
      fpPropView.root.visible = true;
      fpPropView.updateLight?.(clock, fpPropRaised, true);
    }
  }
  const postFx = window.cinemaVisuals.createPostProcess(renderer, scene, camera);
  const lightboardLights = [0, 1].map(() => {
    const l = new THREE.PointLight(0xffffff, 0, 2.8, 2);
    scene.add(l);
    return l;
  });
  // Shared realistic LED flashlight gobo texture (bright central hotspot + smooth outer optics spill).
  const flashlightGobo = (() => {
    const c = document.createElement('canvas');
    c.width = c.height = 128;
    const g = c.getContext('2d');
    const grad = g.createRadialGradient(64, 64, 4, 64, 64, 62);
    grad.addColorStop(0.00, 'rgba(255,252,242,1.0)');
    grad.addColorStop(0.38, 'rgba(255,246,225,0.96)');
    grad.addColorStop(0.66, 'rgba(255,238,205,0.68)');
    grad.addColorStop(0.88, 'rgba(255,228,185,0.38)');
    grad.addColorStop(1.00, 'rgba(0,0,0,0.0)');
    g.fillStyle = grad;
    g.fillRect(0, 0, 128, 128);
    const tex = new THREE.CanvasTexture(c);
    tex.colorSpace = THREE.SRGBColorSpace;
    return tex;
  })();
  // Pool of 3 real SpotLights so both local player and peers see flashlight illumination across the hall.
  const flashlightPool = [0, 1, 2].map(() => {
    const spot = new THREE.SpotLight(0xfff3da, 0, 36, 0.48, 0.62, 1.2);
    spot.map = flashlightGobo;
    scene.add(spot);
    scene.add(spot.target);
    return spot;
  });
  const flashOrigin = new THREE.Vector3();
  const flashDir = new THREE.Vector3();
  const flashCamDir = new THREE.Vector3();
  const propLightPos = new THREE.Vector3();
  const occupiedDrinkSeats = new Set();
  let nextDrinkSync = 0;
  const baseScreenTint = new THREE.Color(0xc8daf0);
  const targetLeftColor = new THREE.Color(0xbad2f0);
  const targetCenterColor = new THREE.Color(0xd0e0f5);
  const targetRightColor = new THREE.Color(0xbad2f0);
  const targetKeyColor = new THREE.Color(0xc4d6ec);
  const targetBeamColor = new THREE.Color(0xc4d8f2);
  let atmosphereMode = window.cinemaSettings.get().visuals.atmosphere || 'cinematic';
  function updateDynamicAtmosphere(dt, now) {
    const enabled = atmosphereMode !== 'off';
    const highMat = (lastVisuals?.material || 'medium') !== 'low';
    postFx.setTime(clock);
    if (projectorBeam) {
      projectorBeam.visible = enabled;
      if (enabled) projectorBeam.material.uniforms.uTime.value = clock;
    }
    if (dustMotes) {
      dustMotes.visible = enabled;
      if (enabled) dustMotes.material.uniforms.uTime.value = clock;
    }
    const sample = enabled ? broadcast.sampleScreenLight?.(now) : null;
    const blend = 1 - Math.exp(-5.5 * Math.max(dt, 0.004));
    if (sample) {
      targetLeftColor.setRGB(sample.left[0], sample.left[1], sample.left[2]);
      targetCenterColor.setRGB(sample.center[0], sample.center[1], sample.center[2]);
      targetRightColor.setRGB(sample.right[0], sample.right[1], sample.right[2]);
      targetKeyColor.copy(baseScreenTint).lerp(targetCenterColor, 0.45);
      targetBeamColor.copy(baseScreenTint).lerp(targetCenterColor, 0.65);
      const gain = 0.48 + 0.78 * sample.luma;
      screenSpill.intensity = lerp(screenSpill.intensity, 38 * gain, blend);
      screenSpillLeft.intensity = lerp(screenSpillLeft.intensity, 17 * gain, blend);
      screenSpillRight.intensity = lerp(screenSpillRight.intensity, 17 * gain, blend);
      if (projectorBeam) {
        projectorBeam.material.uniforms.uOpacity.value = lerp(projectorBeam.material.uniforms.uOpacity.value, 0.040 + 0.034 * sample.luma, blend);
      }
      if (dustMotes) {
        dustMotes.material.uniforms.uOpacity.value = lerp(dustMotes.material.uniforms.uOpacity.value, 0.28 + 0.24 * sample.luma, blend);
      }
    } else {
      const pulse = enabled ? 1 + 0.03 * Math.sin(clock * 0.9) : 1;
      targetLeftColor.set(0xbad2f0);
      targetCenterColor.set(0xd0e0f5);
      targetRightColor.set(0xbad2f0);
      targetKeyColor.set(0xc4d6ec);
      targetBeamColor.set(0xc4d8f2);
      screenSpill.intensity = lerp(screenSpill.intensity, 38 * pulse, blend);
      screenSpillLeft.intensity = lerp(screenSpillLeft.intensity, 16 * pulse, blend);
      screenSpillRight.intensity = lerp(screenSpillRight.intensity, 16 * pulse, blend);
      if (projectorBeam) {
        projectorBeam.material.uniforms.uOpacity.value = lerp(projectorBeam.material.uniforms.uOpacity.value, 0.048, blend);
      }
      if (dustMotes) {
        dustMotes.material.uniforms.uOpacity.value = lerp(dustMotes.material.uniforms.uOpacity.value, 0.34, blend);
      }
    }
    screenSpill.color.lerp(targetCenterColor, blend);
    screenSpillLeft.color.lerp(targetLeftColor, blend);
    screenSpillRight.color.lerp(targetRightColor, blend);
    keyLight.color.lerp(targetKeyColor, blend);
    if (projectorBeam) projectorBeam.material.uniforms.uColor.value.lerp(targetBeamColor, blend);
    if (dustMotes) dustMotes.material.uniforms.uColor.value.lerp(targetBeamColor, blend);
    if (stageReflection) {
      stageReflection.setVideoTexture(enabled ? broadcast.getVideoTexture?.() : null);
      stageReflection.setColor(screenSpill.color);
      stageReflection.setStrength(enabled && highMat ? 0.62 : 0.0);
    }
    // Dynamic local point lights for up to 2 nearest raised/held spectator lightboards.
    const activeBoards = [];
    if (enabled) {
      const checkBoard = (av, isSelf) => {
        if (isSelf && fpPropRoot.visible && fpPropId === 'lightboard' && fpPropView) {
          const color = fpPropView.getGlowColor?.();
          if (!color) return;
          camera.updateWorldMatrix(true, false);
          fpPropView.root.updateWorldMatrix(true, false);
          fpPropView.root.getWorldPosition(propLightPos);
          activeBoards.push({
            x: propLightPos.x, y: propLightPos.y, z: propLightPos.z,
            color, raised: fpPropRaised,
            distSq: 0
          });
          return;
        }
        const info = av?.getPropLight?.(propLightPos);
        if (!info) return;
        activeBoards.push({
          x: propLightPos.x, y: propLightPos.y, z: propLightPos.z,
          color: info.color, raised: info.raised,
          distSq: propLightPos.distanceToSquared(camera.position)
        });
      };
      checkBoard(avatar, true);
      for (const [, peerAvatar] of room.avatars()) checkBoard(peerAvatar, false);
      activeBoards.sort((a, b) => a.distSq - b.distSq);
    }
    for (let i = 0; i < lightboardLights.length; i++) {
      const l = lightboardLights[i], b = activeBoards[i];
      if (!b) {
        l.intensity = lerp(l.intensity, 0, blend);
        continue;
      }
      l.position.set(b.x, b.y, b.z);
      l.color.set(b.color);
      l.intensity = lerp(l.intensity, 1.45 + 1.35 * b.raised, blend);
    }
    // Dynamic SpotLights for active flashlights (self + all remote peers in room).
    const activeFlashes = [];
    const checkFlash = (av, isSelf) => {
      if (isSelf && fpPropRoot.visible && fpPropId === 'flashlight' && fpPropView?.getBeamWorld) {
        if (!flashlightOn) return;
        camera.updateWorldMatrix(true, false);
        fpPropView.root.updateWorldMatrix(true, false);
        fpPropView.getBeamWorld(flashOrigin, flashDir);
        camera.getWorldDirection(flashCamDir);
        activeFlashes.push({
          ox: flashOrigin.x, oy: flashOrigin.y, oz: flashOrigin.z,
          dx: flashCamDir.x, dy: flashCamDir.y, dz: flashCamDir.z,
          distSq: -1
        });
        return;
      }
      const info = av?.getFlashlightBeam?.(flashOrigin, flashDir);
      if (!info) return;
      if (isSelf && (view === 'first' || (view === 'follow' && phase === 'sit'))) {
        camera.getWorldDirection(flashCamDir);
        flashDir.copy(flashCamDir);
      }
      activeFlashes.push({
        ox: flashOrigin.x, oy: flashOrigin.y, oz: flashOrigin.z,
        dx: flashDir.x, dy: flashDir.y, dz: flashDir.z,
        distSq: isSelf ? -1 : flashOrigin.distanceToSquared(camera.position)
      });
    };
    checkFlash(avatar, true);
    for (const [, peerAvatar] of room.avatars()) checkFlash(peerAvatar, false);
    activeFlashes.sort((a, b) => a.distSq - b.distSq);
    const flashBlend = 1 - Math.exp(-22 * Math.max(dt, 0.004));
    for (let i = 0; i < flashlightPool.length; i++) {
      const spot = flashlightPool[i], f = activeFlashes[i];
      if (!f) {
        spot.intensity = lerp(spot.intensity, 0, flashBlend);
        continue;
      }
      spot.position.set(f.ox, f.oy, f.oz);
      spot.target.position.set(f.ox + f.dx * 12, f.oy + f.dy * 12, f.oz + f.dz * 12);
      spot.target.updateMatrixWorld();
      spot.intensity = lerp(spot.intensity, 42, flashBlend);
    }
    // Sync cupholder cold drinks for occupied seats (~4 Hz).
    if (updateSeatDrinks && now >= nextDrinkSync) {
      nextDrinkSync = now + 250;
      occupiedDrinkSeats.clear();
      if (seat && (phase === 'sit' || phase === 'lower')) occupiedDrinkSeats.add(seat.label);
      if (room.online) {
        for (const s of seats) if (room.occupiedByOther(s.label)) occupiedDrinkSeats.add(s.label);
      }
      updateSeatDrinks(occupiedDrinkSeats);
    }
  }
  const handTicket = createTicketProp({auditoriumLighting:true});
  avatar.ticketSocket.add(handTicket.mesh);
  const eyeTicket = handTicket.cloneView({overlay:true});
  eyeTicket.renderOrder = 100;
  eyeTicket.position.z = -.37;
  eyeTicket.rotation.set(-0.20, -0.18, -0.12);
  eyeTicket.visible = false;
  avatar.mountTicketHand(eyeTicket);
  camera.add(eyeTicket);
  const frame = document.querySelector('#huya-frame');
  const broadcast = createBroadcastSurface({ screen, camera, renderer, stage, canvas, frame });
  const surfacePings = createSurfacePings({scene, surfaces:screen.parent, camera, canvas, broadcast,
    *avatars() { yield [room.selfId || 'preview', avatar]; yield* room.avatars(); }
  });
  const broadcastLayer = document.querySelector('#broadcast-layer');
  const watchButton = document.querySelector('#watch-toggle');
  const watchExitHint = document.querySelector('#watch-exit-hint');
  const watchVolume = document.querySelector('#watch-volume');
  let watchVolumeTimer;
  function showWatchVolume(value) {
    if (!watchVolume) return;
    watchVolume.querySelector('span').textContent=value+'%';
    watchVolume.dataset.muted=String(value===0);
    watchVolume.hidden=false;
    clearTimeout(watchVolumeTimer);
    watchVolumeTimer=setTimeout(()=>{watchVolume.hidden=true;},1500);
  }
  let focused = false,
    resumePointer = false;
  let watchFullscreen = false;
  let watchIdleTimer;
  let watchBarTimer;
  let pointerOverWatchBar = false;
  const watchHoverZone = document.querySelector('#watch-hover-zone');
  const watchHoverExit = document.querySelector('#watch-hover-exit');
  const watchBarParts = [document.querySelector('#watch-tools'), document.querySelector('#cinema-hud'), document.querySelector('.actions')];
  function showWindowWatchBar() {
    if (!focused || watchFullscreen) return;
    clearTimeout(watchBarTimer);
    watchBarTimer = undefined;
    stage.classList.remove('watch-bar-hidden');
  }
  function scheduleWindowWatchBar() {
    if (!focused || watchFullscreen || watchBarTimer) return;
    watchBarTimer = setTimeout(() => {
      watchBarTimer = undefined;
      if (!focused || watchFullscreen) return;
      if (pointerOverWatchBar ||
          document.querySelector('#hud-room[aria-expanded="true"]') ||
          document.querySelector('dialog[open]')) return;
      stage.classList.add('watch-bar-hidden');
    }, 3000);
  }
  for (const part of [watchHoverZone, ...watchBarParts]) {
    part?.addEventListener('pointerenter', () => { pointerOverWatchBar = true; showWindowWatchBar(); });
    part?.addEventListener('pointerleave', () => { pointerOverWatchBar = false; scheduleWindowWatchBar(); });
    part?.addEventListener('focusin', showWindowWatchBar);
    part?.addEventListener('focusout', scheduleWindowWatchBar);
  }
  watchHoverExit?.addEventListener('pointerenter', () => {
    pointerOverWatchBar = false;
    scheduleWindowWatchBar();
  });
  let watchMicTimer;
  function clearWatchMicFeedback() {
    clearTimeout(watchMicTimer);
    stage.classList.remove('watch-mic-feedback');
  }
  function showWatchMicFeedback() {
    if (!focused) return;
    clearTimeout(watchMicTimer);
    stage.classList.add('watch-mic-feedback');
    watchMicTimer = setTimeout(clearWatchMicFeedback, 3000);
  }
  function wakeFullscreenWatch() {
    if (!watchFullscreen) return;
    clearTimeout(watchIdleTimer);
    stage.classList.remove('watch-idle');
    watchIdleTimer = setTimeout(() => stage.classList.add('watch-idle'), 3000);
  }
  function syncFullscreenWatch() {
    const fullscreen = focused && document.fullscreenElement === stage;
    frame.tabIndex = focused && !fullscreen ? 0 : -1;
    if (fullscreen === watchFullscreen) return;
    watchFullscreen = fullscreen;
    clearTimeout(watchBarTimer);
    watchBarTimer = undefined;
    stage.classList.remove('watch-bar-hidden');
    pointerOverWatchBar = false;
    if (fullscreen) {
      wakeFullscreenWatch();
      watchExitHint?.focus({ preventScroll: true });
    } else {
      clearTimeout(watchIdleTimer);
      stage.classList.remove('watch-idle');
      if (focused && !document.querySelector('dialog[open]')) watchButton.focus({ preventScroll: true });
      if (focused) scheduleWindowWatchBar();
    }
  }
  function toggleWatch() {
    releaseInputs();
    room.voice.setPtt(false);
    clearWatchMicFeedback();
    focused = !focused;
    stage.classList.toggle('focused', focused);
    clearTimeout(watchBarTimer);
    watchBarTimer = undefined;
    stage.classList.remove('watch-bar-hidden');
    pointerOverWatchBar = false;
    watchButton.setAttribute('aria-pressed', String(focused));
    watchButton.lastElementChild.textContent = focused ? '返回影院' : '放大观赛';
    syncFullscreenWatch();
    broadcast.render(focused);
    if (focused) {
      resumePointer = document.pointerLockElement === canvas;
      if (resumePointer) document.exitPointerLock();
      if (!watchFullscreen || !watchExitHint) watchButton.focus({ preventScroll: true });
    } else {
      clearTimeout(watchVolumeTimer);
      if (watchVolume) watchVolume.hidden=true;
      canvas.focus({ preventScroll: true });
      if (resumePointer && document.fullscreenElement === stage) {
        try {
          Promise.resolve(window.cinemaPointerLock(canvas)).catch(() => notifyMode('点击画面继续鼠标环视。'));
        } catch {
          notifyMode('点击画面继续鼠标环视。');
        }
      }
      resumePointer = false;
    }
    if (focused && !watchFullscreen) scheduleWindowWatchBar();
    restartFrameLoop();
  }
  watchButton.addEventListener('click', toggleWatch);
  watchExitHint?.addEventListener('click', toggleWatch);
  stage.addEventListener('pointermove', wakeFullscreenWatch);
  stage.addEventListener('pointerdown', e => { if (e.button!==1 || keyFor('ping')!=='MouseMiddle') wakeFullscreenWatch(); });
  document.addEventListener('fullscreenchange', syncFullscreenWatch);
  document.querySelector('#retry-stream').addEventListener('click', () => {
    frame.src = frame.src;
  });
  const { clamp, lerp, smoothstep } = THREE.MathUtils;
  const point = (x, z) => new THREE.Vector2(x, z);
  const layout = createSeatNavigation(plan);
  const pos = layout.spawn.clone();
  const motion = CinemaMovement.create(spectatorScale);
  let yaw = Math.PI,
    aimYaw = yaw,
    turn = 0,
    stride = 0,
    headTurn = 0,
    keyboardGlance = 0,
    stopPulse = 0,
    brakePulse = 0;
  let camRoll = 0,
    landPitch = 0,
    landPitchVel = 0,
    speedFov = 0,
    landSquash = 0;
  let lastVelX = 0,
    lastVelZ = 0,
    lastStrideStep = 0;
  const reducedMotion = window.matchMedia?.('(prefers-reduced-motion: reduce)');
  const feelEnabled = () => !(reducedMotion && reducedMotion.matches);
  const moveAudio = (() => {
    let ctx = null, noise = null;
    function sfxScale() {
      const value = window.cinemaSettings?.get().sfxVolume;
      return Math.max(0, Math.min(1, (Number.isFinite(value) ? value : 10) / 100));
    }
    function ready() {
      if (sfxScale() <= 0 || window.cinemaSettings?.get().deafened) return null;
      const AudioCtor = window.AudioContext || window.webkitAudioContext;
      if (!AudioCtor) return null;
      if (!ctx) {
        try { ctx = new AudioCtor(); } catch { return null; }
      }
      if (ctx.state === 'suspended') ctx.resume().catch(() => {});
      if (ctx.state !== 'running') return null;
      if (!noise) {
        noise = ctx.createBuffer(1, Math.floor(ctx.sampleRate * 0.22), ctx.sampleRate);
        const ch = noise.getChannelData(0);
        for (let i = 0; i < ch.length; i++) ch[i] = Math.random() * 2 - 1;
      }
      return ctx;
    }
    return {
      footstep({ sprint, crouch, side }) {
        const audio = ready();
        if (!audio) return;
        const t = audio.currentTime;
        const dur = crouch ? 0.045 : 0.055;
        const src = audio.createBufferSource();
        src.buffer = noise;
        const filter = audio.createBiquadFilter();
        filter.type = 'lowpass';
        filter.frequency.value = (crouch ? 240 : sprint ? 420 : 340) * (side ? 1.06 : 0.94);
        const g = audio.createGain();
        const peak = Math.max(0.0002, (crouch ? 0.028 : sprint ? 0.085 : 0.055) * sfxScale());
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(peak, t + 0.008);
        g.gain.exponentialRampToValueAtTime(0.0001, t + dur);
        src.connect(filter).connect(g).connect(audio.destination);
        src.start(t);
        src.stop(t + dur + 0.01);
      },
      takeoff() {
        const audio = ready();
        if (!audio) return;
        const t = audio.currentTime;
        const osc = audio.createOscillator();
        const g = audio.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(135, t);
        osc.frequency.exponentialRampToValueAtTime(240, t + 0.065);
        g.gain.setValueAtTime(0.0001, t);
        g.gain.exponentialRampToValueAtTime(Math.max(0.0002, 0.042 * sfxScale()), t + 0.012);
        g.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
        osc.connect(g).connect(audio.destination);
        osc.start(t);
        osc.stop(t + 0.075);
      },
      land(impact) {
        const audio = ready();
        if (!audio) return;
        const t = audio.currentTime;
        const amp = Math.max(0.0002, (0.045 + 0.095 * clamp(impact, 0, 1)) * sfxScale());
        const osc = audio.createOscillator();
        const og = audio.createGain();
        osc.type = 'sine';
        osc.frequency.setValueAtTime(105, t);
        osc.frequency.exponentialRampToValueAtTime(42, t + 0.09);
        og.gain.setValueAtTime(0.0001, t);
        og.gain.exponentialRampToValueAtTime(amp, t + 0.009);
        og.gain.exponentialRampToValueAtTime(0.0001, t + 0.095);
        osc.connect(og).connect(audio.destination);
        osc.start(t);
        osc.stop(t + 0.1);
        const src = audio.createBufferSource();
        src.buffer = noise;
        const lp = audio.createBiquadFilter();
        lp.type = 'lowpass';
        lp.frequency.value = 260 + 180 * impact;
        const ng = audio.createGain();
        ng.gain.setValueAtTime(0.0001, t);
        ng.gain.exponentialRampToValueAtTime(Math.max(0.0002, amp * 0.65), t + 0.008);
        ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.08);
        src.connect(lp).connect(ng).connect(audio.destination);
        src.start(t);
        src.stop(t + 0.085);
      },
    };
  })();
  let clock = 0,
    cheerTime = -1,
    seat = null,
    sitBlend = 0,
    phase = 'free';
  let previousSpeed = 0;
  let propRaised = false;
  let flashlightOn = false;
  let binoZoom = 0;
  const binoOverlay = document.getElementById('binocular-overlay');
  const heldItem = () => window.ticketInventory?.heldItem?.() || '';
  let ticketAction = 'idle', inspectBlend = 0, heldTicketButtons = 0;
  function setTicketAction(action) {
    ticketAction = action;
    if (ticketAction === 'inspect' && view !== 'first' && !(view === 'follow' && phase === 'sit')) {
      firstYaw = yaw;
      firstPitch = 0;
      if (phase === 'sit') faceScreen();
    }
  }
  function releaseTicketButtons(buttons = 0) {
    const remaining = heldTicketButtons & buttons;
    if (remaining === heldTicketButtons) return; // Automatic admission display has no held buttons.
    heldTicketButtons = remaining;
    setTicketAction(remaining & 1 ? 'inspect' : remaining & 2 ? 'show' : 'idle');
  }
  window.addEventListener('ticketinventorychange', ({detail}) => {
    if (!detail.held) { heldTicketButtons = 0; ticketAction = 'idle'; inspectBlend = 0; }
    if (detail.item !== propRaised) propRaised = false;
    if (detail.item !== 'flashlight') flashlightOn = false;
  });
  let crouchWanted = false,
    crouch = 0,
    speech = 0,
    jumpTime = -1,
    jumpHeight = 0;
  function jump() {
    if (phase === 'free') motion.queueJump();
  }
  const micLevel = createMouthInput(document.querySelector('#mic-mouth'), notifyMode);
  const crouchButton = document.querySelector('#crouch');
  function toggleCrouch() {
    if (phase === 'free') crouchWanted = !crouchWanted;
  }
  crouchButton.addEventListener('click', toggleCrouch);
  const seatApproach = layout.approach,
    seatHipOffset = 0.11*spectatorScale,
    sitSeconds = 0.52,
    getUpSeconds = 0.38;
  const keys = new Set();
  const touchKeys = new Map();
  function isHeld(code) {
    if (keys.has(code) || (code === 'ControlLeft' && keys.has('ControlRight'))) return true;
    for (const key of touchKeys.values()) if (key === code) return true;
    return false;
  }
  const active = isHeld;
  const defaults = {forward:'KeyW', back:'KeyS', left:'KeyA', right:'KeyD', turnLeft:'KeyQ', turnRight:'KeyE', seat:'KeyF', camera:'KeyC', crouch:'ControlLeft', jump:'Space', cheer:'KeyH', talk:'KeyV', watch:'KeyG', sprint:'ShiftLeft'};
  const keyFor = action => window.cinemaSettings?.key(action) || defaults[action];
  const actionHeld = action => active(keyFor(action));
  const shortest = (a, b) => Math.atan2(Math.sin(b - a), Math.cos(b - a));
  const ease = (k, dt) => 1 - Math.exp(-k * dt);
  const seatName = (s) => s.label;
  let waitingForSeat = false;
  let admissionEpoch = 0;
  const aim = new THREE.Vector3();
  function seatUnderAim() {
    camera.getWorldDirection(aim);
    return layout.sightedSeat(pos, camera.position, aim);
  }
  function occupy(other, seatView = false) {
    releaseInputs();
    motion.reset();
    camRoll = landPitch = landPitchVel = speedFov = landSquash = brakePulse = 0;
    lastVelX = lastVelZ = followStepOffset = bodyStepOffset = 0;
    jumpTime = -1;
    jumpHeight = 0;
    seat = other;
    phase = 'sit';
    sitBlend = 1;
    crouchWanted = false;
    yaw = aimYaw = seat.yaw;
    pos.copy(layout.anchor(seat, seatHipOffset));
    bodyGround = floorHeight(pos.x, pos.y);
    panYaw = panPitch = 0;
    if (seatView) changeCamera('first');
    if (view === 'neighbor') setObserver(seat);
    if (view === 'first') faceScreen();
    updateCamera(0, true);
    updateHud(0);
  }
  async function toggleSeat() {
    if (jumpTime >= 0 || waitingForSeat || room.joining) return;
    if (phase === 'sit' || phase === 'lower') {
      phase = 'rise';
      return;
    }
    if (phase !== 'free') return;
    const target = seatUnderAim();
    if (!target || room.occupiedByOther(target.label)) return;
    const epoch = admissionEpoch;
    waitingForSeat = true;
    try {
      if (!await room.claim(target.label) || epoch !== admissionEpoch) return;
      if (phase !== 'free' || jumpTime >= 0 || Math.hypot(pos.x - target.x, pos.y - target.z) > 1.25) {
        room.claim(null);
        return;
      }
      releaseInputs();
      seat = target;
      crouchWanted = false;
      pos.copy(layout.anchor(seat, seatHipOffset));
      yaw = aimYaw = seat.yaw;
      if (view === 'neighbor') setObserver(seat);
      if (view === 'first') faceScreen();
      phase = 'lower';
    } finally { waitingForSeat = false; }
  }
  function cheer() {
    if (cheerTime < 0) {
      cheerTime = 0;
    }
  }
  function moveFree(dx, dz, clearance, airborne) {
    return layout.move(pos, dx, dz, clearance, airborne);
  }
  let view = 'wide',
    orbit = 0.08,
    radius = 3.7,
    elevation = 0.22;
  let openingOverview = true;
  let panYaw = 0,
    panPitch = 0;
  let firstYaw = yaw,
    firstPitch = 0;
  const eyeLocal = new THREE.Vector3(),
    gazeDirection = new THREE.Vector3();
  function faceScreen() {
    const dx = screen.position.x - pos.x,
      dz = screen.position.z - pos.y;
    firstYaw = Math.atan2(dx, dz);
    firstPitch = Math.atan2(screen.position.y - (seat.baseY + avatar.seatedEyeHeight), Math.hypot(dx, dz));
  }
  let observer = null,
    camHeading = orbit,
    transitioning = false;
  const goal = new THREE.Vector3(),
    lookGoal = new THREE.Vector3(),
    look = new THREE.Vector3();
  let firstGround = 0, firstStepOffset = 0, firstEyeHeight = 0, wasFirstPerson = false;
  let followGround = 0, followStepOffset = 0;
  let bodyGround = 0, bodyStepOffset = 0;
  const cameraButtons = [...document.querySelectorAll('[data-camera]')];
  const followButton = cameraButtons.find((b) => b.dataset.camera === 'follow');
  function setObserver(focus) {
    const candidates = seats.filter((s) => s.row === focus.row && s !== focus);
    candidates.sort((a, b) => Math.abs(a.x - focus.x) - Math.abs(b.x - focus.x) || b.x - a.x);
    observer = candidates.find(s => !room.occupiedByOther(s.label)) || candidates[0];
    camHeading = Math.atan2(observer.x - focus.x, observer.z - focus.z);
  }
  function changeCamera(next) {
    openingOverview = false;
    if (next === view) return;
    const directCut = next === 'first' || view === 'first';
    if (next === 'neighbor') {
      setObserver(seat || layout.nearest(pos));
    }
    view = next;
    if (next === 'first') {
      firstYaw = yaw;
      firstPitch = 0;
      if (phase === 'sit') faceScreen();
    }
    panYaw = panPitch = 0;
    transitioning = true;
    cameraButtons.forEach((b) => b.setAttribute('aria-pressed', String(b.dataset.camera === view)));
    if (directCut) updateCamera(0, true);
  }
  cameraButtons.forEach((b) => b.addEventListener('click', () => changeCamera(b.dataset.camera)));
  function cycleCamera() {
    const order = ['follow', 'first', 'neighbor', 'wide'];
    changeCamera(order[(order.indexOf(view) + 1) % order.length]);
  }
  function updateCamera(dt, snap = false) {
    const narrow = camera.aspect < 0.85;
    const seatEye = view === 'follow' && phase === 'sit';
    const firstPerson = view === 'first' || (ticketAction === 'inspect' && !seatEye);
    const fpSnap = snap || (firstPerson && !wasFirstPerson);
    // Keep the very same hovering hands, knees, feet and lower shell visible from inside.
    avatar.setFirstPerson(firstPerson || seatEye);
    const holding = !!window.ticketInventory?.isHeld();
    handTicket.mesh.visible = holding && (!(firstPerson || seatEye) || ticketAction === 'show');
    eyeTicket.visible = holding && (firstPerson || seatEye) && ticketAction !== 'show';
    if (firstPerson) {
      avatar.getCameraEyeLocal(eyeLocal);
      if (phase === 'sit') eyeLocal.y = avatar.seatedEyeHeight;
      const heightBlend = ease(18, dt);
      const stepBlend = ease(12, dt);
      firstEyeHeight = fpSnap ? eyeLocal.y : lerp(firstEyeHeight, eyeLocal.y, heightBlend);
      const ground = floorHeight(pos.x, pos.y);
      const rise = ground - firstGround;
      // Compensate for a discrete step up. Downward steps already fall through
      // the movement physics, which also supplies the full height of a jump.
      if (fpSnap) firstStepOffset = 0;
      else if (phase === 'free' && jumpTime < 0 && rise > .035) firstStepOffset -= rise;
      firstStepOffset *= 1 - stepBlend;
      firstGround = ground;
      // Looking down leans the viewpoint past the projecting mouth rim. From
      // here the outside of the shell, knee joints and shoes are in one frustum.
      const lean = smoothstep(-firstPitch, 0.12, 1.36);
      const nose = eyeLocal.z + (0.09 + 0.39 * lean)*spectatorScale;
      goal.set(
        pos.x + eyeLocal.x * Math.cos(firstYaw) + nose * Math.sin(firstYaw),
        ground + firstStepOffset + jumpHeight + firstEyeHeight + 0.06 * lean*spectatorScale,
        clamp(pos.y - eyeLocal.x * Math.sin(firstYaw) + nose * Math.cos(firstYaw), bounds.minZ + 0.15, bounds.maxZ - 0.15),
      );
      goal.x = clamp(goal.x, -plan.halfWidthAt(goal.z) + 0.12, plan.halfWidthAt(goal.z) - 0.12);
      if (Math.abs(goal.x - plan.screen.x) <= plan.screen.width / 2) goal.z = Math.max(goal.z, plan.screen.z + plan.screenDepth(goal.x - plan.screen.x) + .075);
      let lensFloor = floorHeight(goal.x, goal.z);
      if (goal.y - lensFloor < .24) {
        // A low lens can reach the riser before the player. Sample around the
        // lens to ease into and out of the clearance needed over a tread.
        for (const reach of [.035, .07, .105, .14]) {
          const nearby = Math.max(floorHeight(goal.x + reach, goal.z), floorHeight(goal.x - reach, goal.z),
            floorHeight(goal.x, goal.z + reach), floorHeight(goal.x, goal.z - reach));
          lensFloor = Math.max(lensFloor, nearby - .76 * reach);
        }
      }
      goal.y = Math.max(goal.y, lensFloor + 2 * camera.near);
      const pitchFx = phase === 'free' && Math.abs(firstPitch) < 1.25 && binoZoom < 0.15 ? clamp(landPitch, -0.06, 0.04) : 0;
      const effPitch = firstPitch + pitchFx;
      lookGoal.set(
        goal.x + Math.sin(firstYaw + keyboardGlance) * Math.cos(effPitch),
        goal.y + Math.sin(effPitch),
        goal.z + Math.cos(firstYaw + keyboardGlance) * Math.cos(effPitch),
      );
      camHeading = firstYaw + Math.PI;
    } else if (seatEye) {
      const forward = .06*spectatorScale;
      goal.set(pos.x+Math.sin(seat.yaw)*forward, avatar.seatedEyeHeight+seat.baseY, pos.y+Math.cos(seat.yaw)*forward);
      lookGoal.set(screen.position.x, screen.position.y - 0.07, screen.position.z);
      camHeading = Math.atan2(goal.x - lookGoal.x, goal.z - lookGoal.z);
    } else if (view === 'follow') {
      avatar.getEyeLocal(eyeLocal);
      const fGround = floorHeight(pos.x, pos.y);
      const fRise = fGround - followGround;
      if (snap) followStepOffset = 0;
      else if (phase === 'free' && jumpTime < 0 && fRise > .035) followStepOffset -= fRise;
      followStepOffset *= 1 - ease(12, dt);
      followGround = fGround;
      const distance = radius * spectatorScale * (narrow ? 1.2 : 1),
        flat = Math.cos(elevation) * distance;
      lookGoal.set(pos.x, fGround + followStepOffset + jumpHeight + eyeLocal.y - .18*spectatorScale, pos.y);
      goal.set(
        pos.x + Math.sin(orbit) * flat,
        lookGoal.y + Math.sin(elevation) * distance,
        pos.y + Math.cos(orbit) * flat,
      );
      // Keep the lens and its near plane within the four padded walls and ceiling.
      goal.z = clamp(goal.z, bounds.minZ + 0.36, bounds.maxZ - 0.36);
      if (Math.abs(goal.x - plan.screen.x) <= plan.screen.width / 2) goal.z = Math.max(goal.z, plan.screen.z + plan.screenDepth(goal.x - plan.screen.x) + .075);
      const edge = plan.halfWidthAt(goal.z) - 0.36;
      goal.x = clamp(goal.x, -edge, edge);
      const horizontal = Math.hypot(goal.x - pos.x, goal.z - pos.y);
      const minDistance=1.65*spectatorScale;
      const cornerLift = horizontal < minDistance ? Math.sqrt(minDistance ** 2 - horizontal ** 2) : -0.8;
      goal.y = clamp(Math.max(goal.y, lookGoal.y + cornerLift), floorHeight(goal.x,goal.z) + 0.55, plan.ceilingAt(goal.z) - 0.45);
      camHeading = horizontal > 0.28 ? Math.atan2(goal.x - pos.x, goal.z - pos.y) : orbit;
    } else if (view === 'neighbor') {
      avatar.getEyeLocal(eyeLocal);
      // Lean slightly forward and away within the adjacent chair so the hands
      // and head stay in view across the real 55 cm seat spacing.
      const neighborEye = layout.anchor(observer, 0.38);
      const leanSide = Math.sign(observer.x - pos.x) * 0.21;
      neighborEye.x -= Math.cos(observer.yaw) * leanSide;
      neighborEye.y += Math.sin(observer.yaw) * leanSide;
      goal.set(neighborEye.x, observer.baseY + avatar.seatedEyeHeight + .04*spectatorScale, neighborEye.y);
      lookGoal.set(pos.x, floorHeight(pos.x, pos.y) + jumpHeight + eyeLocal.y - .27*spectatorScale, pos.y);
      const dx = goal.x - pos.x,
        dz = goal.z - pos.y;
      if (dx * dx + dz * dz < 0.04) lookGoal.z -= 0.7;
      else camHeading = Math.atan2(dx, dz);
    } else {
      // Place the survey view just in front of the rear projection-booth soffit.
      const rear = bounds.maxZ - 2.55;
      goal.set(narrow ? 0 : plan.halfWidthAt(rear) * 0.4,
        Math.min(plan.ceilingAt(rear) - 0.65, floorHeight(0, rear) + 2.55), rear);
      lookGoal.set(0, screen.position.y - 1.0, screen.position.z + 2.2);
      camHeading = Math.atan2(goal.x - lookGoal.x, goal.z - lookGoal.z);
    }
    if (snap || firstPerson) {
      camera.position.copy(goal);
      look.copy(lookGoal);
    } else {
      camera.position.lerp(goal, ease(transitioning ? 9 : 15, dt));
      look.lerp(lookGoal, ease(15, dt));
      if (camera.position.distanceToSquared(goal) < 0.004) transitioning = false;
    }
    // Each seat uses the same viewing angle: the front row naturally sees a larger picture.
    const baseFov = firstPerson ? 79 : seatEye ? 73 : view === 'wide' ? (narrow ? 85 : 65) : view === 'neighbor' ? 88 : 45;
    const canZoom = firstPerson || seatEye;
    const wantedFov = canZoom ? lerp(baseFov + speedFov, 21, binoZoom) : baseFov + (view === 'follow' ? speedFov : 0);
    if (Math.abs(wantedFov - camera.fov) > 0.02) {
      camera.fov = fpSnap ? wantedFov : lerp(camera.fov, wantedFov, ease(13, dt));
      camera.updateProjectionMatrix();
    }
    if (binoOverlay) {
      const showBino = (firstPerson || seatEye) && binoZoom > 0.02 && !focused;
      binoOverlay.hidden = !showBino;
      if (showBino) binoOverlay.style.opacity = String(smoothstep(binoZoom, 0.06, 0.82));
    }
    if (eyeTicket.visible) {
      inspectBlend = lerp(inspectBlend, Number(ticketAction === 'inspect'), snap ? 1 : ease(17,dt));
      const halfHeight = -eyeTicket.position.z * Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
      const halfWidth = halfHeight * camera.aspect;
      const propScale = Math.min(1, halfWidth * 2.5);
      // Fit the printed face within the viewport, including narrow phone screens.
      const inspectScale = Math.min(halfWidth * 1.48 / .216, halfHeight * 1.18 / .096);
      eyeTicket.scale.setScalar(lerp(propScale, inspectScale, inspectBlend));
      eyeTicket.position.x = lerp(halfWidth * .91 - .13 * propScale, 0, inspectBlend) - camRoll * 0.12 * (1 - inspectBlend);
      const handDrop = stage.classList.contains('locked') ? .64 : (narrow ? .3 : .4);
      eyeTicket.position.y = lerp(-halfHeight * handDrop + .012 * propScale, -.015 * halfHeight, inspectBlend) + landPitch * 0.06 * (1 - inspectBlend);
      eyeTicket.rotation.set(lerp(-.20,-.025,inspectBlend),lerp(-.18,0,inspectBlend),lerp(-.12,-.015,inspectBlend));
    } else {
      inspectBlend = 0;
    }
    camera.lookAt(look);
    if (firstPerson && Math.abs(camRoll) > 1e-5) {
      camera.rotation.reorder('YXZ');
      camera.rotation.z += camRoll;
    } else if (!firstPerson && (view !== 'follow' || seatEye)) {
      camera.rotation.reorder('YXZ');
      camera.rotation.y += panYaw + (seatEye ? keyboardGlance : 0);
      camera.rotation.x = clamp(camera.rotation.x + panPitch, -1.43, 1.43);
      camHeading = camera.rotation.y;
    }
    wasFirstPerson = firstPerson;
  }
  const sitButton = document.querySelector('#sit'),
    stateLabel = document.querySelector('#state'),
    seatPrompt = document.querySelector('#seat-prompt');
  sitButton.addEventListener('click', toggleSeat);
  document.querySelector('#cheer').addEventListener('click', cheer);
  // Hand play controls back to the scene after a mouse-operated HUD button.
  // Keyboard users retain ordinary Tab and Space navigation in the HUD.
  stage.addEventListener('click', (event) => {
    if (!focused && !document.querySelector('dialog[open]') && event.detail > 0 && event.target.closest('button'))
      canvas.focus({ preventScroll: true });
  });
  function updateHud(speed) {
    const seated = phase === 'sit' || phase === 'lower';
    const target = !seat && phase === 'free' ? seatUnderAim() : null;
    stage.classList.toggle('aiming', ticketAction !== 'inspect' && phase === 'free' && (view === 'first' || document.pointerLockElement === canvas));
    const tag = (seat || target)?.label;
    const busy = target && room.occupiedByOther(tag);
    const primaryView = phase === 'sit' ? '座位' : '跟随';
    if (followButton.textContent !== primaryView) followButton.textContent = primaryView;
    const action = seated ? '起身' : busy ? tag + ' 已有人' : target ? '坐到 ' + tag : '对准近处座椅';
    sitButton.disabled = !seated && (!target || busy || phase !== 'free');
    if (sitButton.lastElementChild.textContent !== '互动') sitButton.lastElementChild.textContent = '互动';
    const hint = busy ? action : sitButton.disabled ? '' : (sitButton.querySelector('kbd')?.textContent || 'F') + '  ' + action;
    stage.classList.toggle('chair-target', !!target && !busy);
    if (seatPrompt.textContent !== hint) seatPrompt.textContent = hint;
    let caption =
      phase === 'sit'
        ? '已落座 ' + tag
        : phase === 'lower'
          ? '落座 ' + tag
          : phase === 'rise'
              ? '起身'
              : speed > 0.1
                ? '走动'
                : Math.abs(turn) > 0.18
                  ? '转身'
                  : '站立';
    if (jumpTime >= 0) caption = crouchWanted ? '蹲跳' : '腾空';
    else if (cheerTime >= 0) caption = seated ? '坐姿欢呼' : '欢呼';
    else if (phase === 'free' && crouchWanted) caption = speed > 0.1 ? '蹲走' : '蹲下';
    else if (phase === 'free' && jumpTime < 0 && actionHeld('sprint') && speed > .1) caption = '疾跑';
    if (speech > 0.13) caption += ' · 说话';
    crouchButton.disabled = phase !== 'free';
    crouchButton.setAttribute('aria-pressed', String(crouchWanted));
    const postureAction = crouchWanted ? '站起' : '蹲下';
    if (crouchButton.lastElementChild.textContent !== postureAction)
      crouchButton.lastElementChild.textContent = postureAction;
    if (view === 'neighbor') caption = seatName(observer) + ' 邻座观察 / ' + caption;
    if (stateLabel.textContent !== caption) stateLabel.textContent = caption;
  }

  const arrows = ['ArrowUp', 'ArrowLeft', 'ArrowDown', 'ArrowRight'];
  const roomDialog = document.querySelector('#room-dialog');
  const watchDialog = document.querySelector('#watch-sync-dialog');
  function admit(ticket, self) {
    admissionEpoch++;
    const assigned = seats.find(chair => chair.label === ticket.seat);
    if (!assigned) return;
    handTicket.print(ticket);
    window.ticketInventory.setTicket(ticket);
    ticketAction = 'idle';
    inspectBlend = 0;
    if (self?.seat !== null) {
      occupy(assigned, true);
      return;
    }
    const spawn = self.state;
    releaseInputs();
    motion.reset();
    camRoll = landPitch = landPitchVel = speedFov = landSquash = brakePulse = 0;
    lastVelX = lastVelZ = followStepOffset = bodyStepOffset = 0;
    seat = null;
    phase = 'free';
    crouchWanted = false;
    crouch = jumpHeight = sitBlend = 0;
    jumpTime = cheerTime = -1;
    pos.set(spawn.x, spawn.z);
    yaw = aimYaw = spawn.yaw;
    avatar.root.position.set(pos.x, floorHeight(pos.x,pos.y), pos.y);
    avatar.root.rotation.y = yaw;
    avatar.pose({...spawn,time:clock},0);
    changeCamera('first');
    firstYaw = yaw;
    const standEye = floorHeight(pos.x,pos.y) + avatar.getCameraEyeLocal(eyeLocal).y;
    firstPitch = Math.atan2(assigned.baseY + avatar.seatedEyeHeight - standEye,
      Math.hypot(assigned.x - pos.x, assigned.z - pos.y));
    keyboardGlance = headTurn = panPitch = panYaw = 0;
    ticketAction = 'idle';
    followGround = floorHeight(pos.x, pos.y);
    bodyGround = followGround;
    updateCamera(0, true);
    updateHud(0);
  }
  function localAdmission() {
    const time = new Date();
    avatar.setNameLabel('观众');
    admit({id:'preview-' + time.getTime(), roomId:'', seat:seats[Math.floor(Math.random()*seats.length)].label, date:time.toLocaleDateString('sv-SE',{timeZone:'Asia/Shanghai'}),
      issuedAt:time.toISOString(), showNumber:'PREVIEW', showName:'单人试映', team:window.cinemaSettings?.get().team || 'none', username:'观众'});
  }
  const room = createCinemaRoom({
    scene, plan, notify: notifyMode,
    onMicFeedback: showWatchMicFeedback,
    onSelfNameLabel(label) { avatar.setNameLabel(label); },
    onMark(mark) { surfacePings.add(mark); },
    onMarksReset() { surfacePings.clear(); },
    onReset() { clearWatchMicFeedback(); watchControls.disconnect(); localAdmission(); },
    onJoined(ticket, self) { surfacePings.clear(); micLevel.stop(); admit(ticket, self); syncPropDesign(); watchControls.connect(); },
    onScreenShareState(active, state) { watchControls.setScreenShareActive(active, state); },
    onOccupancy(occupied) {
      if (view === 'neighbor' && observer && occupied.has(observer.label)) {
        setObserver(seat || layout.nearest(pos));
      }
    },
  });
  const watchControls = createWatchControls(room, frame, broadcast, document.getElementById('synced-program'));
  function syncPropDesign() {
    const design = window.cinemaPropEditor?.getDesign();
    if (design) {
      avatar.setPropDesign(design);
      room.setPropDesign(design);
      for (const view of fpPropCache.values()) view.setDesign?.(design);
    }
  }
  window.addEventListener('cinemapropdesignchange', syncPropDesign);
  syncPropDesign();
  let previewPing = 0, cursor = null;
  const ear = {x:0, y:0, z:0, yaw:0};
  function markSurface(pointer) {
    if (room.joining || document.querySelector('dialog[open]')) return;
    const locked = document.pointerLockElement === canvas;
    let point;
    if (focused) {
      if (!pointer) return;
      const {clientX:x,clientY:y}=pointer;
      if (!broadcastLayer.contains(document.elementFromPoint(x,y))) return;
      const status=document.getElementById('fullscreen-status').getBoundingClientRect();
      if (x>=status.left && x<status.right && y>=status.top && y<status.bottom) return;
      point=broadcast.focusedHit(x,y);
    } else {
      if (!locked && pointer && document.elementFromPoint(pointer.clientX, pointer.clientY) !== canvas) return;
      point = locked || !pointer ? surfacePings.hit() : surfacePings.hit(pointer.clientX, pointer.clientY);
    }
    if (!point) return;
    if (room.online) room.mark(point);
    else {
      surfacePings.add({id:++previewPing, playerId:'preview', point, remainingMs:5000});
      room.voice.playMark({...ear}, ear);
    }
    return true;
  }
  function watchPointer(e) {
    if (e.view?.document === frame.contentDocument && frame.contentDocument) {
      const box=frame.getBoundingClientRect();
      return {clientX:box.left+e.clientX,clientY:box.top+e.clientY};
    }
    return {clientX:e.clientX,clientY:e.clientY};
  }
  function bindWatchPointer(target,embedded=false) {
    function onPicture(e) {
      if (!focused || room.joining || document.querySelector('dialog[open]') ||
          e.target.closest?.('button,a,input,textarea,select,[contenteditable="true"]')) return false;
      const p=watchPointer(e);
      return !!broadcast.focusedHit(p.clientX,p.clientY);
    }
    target.addEventListener('wheel',e=>{
      if (!e.deltaY || e.ctrlKey || e.altKey || e.metaKey || !onPicture(e)) return;
      e.preventDefault();
      const slider=document.querySelector('#settings-match-volume');
      const volume=window.cinemaSettings.get().matchVolume;
      slider.value=String(Math.max(0,Math.min(100,volume-Math.sign(e.deltaY)*5)));
      slider.dispatchEvent(new Event('input',{bubbles:true}));
      showWatchVolume(Number(slider.value));
    },{passive:false});
    target.addEventListener('mousedown',e=>{
      if (e.button===0 && e.detail>1 && onPicture(e)) e.preventDefault();
    });
    target.addEventListener('dblclick',e=>{
      if (e.button!==0 || !onPicture(e)) return;
      e.preventDefault();
      toggleWatch();
    });
    target.addEventListener('pointermove',e=>{
      if (!focused) return;
      cursor=watchPointer(e);
      if (embedded) scheduleWindowWatchBar();
    });
    target.addEventListener('pointerleave',()=>{ if (focused) cursor=null; });
    target.addEventListener('pointerdown',e=>{
      if (focused && e.button===1 && keyFor('ping')==='MouseMiddle' && markSurface(watchPointer(e))) e.preventDefault();
    });
    target.addEventListener('auxclick',e=>{
      if (focused && e.button===1 && keyFor('ping')==='MouseMiddle' && e.defaultPrevented===false) {
        const p=watchPointer(e);
        if (broadcast.focusedHit(p.clientX,p.clientY)) e.preventDefault();
      }
    });
    if (embedded) target.addEventListener('keydown',e=>{
      if (focused && !e.repeat && !e.ctrlKey && !e.metaKey && !e.altKey &&
          e.code===keyFor('ping') && !e.target.closest?.('button,a,input,textarea,select,[contenteditable="true"]') &&
          markSurface(cursor)) e.preventDefault();
    });
  }
  bindWatchPointer(broadcastLayer);
  frame.addEventListener('pointerenter', scheduleWindowWatchBar);
  const watchDocuments=new WeakSet();
  function bindOfficialFrame() {
    const doc=frame.contentDocument;
    if (!doc || watchDocuments.has(doc)) return;
    watchDocuments.add(doc);
    bindWatchPointer(doc,true);
  }
  frame.addEventListener('load',bindOfficialFrame);
  bindOfficialFrame();
  window.addEventListener('room-panel-open', releaseInputs);
  let inventoryPointer = false;
  function manageItemDialog({detail}) {
    if (detail.open) {
      inventoryPointer ||= document.pointerLockElement === canvas;
      releaseInputs();
      room.voice.setPtt(false);
      if (document.pointerLockElement === canvas) document.exitPointerLock();
    } else if (!document.querySelector('dialog[open]')) {
      if (inventoryPointer && document.fullscreenElement === stage) {
        canvas.focus({preventScroll:true});
        Promise.resolve(window.cinemaPointerLock(canvas)).catch(() => notifyMode('点击画面继续鼠标环视。'));
      }
      inventoryPointer = false;
    }
  }
  window.addEventListener('ticketinventoryopen', manageItemDialog);
  window.addEventListener('cinemapropeditoropen', manageItemDialog);
  window.addEventListener('cinemachatopen', manageItemDialog);
  window.addEventListener('keydown', (e) => {
    if (e.code === 'Tab') { wakeFullscreenWatch(); showWindowWatchBar(); scheduleWindowWatchBar(); }
    const code = playKeyCode(e);
    if (e.altKey || e.metaKey || (e.ctrlKey && !code.startsWith('Control') && !active('ControlLeft') && !crouchJumpChord(e, code)) ||
        document.querySelector('dialog[open]') || e.target.closest?.('input, select, textarea, [contenteditable="true"]')) return;
    if (code === keyFor('ping')) {
      if (focused) {
        if ((code==='Space' || code==='Enter') && e.target.closest?.('button,a')) return;
        if (!e.repeat && markSurface(cursor)) e.preventDefault();
        return;
      }
      if (e.target.closest?.('button, a, [contenteditable="true"]')) return;
      e.preventDefault();
      if (!e.repeat) markSurface(cursor);
      return;
    }
    if (code === keyFor('watch') || (focused && e.code === 'Escape')) {
      e.preventDefault();
      if (!e.repeat) toggleWatch();
      return;
    }
    if (focused) return;
    if (
      e.code === 'Escape' &&
      (document.pointerLockElement === canvas || document.fullscreenElement === stage)
    ) {
      if (document.fullscreenElement === stage) document.exitFullscreen().catch(() => {});
      else if (document.pointerLockElement === canvas) document.exitPointerLock();
      return;
    }
    if (![...Object.keys(defaults).map(keyFor), ...arrows].includes(code)) return;
    if (room.online && code === keyFor('talk') && (code === 'Enter' || code === 'Space') &&
        e.target.matches?.('#talk, #toggle-mic')) return;
    if (
      e.code === 'Space' &&
      e.target instanceof HTMLButtonElement &&
      e.target.matches(':focus-visible') && !crouchJumpChord(e, code)
    )
      return;
    e.preventDefault();
    if (!e.repeat) {
      if (code === keyFor('seat')) toggleSeat();
      if (code === keyFor('crouch')) crouchWanted = phase === 'free';
      if (code === keyFor('jump')) jump();
      if (code === keyFor('cheer')) cheer();
      if (code === keyFor('camera')) cycleCamera();
    }
    if ((!room.online || code !== keyFor('talk')) && (!e.repeat || code !== keyFor('sprint'))) keys.add(e.code || code);
  });
  function playKeyCode(e) {
    if (e.code === 'ControlRight') return 'ControlLeft';
    // When Windows IME switches on Ctrl+Space without full keyboard lock, Chrome/Edge emits Process/229 on keydown.
    if ((e.key === 'Process' || e.keyCode === 229) && crouchWanted &&
        (e.ctrlKey || active('ControlLeft')) && (!e.code || e.code === 'Space' || e.code === 'Unidentified')) {
      return keyFor('jump');
    }
    return e.code || (e.key === ' ' || e.keyCode === 32 ? 'Space' : '');
  }
  function crouchJumpChord(e, code) {
    return !focused && phase === 'free' && crouchWanted && code === keyFor('jump') &&
      (actionHeld('crouch') || (keyFor('crouch') === 'ControlLeft' && e.ctrlKey));
  }
  let imeCrouchTipShown = false;
  window.addEventListener('keyup', (e) => {
    const code = playKeyCode(e);
    // Input methods can consume the press and still deliver the physical release.
    if (!keys.has(code) && crouchJumpChord(e, code) && !e.altKey && !e.metaKey &&
        !document.querySelector('dialog[open]') && !e.target.closest?.('input, select, textarea, [contenteditable="true"]')) {
      e.preventDefault();
      jump();
      if (!imeCrouchTipShown && document.fullscreenElement !== stage) {
        imeCrouchTipShown = true;
        notifyMode('提示：窗口模式下 Ctrl+空格易被系统输入法拦截导致起跳慢半拍，全屏游玩或切英文输入法可消除延迟。');
      }
    }
    keys.delete(e.code || code);
    if (code === keyFor('crouch') && !actionHeld('crouch')) crouchWanted = false;
  });
  function releaseInputs() {
    releaseTicketButtons();
    propRaised = false;
    keys.clear();
    touchKeys.clear();
    motion.stop();
    crouchWanted = false;
    drag = null;
  }
  window.addEventListener('blur', releaseInputs);
  document.addEventListener('visibilitychange', () => {
    if (document.hidden) releaseInputs();
  });
  document.querySelectorAll('[data-key]').forEach((b) => {
    b.addEventListener('pointerdown', (e) => {
      if (room.online && b.id === 'talk') return;
      e.preventDefault();
      b.setPointerCapture(e.pointerId);
      const action = Object.keys(defaults).find(name => defaults[name] === b.dataset.key);
      touchKeys.set(e.pointerId, action ? keyFor(action) : b.dataset.key);
    });
    b.addEventListener('lostpointercapture', (e) => touchKeys.delete(e.pointerId));
    b.addEventListener('pointerup', (e) => touchKeys.delete(e.pointerId));
    b.addEventListener('pointercancel', (e) => touchKeys.delete(e.pointerId));
  });
  const touchUseProp = document.getElementById('touch-use-prop');
  if (touchUseProp) {
    const releaseTouchProp = () => {
      propRaised = false;
      releaseTicketButtons(0);
    };
    touchUseProp.addEventListener('pointerdown', (e) => {
      if (focused || room.joining || document.querySelector('dialog[open]')) return;
      const item = heldItem();
      if (!item) { notifyMode('请先选中手持道具'); return; }
      e.preventDefault();
      touchUseProp.setPointerCapture(e.pointerId);
      if (item === 'flashlight') {
        flashlightOn = !flashlightOn;
      } else if (item === 'binoculars') {
        if (view === 'first' || (view === 'follow' && phase === 'sit')) propRaised = 'binoculars';
        else notifyMode('请先切换第一人称视角使用望远镜');
      } else if (item === 'lightboard' || item === 'artboard') {
        propRaised = item;
      } else if (item === 'ticket') {
        heldTicketButtons |= 1;
        setTicketAction('inspect');
      }
    });
    for (const ev of ['pointerup', 'pointercancel', 'lostpointercapture']) {
      touchUseProp.addEventListener(ev, releaseTouchProp);
    }
  }
  const touchPingBtn = document.getElementById('touch-ping');
  touchPingBtn?.addEventListener('pointerdown', (e) => {
    if (room.joining || document.querySelector('dialog[open]')) return;
    e.preventDefault();
    markSurface();
  });
  let drag = null;
  document.addEventListener('cinema-settings-open', () => { releaseInputs(); room.voice.setPtt(false); });
  let lastVisuals;
  let lastAvatarColor;
  let lastTeam;
  window.cinemaSettings.subscribe(({visuals,avatarColor,team}) => {
    if (avatarColor !== lastAvatarColor) {
      avatar.setColor(avatarColor);
      lastAvatarColor = avatarColor;
    }
    if (team !== lastTeam) {
      avatar.setTeam(team);
      lastTeam = team;
    }
    if (visuals === lastVisuals) return;
    lastVisuals = visuals;
    window.cinemaVisuals.setQuality(visuals.material);
    const size = visuals.shadows === 'high' ? 2048 : 512;
    if (keyLight.shadow.mapSize.x !== size || visuals.shadows === 'off') {
      keyLight.shadow.map?.dispose();
      keyLight.shadow.map = null;
      keyLight.shadow.mapSize.set(size,size);
    }
    keyLight.castShadow = renderer.shadowMap.enabled = visuals.shadows !== 'off';
    atmosphereMode = visuals.atmosphere || 'cinematic';
    postFx.setEnabled(atmosphereMode === 'cinematic' && visuals.material !== 'low');
    resize();
  });
  const jumpButton = document.querySelector('#jump');
  jumpButton?.addEventListener('pointerdown', (e) => {
    e.preventDefault();
    jump();
  });
  jumpButton?.addEventListener('click', (e) => {
    if (e.detail === 0) jump();
  });
  const immersiveButton = document.querySelector('#immersive');
  const modeNotice = document.querySelector('#mode-notice');
  let wasLocked = false,
    wasFullscreen = false,
    entering = false,
    noticeToken = 0;
  function notifyMode(message) {
    const token = ++noticeToken;
    modeNotice.textContent = message;
    modeNotice.hidden = false;
    setTimeout(() => {
      if (token === noticeToken) modeNotice.hidden = true;
    }, 4200);
  }
  function syncPlayMode() {
    const locked = document.pointerLockElement === canvas;
    const fullscreen = document.fullscreenElement === stage;
    stage.classList.toggle('locked', locked);
    immersiveButton.lastElementChild.textContent = fullscreen
      ? matchMedia('(pointer: coarse)').matches
        ? '退出全屏'
        : '启用鼠标环视'
      : '全屏游玩';
    const mouseReleased = wasLocked && !locked;
    const screenReleased = wasFullscreen && !fullscreen;
    if (fullscreen && !wasFullscreen) {
      // Lock gameplay chord & hotbar keys in fullscreen (leaving Escape unlocked to exit cleanly).
      navigator.keyboard?.lock?.([
        keyFor('jump'), keyFor('crouch'),
        'ControlLeft', 'ControlRight', 'ShiftLeft', 'ShiftRight',
        'Digit1', 'Digit2', 'Digit3', 'Digit4', 'Digit5', 'Digit6', 'Digit7', 'Digit8', 'Digit9'
      ]).catch(() => {});
    } else if (screenReleased) navigator.keyboard?.unlock?.();
    wasLocked = locked;
    wasFullscreen = fullscreen;
    if (mouseReleased || screenReleased) {
      releaseInputs();
      if (screenReleased && locked) document.exitPointerLock();
    }
  }
  document.addEventListener('pointerlockchange', syncPlayMode);
  document.addEventListener('fullscreenchange', syncPlayMode);
  document.addEventListener('pointerlockerror', () =>
    notifyMode('浏览器尚未锁定鼠标，点击「启用鼠标环视」或再次点击画面。'),
  );
  async function enterPlayMode(touch = false) {
    if (entering) return;
    if (touch && document.fullscreenElement === stage) {
      await document.exitFullscreen();
      return;
    }
    entering = true;
    canvas.focus({ preventScroll: true });
    const requests = [];
    try {
      // Fullscreen consumes activation. Request the mouse first, in the same click.
      if (!touch && document.pointerLockElement !== canvas && canvas.requestPointerLock) {
        requests.push(Promise.resolve(window.cinemaPointerLock(canvas)));
      }
      if (document.fullscreenElement !== stage && stage.requestFullscreen) {
        requests.push(stage.requestFullscreen({ navigationUI: 'hide' }));
      }
      const results = await Promise.allSettled(requests);
      if (results.some((r) => r.status === 'rejected') || !requests.length) {
        if (results.some(r => r.status === 'rejected' && r.reason?.name === 'NotSupportedError'))
          notifyMode('当前浏览器不支持原始鼠标输入。可用转向键，或在桌面 Edge / Chrome 中游玩。');
        else if (document.fullscreenElement !== stage)
          notifyMode('全屏需要浏览器允许。可以在独立的 Edge 或 Chrome 标签页打开试玩。');
        else if (!touch && document.pointerLockElement !== canvas) notifyMode('点击画面启用鼠标环视。');
      }
    } catch {
      notifyMode('浏览器未接受这次请求，请再次点击进入。');
    } finally {
      entering = false;
      syncPlayMode();
    }
  }
  immersiveButton.addEventListener('click', (e) =>
    enterPlayMode(
      e.pointerType === 'touch' || (!e.pointerType && matchMedia('(pointer: coarse)').matches),
    ),
  );
  function rotateView(dx, dy) {
    const sensitivity = (window.cinemaSettings?.get().mouseSensitivity ?? 1) * lerp(1, 0.34, binoZoom);
    dx *= sensitivity;
    dy *= sensitivity;
    if (view === 'first') {
      firstYaw -= dx * 0.0022;
      firstPitch = clamp(firstPitch - dy * 0.0022, -1.53, 1.42);
    } else if (view === 'follow' && phase !== 'sit') {
      orbit -= dx * 0.0022;
      elevation = clamp(elevation + dy * 0.0022, -0.16, 1.13);
    } else {
      panYaw -= dx * 0.0022;
      panPitch = clamp(panPitch - dy * 0.0022, -1.17, 1.17);
    }
  }
  document.addEventListener('mousemove', (e) => {
    if (document.pointerLockElement === canvas) rotateView(e.movementX, e.movementY);
  });
  canvas.addEventListener('click', (e) => {
    if (e.pointerType === 'mouse' && heldItem() && document.pointerLockElement === canvas) return;
    if (e.pointerType !== 'touch' && document.pointerLockElement !== canvas) enterPlayMode();
  });
  canvas.addEventListener('contextmenu', e => {
    if (!focused && heldItem()) e.preventDefault();
  });
  // Mouse events report each button transition, even while the other button is held.
  canvas.addEventListener('mousedown', e => {
    const item = heldItem();
    if ((e.button !== 0 && e.button !== 2) || !item || focused || room.joining ||
        document.querySelector('dialog[open]')) return;
    e.preventDefault();
    if (item === 'lightboard' || item === 'artboard') {
      if (e.button === 2) window.ticketInventory.editHeld();
      else propRaised = item;
      return;
    }
    if (item === 'flashlight') {
      if (e.button === 0) flashlightOn = !flashlightOn;
      return;
    }
    if (item === 'binoculars') {
      if (e.button === 0 && (view === 'first' || (view === 'follow' && phase === 'sit'))) propRaised = 'binoculars';
      return;
    }
    if (item !== 'ticket') return;
    heldTicketButtons |= e.button === 0 ? 1 : 2;
    setTicketAction(e.button === 0 ? 'inspect' : 'show');
  });
  window.addEventListener('mouseup', e => releaseTicketButtons(e.buttons), true);
  window.addEventListener('mousemove', e => releaseTicketButtons(e.buttons), true);
  function syncRaisedButton(e) { if (!(e.buttons & 1)) propRaised = false; }
  window.addEventListener('mouseup', syncRaisedButton, true);
  window.addEventListener('mousemove', syncRaisedButton, true);
  canvas.addEventListener('pointerdown', (e) => {
    if (e.button === 1 && keyFor('ping') === 'MouseMiddle') {
      e.preventDefault();
      markSurface(e);
      return;
    }
    canvas.focus();
    if (e.pointerType === 'mouse' && (e.button === 0 || e.button === 2) &&
        !focused && !room.joining && !document.querySelector('dialog[open]') && heldItem()) {
      if (document.pointerLockElement !== canvas) canvas.setPointerCapture(e.pointerId);
      return;
    }
    if (e.pointerType !== 'touch') return;
    canvas.setPointerCapture(e.pointerId);
    drag = { id: e.pointerId, x: e.clientX, y: e.clientY };
  });
  canvas.addEventListener('pointermove', (e) => {
    if (e.pointerType === 'mouse') cursor = {clientX:e.clientX, clientY:e.clientY};
    if (!drag || drag.id !== e.pointerId || e.pointerType !== 'touch') return;
    rotateView((e.clientX - drag.x) * 1.6, (e.clientY - drag.y) * 1.6);
    drag.x = e.clientX;
    drag.y = e.clientY;
  });
  canvas.addEventListener('pointerleave', () => { cursor = null; });
  canvas.addEventListener('auxclick', e => {
    if (e.button === 1 && keyFor('ping') === 'MouseMiddle') e.preventDefault();
  });
  canvas.addEventListener('pointercancel', e => {
    propRaised = false;
    if (e.pointerType === 'mouse') releaseTicketButtons();
  });
  canvas.addEventListener('lostpointercapture', e => {
    propRaised = false;
    if (e.pointerType === 'mouse') releaseTicketButtons();
    drag = null;
  });
  function tick(dt) {
    clock += dt;
    const item = heldItem();
    speech = room.online ? room.voice.localLevel() : Math.max(micLevel(), actionHeld('talk') ? .64 : 0);
    if (cheerTime >= 0) {
      cheerTime += dt / 1.16;
      if (cheerTime >= 1) cheerTime = -1;
    }
    let h =
      Number(actionHeld('right')) - Number(actionHeld('left'));
    let v = Number(actionHeld('forward') || active('ArrowUp')) - Number(actionHeld('back') || active('ArrowDown'));
    const twist = Number(actionHeld('turnLeft')) - Number(actionHeld('turnRight'));
    if (view === 'first') {
      camHeading = firstYaw + Math.PI;
    }
    keyboardGlance = lerp(keyboardGlance, twist * .92, ease(14,dt));
    const walking = h !== 0 || v !== 0;
    if (openingOverview && walking) {
      changeCamera('follow');
      updateCamera(0, true);
    }
    if (walking && (phase === 'sit' || phase === 'lower')) phase = 'rise';
    const oldYaw = yaw;
    let speed = 0, grounded = true;
    if (phase === 'free') {
      const n = Math.hypot(h, v) || 1;
      h /= n;
      v /= n;
      const dx = h * Math.cos(camHeading) - v * Math.sin(camHeading);
      const dz = -h * Math.sin(camHeading) - v * Math.cos(camHeading);
      const state = motion.advance(dt, {x:dx, z:dz, crouch:crouchWanted, sprint:actionHeld('sprint'), jumpHeld:actionHeld('jump')}, moveFree);
      speed = state.speed;
      grounded = state.grounded;
      lastVelX = state.vx;
      lastVelZ = state.vz;
      jumpTime = state.jump;
      // The camera and network pose both use feet height above the auditorium floor.
      jumpHeight = state.height + (layout.surfaceHeight(pos.x, pos.y) - floorHeight(pos.x, pos.y));
      crouch = state.crouch;
      if (state.tookOff) {
        moveAudio.takeoff();
      }
      if (state.landing > 0.05) {
        moveAudio.land(state.landing);
        landSquash = Math.max(landSquash, state.landing);
        if (feelEnabled()) landPitchVel -= state.landing * 0.24;
      }
      if (view === 'first') {
        // Eyes can lead a glance; once it exceeds a comfortable neck angle the torso follows.
        const glance = shortest(yaw, firstYaw);
        aimYaw = walking ? firstYaw : yaw + glance - clamp(glance, -0.48, 0.48);
      } else if (walking) aimYaw = Math.atan2(dx, dz);
      yaw += shortest(yaw, aimYaw) * ease(walking ? 13 : 20, dt);
    } else {
      motion.reset();
      camRoll = landPitch = landPitchVel = speedFov = landSquash = brakePulse = 0;
      lastVelX = lastVelZ = followStepOffset = bodyStepOffset = 0;
      crouch = jumpHeight = 0;
      jumpTime = -1;
      if (phase === 'lower') sitBlend = Math.min(1, sitBlend + dt / sitSeconds);
      if (phase === 'rise') sitBlend = Math.max(0, sitBlend - dt / getUpSeconds);
      const mix = smoothstep(sitBlend, 0, 1);
      if (phase === 'rise') pos.copy(layout.anchor(seat, lerp(seatApproach, seatHipOffset, mix)));
      aimYaw = seat.yaw;
      yaw += shortest(yaw, aimYaw) * ease(16, dt);
      if (phase === 'lower' && sitBlend === 1) {
        phase = 'sit';
        if (view === 'first') faceScreen();
      }
      if (phase === 'rise' && sitBlend === 0) {
        phase = 'free';
        seat = null;
        room.claim(null);
      }
    }
    landPitchVel += (-280 * landPitch - 32 * landPitchVel) * dt;
    landPitch += landPitchVel * dt;
    if (Math.abs(landPitch) < 1e-4 && Math.abs(landPitchVel) < 1e-3) {
      landPitch = landPitchVel = 0;
    }
    landSquash = lerp(landSquash, 0, ease(10, dt));
    const turnVelocity = shortest(oldYaw, yaw) / dt;
    turn = lerp(turn, clamp(turnVelocity / 3.6, -1, 1), ease(14, dt));
    headTurn = lerp(
      headTurn,
      clamp(keyboardGlance + (view === 'first' ? shortest(yaw, firstYaw) * .58 :
        phase === 'sit' && view === 'follow' ? panYaw : shortest(yaw, aimYaw) * .48), -1, 1),
      ease(12, dt),
    );
    const gaitSpeed=speed/spectatorScale;
    const airStrideScale = jumpTime >= 0 ? 0.22 : 1;
    stride += dt * (gaitSpeed * 4.08 * airStrideScale + Math.abs(turnVelocity) * 1.08);
    if (phase === 'free' && grounded && speed > 0.35 * spectatorScale) {
      const currentStep = Math.floor(stride / Math.PI);
      if (currentStep !== lastStrideStep) {
        lastStrideStep = currentStep;
        moveAudio.footstep({ sprint: actionHeld('sprint') && !crouchWanted, crouch: crouchWanted, side: currentStep & 1 });
      }
    }
    brakePulse = lerp(brakePulse, clamp((previousSpeed - speed) * 2.5, 0, 1), ease(12, dt));
    stopPulse = clamp(brakePulse + landSquash * 0.7, 0, 1);
    const latSpeed = lastVelX * (-Math.cos(firstYaw)) + lastVelZ * Math.sin(firstYaw);
    const targetRoll = (feelEnabled() && phase === 'free' && view === 'first' && binoZoom < 0.15)
      ? clamp(-latSpeed / (5.45 * spectatorScale) * 0.008, -0.009, 0.009) : 0;
    camRoll = lerp(camRoll, targetRoll, ease(8, dt));
    const excessSpeed = Math.max(0, gaitSpeed - 3.45);
    const targetFovBoost = (feelEnabled() && phase === 'free' && (view === 'first' || view === 'follow'))
      ? clamp(excessSpeed / 2.6, 0, 1.35) * (view === 'first' ? 4.2 : 3.0) : 0;
    speedFov = lerp(speedFov, targetFovBoost, ease(9, dt));
    previousSpeed = speed;
    const ground = floorHeight(pos.x, pos.y);
    const bodyRise = ground - bodyGround;
    if (phase === 'free' && jumpTime < 0 && Math.abs(bodyRise) > 0.035 && Math.abs(bodyRise) < 0.25) {
      bodyStepOffset -= bodyRise;
    } else if (phase !== 'free') {
      bodyStepOffset = 0;
    }
    bodyStepOffset *= 1 - ease(12, dt);
    if (Math.abs(bodyStepOffset) < 1e-4) bodyStepOffset = 0;
    bodyGround = ground;
    avatar.root.position.set(pos.x, ground + bodyStepOffset + jumpHeight, pos.y);
    avatar.root.rotation.y = yaw;
    camera.getWorldDirection(gazeDirection);
    const sightYaw = view === 'first' ? firstYaw + keyboardGlance : Math.atan2(gazeDirection.x, gazeDirection.z);
    const sightPitch = view === 'first' ? firstPitch : Math.asin(clamp(gazeDirection.y, -1, 1));
    const gazeAngle = shortest(yaw + headTurn, sightYaw);
    const inFirstPerson = view === 'first' || (view === 'follow' && phase === 'sit');
    avatar.setFirstPerson(inFirstPerson || ticketAction === 'inspect');
    if (!inFirstPerson && propRaised === 'binoculars') propRaised = false;
    const usingBino = item === 'binoculars' && propRaised === 'binoculars' && inFirstPerson && !focused && !document.querySelector('dialog[open]');
    binoZoom = lerp(binoZoom, Number(usingBino), ease(14, dt));
    const pose = {
        item: item === 'ticket' ? '' : item,
        raised: item === 'flashlight' ? flashlightOn : (!!propRaised && propRaised === item),
        time: clock,
        speed: gaitSpeed,
        stride,
        heldTicket: Number(!!window.ticketInventory?.isHeld()),
        ticketShow: Number(ticketAction === 'show'),
        ticketInspect: Number(ticketAction === 'inspect'),
        seated: smoothstep(sitBlend, 0, 1),
        cheer: cheerTime,
        turn,
        headTurn,
        stopPulse,
        crouch,
        jump: jumpTime,
        jumpHeight,
        speech,
        // Preserve room for spontaneous eye movements even at a sideways glance.
        gazeX:
          0.81 *
          (view === 'first' ? Math.sin(clamp(gazeAngle * 1.8, -1.55, 1.55)) : Math.sin(gazeAngle)),
        gazeY: 0.83 * Math.sin(clamp(sightPitch * 1.3, -1.55, 1.55)),
      };
    avatar.pose(pose, dt);
    updateCamera(dt);
    const fpPropActive = (inFirstPerson || ticketAction === 'inspect') && !focused &&
      (item === 'flashlight' || item === 'lightboard' || item === 'artboard' || item === 'binoculars') &&
      ticketAction !== 'inspect';
    updateFirstPersonProp(dt, fpPropActive, item, pose.raised);
    ear.yaw = view === 'first' ? firstYaw + keyboardGlance : view === 'follow' && phase === 'sit'
        ? Math.atan2(screen.position.x - pos.x, screen.position.z - pos.y) + panYaw + keyboardGlance : yaw + headTurn;
    avatar.getEyeLocal(eyeLocal).applyAxisAngle(THREE.Object3D.DEFAULT_UP,yaw).add(avatar.root.position);
    ear.x = eyeLocal.x; ear.y = eyeLocal.y; ear.z = eyeLocal.z;
    if (room.online) {
      const {time, ...wirePose} = pose;
      room.update(dt, {...wirePose, stride: stride % (Math.PI * 2), x:pos.x, z:pos.y,
        yaw:Math.atan2(Math.sin(yaw),Math.cos(yaw))},
        ear);
    } else room.voice.updateSpatial(ear);
    previousHudSpeed = speed;
  }
  function resize() {
    const width = canvas.clientWidth, height = canvas.clientHeight;
    if (!width || !height) return;
    const { resolution, renderScale } = lastVisuals;
    const dpr = window.devicePixelRatio || 1;
    let scale = dpr;
    if (resolution === 'legacy') scale = Math.min(dpr, 1.6) * renderScale;
    else if (resolution !== 'native') scale = Number(resolution) / Math.min(width, height);
    scale = Math.min(scale, maxBufferSide / Math.max(width, height),
      maxViewport[0] / width, maxViewport[1] / height, Math.sqrt(maxPixels / (width * height)));
    const targetWidth = Math.max(1, Math.round(width * scale));
    const targetHeight = Math.max(1, Math.round(height * scale));
    if (canvas.width !== targetWidth || canvas.height !== targetHeight) renderer.setSize(targetWidth, targetHeight, false);
    document.querySelector('#settings-buffer-size').textContent =
      '实际渲染 ' + gl.drawingBufferWidth + ' × ' + gl.drawingBufferHeight + ' 像素 · 窗口 ' + width + ' × ' + height + ' CSS 像素';
    camera.aspect = width / height;
    camera.updateProjectionMatrix();
  }
  new ResizeObserver(resize).observe(canvas);
  window.addEventListener('resize', resize);
  canvas.addEventListener('webglcontextlost', (e) => {
    e.preventDefault();
    postFx.dispose();
    fail('图形设备已暂停。请刷新页面重新进入影厅。');
  });
  resize();
  localAdmission();
  updateCamera(0, true);
  let previousHudSpeed = 0;
  const fpsCounter = document.getElementById('fps-counter');
  let fpsStart = null, fpsFrames = 0;
  function resetFpsCounter() {
    fpsStart = null;
    fpsFrames = 0;
    fpsCounter.hidden = document.hidden || document.fullscreenElement !== stage || !window.cinemaSettings.get().showFps;
    fpsCounter.textContent = 'FPS —';
  }
  function recordFrame(now) {
    if (fpsCounter.hidden) return;
    if (fpsStart === null) { fpsStart = now; return; }
    fpsFrames++;
    const span = now - fpsStart;
    if (span >= 500) {
      fpsCounter.textContent = 'FPS ' + Math.round(fpsFrames * 1000 / span);
      fpsStart = now;
      fpsFrames = 0;
    }
  }
  window.cinemaSettings.subscribe(resetFpsCounter);
  document.addEventListener('fullscreenchange', resetFpsCounter);
  let syncToDisplay, fpsLimit, last = 0, nextFrame = 0;
  let animationRequest = null, timerRequest = null;
  const vsyncSamples = [];
  let lastVsync = 0, vsyncPeriod = 0, lastRendered = 0, sampleTick = 0;
  const frameEffectiveEl = document.getElementById('settings-frame-effective');
  let lastFrameEffective = '';

  function vsyncDivisor() {
    if (!fpsLimit || !vsyncPeriod) return 1;
    return Math.max(1, Math.ceil(1000 / vsyncPeriod / (fpsLimit * 1.18) - 1e-3));
  }

  function updateFrameEffective() {
    if (!frameEffectiveEl) return;
    let text;
    if (!syncToDisplay) {
      text = '计时器调度，帧间隔可能不均；推荐开启垂直同步';
    } else if (!vsyncPeriod) {
      text = '正在测算显示器刷新率…';
    } else {
      const hz = Math.round(1000 / vsyncPeriod);
      const n = vsyncDivisor();
      const eff = fpsLimit && n > 1 ? Math.round(hz / n) : hz;
      text = `显示器约 ${hz} Hz · 3D 实际 ${eff} FPS` + (n > 1 ? '（按刷新率整除，帧间隔均匀）' : '');
    }
    if (text !== lastFrameEffective) {
      lastFrameEffective = text;
      frameEffectiveEl.textContent = text;
    }
  }

  function sampleVsync(now) {
    const gap = now - lastVsync;
    const hadPrev = lastVsync > 0;
    lastVsync = now;
    if (!hadPrev || !(gap > 2 && gap < 40)) return;
    vsyncSamples.push(gap);
    if (vsyncSamples.length > 120) vsyncSamples.shift();
    if (vsyncSamples.length >= 20 && (++sampleTick % 30 === 0 || !vsyncPeriod)) {
      const s = vsyncSamples.slice().sort((a, b) => a - b);
      // Use the median gap so both symmetric timestamp jitter and occasional dropped frames are tolerated.
      vsyncPeriod = s[Math.floor(s.length * 0.5)];
      updateFrameEffective();
    }
  }

  function renderFrame(now) {
    const elapsed = clamp((now - last) / 1000, 0, 0.1);
    last = now;
    if (focused) surfacePings.updateFocused(performance.now(),broadcastLayer);
    if (focused && !room.online) return;
    // Substeps keep seat transitions and collision stable on slower GPUs.
    const count = Math.ceil(elapsed / (1 / 45));
    for (let i = 0; i < count; i++) tick(elapsed / count);
    if (focused) return;
    updateHud(previousHudSpeed);
    broadcast.render(false);
    updateDynamicAtmosphere(elapsed, now);
    surfacePings.update(performance.now());
    const usePost = postFx.begin();
    renderer.render(scene, camera);
    if (usePost) postFx.end();
    recordFrame(now);
  }

  function scheduleFrame() {
    if (document.hidden || gl.isContextLost() || animationRequest !== null || timerRequest !== null) return;
    if (syncToDisplay && !focused) animationRequest = requestAnimationFrame(onFrame);
    else timerRequest = setTimeout(onTimer, Math.max(0, Math.ceil(nextFrame - performance.now())));
  }

  function onTimer() { onFrame(performance.now()); }

  function onFrame(now) {
    animationRequest = timerRequest = null;
    if (document.hidden) return;
    if (syncToDisplay && !focused) {
      sampleVsync(now);
      const n = vsyncDivisor();
      if (n === 1 || !lastRendered || now - lastRendered >= (n - 0.5) * vsyncPeriod) {
        lastRendered = now;
        renderFrame(now);
      }
      scheduleFrame();
      return;
    }
    // An enlarged stream plays on its own clock; keep only the room and voice updates.
    const rate = focused ? 30 : fpsLimit;
    const interval = rate ? 1000 / rate : 0;
    const slack = .25; // Tolerate fractional rounding in browser refresh timestamps.
    if (!nextFrame || now + slack >= nextFrame) {
      if (interval) {
        if (!nextFrame) nextFrame = now;
        const periods = 1 + Math.floor((now + slack - nextFrame) / interval);
        nextFrame += periods * interval;
      } else nextFrame = 0;
      renderFrame(now);
    }
    scheduleFrame();
  }

  function restartFrameLoop() {
    if (animationRequest !== null) cancelAnimationFrame(animationRequest);
    if (timerRequest !== null) clearTimeout(timerRequest);
    animationRequest = timerRequest = null;
    last = performance.now();
    nextFrame = 0;
    lastVsync = 0;
    lastRendered = 0;
    resetFpsCounter();
    scheduleFrame();
  }

  document.addEventListener('visibilitychange', restartFrameLoop);
  function applyFrameSettings({vsync, frameLimit}) {
    if (syncToDisplay === vsync && fpsLimit === frameLimit) return;
    syncToDisplay = vsync;
    fpsLimit = frameLimit;
    updateFrameEffective();
    restartFrameLoop();
  }
  window.cinemaSettings.subscribe(applyFrameSettings);
})();
