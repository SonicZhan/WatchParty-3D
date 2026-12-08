'use strict';

(() => {
  // Team marks and their original source credits are shared with the tickets.
  // See assets/tickets/README.md for the respective rights holders.
  // Format: [fileSlug, accentColor, badgeBgColor, borderColor]
  // Bright/white/vivid logos (Spirit, NAVI, Vitality, Falcons, FaZe, MOUZ, G2, THE ONE)
  // sit on deep dark LED badges so they never wash out or look inverted;
  // dark/black-heavy logos (FURIA, The MongolZ, TYLOO, Lynn Vision) sit on crisp silver-ivory badges.
  const marks = new Map(Object.entries({
    furia:        ['furia',      '#d6c9ff', '#eceff4', '#a896e8'],
    'the one':    ['theone',     '#64adff', '#0a1424', '#4b9bff'],
    vitality:     ['vitality',   '#ffdb43', '#101116', '#f6cb1a'],
    navi:         ['navi',       '#ffe54b', '#101116', '#f7df1e'],
    'team spirit':['spirit',     '#66f7d2', '#091513', '#2be0a8'],
    faze:         ['faze',       '#ff6b79', '#140c10', '#e02437'],
    g2:           ['g2',         '#ff8c94', '#101116', '#e03946'],
    mouz:         ['mouz',       '#ff655f', '#150c0f', '#d91f2a'],
    falcons:      ['falcons',    '#49ffa2', '#081812', '#00c96f'],
    'the mongolz':['mongolz',    '#ffbc69', '#eee9e0', '#d49a3a'],
    tyloo:        ['tyloo',      '#ff615e', '#f2ece6', '#cf252c'],
    'lynn vision':['lynnvision', '#f7bc64', '#eceff4', '#d99c34']
  }));

  function roundedFrameGeometry(w, h, depth, radius) {
    const s = new THREE.Shape();
    const x = -w / 2, y = -h / 2, r = Math.min(radius, w / 2, h / 2);
    s.moveTo(x + r, y);
    s.lineTo(x + w - r, y);
    s.quadraticCurveTo(x + w, y, x + w, y + r);
    s.lineTo(x + w, y + h - r);
    s.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
    s.lineTo(x + r, y + h);
    s.quadraticCurveTo(x, y + h, x, y + h - r);
    s.lineTo(x, y + r);
    s.quadraticCurveTo(x, y, x + r, y);
    const g = new THREE.ExtrudeGeometry(s, {
      depth, bevelEnabled: true, bevelThickness: 0.005, bevelSize: 0.005, bevelSegments: 2
    });
    g.center();
    return g;
  }

  function create(id, design = {}, onTextureChange) {
    const root = new THREE.Group(), geometries = [], materials = [];
    root.name = 'spectator-' + id;
    let texture, activeImage, lightRim, glowColor = null, generation = 0, key, setDesign = () => {};
    let updateLightFn = () => {};
    let getBeamWorldFn = null;

    if (id === 'lightboard' || id === 'artboard') {
      const light = id === 'lightboard', w = 0.88, h = 0.39, boardDepth = light ? 0.020 : 0.015;
      const canvas = document.createElement('canvas');
      canvas.width = 512; canvas.height = 224;
      const ctx = canvas.getContext('2d');
      texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const face = light ? new THREE.MeshBasicMaterial({ map: texture, toneMapped: false })
        : new THREE.MeshStandardMaterial({ map: texture, roughness: 0.86 });
      const rim = new THREE.MeshStandardMaterial({
        color: light ? 0x1d2331 : 0x8e6039,
        roughness: light ? 0.36 : 0.64,
        metalness: light ? 0.52 : 0.08
      });
      const hardware = new THREE.MeshStandardMaterial({ color: 0xc2c7d0, roughness: 0.24, metalness: 0.86 });
      const gripMat = new THREE.MeshStandardMaterial({ color: 0x181a20, roughness: 0.78, metalness: 0.16 });
      const bumperMat = new THREE.MeshStandardMaterial({ color: 0x12141a, roughness: 0.85, metalness: 0.10 });
      if (light) lightRim = rim;
      materials.push(face, rim, hardware, gripMat, bumperMat);

      const shellGeo = roundedFrameGeometry(w, h, boardDepth, 0.032);
      const faceGeo = new THREE.PlaneGeometry(w - 0.042, h - 0.042);
      const cornerGeo = new THREE.BoxGeometry(0.048, 0.048, boardDepth + 0.014);
      const handleGeo = new THREE.CylinderGeometry(0.014, 0.015, 0.155, 14);
      const collarGeo = new THREE.CylinderGeometry(0.020, 0.018, 0.020, 14);
      geometries.push(shellGeo, faceGeo, cornerGeo, handleGeo, collarGeo);

      const board = new THREE.Group();
      board.position.y = 0.125;
      root.add(board);

      const casing = new THREE.Mesh(shellGeo, rim);
      casing.name = 'board-casing';
      casing.castShadow = true;
      board.add(casing);

      const faceOffset = boardDepth / 2 + 0.0058;
      const frontFace = new THREE.Mesh(faceGeo, face);
      frontFace.position.z = faceOffset;
      board.add(frontFace);
      const backFace = new THREE.Mesh(faceGeo, face);
      backFace.position.z = -faceOffset;
      backFace.rotation.y = Math.PI;
      board.add(backFace);

      // Protective corner bumpers
      for (const sx of [-1, 1]) for (const sy of [-1, 1]) {
        const c = new THREE.Mesh(cornerGeo, bumperMat);
        c.position.set(sx * (w / 2 - 0.012), sy * (h / 2 - 0.012), 0);
        board.add(c);
      }

      // Dual ergonomic bottom grips aligned with the robot's two hands (eliminates clipping!)
      for (const sx of [-1, 1]) {
        const hx = sx * 0.255;
        const handle = new THREE.Mesh(handleGeo, gripMat);
        handle.position.set(hx, -h / 2 - 0.068, 0);
        const col = new THREE.Mesh(collarGeo, hardware);
        col.position.set(hx, -h / 2 - 0.006, 0);
        board.add(handle, col);
      }

      if (light) {
        const packGeo = new THREE.BoxGeometry(0.145, 0.052, 0.028);
        const ledDotGeo = new THREE.SphereGeometry(0.005, 8, 8);
        const ledDotMat = new THREE.MeshBasicMaterial({ color: 0x5effa8 });
        geometries.push(packGeo, ledDotGeo);
        materials.push(ledDotMat);
        const pack = new THREE.Mesh(packGeo, gripMat);
        pack.position.set(0, -h / 2 + 0.020, 0);
        const dot = new THREE.Mesh(ledDotGeo, ledDotMat);
        dot.position.set(0.048, -h / 2 + 0.020, 0.015);
        board.add(pack, dot);
      } else {
        const clipGeo = new THREE.BoxGeometry(0.16, 0.036, 0.032);
        const wireGeo = new THREE.TorusGeometry(0.020, 0.0035, 8, 16);
        geometries.push(clipGeo, wireGeo);
        const clip = new THREE.Mesh(clipGeo, hardware);
        clip.position.set(0, h / 2 - 0.004, 0);
        const wire = new THREE.Mesh(wireGeo, hardware);
        wire.position.set(0, h / 2 + 0.018, 0);
        board.add(clip, wire);
      }

      function paint(value, brand, img) {
        const W = canvas.width, H = canvas.height;
        ctx.fillStyle = light ? '#1a2130' : '#9c714a'; ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = light ? '#080c15' : '#fff8e7'; ctx.fillRect(7, 7, W - 14, H - 14);
        if (light) {
          const accent = brand?.[1] || '#9fe9ff';
          const badgeBg = brand?.[2] || '#0c1320';
          const borderCol = brand?.[3] || accent;
          glowColor = accent;
          rim.emissive.set(accent);
          rim.emissiveIntensity = 0.36;

          // Subtle top & bottom LED marquee bulbs
          ctx.fillStyle = accent;
          for (let x = 16; x < W - 12; x += 14) {
            ctx.fillRect(x, 14, 5, 4); ctx.fillRect(x, H - 18, 5, 4);
          }

          const logoWidth = img ? 124 : 0;
          if (img) {
            // Rounded emblem medallion matched to each logo's real brightness (fixes Spirit white-on-white inversion!)
            const bx = 20, by = 46, bw = 114, bh = 132, br = 14;
            ctx.save();
            ctx.beginPath();
            ctx.roundRect(bx, by, bw, bh, br);
            ctx.fillStyle = badgeBg;
            ctx.fill();
            ctx.lineWidth = 2.5;
            ctx.strokeStyle = borderCol;
            ctx.stroke();
            ctx.clip();
            const isDarkBg = badgeBg.startsWith('#0') || badgeBg.startsWith('#1');
            if (isDarkBg) {
              ctx.shadowColor = borderCol;
              ctx.shadowBlur = 12;
            }
            const k = Math.min(92 / img.naturalWidth, 102 / img.naturalHeight);
            const dw = img.naturalWidth * k, dh = img.naturalHeight * k;
            ctx.drawImage(img, bx + (bw - dw) / 2, by + (bh - dh) / 2, dw, dh);
            ctx.restore();
          }

          const name = value && value !== 'none' ? value : '加油！';
          const room = W - logoWidth - 44;
          let size = 86;
          do { ctx.font = '900 ' + size + 'px "Microsoft YaHei",Arial,sans-serif'; size -= 2; }
          while (size > 16 && ctx.measureText(name).width > room);
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = accent;
          ctx.shadowColor = accent; ctx.shadowBlur = 9; ctx.fillText(name, (W + logoWidth) / 2, H / 2 + 2, room);
          ctx.shadowBlur = 0;
          ctx.fillStyle = 'rgba(4,12,20,.18)';
          for (let y = 30; y < H - 26; y += 5) ctx.fillRect(9, y, W - 18, 1);
        } else if (img) {
          const k = Math.min((W - 18) / img.naturalWidth, (H - 18) / img.naturalHeight);
          ctx.drawImage(img, (W - img.naturalWidth * k) / 2, (H - img.naturalHeight * k) / 2, img.naturalWidth * k, img.naturalHeight * k);
        }
        texture.needsUpdate = true;
        onTextureChange?.();
      }
      setDesign = next => {
        const value = light ? String(next?.team || 'none').slice(0, 48) : String(next?.art || '');
        if (value === key) return;
        key = value;
        const token = ++generation, brand = light && marks.get(value.toLowerCase());
        const src = light ? (brand && 'assets/tickets/' + brand[0] + '.png') :
          (value.length <= 24000 && /^data:image\/jpeg;base64,[A-Za-z0-9+/]+={0,2}$/.test(value) && value);
        if (activeImage) activeImage.onload = null;
        paint(value, brand, null);
        if (src) {
          const img = activeImage = new Image();
          img.onload = () => { if (generation === token) paint(value, brand, img); };
          img.src = src;
        }
      };
      setDesign(design);
      updateLightFn = (time, raised) => {
        if (lightRim) lightRim.emissiveIntensity = 0.36 + raised * (0.22 + 0.16 * Math.sin(time * 4));
      };
    } else if (id === 'flashlight') {
      // High-detail machined cinema usher flashlight pointing along +Z with cooling fins,
      // crenellated bezel, parabolic reflector, knurled grip, tail lanyard loop & volumetric beam.
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x20242c, roughness: 0.36, metalness: 0.80 });
      const gripMat = new THREE.MeshStandardMaterial({ color: 0x14161b, roughness: 0.86, metalness: 0.14 });
      const brassMat = new THREE.MeshStandardMaterial({ color: 0xcfa96c, roughness: 0.24, metalness: 0.88 });
      const reflectorMat = new THREE.MeshStandardMaterial({ color: 0xeaf0f8, roughness: 0.10, metalness: 0.96, side: THREE.DoubleSide });
      const switchMat = new THREE.MeshStandardMaterial({ color: 0xa22e3a, roughness: 0.45, metalness: 0.22, emissive: new THREE.Color(0x551218), emissiveIntensity: 0.2 });
      const lensMat = new THREE.MeshPhysicalMaterial({
        color: 0xdceaf6, roughness: 0.08, metalness: 0.10, clearcoat: 1.0, clearcoatRoughness: 0.04,
        emissive: new THREE.Color(0xfff1cf), emissiveIntensity: 0, transparent: true, opacity: 0.86
      });
      materials.push(bodyMat, gripMat, brassMat, reflectorMat, switchMat, lensMat);

      const profile = [
        new THREE.Vector2(0.001, -0.178),
        new THREE.Vector2(0.036, -0.178),
        new THREE.Vector2(0.044, -0.168), // tail cap chamfer
        new THREE.Vector2(0.044, -0.132),
        new THREE.Vector2(0.040, -0.128), // grip groove start
        new THREE.Vector2(0.040, 0.042),  // grip barrel
        new THREE.Vector2(0.046, 0.052),  // switch collar
        new THREE.Vector2(0.046, 0.086),
        new THREE.Vector2(0.058, 0.104),  // head flare
        new THREE.Vector2(0.068, 0.122),
        new THREE.Vector2(0.072, 0.176),  // outer bezel
        new THREE.Vector2(0.062, 0.176),  // bezel inner rim
        new THREE.Vector2(0.054, 0.144),  // recessed reflector well
        new THREE.Vector2(0.016, 0.120),
        new THREE.Vector2(0.001, 0.120)
      ];
      const chassisGeo = new THREE.LatheGeometry(profile, 28);
      chassisGeo.rotateX(Math.PI / 2);
      const reflectorGeo = new THREE.LatheGeometry([
        new THREE.Vector2(0.014, 0.122),
        new THREE.Vector2(0.055, 0.166)
      ], 24);
      reflectorGeo.rotateX(Math.PI / 2);
      const finGeo = new THREE.TorusGeometry(0.067, 0.0045, 8, 28);
      const gripRibGeo = new THREE.TorusGeometry(0.0428, 0.0032, 6, 20);
      const ringGeo = new THREE.TorusGeometry(0.070, 0.0050, 8, 28);
      const tailRingGeo = new THREE.TorusGeometry(0.022, 0.0035, 8, 16);
      const buttonBaseGeo = new THREE.CylinderGeometry(0.016, 0.018, 0.010, 14);
      const buttonGeo = new THREE.CylinderGeometry(0.011, 0.012, 0.014, 14);
      const ledDieGeo = new THREE.CircleGeometry(0.014, 14);
      const lensGeo = new THREE.CircleGeometry(0.059, 24);
      const crownNotchGeo = new THREE.BoxGeometry(0.014, 0.009, 0.014);
      geometries.push(chassisGeo, reflectorGeo, finGeo, gripRibGeo, ringGeo, tailRingGeo, buttonBaseGeo, buttonGeo, ledDieGeo, lensGeo, crownNotchGeo);

      const chassis = new THREE.Mesh(chassisGeo, bodyMat);
      chassis.castShadow = true;
      const reflector = new THREE.Mesh(reflectorGeo, reflectorMat);
      const brassRing = new THREE.Mesh(ringGeo, brassMat);
      brassRing.position.z = 0.168;
      const tailLoop = new THREE.Mesh(tailRingGeo, brassMat);
      tailLoop.position.set(0, -0.010, -0.186);
      tailLoop.rotation.x = Math.PI / 2;

      const btnBase = new THREE.Mesh(buttonBaseGeo, brassMat);
      btnBase.position.set(0, 0.045, 0.068);
      const powerBtn = new THREE.Mesh(buttonGeo, switchMat);
      powerBtn.position.set(0, 0.051, 0.068);
      const ledDie = new THREE.Mesh(ledDieGeo, lensMat);
      ledDie.position.z = 0.123;
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.z = 0.170;

      root.add(chassis, reflector, brassRing, tailLoop, btnBase, powerBtn, ledDie, lens);
      // Cooling fins on head
      for (const fz of [0.118, 0.132, 0.146]) {
        const fin = new THREE.Mesh(finGeo, bodyMat);
        fin.position.z = fz;
        root.add(fin);
      }
      // Tactile grip ribs along handle
      for (let gz = -0.114; gz <= 0.026; gz += 0.020) {
        const rib = new THREE.Mesh(gripRibGeo, gripMat);
        rib.position.z = gz;
        root.add(rib);
      }
      // Crenellated tactical bezel teeth
      for (let k = 0; k < 6; k++) {
        const a = (k / 6) * Math.PI * 2;
        const tooth = new THREE.Mesh(crownNotchGeo, bodyMat);
        tooth.position.set(Math.cos(a) * 0.067, Math.sin(a) * 0.067, 0.180);
        tooth.rotation.z = a;
        root.add(tooth);
      }

      const emitter = new THREE.Object3D();
      emitter.position.set(0, 0, 0.184);
      root.add(emitter);

      // Volumetric spotlight beam cone: narrow (0.052) at lens (z=0), expanding cleanly along +Z.
      const beamLen = 12.5;
      const beamGeo = new THREE.CylinderGeometry(4.8, 0.052, beamLen, 32, 1, true);
      beamGeo.translate(0, beamLen / 2, 0);
      beamGeo.rotateX(Math.PI / 2);
      geometries.push(beamGeo);

      const beamMat = new THREE.ShaderMaterial({
        uniforms: {
          uColor: { value: new THREE.Color(0xfff1d2) },
          uOpacity: { value: 0 },
          uEdgePow: { value: 2.35 },
          uTime: { value: 0 }
        },
        vertexShader: `
          varying vec2 vUv;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          varying float vViewDist;
          void main() {
            vUv = uv;
            vec4 mvPos = modelViewMatrix * vec4(position, 1.0);
            vViewDist = -mvPos.z;
            vNormalView = normalize(normalMatrix * normal);
            vViewDir = normalize(-mvPos.xyz);
            gl_Position = projectionMatrix * mvPos;
          }
        `,
        fragmentShader: `
          uniform vec3 uColor;
          uniform float uOpacity;
          uniform float uEdgePow;
          uniform float uTime;
          varying vec2 vUv;
          varying vec3 vNormalView;
          varying vec3 vViewDir;
          varying float vViewDist;
          void main() {
            float along = clamp(vUv.y, 0.0, 1.0);
            float nearFade = smoothstep(0.0, 0.025, along) * smoothstep(0.32, 1.25, vViewDist);
            float farFade = smoothstep(1.0, 0.82, along);
            float distFade = pow(max(0.0, 1.0 - along), 2.05) * farFade;
            float viewDot = clamp(abs(dot(normalize(vNormalView), normalize(vViewDir))), 0.0, 1.0);
            float edgeSoft = pow(viewDot, uEdgePow);
            float dust = 0.88 + 0.12 * sin(vUv.x * 20.0 + uTime * 0.7) * cos(along * 16.0 - uTime * 0.45);
            float alpha = uOpacity * nearFade * distFade * edgeSoft * dust;
            gl_FragColor = vec4(uColor, alpha);
          }
        `,
        transparent: true,
        blending: THREE.AdditiveBlending,
        depthWrite: false,
        side: THREE.DoubleSide,
        toneMapped: false
      });
      materials.push(beamMat);
      const beam = new THREE.Mesh(beamGeo, beamMat);
      beam.visible = false;
      beam.scale.setScalar(0);
      beam.renderOrder = 6;
      beam.frustumCulled = false;
      beam.raycast = () => {};
      emitter.add(beam);

      const forwardQuat = new THREE.Quaternion();
      getBeamWorldFn = (originOut, dirOut) => {
        emitter.updateWorldMatrix(true, false);
        emitter.getWorldPosition(originOut);
        emitter.getWorldQuaternion(forwardQuat);
        dirOut.set(0, 0, 1).applyQuaternion(forwardQuat).normalize();
      };
      updateLightFn = (time, raised, isFirstPerson = false) => {
        const on = raised > 0.05;
        lensMat.emissiveIntensity = on ? 2.8 * raised : 0;
        switchMat.emissiveIntensity = on ? 1.1 : 0.15;
        beam.visible = on;
        if (on) {
          beam.scale.setScalar(1);
          beamMat.uniforms.uTime.value = time;
          beamMat.uniforms.uEdgePow.value = isFirstPerson ? 1.55 : 2.35;
          beamMat.uniforms.uOpacity.value = (isFirstPerson ? 0.11 : 0.24) * raised;
        } else {
          beam.scale.setScalar(0);
          beamMat.uniforms.uOpacity.value = 0;
        }
      };
    } else if (id === 'binoculars') {
      // High-detail sculpted cinema/opera roof-prism binoculars with leatherette armor,
      // brass trim, knurled focus wheel, diopter ring, rubber eyecups & coated emerald lenses.
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x1a1d24, roughness: 0.72, metalness: 0.22 });
      const metalMat = new THREE.MeshStandardMaterial({ color: 0x2a2f3a, roughness: 0.30, metalness: 0.82 });
      const brassMat = new THREE.MeshStandardMaterial({ color: 0xd0ac70, roughness: 0.24, metalness: 0.90 });
      const rubberMat = new THREE.MeshStandardMaterial({ color: 0x121318, roughness: 0.88, metalness: 0.06 });
      const lensMat = new THREE.MeshPhysicalMaterial({
        color: 0x14464e, roughness: 0.05, metalness: 0.20,
        clearcoat: 1.0, clearcoatRoughness: 0.04, reflectivity: 0.98
      });
      materials.push(bodyMat, metalMat, brassMat, rubberMat, lensMat);

      const barrelProfile = [
        new THREE.Vector2(0.026, -0.105), // eyepiece cup rim
        new THREE.Vector2(0.038, -0.102),
        new THREE.Vector2(0.036, -0.072), // eyepiece stem
        new THREE.Vector2(0.044, -0.062), // prism housing rear
        new THREE.Vector2(0.048, 0.022),  // leatherette barrel mid
        new THREE.Vector2(0.058, 0.088),  // objective bell taper
        new THREE.Vector2(0.065, 0.132),  // objective bezel outer
        new THREE.Vector2(0.057, 0.132),  // objective recessed lip
        new THREE.Vector2(0.054, 0.114),
        new THREE.Vector2(0.001, 0.114)
      ];
      const barrelGeo = new THREE.LatheGeometry(barrelProfile, 24);
      barrelGeo.rotateX(Math.PI / 2);
      const eyecupGeo = new THREE.TorusGeometry(0.034, 0.007, 10, 20);
      const brassRingGeo = new THREE.TorusGeometry(0.063, 0.0045, 8, 24);
      const diopterRingGeo = new THREE.TorusGeometry(0.040, 0.0042, 8, 20);
      const objLensGeo = new THREE.CircleGeometry(0.055, 22);
      const eyeLensGeo = new THREE.CircleGeometry(0.027, 16);
      const bridgeFrontGeo = new THREE.BoxGeometry(0.156, 0.022, 0.034);
      const bridgeRearGeo = new THREE.BoxGeometry(0.146, 0.020, 0.026);
      const axleGeo = new THREE.CylinderGeometry(0.013, 0.013, 0.145, 16);
      axleGeo.rotateX(Math.PI / 2);
      const wheelGeo = new THREE.CylinderGeometry(0.024, 0.024, 0.046, 20);
      wheelGeo.rotateX(Math.PI / 2);
      const wheelRibGeo = new THREE.BoxGeometry(0.004, 0.050, 0.042);
      const lugGeo = new THREE.TorusGeometry(0.011, 0.0028, 6, 12);
      geometries.push(barrelGeo, eyecupGeo, brassRingGeo, diopterRingGeo, objLensGeo, eyeLensGeo, bridgeFrontGeo, bridgeRearGeo, axleGeo, wheelGeo, wheelRibGeo, lugGeo);

      for (const side of [-1, 1]) {
        const x = side * 0.090;
        const barrel = new THREE.Mesh(barrelGeo, bodyMat);
        barrel.position.set(x, 0, 0);
        barrel.castShadow = true;
        const cup = new THREE.Mesh(eyecupGeo, rubberMat);
        cup.position.set(x, 0, -0.104);
        const frontBrass = new THREE.Mesh(brassRingGeo, brassMat);
        frontBrass.position.set(x, 0, 0.122);
        const midBrass = new THREE.Mesh(diopterRingGeo, brassMat);
        midBrass.position.set(x, 0, -0.068);
        const objLens = new THREE.Mesh(objLensGeo, lensMat);
        objLens.position.set(x, 0, 0.122);
        const eyeLens = new THREE.Mesh(eyeLensGeo, lensMat);
        eyeLens.position.set(x, 0, -0.098);
        eyeLens.rotation.y = Math.PI;
        const lug = new THREE.Mesh(lugGeo, metalMat);
        lug.position.set(x + side * 0.052, 0.005, -0.012);
        lug.rotation.y = Math.PI / 2;
        root.add(barrel, cup, frontBrass, midBrass, objLens, eyeLens, lug);
      }

      const bridgeF = new THREE.Mesh(bridgeFrontGeo, metalMat);
      bridgeF.position.set(0, 0.004, 0.042);
      const bridgeR = new THREE.Mesh(bridgeRearGeo, metalMat);
      bridgeR.position.set(0, 0.004, -0.044);
      const axle = new THREE.Mesh(axleGeo, metalMat);
      axle.position.set(0, 0.006, 0.002);
      const wheel = new THREE.Mesh(wheelGeo, brassMat);
      wheel.position.set(0, 0.014, 0.000);
      for (let k = 0; k < 6; k++) {
        const rib = new THREE.Mesh(wheelRibGeo, bodyMat);
        rib.position.set(0, 0.014, 0.000);
        rib.rotation.z = (k / 6) * Math.PI;
        root.add(rib);
      }
      root.add(bridgeF, bridgeR, axle, wheel);
    }

    return {
      root,
      setDesign,
      updateLight: updateLightFn,
      getBeamWorld: getBeamWorldFn,
      getGlowColor: () => glowColor,
      dispose() {
        generation++;
        if (activeImage) activeImage.onload = null;
        root.removeFromParent();
        texture?.dispose();
        geometries.forEach(g => g.dispose());
        materials.forEach(m => m.dispose());
      }
    };
  }

  window.spectatorProps = { create };
})();
