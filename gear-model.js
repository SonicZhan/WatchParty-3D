'use strict';
(() => {
  const slots = Object.freeze({ head: '帽子', face: '眼镜', body: '衣服', legs: '裤子' });
  const items = Object.freeze({
    'top-hat': Object.freeze({
      name: '黑色礼帽', slot: 'head', mark: '帽',
      crown: 0x1c1822, sheen: 0x5c4c70, ribbon: 0x3b2c46, buckle: 0xd4b16a
    }),
    'red-hat': Object.freeze({
      name: '酒红礼帽', slot: 'head', mark: '帽',
      crown: 0x6b1e2e, sheen: 0xc9556a, ribbon: 0x26161c, buckle: 0xe0ba74
    }),
    sunglasses: Object.freeze({
      name: '金框墨镜', slot: 'face', mark: '镜',
      frame: 0xd4ae62, tip: 0x1c1918, lens: 0x1d2630, tint: 0x2d4860
    }),
    'team-jersey': Object.freeze({
      name: '战队队服', slot: 'body', mark: '队服'
    })
  });

  // HLTV Major team jersey color specs (mirrors tools/build-jerseys.mjs).
  const jerseyMeta = new Map(Object.entries({
    vitality:     { slug: 'vitality',   sleeve: 0x181a21, cuff: 0xf6cb1a, base: '#121318', accent: '#f6cb1a' },
    navi:         { slug: 'navi',       sleeve: 0x15161b, cuff: 0xf7df1e, base: '#111216', accent: '#f7df1e' },
    'team spirit':{ slug: 'spirit',     sleeve: 0x171c20, cuff: 0x2be0a8, base: '#111518', accent: '#2be0a8' },
    faze:         { slug: 'faze',       sleeve: 0x1b1418, cuff: 0xe02437, base: '#141216', accent: '#e02437' },
    g2:           { slug: 'g2',         sleeve: 0x18181e, cuff: 0xd92836, base: '#121216', accent: '#d92836' },
    mouz:         { slug: 'mouz',       sleeve: 0x201318, cuff: 0xd91f2a, base: '#161114', accent: '#d91f2a' },
    falcons:      { slug: 'falcons',    sleeve: 0x11221b, cuff: 0x00c96f, base: '#0e1915', accent: '#00c96f' },
    furia:        { slug: 'furia',      sleeve: 0x16171d, cuff: 0xf0f2f5, base: '#101014', accent: '#f0f2f5' },
    'the mongolz':{ slug: 'mongolz',    sleeve: 0x1f1819, cuff: 0xd49a3a, base: '#161314', accent: '#d49a3a' },
    tyloo:        { slug: 'tyloo',      sleeve: 0x251217, cuff: 0xcf252c, base: '#1a1013', accent: '#cf252c' },
    'lynn vision':{ slug: 'lynnvision', sleeve: 0x171d29, cuff: 0xd99c34, base: '#12151e', accent: '#d99c34' },
    'the one':    { slug: 'theone',     sleeve: 0x152238, cuff: 0x4b9bff, base: '#111a2b', accent: '#4b9bff' },
    none:         { slug: 'neutral',    sleeve: 0x24181e, cuff: 0xd9b574, base: '#1b1418', accent: '#d9b574' }
  }));

  const texLoader = typeof THREE !== 'undefined' ? new THREE.TextureLoader() : null;
  const jerseyTextures = new Map();
  const customTextures = new Map();
  const MAX_CUSTOM_TEXTURES = 32;
  const sharedGeos = new Map();

  function getSharedGeo(key, build) {
    if (!sharedGeos.has(key)) sharedGeos.set(key, build());
    return sharedGeos.get(key);
  }

  function loadJerseyTexture(slug, onLoad) {
    if (!jerseyTextures.has(slug)) {
      const entry = { tex: null, loaded: false, listeners: new Set() };
      entry.tex = texLoader.load('assets/jerseys/' + slug + '.webp', () => {
        entry.loaded = true;
        entry.tex.needsUpdate = true;
        for (const fn of entry.listeners) fn();
        entry.listeners.clear();
      });
      entry.tex.colorSpace = THREE.SRGBColorSpace;
      entry.tex.anisotropy = 4;
      entry.tex.wrapS = THREE.RepeatWrapping;
      entry.tex.wrapT = THREE.ClampToEdgeWrapping;
      jerseyTextures.set(slug, entry);
    }
    const entry = jerseyTextures.get(slug);
    if (!entry.loaded && onLoad) entry.listeners.add(onLoad);
    else if (entry.loaded && onLoad) queueMicrotask(onLoad);
    return entry.tex;
  }

  function customJerseyTexture(teamName) {
    const key = String(teamName || '').trim().slice(0, 24);
    if (customTextures.has(key)) {
      const hit = customTextures.get(key);
      customTextures.delete(key);
      customTextures.set(key, hit);
      return hit;
    }
    const canvas = document.createElement('canvas');
    canvas.width = 512; canvas.height = 512;
    const ctx = canvas.getContext('2d');
    let h = 2166136261;
    for (const ch of key) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
    const hue = ((h >>> 0) % 360);
    const accent = `hsl(${hue}, 78%, 58%)`;
    const bg = ctx.createLinearGradient(0, 0, 0, 512);
    bg.addColorStop(0, '#181c26'); bg.addColorStop(0.5, '#11141c'); bg.addColorStop(1, '#090b10');
    ctx.fillStyle = bg; ctx.fillRect(0, 0, 512, 512);
    ctx.fillStyle = accent; ctx.globalAlpha = 0.25;
    ctx.beginPath(); ctx.moveTo(154, 240); ctx.lineTo(358, 178); ctx.lineTo(358, 286); ctx.lineTo(154, 348); ctx.closePath(); ctx.fill();
    ctx.globalAlpha = 1;
    // Collar + V-neck + waist hem
    ctx.fillStyle = '#0d0f14'; ctx.fillRect(0, 0, 512, 42);
    ctx.fillStyle = accent; ctx.fillRect(0, 36, 512, 10);
    ctx.beginPath(); ctx.moveTo(214, 0); ctx.lineTo(256, 84); ctx.lineTo(298, 0); ctx.closePath();
    ctx.fillStyle = '#0b0c10'; ctx.fill();
    ctx.strokeStyle = accent; ctx.lineWidth = 7; ctx.stroke();
    ctx.fillStyle = '#0c0d11'; ctx.fillRect(0, 474, 512, 38);
    ctx.fillStyle = accent; ctx.fillRect(0, 470, 512, 6);
    // Front emblem + wordmark
    ctx.strokeStyle = accent; ctx.lineWidth = 4;
    ctx.beginPath(); ctx.arc(256, 178, 46, 0, Math.PI * 2); ctx.stroke();
    ctx.fillStyle = '#f4f7fb'; ctx.textAlign = 'center'; ctx.textBaseline = 'middle';
    ctx.font = '900 34px "Microsoft YaHei", sans-serif';
    ctx.fillText([...key].slice(0, 2).join('').toUpperCase(), 256, 180, 74);
    ctx.font = '900 28px "Microsoft YaHei", sans-serif';
    ctx.fillStyle = accent;
    ctx.fillText(key, 256, 350, 196);
    // Rear wordmark + number wrapped on seam
    for (const ox of [0, 512]) {
      ctx.save(); ctx.translate(ox, 0);
      ctx.fillStyle = '#f4f7fb'; ctx.font = '900 26px "Microsoft YaHei", sans-serif';
      ctx.fillText(key, 0, 138, 168);
      ctx.fillStyle = accent; ctx.font = '900 124px Impact, sans-serif';
      ctx.fillText('01', 0, 272);
      ctx.restore();
    }
    const tex = new THREE.CanvasTexture(canvas);
    tex.colorSpace = THREE.SRGBColorSpace;
    tex.anisotropy = 4;
    tex.wrapS = THREE.RepeatWrapping;
    tex.wrapT = THREE.ClampToEdgeWrapping;
    if (customTextures.size >= MAX_CUSTOM_TEXTURES) {
      const oldestKey = customTextures.keys().next().value;
      const oldestTex = customTextures.get(oldestKey);
      customTextures.delete(oldestKey);
      oldestTex?.dispose?.();
    }
    customTextures.set(key, tex);
    return tex;
  }

  // Sculpted high-detail Victorian top hat geometry (crown + curved brim + satin band + bow + buckle).
  function buildTopHat(root, item, materials) {
    const crownMat = new THREE.MeshPhysicalMaterial({
      color: item.crown, roughness: 0.78, metalness: 0.04,
      sheen: 0.85, sheenRoughness: 0.52, sheenColor: new THREE.Color(item.sheen)
    });
    const innerMat = new THREE.MeshStandardMaterial({ color: 0x110e14, roughness: 0.92, metalness: 0.02, side: THREE.BackSide });
    const ribbonMat = new THREE.MeshPhysicalMaterial({
      color: item.ribbon, roughness: 0.28, metalness: 0.12,
      clearcoat: 0.35, clearcoatRoughness: 0.32
    });
    const buckleMat = new THREE.MeshStandardMaterial({ color: item.buckle, roughness: 0.24, metalness: 0.88 });
    materials.push(crownMat, innerMat, ribbonMat, buckleMat);

    const hatGeo = getSharedGeo('tophat-body', () => {
      // Lathe profile in gearSockets.head coordinates (sits cleanly over Semibot's 0.253 head dome).
      const pts = [
        new THREE.Vector2(0.248, -0.025), // inner head grip lip
        new THREE.Vector2(0.278, -0.014), // under-brim start
        new THREE.Vector2(0.355, -0.010), // mid brim
        new THREE.Vector2(0.422, 0.016),  // rolled outer brim lower
        new THREE.Vector2(0.432, 0.038),  // rolled outer brim lip
        new THREE.Vector2(0.415, 0.048),  // upper brim curl
        new THREE.Vector2(0.360, 0.022),  // upper brim curve
        new THREE.Vector2(0.282, 0.018),  // brim-to-crown junction
        new THREE.Vector2(0.270, 0.105),  // lower crown waist (gentle hourglass)
        new THREE.Vector2(0.264, 0.195),  // mid crown waist
        new THREE.Vector2(0.276, 0.305),  // upper crown flare
        new THREE.Vector2(0.292, 0.388),  // crown top outer rim
        new THREE.Vector2(0.272, 0.404),  // rounded crown top bevel
        new THREE.Vector2(0.180, 0.398),  // slight plush top dish
        new THREE.Vector2(0.001, 0.396)   // top center
      ];
      return new THREE.LatheGeometry(pts, 36);
    });

    const bandGeo = getSharedGeo('tophat-band', () => {
      const pts = [
        new THREE.Vector2(0.281, 0.020),
        new THREE.Vector2(0.284, 0.026),
        new THREE.Vector2(0.276, 0.072),
        new THREE.Vector2(0.272, 0.104),
        new THREE.Vector2(0.268, 0.108)
      ];
      return new THREE.LatheGeometry(pts, 36);
    });

    const trimRingGeo = getSharedGeo('tophat-trim', () => new THREE.TorusGeometry(0.273, 0.0045, 8, 36));
    const buckleFrameGeo = getSharedGeo('tophat-buckle', () => {
      const s = new THREE.Shape();
      s.moveTo(-0.042, -0.046); s.lineTo(0.042, -0.046); s.lineTo(0.042, 0.046); s.lineTo(-0.042, 0.046); s.closePath();
      const hole = new THREE.Path();
      hole.moveTo(-0.026, -0.030); hole.lineTo(0.026, -0.030); hole.lineTo(0.026, 0.030); hole.lineTo(-0.026, 0.030); hole.closePath();
      s.holes.push(hole);
      const g = new THREE.ExtrudeGeometry(s, { depth: 0.010, bevelEnabled: true, bevelThickness: 0.003, bevelSize: 0.003, bevelSegments: 2 });
      g.center();
      return g;
    });
    const bowLoopGeo = getSharedGeo('tophat-bow', () => {
      const g = new THREE.TorusGeometry(0.032, 0.011, 8, 16);
      g.scale(1.25, 0.72, 0.45);
      return g;
    });
    const pinGeo = getSharedGeo('tophat-pin', () => new THREE.BoxGeometry(0.006, 0.068, 0.006));

    const crown = new THREE.Mesh(hatGeo, crownMat);
    crown.castShadow = true;
    const inner = new THREE.Mesh(hatGeo, innerMat);
    const band = new THREE.Mesh(bandGeo, ribbonMat);
    const goldPiping = new THREE.Mesh(trimRingGeo, buckleMat);
    goldPiping.rotation.x = Math.PI / 2;
    goldPiping.position.y = 0.105;

    // Front-left metallic buckle + silk side bow
    const buckle = new THREE.Mesh(buckleFrameGeo, buckleMat);
    buckle.position.set(0.115, 0.064, 0.256);
    buckle.rotation.y = 0.42;
    const pin = new THREE.Mesh(pinGeo, buckleMat);
    pin.position.set(0.115, 0.064, 0.260);
    pin.rotation.set(0, 0.42, 0.12);

    const bowL = new THREE.Mesh(bowLoopGeo, ribbonMat);
    bowL.position.set(0.165, 0.064, 0.232);
    bowL.rotation.set(0.08, 0.62, 0.16);
    const bowR = new THREE.Mesh(bowLoopGeo, ribbonMat);
    bowR.position.set(0.068, 0.064, 0.272);
    bowR.rotation.set(-0.08, 0.22, -0.16);

    root.add(crown, inner, band, goldPiping, buckle, pin, bowL, bowR);
  }

  // Sculpted high-detail navigator/aviator sunglasses (zero eye/head clipping!).
  function buildSunglasses(root, item, materials) {
    const frameMat = new THREE.MeshStandardMaterial({ color: item.frame, roughness: 0.22, metalness: 0.90 });
    const tipMat = new THREE.MeshStandardMaterial({ color: item.tip, roughness: 0.62, metalness: 0.12 });
    const padMat = new THREE.MeshPhysicalMaterial({ color: 0xe8e2d8, roughness: 0.30, transparent: true, opacity: 0.62 });
    const lensMat = new THREE.MeshPhysicalMaterial({
      color: item.lens, sheen: 0.25, sheenColor: new THREE.Color(item.tint),
      roughness: 0.06, metalness: 0.18, clearcoat: 1.0, clearcoatRoughness: 0.04,
      reflectivity: 0.98, transparent: true, opacity: 0.46, depthWrite: false, side: THREE.DoubleSide
    });
    materials.push(frameMat, tipMat, padMat, lensMat);

    // Classic sleek aviator-wayfarer silhouette for each eye (eyes sit at x = ±0.121, r = 0.106).
    function lensShape(scale = 1) {
      const s = new THREE.Shape();
      const k = scale;
      s.moveTo(-0.095 * k, 0.068 * k);
      s.quadraticCurveTo(0, 0.084 * k, 0.098 * k, 0.066 * k);
      s.quadraticCurveTo(0.118 * k, 0.030 * k, 0.106 * k, -0.042 * k);
      s.quadraticCurveTo(0.082 * k, -0.096 * k, -0.008 * k, -0.094 * k);
      s.quadraticCurveTo(-0.094 * k, -0.086 * k, -0.108 * k, -0.018 * k);
      s.quadraticCurveTo(-0.114 * k, 0.036 * k, -0.095 * k, 0.068 * k);
      return s;
    }

    const rimGeo = getSharedGeo('sunglasses-rim', () => {
      const outer = lensShape(1.09);
      outer.holes.push(lensShape(0.95));
      const g = new THREE.ExtrudeGeometry(outer, {
        depth: 0.016, curveSegments: 16, bevelEnabled: true, bevelThickness: 0.004, bevelSize: 0.004, bevelSegments: 2
      });
      g.center();
      return g;
    });
    const lensGeo = getSharedGeo('sunglasses-lens', () => {
      const g = new THREE.ShapeGeometry(lensShape(0.98), 16);
      return g;
    });
    const bridgeGeo = getSharedGeo('sunglasses-bridge', () => new THREE.CylinderGeometry(0.007, 0.007, 0.086, 12));
    const browBarGeo = getSharedGeo('sunglasses-brow', () => new THREE.CylinderGeometry(0.006, 0.006, 0.255, 12));
    const hingeGeo = getSharedGeo('sunglasses-hinge', () => new THREE.BoxGeometry(0.028, 0.022, 0.024));
    const rivetGeo = getSharedGeo('sunglasses-rivet', () => new THREE.SphereGeometry(0.0045, 8, 8));
    const nosePadGeo = getSharedGeo('sunglasses-pad', () => {
      const g = new THREE.SphereGeometry(0.012, 10, 8);
      g.scale(0.55, 1.35, 0.45);
      return g;
    });
    const templeGeo = getSharedGeo('sunglasses-temple', () => {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0, 0.034, 0.002),
        new THREE.Vector3(0.018, 0.036, -0.065),
        new THREE.Vector3(0.022, 0.034, -0.260),
        new THREE.Vector3(0.020, 0.028, -0.430)
      ]);
      return new THREE.TubeGeometry(curve, 16, 0.0065, 8, false);
    });
    const earTipGeo = getSharedGeo('sunglasses-eartip', () => {
      const curve = new THREE.CatmullRomCurve3([
        new THREE.Vector3(0.020, 0.029, -0.370),
        new THREE.Vector3(0.018, 0.022, -0.455),
        new THREE.Vector3(0.012, -0.022, -0.505)
      ]);
      return new THREE.TubeGeometry(curve, 12, 0.0105, 8, false);
    });

    // Double bridge & top brow bar
    const bridge = new THREE.Mesh(bridgeGeo, frameMat);
    bridge.rotation.z = Math.PI / 2;
    bridge.position.set(0, 0.026, 0.018);
    const browBar = new THREE.Mesh(browBarGeo, frameMat);
    browBar.rotation.z = Math.PI / 2;
    browBar.position.set(0, 0.078, 0.012);
    root.add(bridge, browBar);

    for (const side of [-1, 1]) {
      const eyeGroup = new THREE.Group();
      eyeGroup.position.set(side * 0.128, 0, 0.014);
      eyeGroup.rotation.y = -side * 0.10; // gentle wrap around the face
      const rim = new THREE.Mesh(rimGeo, frameMat);
      rim.scale.x = side;
      rim.castShadow = true;
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.scale.x = side;
      lens.position.z = 0.002;
      const pad = new THREE.Mesh(nosePadGeo, padMat);
      pad.position.set(-side * 0.095, 0.002, -0.012);
      pad.rotation.y = side * 0.45;
      eyeGroup.add(rim, lens, pad);
      root.add(eyeGroup);

      // Hinge + twin metallic rivets + sweeping temple arm outside head radius (0.253 -> x = ±0.268)
      const hinge = new THREE.Mesh(hingeGeo, frameMat);
      hinge.position.set(side * 0.246, 0.036, 0.000);
      const rivetTop = new THREE.Mesh(rivetGeo, frameMat);
      rivetTop.position.set(side * 0.248, 0.042, 0.013);
      const rivetBot = new THREE.Mesh(rivetGeo, frameMat);
      rivetBot.position.set(side * 0.248, 0.030, 0.013);

      const temple = new THREE.Mesh(templeGeo, frameMat);
      temple.scale.x = side;
      temple.position.set(side * 0.250, 0, 0);
      const earTip = new THREE.Mesh(earTipGeo, tipMat);
      earTip.scale.x = side;
      earTip.position.set(side * 0.250, 0, 0);

      root.add(hinge, rivetTop, rivetBot, temple, earTip);
    }
  }

  // Sculpted tailored CS2 esports jersey (torso LatheGeometry + articulated short sleeves!).
  function buildTeamJersey(root, team, materials, onUpdate) {
    const torsoMat = new THREE.MeshPhysicalMaterial({
      color: 0xffffff, roughness: 0.82, metalness: 0.04,
      sheen: 0.45, sheenRoughness: 0.65, sheenColor: new THREE.Color(0x9fb0c8),
      side: THREE.DoubleSide
    });
    const sleeveMat = new THREE.MeshPhysicalMaterial({
      color: 0x1b1418, roughness: 0.80, metalness: 0.05,
      sheen: 0.42, sheenRoughness: 0.65, sheenColor: new THREE.Color(0x9fb0c8),
      side: THREE.DoubleSide
    });
    const cuffMat = new THREE.MeshStandardMaterial({ color: 0xd9b574, roughness: 0.62, metalness: 0.14 });
    materials.push(torsoMat, sleeveMat, cuffMat);

    // Tailored torso shell: clears Semibot 488 (r=0.280, y=-0.022..0.617) & 486 (r=0.294, y=-0.036..0.246)
    // with crisp waist hem, chest taper, and ribbed athletic collar.
    const jerseyTorsoGeo = getSharedGeo('jersey-torso', () => {
      const pts = [
        new THREE.Vector2(0.304, -0.026), // tucked inner bottom edge
        new THREE.Vector2(0.318, -0.022), // stitched waist hem outer
        new THREE.Vector2(0.320, 0.075),  // lower hip drape
        new THREE.Vector2(0.314, 0.205),  // athletic waist contour
        new THREE.Vector2(0.308, 0.340),  // mid chest
        new THREE.Vector2(0.304, 0.475),  // upper chest
        new THREE.Vector2(0.296, 0.562),  // shoulder taper
        new THREE.Vector2(0.278, 0.598),  // ribbed collar outer
        new THREE.Vector2(0.264, 0.602)   // collar inner lip
      ];
      const g = new THREE.LatheGeometry(pts, 36, Math.PI, Math.PI * 2);
      g.computeVertexNormals();
      return g;
    });

    const collarRingGeo = getSharedGeo('jersey-collar-ring', () => {
      const g = new THREE.TorusGeometry(0.273, 0.011, 10, 36);
      g.rotateX(Math.PI / 2);
      return g;
    });

    const sleeveGeo = getSharedGeo('jersey-sleeve', () => {
      // Fits cleanly over Semibot upper arm (radius ~0.071, y = +0.02..-0.24 in arm local space).
      const pts = [
        new THREE.Vector2(0.088, -0.215), // sleeve cuff opening
        new THREE.Vector2(0.095, -0.195), // lower sleeve
        new THREE.Vector2(0.100, -0.095), // mid sleeve
        new THREE.Vector2(0.098, 0.005),  // shoulder cap
        new THREE.Vector2(0.055, 0.032),  // rounded shoulder dome
        new THREE.Vector2(0.001, 0.036)
      ];
      return new THREE.LatheGeometry(pts, 20);
    });
    const sleeveCuffGeo = getSharedGeo('jersey-sleeve-cuff', () => {
      const g = new THREE.TorusGeometry(0.092, 0.009, 8, 20);
      g.rotateX(Math.PI / 2);
      return g;
    });

    const torsoMesh = new THREE.Mesh(jerseyTorsoGeo, torsoMat);
    torsoMesh.castShadow = true;
    const collarRing = new THREE.Mesh(collarRingGeo, cuffMat);
    collarRing.position.y = 0.598;
    root.add(torsoMesh, collarRing);

    // Articulated sleeves: attached to avatar's arm joints when worn, or resting at sides in 3D preview/icon!
    const sleeves = [-1, 1].map(side => {
      const grp = new THREE.Group();
      grp.name = side < 0 ? 'jersey-sleeve-r' : 'jersey-sleeve-l';
      const cloth = new THREE.Mesh(sleeveGeo, sleeveMat);
      cloth.castShadow = true;
      const cuff = new THREE.Mesh(sleeveCuffGeo, cuffMat);
      cuff.position.y = -0.205;
      grp.add(cloth, cuff);
      // Default resting offset in torso space for 3D icon & inspector preview.
      grp.position.set(side * 0.305, 0.525, 0);
      grp.rotation.z = side * 0.24;
      root.add(grp);
      return grp;
    });

    let activeTeam = null;
    function setTeam(nextTeam) {
      const normalized = String(nextTeam || 'none').trim() || 'none';
      if (normalized === activeTeam) return;
      activeTeam = normalized;
      const key = normalized.toLowerCase();
      const meta = jerseyMeta.get(key);
      if (meta) {
        torsoMat.map = loadJerseyTexture(meta.slug, () => {
          torsoMat.needsUpdate = true;
          onUpdate?.();
        });
        sleeveMat.color.setHex(meta.sleeve);
        cuffMat.color.setHex(meta.cuff);
      } else {
        torsoMat.map = customJerseyTexture(normalized);
        sleeveMat.color.setHex(0x181c26);
        let h = 2166136261;
        for (const ch of normalized) h = Math.imul(h ^ ch.codePointAt(0), 16777619);
        cuffMat.color.setHSL(((h >>> 0) % 360) / 360, 0.78, 0.58);
        onUpdate?.();
      }
      torsoMat.needsUpdate = true;
    }

    setTeam(team);
    return { sleeves, setTeam };
  }

  function create(id, options = {}) {
    if (!Object.hasOwn(items, id)) return null;
    const item = items[id];
    const root = new THREE.Group();
    root.name = 'gear:' + id;
    const materials = [];
    let sleeves = null;
    let setTeamFn = () => {};
    let readyResolve;
    const ready = new Promise(r => { readyResolve = r; });

    if (id === 'top-hat' || id === 'red-hat') {
      buildTopHat(root, item, materials);
      readyResolve();
    } else if (id === 'sunglasses') {
      buildSunglasses(root, item, materials);
      readyResolve();
    } else if (id === 'team-jersey') {
      const initialTeam = options.team ?? window.cinemaSettings?.get?.().team ?? 'none';
      let resolved = false;
      const done = () => {
        if (!resolved) { resolved = true; readyResolve(); }
        options.onUpdate?.();
      };
      const built = buildTeamJersey(root, initialTeam, materials, done);
      sleeves = built.sleeves;
      setTeamFn = built.setTeam;
      // Fallback resolve so icons/previews never hang if offline/cached.
      setTimeout(done, 150);
    } else {
      readyResolve();
    }

    return {
      root,
      ready,
      sleeves,
      setTeam: setTeamFn,
      dispose() {
        root.removeFromParent();
        if (sleeves) for (const s of sleeves) s.removeFromParent();
        materials.forEach(m => m.dispose());
      }
    };
  }

  window.cinemaGear = { slots, items, create };
})();
