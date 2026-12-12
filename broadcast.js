/* Show one persistent player on the screen, with a DOM projection for embedded players. */
(() => {
  'use strict';

  window.createBroadcastSurface = function ({ screen, camera, renderer, stage, canvas, frame }) {
    const { width, height } = screen.geometry.parameters;
    const frameWidth = 1920,
      frameHeight = 1080;
    const pictureHeight = Math.min(height, (width * frameHeight) / frameWidth);
    const pictureWidth = (pictureHeight * frameWidth) / frameHeight;

    // The canvas stays opaque everywhere except the actual, depth-tested screen.
    renderer.setClearColor(0x17151c, 1);
    screen.material.color.set(0x07080a);
    screen.material.side = THREE.DoubleSide;
    screen.material.fog = false;
    const aperture = new THREE.Mesh(
      new THREE.PlaneGeometry(pictureWidth, pictureHeight),
      new THREE.ShaderMaterial({
        vertexShader: 'void main(){gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
        fragmentShader: 'void main(){gl_FragColor=vec4(0.0);}',
        blending: THREE.NoBlending,
        depthTest: true,
        depthWrite: true,
      }),
    );
    aperture.position.z = 0.002;
    aperture.userData.pingScreen = true;
    screen.add(aperture);
    const screenDepth = window.CINEMA_PLAN.screenDepth;
    const pictureGeometry = screen.geometry.clone();
    const videoMaterial = new THREE.MeshBasicMaterial({toneMapped:false, fog:false});
    const picture = new THREE.Mesh(pictureGeometry, videoMaterial);
    picture.position.z = 0.003;
    picture.userData.pingScreen = screen.userData.pingScreen = true;
    picture.visible = false;
    screen.add(picture);
    const danmuMaterial = new THREE.MeshBasicMaterial({transparent:true,opacity:0.75,depthWrite:false,toneMapped:false,fog:false});
    const danmuGeometry = screen.geometry.clone();
    const danmuPicture = new THREE.Mesh(danmuGeometry,danmuMaterial);
    danmuPicture.position.z=0.004;
    danmuPicture.visible=false;
    screen.add(danmuPicture);
    const roomDanmu=window.cinemaRoomDanmu;
    const roomDanmuGeometry=screen.geometry.clone();
    const roomDanmuMaterial=new THREE.MeshBasicMaterial({transparent:true,depthWrite:false,toneMapped:false,fog:false});
    const roomDanmuPicture=new THREE.Mesh(roomDanmuGeometry,roomDanmuMaterial);
    roomDanmuPicture.position.z=0.005; roomDanmuPicture.visible=false; screen.add(roomDanmuPicture);
    if(roomDanmu) {roomDanmuMaterial.map=new THREE.CanvasTexture(roomDanmu.canvas);roomDanmuMaterial.map.colorSpace=THREE.SRGBColorSpace;}
    let roomDanmuRevision=-1;
    function updateRoomDanmu(focused) {
      if(!roomDanmu) return;
      const el=roomDanmu.canvas;
      if(roomDanmuRevision!==roomDanmu.revision) {roomDanmuRevision=roomDanmu.revision;roomDanmuMaterial.map.needsUpdate=true;}
      roomDanmuPicture.visible=!focused && picture.visible && roomDanmu.active;
      if(focused && roomDanmu.active) {
        const rect=focusedPicture(), parent=el.parentElement.getBoundingClientRect();
        if(rect) {Object.assign(el.style,{display:'block',left:(rect.left-parent.left)+'px',top:(rect.top-parent.top)+'px',width:rect.w+'px',height:(rect.h/4)+'px',transform:''});return;}
      }
      if(!focused && !picture.visible && roomDanmu.active && frame.style.visibility!=='hidden' && frame.style.transform) {
        Object.assign(el.style,{display:'block',left:'0',top:'0',width:'1920px',height:'270px',transformOrigin:'0 0',transform:frame.style.transform});return;
      }
      el.style.display='none';
    }
    window.addEventListener('cinema-chat-danmu-paint',()=>updateRoomDanmu(stage.classList.contains('focused')));
    let danmuCanvas, danmuRevision;
    function showDanmu() {
      const canvas=frame.contentDocument?.querySelector('#player > canvas[data-huya-danmu]');
      if (canvas!==danmuCanvas) {
        danmuMaterial.map?.dispose();
        danmuCanvas=canvas;
        danmuRevision=undefined;
        danmuMaterial.map=canvas ? new THREE.CanvasTexture(canvas) : null;
        if (danmuMaterial.map) danmuMaterial.map.colorSpace=THREE.SRGBColorSpace;
        danmuMaterial.needsUpdate=true;
      }
      danmuPicture.visible=Boolean(canvas && canvas.dataset.enabled!=='0' && picture.visible);
      if (danmuPicture.visible && danmuRevision!==canvas.dataset.revision) {
        danmuRevision=canvas.dataset.revision;
        danmuMaterial.map.needsUpdate=true;
      }
    }

    // Close the black reveal from the flat fallback image to the curved rim.
    const revealVertices = [], revealIndices = [];
    const outline = [];
    const columns = screen.geometry.parameters.widthSegments;
    for (let i=0;i<=columns;i++) outline.push([(i/columns-.5)*width,-height/2]);
    for (let i=columns;i>=0;i--) outline.push([(i/columns-.5)*width,height/2]);
    for (let i=0;i<outline.length;i++) {
      const [x,y] = outline[i], j=i*2, k=((i+1)%outline.length)*2;
      revealVertices.push(x,y,0, x,y,screenDepth(x));
      revealIndices.push(j,k,k+1,j,k+1,j+1);
    }
    const revealGeometry = new THREE.BufferGeometry();
    revealGeometry.setAttribute('position',new THREE.Float32BufferAttribute(revealVertices,3));
    revealGeometry.setIndex(revealIndices);
    screen.add(new THREE.Mesh(revealGeometry,new THREE.MeshBasicMaterial({color:0x090909,side:THREE.DoubleSide,toneMapped:false})));

    const textures = new WeakMap();
    const probe = document.createElement('canvas');
    probe.width = probe.height = 1;
    const probeContext = probe.getContext('2d',{willReadFrequently:true});
    const lightCanvas = document.createElement('canvas');
    lightCanvas.width = 12;
    lightCanvas.height = 6;
    const lightCtx = lightCanvas.getContext('2d',{willReadFrequently:true});
    let nextLightSample = 0;
    const lightSample = {
      active: false,
      left: [0.78, 0.85, 0.96],
      center: [0.83, 0.88, 0.96],
      right: [0.78, 0.85, 0.96],
      luma: 0.55
    };
    function sampleScreenLight(now = performance.now()) {
      if (!picture.visible || !playingVideo || playingVideo.readyState < 2 || !lightCtx) {
        lightSample.active = false;
        return null;
      }
      if (now < nextLightSample && lightSample.active) return lightSample;
      nextLightSample = now + 95;
      try {
        lightCtx.drawImage(playingVideo, 0, 0, 12, 6);
        const data = lightCtx.getImageData(0, 0, 12, 6).data;
        const sums = [[0, 0, 0, 0], [0, 0, 0, 0], [0, 0, 0, 0]];
        for (let y = 0; y < 6; y++) {
          for (let x = 0; x < 12; x++) {
            const zone = x < 4 ? 0 : x < 8 ? 1 : 2;
            const i = (y * 12 + x) * 4;
            const r = data[i] / 255, g = data[i + 1] / 255, b = data[i + 2] / 255;
            const w = 0.35 + 0.65 * Math.max(r, g, b);
            sums[zone][0] += r * w;
            sums[zone][1] += g * w;
            sums[zone][2] += b * w;
            sums[zone][3] += w;
          }
        }
        const out = [lightSample.left, lightSample.center, lightSample.right];
        let totalLuma = 0;
        for (let z = 0; z < 3; z++) {
          const w = sums[z][3] || 1;
          let r = sums[z][0] / w, g = sums[z][1] / w, b = sums[z][2] / w;
          const avg = (r + g + b) / 3;
          // Gently boost saturation so cinema bounce carries clear color mood.
          r = Math.min(1, Math.max(0.06, avg + (r - avg) * 1.28));
          g = Math.min(1, Math.max(0.06, avg + (g - avg) * 1.28));
          b = Math.min(1, Math.max(0.06, avg + (b - avg) * 1.28));
          out[z][0] = r; out[z][1] = g; out[z][2] = b;
          totalLuma += 0.2126 * r + 0.7152 * g + 0.0722 * b;
        }
        lightSample.luma = totalLuma / 3;
        lightSample.active = true;
        return lightSample;
      } catch {
        lightSample.active = false;
        return null;
      }
    }
    let playingVideo, mappedVideo, checkedSource, videoWidth, videoHeight, nextCheck = 0;
    function showPicture(video) {
      const src = video && (video.srcObject || video.currentSrc);
      if (video === playingVideo && src === checkedSource &&
          video?.videoWidth === videoWidth && video?.videoHeight === videoHeight) return;
      playingVideo = video;
      checkedSource = src;
      videoWidth = video?.videoWidth;
      videoHeight = video?.videoHeight;
      let texture;
      if (video && videoWidth && videoHeight && probeContext) {
        try {
          // Cross-origin or protected media stays in its original DOM player.
          probe.width = 1;
          probeContext.drawImage(video,0,0,1,1);
          probeContext.getImageData(0,0,1,1);
          texture = textures.get(video);
          if (!texture) {
            texture = new THREE.VideoTexture(video);
            texture.colorSpace = THREE.SRGBColorSpace;
            texture.minFilter = THREE.LinearFilter;
            texture.magFilter = THREE.LinearFilter;
            texture.anisotropy = Math.min(8, renderer.capabilities?.getMaxAnisotropy?.() || 1);
            textures.set(video,texture);
          }
        } catch { /* The DOM projection below also supports third-party iframes. */ }
      }
      if (videoMaterial.map !== (texture || null)) {
        if (videoMaterial.map) {
          videoMaterial.map.dispose();
          if (mappedVideo && textures.get(mappedVideo) === videoMaterial.map) textures.delete(mappedVideo);
        }
        videoMaterial.map = texture || null;
        mappedVideo = texture ? video : null;
        videoMaterial.needsUpdate = true;
      }
      picture.visible = screen.material.visible = Boolean(texture);
      aperture.visible = !texture;
      if (!texture) return;
      const fit = Math.min(width/videoWidth, height/videoHeight);
      const pos = pictureGeometry.attributes.position, uv = pictureGeometry.attributes.uv;
      const danmuPos=danmuGeometry.attributes.position;
      const roomDanmuPos=roomDanmuGeometry.attributes.position;
      for (let i=0;i<pos.count;i++) {
        const x=(uv.getX(i)-.5)*videoWidth*fit;
        pos.setXYZ(i,x,(uv.getY(i)-.5)*videoHeight*fit,screenDepth(x));
        danmuPos.setXYZ(i,x,(.375+(uv.getY(i)-.5)*.25)*videoHeight*fit,screenDepth(x));
        roomDanmuPos.setXYZ(i,x,(.375+(uv.getY(i)-.5)*.25)*videoHeight*fit,screenDepth(x));
      }
      pos.needsUpdate = true;
      danmuPos.needsUpdate = true;
      roomDanmuPos.needsUpdate = true;
      roomDanmuGeometry.computeBoundingSphere();
      danmuGeometry.computeBoundingSphere();
      pictureGeometry.computeBoundingSphere();
      pictureGeometry.computeBoundingBox();
    }
    function findVideo() {
      if (frame.tagName === 'VIDEO') return frame.readyState >= 2 ? frame : null;
      const media = frame.contentDocument?.querySelector('#player > video[data-playing]');
      return media?.readyState >= 2 ? media : null;
    }

    const pixelsToScreen = new THREE.Matrix4().set(
      pictureWidth / frameWidth,
      0,
      0,
      -pictureWidth / 2,
      0,
      -pictureHeight / frameHeight,
      0,
      pictureHeight / 2,
      0,
      0,
      1,
      0,
      0,
      0,
      0,
      1,
    );
    const clip = new THREE.Matrix4(),
      css = new THREE.Matrix4();
    const eye = new THREE.Vector3();
    const corners = [
      [0, 0],
      [frameWidth, 0],
      [frameWidth, frameHeight],
      [0, frameHeight],
    ];
    const inline = ['width', 'height', 'transform', 'transformOrigin', 'clipPath', 'visibility'];
    const applied = new Map();
    const lastProjection = new THREE.Matrix4();
    let lastWidth = -1, lastHeight = -1;
    let wasFocused;
    let viewW = canvas.clientWidth, viewH = canvas.clientHeight;
    const updateViewSize = () => {
      viewW = canvas.clientWidth;
      viewH = canvas.clientHeight;
    };
    if (typeof ResizeObserver === 'function') {
      new ResizeObserver(updateViewSize).observe(canvas);
    }
    window.addEventListener('resize', updateViewSize);
    document.addEventListener('fullscreenchange', updateViewSize);

    function set(name, value) {
      if (applied.get(name) === value) return;
      applied.set(name, value);
      frame.style[name] = value;
    }
    function render(focused = false) {
      roomDanmu?.advance(performance.now(),focused || !picture.visible);
      updateRoomDanmu(focused);
      if (focused) {
        if (!wasFocused) {
          for (const name of inline) frame.style[name] = '';
          applied.clear();
        }
        wasFocused = true;
        return;
      }
      const now = performance.now();
      if (now >= nextCheck) {
        nextCheck = now + 250;
        showPicture(findVideo());
      }
      showDanmu();
      if (wasFocused !== false) {
        lastWidth = -1;
        set('width', frameWidth + 'px');
        set('height', frameHeight + 'px');
        set('transformOrigin', '0 0');
        wasFocused = false;
      }
      const w = viewW,
        h = viewH;
      camera.updateWorldMatrix(true, false);
      aperture.updateWorldMatrix(true, false);
      if (!w || !h || !stage.isConnected) {
        lastWidth = -1;
        set('visibility', 'hidden');
        return;
      }
      clip
        .copy(camera.projectionMatrix)
        .multiply(camera.matrixWorldInverse)
        .multiply(aperture.matrixWorld);
      if (w === lastWidth && h === lastHeight && clip.equals(lastProjection)) return;
      lastWidth = w;
      lastHeight = h;
      lastProjection.copy(clip);
      eye.setFromMatrixPosition(camera.matrixWorld);
      aperture.worldToLocal(eye);
      if (eye.z <= 0) {
        set('visibility', 'hidden');
        return;
      }
      clip.multiply(pixelsToScreen);
      const e = clip.elements;
      // Intersect in source pixels before the perspective divide. In particular a
      // corner crossing the eye plane cannot throw the other three corners away.
      const depth = (p) => (e[2] + e[3]) * p[0] + (e[6] + e[7]) * p[1] + e[14] + e[15];
      const polygon = [];
      for (let i = 0; i < 4; i++) {
        const a = corners[(i + 3) % 4],
          b = corners[i],
          da = depth(a),
          db = depth(b);
        if (da >= 0 !== db >= 0) {
          const t = da / (da - db);
          polygon.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]);
        }
        if (db >= 0) polygon.push(b);
      }
      if (polygon.length < 3) {
        set('visibility', 'hidden');
        return;
      }
      const clipped = polygon.some((p, i) => p !== corners[i]);
      set(
        'clipPath',
        clipped ? 'polygon(' + polygon.map((p) => p[0] + 'px ' + p[1] + 'px').join(',') + ')' : '',
      );
      // CSS uses +Y down. The WebGL clip W is retained, so a single matrix
      // projects every point of the video, including controls, perspective-correctly.
      css.set(w / 2, 0, 0, w / 2, 0, -h / 2, 0, h / 2, 0, 0, 0, 0, 0, 0, 0, 1).multiply(clip);
      // Supply an independent CSS Z axis so the transform stays invertible.
      css.elements[10] = 1;
      set('transform', 'matrix3d(' + css.elements.join(',') + ')');
      set('visibility', 'visible');
    }
    function setMedia(element) {
      if (frame === element) return;
      showPicture(null);
      nextCheck = 0;
      for (const name of inline) frame.style[name] = '';
      frame = element;
      showDanmu();
      applied.clear();
      wasFocused = undefined;
      render(stage.classList.contains('focused'));
    }
    const layers = [picture, aperture, screen];
    const depthRay = new THREE.Raycaster();
    function screenPoint(x,y) {
      depthRay.ray.origin.set(x,y,screen.position.z + 1);
      depthRay.ray.direction.set(0,0,-1);
      screen.updateWorldMatrix(true,true);
      return depthRay.intersectObjects(layers.filter(o=>o.visible && o.material.visible),false)[0];
    }
    function focusedPicture() {
      const box=frame.getBoundingClientRect();
      if (!box.width || !box.height) return null;
      const video=findVideo();
      const doc=frame.contentDocument;
      if (!video && !(doc ? doc.querySelector('#player iframe') : frame.tagName==='IFRAME')) return null;
      const ratio=video?.videoWidth && video.videoHeight ? video.videoWidth/video.videoHeight : frameWidth/frameHeight;
      const w=Math.min(box.width,box.height*ratio), h=w/ratio;
      const physicalWidth=Math.min(width,height*ratio);
      return {left:box.left+(box.width-w)/2,top:box.top+(box.height-h)/2,w,h,
        worldWidth:physicalWidth,worldHeight:physicalWidth/ratio};
    }
    function focusedHit(clientX,clientY) {
      const rect=focusedPicture();
      if (!rect) return null;
      const u=(clientX-rect.left)/rect.w, v=(clientY-rect.top)/rect.h;
      if (!(u>=0 && u<=1 && v>=0 && v<=1)) return null;
      if (frame.contentDocument) {
        const box=frame.getBoundingClientRect();
        const element=frame.contentDocument.elementFromPoint(clientX-box.left,clientY-box.top);
        if (!element?.matches('#player iframe, #player video[data-playing]')) return null;
      }
      const x=screen.position.x+(u-.5)*rect.worldWidth, y=screen.position.y+(.5-v)*rect.worldHeight;
      return {x,y,z:screen.position.z+screenDepth(x-screen.position.x),normal:{x:0,y:0,z:1},screen:true};
    }
    function projectFocused(point,rect) {
      const u=.5+(point.x-screen.position.x)/rect.worldWidth, v=.5-(point.y-screen.position.y)/rect.worldHeight;
      if (!(u>=0 && u<=1 && v>=0 && v<=1)) return null;
      return {x:rect.left+u*rect.w,y:rect.top+v*rect.h};
    }
    return { render, setMedia, screenPoint, focusedPicture, focusedHit, projectFocused, sampleScreenLight, getVideoTexture: () => picture.visible ? videoMaterial.map : null, get screenRevision() {return pictureGeometry.attributes.position.version * 2 + Number(aperture.visible);} };
  };
})();
