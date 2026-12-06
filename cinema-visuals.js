(function () {
  'use strict';

  const loader = new THREE.TextureLoader();
  const root = new URL('assets/cinema/', document.currentScript.src);
  const images = new Map();
  const textures = new Map();
  const materials = [];
  const listeners = new Set();
  let quality = 'high';

  function texture(asset, role, repeat) {
    const key = [asset, role, ...repeat].join('/');
    if (textures.has(key)) return textures.get(key);
    const imageKey = [asset, role].join('/');
    if (!images.has(imageKey)) {
      const path = new URL(asset + '_' + role + '.webp', root).href;
      const image = loader.load(path, () => {
        // Every repeat variant shares the same Three.js Source and GPU upload.
        for (const [name, map] of textures) {
          if (name.startsWith(imageKey + '/')) map.needsUpdate = true;
        }
      }, undefined, () => console.warn('Could not load the cinema material ' + path));
      images.set(imageKey, image);
    }
    const map = images.get(imageKey).clone();
    map.anisotropy = quality === 'high' ? 8 : quality === 'medium' ? 4 : 1;
    map.colorSpace = role === 'Color' ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    map.wrapS = map.wrapT = THREE.RepeatWrapping;
    map.repeat.set(...repeat);
    textures.set(key, map);
    return map;
  }

  function apply({ material, asset, repeat, normal, untexturedColor, textureTint, physical }) {
    material.color.set(quality === 'low' ? untexturedColor : textureTint);
    material.map = quality === 'low' ? null : texture(asset, 'Color', repeat);
    material.normalMap = quality === 'high' ? texture(asset, 'NormalGL', repeat) : null;
    material.roughnessMap = quality === 'high' ? texture(asset, 'Roughness', repeat) : null;
    material.normalScale.setScalar(normal);
    if (physical) {
      if ('sheen' in physical) material.sheen = quality === 'low' ? 0 : physical.sheen;
      if ('clearcoat' in physical) material.clearcoat = quality === 'low' ? 0 : physical.clearcoat;
    }
    material.needsUpdate = true;
  }

  function material(asset, {
    color, tint = 0xffffff, roughness = .9, repeat = [1, 1], normal = .28,
    sheen, sheenRoughness, sheenColor, clearcoat, clearcoatRoughness, ...parameters
  }) {
    const usePhysical = sheen !== undefined || clearcoat !== undefined;
    const physical = usePhysical ? {} : null;
    const ctor = usePhysical ? THREE.MeshPhysicalMaterial : THREE.MeshStandardMaterial;
    const extra = { ...parameters };
    if (sheen !== undefined) {
      physical.sheen = sheen;
      extra.sheen = sheen;
      if (sheenRoughness !== undefined) extra.sheenRoughness = sheenRoughness;
      if (sheenColor !== undefined) extra.sheenColor = new THREE.Color(sheenColor);
    }
    if (clearcoat !== undefined) {
      physical.clearcoat = clearcoat;
      extra.clearcoat = clearcoat;
      if (clearcoatRoughness !== undefined) extra.clearcoatRoughness = clearcoatRoughness;
    }
    const mat = new ctor({ color, roughness, ...extra });
    const entry = { material: mat, asset, repeat, normal, untexturedColor: color, textureTint: tint, physical };
    materials.push(entry);
    apply(entry);
    return mat;
  }

  function setQuality(next) {
    if (next === quality || !['low', 'medium', 'high'].includes(next)) return;
    quality = next;
    for (const entry of materials) apply(entry);
    for (const map of textures.values()) {
      map.anisotropy = quality === 'high' ? 8 : quality === 'medium' ? 4 : 1;
      map.needsUpdate = true;
    }
    for (const fn of listeners) fn(quality);
  }

  function onQuality(fn) {
    listeners.add(fn);
    fn(quality);
    return () => listeners.delete(fn);
  }

  // Zero-dependency WebGL2 cinema post-processing: HDR MSAA capture -> quarter-res
  // separable Gaussian bloom -> ACES filmic composite + subtle vignette, preserving
  // transparent alpha=0 iframe aperture cleanly.
  function createPostProcess(renderer, scene, camera) {
    const gl = renderer.getContext();
    const isWebGL2 = typeof WebGL2RenderingContext !== 'undefined' && gl instanceof WebGL2RenderingContext;
    const maxSamples = isWebGL2 ? Math.min(4, gl.getParameter(gl.MAX_SAMPLES) || 0) : 0;
    const rtType = isWebGL2 ? THREE.HalfFloatType : THREE.UnsignedByteType;
    const fsScene = new THREE.Scene();
    const fsCam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0, 1);
    const fsGeo = new THREE.PlaneGeometry(2, 2);
    const fsQuad = new THREE.Mesh(fsGeo, null);
    fsQuad.frustumCulled = false;
    fsScene.add(fsQuad);

    const commonVert = `
      varying vec2 vUv;
      void main() {
        vUv = uv;
        gl_Position = vec4(position.xy, 0.0, 1.0);
      }
    `;

    const brightMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uThreshold: { value: 0.78 },
        uKnee: { value: 0.35 }
      },
      vertexShader: commonVert,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform float uThreshold;
        uniform float uKnee;
        varying vec2 vUv;
        float clean(float v) { return (v >= 0.0 && v <= 8.0) ? v : 0.0; }
        void main() {
          vec4 c = texture2D(tDiffuse, vUv);
          vec3 safeRgb = vec3(clean(c.r), clean(c.g), clean(c.b));
          float a = clamp(c.a, 0.0, 1.0);
          vec3 rgb = safeRgb * a;
          float br = max(rgb.r, max(rgb.g, rgb.b));
          float rq = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
          rq = (rq * rq) / max(4.0 * uKnee, 0.0001);
          float weight = max(rq, br - uThreshold) / max(br, 0.0001);
          gl_FragColor = vec4(rgb * clamp(weight, 0.0, 4.0), 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false
    });

    const blurMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        uDir: { value: new THREE.Vector2(1, 0) }
      },
      vertexShader: commonVert,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform vec2 uDir;
        varying vec2 vUv;
        void main() {
          vec3 sum = texture2D(tDiffuse, vUv).rgb * 0.22702703;
          sum += texture2D(tDiffuse, vUv + uDir * 1.38461538).rgb * 0.31621622;
          sum += texture2D(tDiffuse, vUv - uDir * 1.38461538).rgb * 0.31621622;
          sum += texture2D(tDiffuse, vUv + uDir * 3.23076923).rgb * 0.07027027;
          sum += texture2D(tDiffuse, vUv - uDir * 3.23076923).rgb * 0.07027027;
          gl_FragColor = vec4(sum, 1.0);
        }
      `,
      depthTest: false,
      depthWrite: false
    });

    const compositeMat = new THREE.ShaderMaterial({
      uniforms: {
        tDiffuse: { value: null },
        tBloom: { value: null },
        uExposure: { value: 0.94 },
        uBloomStrength: { value: 0.26 },
        uVignette: { value: 0.20 },
        uTime: { value: 0 }
      },
      vertexShader: commonVert,
      fragmentShader: `
        uniform sampler2D tDiffuse;
        uniform sampler2D tBloom;
        uniform float uExposure;
        uniform float uBloomStrength;
        uniform float uVignette;
        uniform float uTime;
        varying vec2 vUv;

        vec3 RRTAndODTFit(vec3 v) {
          vec3 a = v * (v + 0.0245786) - 0.000090537;
          vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
          return a / b;
        }
        vec3 ACESFilmic(vec3 color) {
          mat3 m1 = mat3(
            0.59719, 0.07600, 0.02840,
            0.35458, 0.90834, 0.13383,
            0.04823, 0.01566, 0.83777
          );
          mat3 m2 = mat3(
            1.60475, -0.10208, -0.00327,
            -0.53108, 1.10813, -0.07276,
            -0.07367, -0.00605, 1.07602
          );
          vec3 v = m1 * color;
          v = RRTAndODTFit(v);
          return clamp(m2 * v, 0.0, 1.0);
        }
        vec3 linearToSrgb(vec3 c) {
          vec3 lo = c * 12.92;
          vec3 hi = pow(max(c, vec3(0.0)), vec3(1.0 / 2.4)) * 1.055 - 0.055;
          return mix(lo, hi, step(vec3(0.0031308), c));
        }

        float clean(float v) { return (v >= 0.0 && v <= 16.0) ? v : 0.0; }
        float hash12(vec2 p) {
          vec3 p3 = fract(vec3(p.xyx) * 0.1031);
          p3 += dot(p3, p3.yzx + 33.33);
          return fract((p3.x + p3.y) * p3.z);
        }
        void main() {
          vec4 base = texture2D(tDiffuse, vUv);
          vec3 baseRgb = vec3(clean(base.r), clean(base.g), clean(base.b));
          vec3 bRaw = texture2D(tBloom, vUv).rgb;
          vec3 bloom = vec3(clean(bRaw.r), clean(bRaw.g), clean(bRaw.b));
          float a = clamp(base.a, 0.0, 1.0);
          vec3 hdr = baseRgb * uExposure + bloom * uBloomStrength * a;
          vec3 mapped = ACESFilmic(hdr);
          // Subtle cinema shadow/highlight color split (deep cool-slate shadows, warm highlights).
          float luma = dot(mapped, vec3(0.2126, 0.7152, 0.0722));
          vec3 grade = mix(vec3(0.97, 0.99, 1.03), vec3(1.02, 1.00, 0.98), smoothstep(0.08, 0.65, luma));
          mapped *= mix(vec3(1.0), grade, a);
          vec2 d = (vUv - 0.5) * 2.0;
          float vig = 1.0 - uVignette * clamp(dot(d, d) * 0.48, 0.0, 1.0);
          mapped *= mix(1.0, vig, a);
          vec3 srgb = linearToSrgb(mapped);
          // Triangular-distributed micro film grain eliminates 8-bit dark banding cleanly.
          vec2 seed = gl_FragCoord.xy + vec2(fract(uTime * 1.37) * 251.0, fract(uTime * 2.13) * 197.0);
          float triNoise = hash12(seed) + hash12(seed + 19.3) - 1.0;
          float grainAmp = mix(0.011, 0.0035, smoothstep(0.05, 0.55, luma)) * a;
          srgb = clamp(srgb + triNoise * grainAmp, 0.0, 1.0);
          gl_FragColor = vec4(srgb * a, a);
        }
      `,
      depthTest: false,
      depthWrite: false
    });

    let sceneRT = null, bloomA = null, bloomB = null;
    let curW = 0, curH = 0;
    let enabled = false;

    function ensureTargets() {
      const w = gl.drawingBufferWidth, h = gl.drawingBufferHeight;
      if (!w || !h) return false;
      if (sceneRT && w === curW && h === curH) return true;
      disposeTargets();
      curW = w; curH = h;
      sceneRT = new THREE.WebGLRenderTarget(w, h, {
        type: rtType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: true,
        stencilBuffer: false,
        samples: maxSamples
      });
      const bw = Math.max(64, Math.floor(w / 4));
      const bh = Math.max(64, Math.floor(h / 4));
      const opts = {
        type: rtType,
        minFilter: THREE.LinearFilter,
        magFilter: THREE.LinearFilter,
        depthBuffer: false,
        stencilBuffer: false
      };
      bloomA = new THREE.WebGLRenderTarget(bw, bh, opts);
      bloomB = new THREE.WebGLRenderTarget(bw, bh, opts);
      return true;
    }

    function disposeTargets() {
      sceneRT?.dispose(); bloomA?.dispose(); bloomB?.dispose();
      sceneRT = bloomA = bloomB = null;
      curW = curH = 0;
    }

    function setEnabled(next) {
      enabled = Boolean(next);
      if (!enabled) disposeTargets();
    }

    let savedTone = renderer.toneMapping;
    function begin() {
      if (!enabled || !ensureTargets()) return false;
      savedTone = renderer.toneMapping;
      renderer.toneMapping = THREE.NoToneMapping;
      renderer.setRenderTarget(sceneRT);
      return true;
    }

    function end() {
      // 2. Bright-pass extract into quarter-res bloomA.
      brightMat.uniforms.tDiffuse.value = sceneRT.texture;
      fsQuad.material = brightMat;
      renderer.setRenderTarget(bloomA);
      renderer.render(fsScene, fsCam);

      // 3. Two separable Gaussian blur passes (soft wide cinema glow).
      const invW = 1 / bloomA.width, invH = 1 / bloomA.height;
      fsQuad.material = blurMat;
      for (const spread of [1.0, 2.2]) {
        blurMat.uniforms.tDiffuse.value = bloomA.texture;
        blurMat.uniforms.uDir.value.set(invW * spread, 0);
        renderer.setRenderTarget(bloomB);
        renderer.render(fsScene, fsCam);

        blurMat.uniforms.tDiffuse.value = bloomB.texture;
        blurMat.uniforms.uDir.value.set(0, invH * spread);
        renderer.setRenderTarget(bloomA);
        renderer.render(fsScene, fsCam);
      }

      // 4. Composite back to screen with ACES tone mapping & alpha preservation.
      compositeMat.uniforms.tDiffuse.value = sceneRT.texture;
      compositeMat.uniforms.tBloom.value = bloomA.texture;
      fsQuad.material = compositeMat;
      renderer.setRenderTarget(null);
      renderer.render(fsScene, fsCam);

      renderer.toneMapping = savedTone;
    }

    return {
      setEnabled,
      isEnabled: () => enabled,
      setTime: t => { compositeMat.uniforms.uTime.value = t; },
      begin,
      end,
      dispose: disposeTargets
    };
  }

  window.cinemaVisuals = { material, setQuality, onQuality, getQuality: () => quality, createPostProcess };
})();
