'use strict';

(() => {
  // Team marks and their original source credits are shared with the tickets.
  // See assets/tickets/README.md for the respective rights holders.
  const marks = new Map(Object.entries({
    furia: ['furia', '#bda9ff'], 'the one': ['theone', '#64adff'], vitality: ['vitality', '#ffdb43'],
    navi: ['navi', '#ffe54b'], 'team spirit': ['spirit', '#9cf6df'], faze: ['faze', '#ff6b79'],
    g2: ['g2', '#ff989d'], mouz: ['mouz', '#ff655f'], falcons: ['falcons', '#49ffa2'],
    'the mongolz': ['mongolz', '#ffbc69'], tyloo: ['tyloo', '#ff615e'], 'lynn vision': ['lynnvision', '#f7bc64']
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
      const light = id === 'lightboard', w = 0.88, h = 0.39, boardDepth = light ? 0.018 : 0.014;
      const canvas = document.createElement('canvas');
      canvas.width = 512; canvas.height = 224;
      const ctx = canvas.getContext('2d');
      texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      const face = light ? new THREE.MeshBasicMaterial({ map: texture, toneMapped: false })
        : new THREE.MeshStandardMaterial({ map: texture, roughness: 0.88 });
      const rim = new THREE.MeshStandardMaterial({
        color: light ? 0x202736 : 0x8e6039,
        roughness: light ? 0.38 : 0.68,
        metalness: light ? 0.45 : 0.05
      });
      const hardware = new THREE.MeshStandardMaterial({ color: 0xb7bcc6, roughness: 0.28, metalness: 0.82 });
      const gripMat = new THREE.MeshStandardMaterial({ color: 0x1c1e24, roughness: 0.72, metalness: 0.15 });
      if (light) lightRim = rim;
      materials.push(face, rim, hardware, gripMat);

      const shellGeo = roundedFrameGeometry(w, h, boardDepth, 0.032);
      const faceGeo = new THREE.PlaneGeometry(w - 0.036, h - 0.036);
      geometries.push(shellGeo, faceGeo);

      const board = new THREE.Group();
      board.position.y = 0.115;
      root.add(board);

      const casing = new THREE.Mesh(shellGeo, rim);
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

      const gripGeo = new THREE.CylinderGeometry(0.013, 0.013, 0.16, 12);
      geometries.push(gripGeo);
      const grip = new THREE.Mesh(gripGeo, gripMat);
      grip.position.set(0, -h / 2 - 0.055, 0);
      board.add(grip);

      if (light) {
        const packGeo = new THREE.BoxGeometry(0.095, 0.045, 0.022);
        geometries.push(packGeo);
        const pack = new THREE.Mesh(packGeo, gripMat);
        pack.position.set(0, -h / 2 + 0.022, 0);
        board.add(pack);
      } else {
        const clipGeo = new THREE.BoxGeometry(0.14, 0.034, 0.030);
        geometries.push(clipGeo);
        const clip = new THREE.Mesh(clipGeo, hardware);
        clip.position.set(0, h / 2 - 0.006, 0);
        board.add(clip);
      }

      function paint(value, brand, img) {
        const W = canvas.width, H = canvas.height;
        ctx.fillStyle = light ? '#1a2130' : '#9c714a'; ctx.fillRect(0, 0, W, H);
        ctx.fillStyle = light ? '#090e18' : '#fff8e7'; ctx.fillRect(7, 7, W - 14, H - 14);
        if (light) {
          const accent = brand?.[1] || '#9fe9ff';
          glowColor = accent;
          rim.emissive.set(accent);
          rim.emissiveIntensity = 0.36;
          ctx.fillStyle = accent;
          for (let x = 16; x < W - 12; x += 14) {
            ctx.fillRect(x, 14, 5, 4); ctx.fillRect(x, H - 18, 5, 4);
          }
          const logoWidth = img ? 115 : 0;
          if (img) {
            ctx.fillStyle = '#eeeae3'; ctx.fillRect(20, 54, 102, 110);
            const k = Math.min(92 / img.naturalWidth, 96 / img.naturalHeight);
            ctx.drawImage(img, 71 - img.naturalWidth * k / 2, 109 - img.naturalHeight * k / 2, img.naturalWidth * k, img.naturalHeight * k);
          }
          const name = value && value !== 'none' ? value : '加油！';
          const room = W - logoWidth - 44;
          let size = 86;
          do { ctx.font = '900 ' + size + 'px "Microsoft YaHei",Arial,sans-serif'; size -= 2; }
          while (size > 16 && ctx.measureText(name).width > room);
          ctx.textAlign = 'center'; ctx.textBaseline = 'middle'; ctx.fillStyle = accent;
          ctx.shadowColor = accent; ctx.shadowBlur = 9; ctx.fillText(name, (W + logoWidth) / 2, H / 2 + 2, room);
          ctx.shadowBlur = 0;
          ctx.fillStyle = 'rgba(4,12,20,.21)';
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
      // Tactical cinema usher flashlight pointing along +Z, with an open-source inspired
      // volumetric spotlight cone (adapted from John Chapman's "Good Enough" Volumetrics
      // & jeromeetienne/threex.volumetricspotlight, MIT).
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x22252c, roughness: 0.44, metalness: 0.72 });
      const gripMat = new THREE.MeshStandardMaterial({ color: 0x16181d, roughness: 0.82, metalness: 0.18 });
      const brassMat = new THREE.MeshStandardMaterial({ color: 0xc29e68, roughness: 0.30, metalness: 0.85 });
      const switchMat = new THREE.MeshStandardMaterial({ color: 0x8f2c36, roughness: 0.55, metalness: 0.20 });
      const lensMat = new THREE.MeshStandardMaterial({
        color: 0xd8e6f2, roughness: 0.12, metalness: 0.15,
        emissive: new THREE.Color(0xfff1cf), emissiveIntensity: 0
      });
      materials.push(bodyMat, gripMat, brassMat, switchMat, lensMat);

      // Lathe-turned aluminum flashlight chassis along +Y, then rotated to point along +Z.
      const profile = [
        new THREE.Vector2(0.001, -0.17),
        new THREE.Vector2(0.036, -0.17),
        new THREE.Vector2(0.042, -0.162),
        new THREE.Vector2(0.042, 0.055),
        new THREE.Vector2(0.050, 0.075),
        new THREE.Vector2(0.068, 0.125),
        new THREE.Vector2(0.072, 0.175),
        new THREE.Vector2(0.062, 0.175),
        new THREE.Vector2(0.052, 0.145),
        new THREE.Vector2(0.001, 0.145),
      ];
      const chassisGeo = new THREE.LatheGeometry(profile, 18);
      chassisGeo.rotateX(Math.PI / 2);
      const gripGeo = new THREE.CylinderGeometry(0.0445, 0.0445, 0.145, 16);
      gripGeo.rotateX(Math.PI / 2);
      const ringGeo = new THREE.TorusGeometry(0.069, 0.0055, 8, 20);
      const buttonGeo = new THREE.CylinderGeometry(0.012, 0.014, 0.016, 12);
      const lensGeo = new THREE.CircleGeometry(0.057, 18);
      geometries.push(chassisGeo, gripGeo, ringGeo, buttonGeo, lensGeo);

      const chassis = new THREE.Mesh(chassisGeo, bodyMat);
      chassis.castShadow = true;
      const grip = new THREE.Mesh(gripGeo, gripMat);
      grip.position.z = -0.055;
      const brassRing = new THREE.Mesh(ringGeo, brassMat);
      brassRing.position.z = 0.165;
      const powerBtn = new THREE.Mesh(buttonGeo, switchMat);
      powerBtn.position.set(0, 0.046, 0.025);
      const lens = new THREE.Mesh(lensGeo, lensMat);
      lens.position.z = 0.168;
      root.add(chassis, grip, brassRing, powerBtn, lens);

      // Emitter anchor right at the lens center.
      const emitter = new THREE.Object3D();
      emitter.position.set(0, 0, 0.178);
      root.add(emitter);

      // Volumetric spotlight beam cone: narrow (0.052) at the lens (z=0), expanding cleanly along +Z
      // to match the SpotLight cone angle. (CylinderGeometry(radiusTop=+Y=+Z, radiusBottom=-Y=z0)).
      const beamLen = 7.2;
      const beamGeo = new THREE.CylinderGeometry(2.35, 0.052, beamLen, 32, 1, true);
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
        lensMat.emissiveIntensity = on ? 1.6 * raised : 0;
        beam.visible = on;
        if (on) {
          beam.scale.setScalar(1);
          beamMat.uniforms.uTime.value = time;
          beamMat.uniforms.uEdgePow.value = isFirstPerson ? 1.55 : 2.35;
          beamMat.uniforms.uOpacity.value = (isFirstPerson ? 0.065 : 0.145) * raised;
        } else {
          beam.scale.setScalar(0);
          beamMat.uniforms.uOpacity.value = 0;
        }
      };
    } else if (id === 'binoculars') {
      // Sculpted classic cinema opera binoculars (dual stepped barrels + brass trim + coated lenses).
      const bodyMat = new THREE.MeshStandardMaterial({ color: 0x1c1e24, roughness: 0.62, metalness: 0.28 });
      const metalMat = new THREE.MeshStandardMaterial({ color: 0x2a2d36, roughness: 0.36, metalness: 0.76 });
      const brassMat = new THREE.MeshStandardMaterial({ color: 0xc5a26c, roughness: 0.28, metalness: 0.86 });
      const lensMat = new THREE.MeshPhysicalMaterial({
        color: 0x1a3846, roughness: 0.08, metalness: 0.22,
        clearcoat: 1.0, clearcoatRoughness: 0.06, reflectivity: 0.95
      });
      materials.push(bodyMat, metalMat, brassMat, lensMat);

      const barrelGeo = new THREE.CylinderGeometry(0.056, 0.044, 0.165, 16);
      barrelGeo.rotateX(Math.PI / 2);
      const bellGeo = new THREE.CylinderGeometry(0.064, 0.056, 0.065, 16);
      bellGeo.rotateX(Math.PI / 2);
      const eyepieceGeo = new THREE.CylinderGeometry(0.036, 0.042, 0.055, 14);
      eyepieceGeo.rotateX(Math.PI / 2);
      const ringGeo = new THREE.TorusGeometry(0.062, 0.005, 8, 18);
      const objectiveLensGeo = new THREE.CircleGeometry(0.056, 16);
      const eyeLensGeo = new THREE.CircleGeometry(0.030, 14);
      const bridgeGeo = new THREE.BoxGeometry(0.14, 0.030, 0.055);
      const wheelGeo = new THREE.CylinderGeometry(0.024, 0.024, 0.052, 14);
      wheelGeo.rotateX(Math.PI / 2);
      geometries.push(barrelGeo, bellGeo, eyepieceGeo, ringGeo, objectiveLensGeo, eyeLensGeo, bridgeGeo, wheelGeo);

      for (const side of [-1, 1]) {
        const x = side * 0.088;
        const barrel = new THREE.Mesh(barrelGeo, bodyMat);
        barrel.position.set(x, 0, 0.01);
        barrel.castShadow = true;
        const bell = new THREE.Mesh(bellGeo, metalMat);
        bell.position.set(x, 0, 0.12);
        bell.castShadow = true;
        const ring = new THREE.Mesh(ringGeo, brassMat);
        ring.position.set(x, 0, 0.15);
        const frontLens = new THREE.Mesh(objectiveLensGeo, lensMat);
        frontLens.position.set(x, 0, 0.153);
        const eyeCup = new THREE.Mesh(eyepieceGeo, bodyMat);
        eyeCup.position.set(x, 0, -0.095);
        const backLens = new THREE.Mesh(eyeLensGeo, lensMat);
        backLens.position.set(x, 0, -0.123);
        backLens.rotation.y = Math.PI;
        root.add(barrel, bell, ring, frontLens, eyeCup, backLens);
      }
      const bridge = new THREE.Mesh(bridgeGeo, metalMat);
      bridge.position.set(0, 0.004, 0.01);
      const focusWheel = new THREE.Mesh(wheelGeo, brassMat);
      focusWheel.position.set(0, 0.016, -0.032);
      root.add(bridge, focusWheel);
    } else throw new Error('Unknown spectator prop: ' + id);

    return {
      root,
      setDesign,
      getGlowColor: () => glowColor,
      getBeamWorld: getBeamWorldFn,
      updateLight(time, raised, isFirstPerson) {
        updateLightFn(time, raised, isFirstPerson);
      },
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
  window.spectatorProps = Object.freeze({ create });
})();
