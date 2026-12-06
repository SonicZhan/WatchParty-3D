'use strict';

(() => {
  const width = .216, height = .096, thickness = .00135;
  const printWidth = 1024, printHeight = 455;
  const tear = 203;
  const ink = '#241e18';
  const redInk = '#76362c';
  const mono = (size, weight = 600) => `${weight} ${size}px "Consolas", "Courier New", monospace`;
  const sans = (size, weight = 600) => `${weight} ${size}px "Microsoft YaHei", "PingFang SC", "Noto Sans CJK SC", sans-serif`;
  const teams = new Map(Object.entries({
    furia: ['furia', '#545057', '#342f36'],
    'the one': ['theone', '#638fce', '#274d85'],
    vitality: ['vitality', '#d9a708', '#78570e', '#3d2a13'],
    navi: ['navi', '#dcb526', '#785c11', '#332611'],
    'team spirit': ['spirit', '#626667', '#262c2c'],
    faze: ['faze', '#c83a4d', '#7e2634', '#481b27'],
    g2: ['g2', '#784d54', '#3d2531'],
    mouz: ['mouz', '#d34c54', '#82282d', '#481b27'],
    falcons: ['falcons', '#01be6e', '#075737', '#063d2d'],
    'the mongolz': ['mongolz', '#a97b45', '#694a22'],
    tyloo: ['tyloo', '#c83c40', '#81272e'],
    'lynn vision': ['lynnvision', '#ba8730', '#68461c']
  }));
  const assets = new Map();
  const logoInks = new WeakMap();

  function load(src) {
    if (!assets.has(src)) {
      const image = new Image();
      image.src = src;
      assets.set(src, image);
    }
    return assets.get(src);
  }

  function loaded(image) {
    if (!image || image.complete) return Promise.resolve();
    return new Promise(resolve => {
      const complete = () => {
        image.removeEventListener('load', complete);
        image.removeEventListener('error', complete);
        resolve();
      };
      image.addEventListener('load', complete);
      image.addEventListener('error', complete);
    });
  }

  function makeCanvas() {
    const canvas = document.createElement('canvas');
    canvas.width = printWidth;
    canvas.height = printHeight;
    return canvas;
  }

  function makeGeometry() {
    const halfX = width / 2, halfY = height / 2;
    const trim = .0024;
    const notchX = width * (tear / printWidth - .5);
    const notchRadius = .003;
    const shape = new THREE.Shape();
    shape.moveTo(-halfX + trim, -halfY);
    shape.lineTo(notchX - notchRadius, -halfY);
    shape.quadraticCurveTo(notchX, -halfY + notchRadius * 1.8, notchX + notchRadius, -halfY);
    shape.lineTo(halfX - trim, -halfY);
    shape.quadraticCurveTo(halfX, -halfY, halfX, -halfY + trim);
    shape.lineTo(halfX, halfY - trim);
    shape.quadraticCurveTo(halfX, halfY, halfX - trim, halfY);
    shape.lineTo(notchX + notchRadius, halfY);
    shape.quadraticCurveTo(notchX, halfY - notchRadius * 1.8, notchX - notchRadius, halfY);
    shape.lineTo(-halfX + trim, halfY);
    shape.quadraticCurveTo(-halfX, halfY, -halfX, halfY - trim);
    shape.lineTo(-halfX, -halfY + trim);
    shape.quadraticCurveTo(-halfX, -halfY, -halfX + trim, -halfY);

    // Small punches run along the tear-off stub and exit through both printed faces.
    for (let y = -.040; y <= .041; y += .0042) {
      const hole = new THREE.Path();
      hole.absellipse(notchX, y, .00052, .00028, 0, Math.PI * 2, true);
      shape.holes.push(hole);
    }
    const geometry = new THREE.ExtrudeGeometry(shape, {
      depth:thickness, bevelEnabled:false, curveSegments:5, steps:1
    });
    geometry.translate(0, 0, -thickness / 2);
    const positions = geometry.attributes.position;
    const uv = geometry.attributes.uv;
    const face = geometry.groups[0];
    const side = geometry.groups[1];
    let reverseCount = 0;
    for (let i = 0; i < face.count; i++) {
      const reverse = positions.getZ(i) < 0;
      if (reverse) reverseCount++;
      const x = positions.getX(i) * (reverse ? -1 : 1);
      uv.setXY(i, x / width + .5, positions.getY(i) / height + .5);
    }
    geometry.clearGroups();
    geometry.addGroup(0, reverseCount, 1);
    geometry.addGroup(reverseCount, face.count - reverseCount, 0);
    geometry.addGroup(side.start, side.count, 2);
    return geometry;
  }

  const geometry = makeGeometry();
  const cardstock = new THREE.MeshBasicMaterial({color:'#aa8d6f', toneMapped:false});
  const paper = load('vendor/ticket/paper.webp');
  const grain = (() => {
    const canvas = makeCanvas();
    const ctx = canvas.getContext('2d');
    let seed = 58107;
    const noise = () => ((seed = Math.imul(seed, 1664525) + 1013904223 | 0) >>> 0) / 4294967296;
    for (let i = 0; i < 16500; i++) {
      ctx.fillStyle = i % 3 ? 'rgba(84,56,28,.075)' : 'rgba(255,255,255,.26)';
      ctx.fillRect(noise() * printWidth, noise() * printHeight, .5 + noise() * 2.2, .3 + noise());
    }
    return canvas;
  })();

  function printStock(ctx, reverse) {
    ctx.fillStyle = '#efe3d3';
    ctx.fillRect(0, 0, printWidth, printHeight);
    if (paper.naturalWidth) {
      ctx.drawImage(paper, paper.naturalWidth * .26, paper.naturalHeight * .04,
        paper.naturalWidth * .70, paper.naturalHeight * .90, 0, 0, printWidth, printHeight);
    }
    const shade = ctx.createLinearGradient(0, 0, printWidth * .9, printHeight);
    shade.addColorStop(0, 'rgba(125,79,42,.11)');
    shade.addColorStop(.44, 'rgba(125,79,42,0)');
    shade.addColorStop(1, reverse ? 'rgba(125,79,42,.095)' : 'rgba(125,79,42,.045)');
    ctx.fillStyle = shade;
    ctx.fillRect(0, 0, printWidth, printHeight);
  }

  function line(ctx, x1, y1, x2, y2, color) {
    ctx.strokeStyle = color;
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(x1,y1);
    ctx.lineTo(x2,y2);
    ctx.stroke();
  }

  function write(ctx, value, x, y, font, color = ink, max = 0) {
    ctx.font = font;
    ctx.fillStyle = color;
    if (max) ctx.fillText(value, x, y, max);
    else ctx.fillText(value, x, y);
  }

  function title(ctx, value) {
    const displayFont = '700 65px "Source Han Serif SC", "Songti SC", "SimSun", Georgia, serif';
    ctx.font = displayFont;
    if (ctx.measureText(value).width <= 730) {
      write(ctx, value, 243, 177, displayFont);
      return;
    }
    const characters = [...value];
    const middle = Math.ceil(characters.length / 2);
    const nearWord = value.lastIndexOf(' ', middle + 5);
    const split = nearWord > middle - 5 ? [...value.slice(0, nearWord)].length : middle;
    write(ctx, characters.slice(0, split).join('').trim(), 243, 154, displayFont, ink, 730);
    write(ctx, characters.slice(split).join('').trim(), 243, 218, displayFont, ink, 730);
  }

  function logoAt(ctx, logo, centerX, centerY, bound, inkColor) {
    if (!logo?.naturalWidth) return;
    const scale = bound / Math.max(logo.naturalWidth, logo.naturalHeight);
    const w = logo.naturalWidth * scale, h = logo.naturalHeight * scale;
    let stamp = logo;
    if (inkColor) {
      stamp = logoInks.get(logo);
      if (!stamp) {
        stamp = document.createElement('canvas');
        const ratio = 192 / Math.max(logo.naturalWidth, logo.naturalHeight);
        stamp.width = Math.round(logo.naturalWidth * ratio);
        stamp.height = Math.round(logo.naturalHeight * ratio);
        const inkContext = stamp.getContext('2d');
        inkContext.drawImage(logo, 0, 0, stamp.width, stamp.height);
        inkContext.globalCompositeOperation = 'source-in';
        inkContext.fillStyle = inkColor;
        inkContext.fillRect(0, 0, stamp.width, stamp.height);
        logoInks.set(logo, stamp);
      }
    }
    ctx.save();
    ctx.shadowColor = 'rgba(255,250,233,.50)';
    ctx.shadowBlur = 5;
    ctx.drawImage(stamp, centerX - w / 2, centerY - h / 2, w, h);
    ctx.restore();
  }

  function supporterInk(ctx, brand, reverse) {
    if (!brand) return;
    const [, medium, dark] = brand;
    ctx.save();
    if (reverse) {
      ctx.translate(printWidth, 0);
      ctx.scale(-1, 1);
      ctx.globalAlpha = .42;
    }
    const field = ctx.createLinearGradient(578, 218, printWidth, printHeight);
    field.addColorStop(0, medium + '00');
    field.addColorStop(.43, medium + '1c');
    field.addColorStop(.82, medium + 'a2');
    field.addColorStop(1, dark + 'ee');
    ctx.fillStyle = field;
    ctx.fillRect(0, 0, printWidth, printHeight);
    ctx.restore();
  }

  function perforation(ctx, reverse) {
    const x = reverse ? printWidth - tear : tear;
    ctx.fillStyle = '#674938a3';
    for (let y = -.040; y <= .041; y += .0042) {
      ctx.fillRect(x - 2, printHeight * (.5 - y / height) - 2, 4, 4);
    }
  }

  function drawFront(ctx, data, brand, logo) {
    printStock(ctx, false);
    supporterInk(ctx, brand, false);
    ctx.drawImage(grain, 0, 0);
    perforation(ctx, false);
    const rule = '#81543b91';
    ctx.strokeStyle = rule;
    ctx.strokeRect(14.5, 14.5, 995, 426);
    line(ctx, 20, 91.5, 183, 91.5, rule);
    line(ctx, 20, 331.5, 183, 331.5, rule);
    line(ctx, 244, 92.5, 977, 92.5, rule);
    line(ctx, 244, 232.5, 977, 232.5, rule);
    write(ctx, '观赛厅  /  入场凭证', 243, 72, sans(27, 700), redInk);
    ctx.textAlign = 'right';
    write(ctx, 'CINEMA ADMISSION', 975, 72, mono(23), redInk);
    ctx.textAlign = 'left';
    write(ctx, '座席联', 31, 65, sans(28, 700), redInk);
    write(ctx, '指定座席 / SEAT', 27, 147, sans(20), redInk);
    write(ctx, data.seat || '—', 27, 242, mono(82, 800), ink, 150);
    write(ctx, '请按号入座', 31, 301, sans(23), redInk);
    write(ctx, data.serial || 'ADMISSION', 30, 381, mono(20), redInk, 145);
    title(ctx, data.showName);
    write(ctx, '放映日期 / DATE', 243, 268, sans(18), redInk);
    write(ctx, data.date || '—', 243, 306, mono(33), ink, 232);
    write(ctx, '场次编号 / SHOW', 500, 268, sans(18), redInk);
    write(ctx, data.showNumber || '—', 500, 306, mono(33), ink, 270);
    write(ctx, '观众 / HOLDER', 243, 352, sans(18), redInk);
    write(ctx, data.username || '—', 243, 396, sans(35, 700), ink, 235);
    write(ctx, '助威 / SUPPORTER', 500, 352, sans(18), brand?.[2] ?? redInk);
    write(ctx, data.supporter, 500, 396, sans(35, 700), ink, 271);
    if (brand) logoAt(ctx, logo, 906, 342, 142, brand[3]);
  }

  function drawReverse(ctx, data, brand, logo) {
    printStock(ctx, true);
    supporterInk(ctx, brand, true);
    ctx.drawImage(grain, 0, 0);
    perforation(ctx, true);
    const rule = '#81543b91';
    ctx.strokeStyle = rule;
    ctx.strokeRect(14.5, 14.5, 995, 426);
    line(ctx, 48, 105.5, 770, 105.5, rule);
    line(ctx, 48, 276.5, 770, 276.5, rule);
    line(ctx, 48, 368.5, 770, 368.5, rule);
    line(ctx, 841, 105.5, 988, 105.5, rule);
    write(ctx, '入场须知', 48, 76, sans(38, 700), ink);
    ctx.textAlign = 'right';
    write(ctx, 'THEATRE ADMISSION', 770, 75, mono(24), redInk);
    ctx.textAlign = 'left';
    write(ctx, '凭此票按指定座席入座。请勿遮挡过道。', 48, 160, sans(27));
    write(ctx, '观赛期间开启麦克风前，请留意邻座观众。', 48, 214, sans(27));
    write(ctx, '本票于所列场次有效，请保留票根。', 48, 250, sans(20), redInk);
    logoAt(ctx, logo, 89, 323, 63, brand?.[3]);
    const supporterX = logo?.naturalWidth ? 150 : 48;
    write(ctx, data.supporter, supporterX, 337, sans(28, 700), ink, 325);
    const dateAndShow = [data.date, data.showNumber].filter(Boolean).join('  /  ');
    write(ctx, dateAndShow, 508, 337, mono(22), ink, 259);
    write(ctx, data.showName, 48, 411, sans(23, 700), ink, 544);
    ctx.textAlign = 'right';
    write(ctx, data.serial, 770, 411, mono(23), redInk, 156);
    ctx.textAlign = 'left';
    write(ctx, '存根 / STUB', 841, 76, sans(24, 700), redInk, 145);
    write(ctx, data.seat || '—', 841, 218, mono(65, 800), ink, 144);
    write(ctx, data.username || '—', 841, 311, sans(26, 700), ink, 142);
  }

  window.createTicketProp = function createTicketProp({auditoriumLighting = false} = {}) {
    const canvases = [makeCanvas(), makeCanvas()];
    const contexts = canvases.map(canvas => canvas.getContext('2d'));
    const maps = canvases.map(canvas => {
      const texture = new THREE.CanvasTexture(canvas);
      texture.colorSpace = THREE.SRGBColorSpace;
      texture.anisotropy = 8;
      return texture;
    });
    const materials = maps.map(map => auditoriumLighting
      ? new THREE.MeshStandardMaterial({map, roughness:1, emissiveMap:map, emissive:0x58515a})
      : new THREE.MeshBasicMaterial({map, toneMapped:false}));
    const model = new THREE.Mesh(geometry, [...materials, cardstock]);
    model.name = 'Cinema ticket';
    model.visible = false;
    let current;
    let brand;
    let logo;
    let released = false;
    let signature = '';
    const overlayMaterials = [];

    function draw() {
      if (!current || released) return;
      drawFront(contexts[0], current, brand, logo);
      drawReverse(contexts[1], current, brand, logo);
      maps.forEach(map => { map.needsUpdate = true; });
    }

    function print(value) {
      if (!value || released) return;
      const team = typeof value.team === 'string' ? value.team.trim() : '';
      const data = {
        seat: value.seat || '',
        date: value.date || '',
        showName: value.showName || '观赛入场券',
        showNumber: value.showNumber || '',
        username: value.username || '',
        supporter: team && team.toLowerCase() !== 'none' ? team : '中立观众',
        serial: value.id ? value.id.slice(-8).toUpperCase() : ''
      };
      const next = JSON.stringify(data);
      if (next === signature) return;
      signature = next;
      current = data;
      brand = teams.get(team.toLowerCase());
      const nextLogo = brand && load('assets/tickets/' + brand[0] + '.png');
      if (nextLogo !== logo) {
        logo?.removeEventListener('load', draw);
        logo = nextLogo;
        if (logo && !logo.complete) logo.addEventListener('load', draw, {once:true});
      }
      draw();
    }

    if (!paper.complete) paper.addEventListener('load', draw, {once:true});
    return {
      mesh:model,
      print,
      get ready() { return Promise.all([loaded(paper), loaded(logo)]); },
      cloneView({overlay = false} = {}) {
        const view = new THREE.Mesh(geometry, model.material);
        view.name = model.name;
        if (overlay) {
          view.material = model.material.map(material => material.clone());
          // Place overlay ticket in Three.js's transparent pass (with renderOrder=100)
          // so scene transparent layers (seat shadows, beams, dust) cannot draw over it.
          view.material.forEach(material => {
            material.depthTest = material.depthWrite = false;
            material.transparent = true;
          });
          overlayMaterials.push(...view.material);
        }
        return view;
      },
      release() {
        if (released) return;
        released = true;
        paper.removeEventListener('load', draw);
        logo?.removeEventListener('load', draw);
        model.removeFromParent();
        maps.forEach(map => map.dispose());
        [...materials, ...overlayMaterials].forEach(material => material.dispose());
      }
    };
  };
})();
