// R.E.P.O. PlayerAvatar prefab. Geometry is in standing prefab coordinates.
(function () {
  'use strict';
  const base = 'assets/cinema/semibot';
  const hipY = .62, shoulderY = 1.17, eyeY = 1.473, jawY = 1.338;
  let geometryPromise, textures;
  function originFor(id) {
    if (id === 501 || id === 502) return [id === 501 ? .13 : -.13, hipY, 0];
    if (id === 484 || id === 485) return [id === 484 ? .265 : -.265, shoulderY, 0];
    if (id === 489 || id === 490 || id === 499 || id === 500)
      return [id === 489 || id === 499 ? .121 : -.121, eyeY, .166];
    if (id === 495) return [0, jawY, -.20];
    if ([494,496,497,498].includes(id)) return [0, 1.19, 0];
    if (id === 492) return [0,0,0];
    return [0,hipY,0];
  }
  // The stock mechanical limbs have long triangles spanning each joint.
  // Cut those triangles at the hinge, interpolating the stock normals and UVs.
  function hingeParts(geometry, depth) {
    const halves = [[], []];
    const data = geometry.attributes.position.data.array;
    const vertex = i => data.subarray(i*8, i*8+8);
    const plane = -depth;
    const ids = geometry.index.array;
    for (let n=0; n<ids.length; n+=3) {
      const triangle = [vertex(ids[n]), vertex(ids[n+1]), vertex(ids[n+2])];
      for (let half=0; half<2; half++) {
        const polygon = [];
        for (let i=0; i<3; i++) {
          const a=triangle[i], b=triangle[(i+1)%3];
          const aIn=half ? a[1]<plane : a[1]>=plane;
          const bIn=half ? b[1]<plane : b[1]>=plane;
          if (aIn) polygon.push(a);
          if (aIn!==bIn) {
            const t=(plane-a[1])/(b[1]-a[1]);
            polygon.push(a.map((v,k)=>v+(b[k]-v)*t));
          }
        }
        for (let i=1; i+1<polygon.length; i++)
          for (const v of [polygon[0],polygon[i],polygon[i+1]]) halves[half].push(...v);
      }
    }
    return halves.map((values,half)=>{
      if (half) for (let i=1; i<values.length; i+=8) values[i]+=depth;
      const part=new THREE.BufferGeometry();
      const vertices=new THREE.InterleavedBuffer(new Float32Array(values),8);
      for (const [name,count,offset] of [['position',3,0],['normal',3,3],['uv',2,6]])
        part.setAttribute(name,new THREE.InterleavedBufferAttribute(vertices,count,offset));
      return part;
    });
  }
  function loadGeometry() {
    if (geometryPromise) return geometryPromise;
    geometryPromise = fetch(base + '.bin').then(response => {
      if (!response.ok) throw Error('Semibot geometry HTTP ' + response.status);
      return response.arrayBuffer();
    }).then(buffer => {
      const headerLength = new DataView(buffer).getUint32(0,true);
      const entries = JSON.parse(new TextDecoder().decode(new Uint8Array(buffer,4,headerLength)));
      let cursor = 4 + headerLength;
      return entries.map(([id,count,indices]) => {
        const geometry = new THREE.BufferGeometry();
        const values = new Float32Array(buffer,cursor,count*8);
        const origin = originFor(id);
        for (let i=0; i<count; i++) for (let axis=0; axis<3; axis++) values[i*8+axis] -= origin[axis];
        const vertices = new THREE.InterleavedBuffer(values,8);
        geometry.setAttribute('position',new THREE.InterleavedBufferAttribute(vertices,3,0));
        geometry.setAttribute('normal',new THREE.InterleavedBufferAttribute(vertices,3,3));
        geometry.setAttribute('uv',new THREE.InterleavedBufferAttribute(vertices,2,6));
        cursor += count*32;
        geometry.setIndex(new THREE.BufferAttribute(new Uint16Array(buffer,cursor,indices),1));
        cursor = Math.ceil((cursor+indices*2)/4)*4;
        const split=[501,502].includes(id) ? .31 : [484,485].includes(id) ? .27 : 0;
        return {id,geometry,halves:split ? hingeParts(geometry,split) : null};
      });
    }).catch(error => { geometryPromise = null; throw error; });
    return geometryPromise;
  }
  function stockMaps() {
    if (textures) return textures;
    const loader = new THREE.TextureLoader();
    function load(id,color) {
      const map = loader.load(base+'-'+id+'.png');
      if (color) map.colorSpace=THREE.SRGBColorSpace;
      return map;
    }
    return textures = {map:load(159,true),normalMap:load(299,false),health:load(407,true),shadow:load(258,true)};
  }
  function pivot(parent,x=0,y=0,z=0) {
    const group=new THREE.Group();
    group.position.set(x,y,z);
    parent.add(group);
    return group;
  }
  window.createAvatar=function createAvatar(plan=window.CINEMA_PLAN) {
    const root=new THREE.Group();
    const size=(plan?.spectatorScale ?? 2/3)*.81;
    const rig=pivot(root);
    rig.scale.setScalar(size);
    const hips=pivot(rig,0,hipY,0), body=pivot(hips), neck=pivot(body,0,1.19-hipY,0);
    const torso=pivot(body), lowerShell=pivot(neck);
    const jaw=pivot(neck,0,jawY-1.19,-.20);
    const gearSockets={head:pivot(jaw,0,.34,.20),face:pivot(jaw,0,eyeY-jawY,.49),body:pivot(torso,0,0,0)};
    gearSockets.head.scale.setScalar(.88);
    const gearViews={};
    const limbs=[-1,1].map(side=>{
      const leg=pivot(hips,side*.13);
      const arm=pivot(body,side*.265,shoulderY-hipY);
      const knee=pivot(leg,0,-.31), elbow=pivot(arm,0,-.27);
      const grip=pivot(elbow,side*(.398-.265),.623-shoulderY+.27,0);
      grip.rotation.x=1.27;
      const eye=pivot(jaw,side*.121,eyeY-jawY,.366);
      const gaze=pivot(eye);
      return {side,leg,knee,arm,elbow,grip,eye,gaze};
    });
    const sleeveSockets=limbs.map(({arm})=>pivot(arm,0,0,0));
    let currentTeam=window.cinemaSettings?.get?.().team || 'none';
    const ticketSocket=pivot(root), eyes=new THREE.Vector3(), cameraEyes=new THREE.Vector3();
    const propSocket=pivot(root), secondGrip=new THREE.Vector3();
    const boardHand=pivot(limbs[1].grip);
    boardHand.scale.x=-1;
    boardHand.visible=false;
    propSocket.scale.setScalar(size);
    const propCache=new Map();
    let propView=null, propId='', propDesign={}, raisedAmount=0, firstPerson=false;
    function setPropDesign(design) {
      propDesign=design || {};
      for (const view of propCache.values()) view.setDesign?.(propDesign);
    }
    function selectProp(id) {
      const next = (id === 'artboard' || id === 'lightboard' || id === 'flashlight' || id === 'binoculars') ? id : '';
      if (next === propId) return;
      if (propView) {
        propView.updateLight?.(0, 0, firstPerson);
        propView.root.visible = false;
      }
      propId = next;
      boardHand.visible = next === 'artboard' || next === 'lightboard' || next === 'binoculars';
      propSocket.visible = true;
      if (next) {
        if (!propCache.has(next)) {
          const created = window.spectatorProps.create(next, propDesign);
          propSocket.add(created.root);
          propCache.set(next, created);
        }
        propView = propCache.get(next);
        propView.root.visible = true;
      } else {
        propView = null;
      }
    }
    // Both sockets are expressed in avatar space. Applying the joint transforms
    // directly avoids walking the scene and inverting the avatar's world matrix.
    function toAvatarSpace(joint, point) {
      for (; joint!==root; joint=joint.parent) {
        point.multiply(joint.scale).applyQuaternion(joint.quaternion).add(joint.position);
      }
      return point;
    }
    const restTicket=new THREE.Quaternion().setFromEuler(new THREE.Euler(-.58,Math.PI-.15,-.14));
    // Tip the print up towards a seated reader, including when the presenter is one tread lower.
    const showTicket=new THREE.Quaternion().setFromEuler(new THREE.Euler(-.64,0,0));
    const inspectTicket=new THREE.Quaternion().setFromEuler(new THREE.Euler(.20,Math.PI,0,'YXZ'));
    const cardRotation=new THREE.Quaternion(), shoulderRotation=new THREE.Quaternion(), jointAngles=new THREE.Euler();
    const cardOffset=new THREE.Vector3(), restOffset=new THREE.Vector3(-.037,.025,.013);
    const seatedHip=(plan?.cushionTop ?? .454)/size+.036;
    const seatedEyeHeight=(seatedHip+eyeY-hipY)*size;
    const atlas=stockMaps();
    const bodyMat=new THREE.MeshPhysicalMaterial({map:atlas.map,normalMap:atlas.normalMap,color:0x15baa5,roughness:.48,metalness:.08,clearcoat:.32,clearcoatRoughness:.28});
    const fpArmMat=new THREE.MeshPhysicalMaterial({color:0x15baa5,roughness:.48,metalness:.08,clearcoat:.32,clearcoatRoughness:.28});
    const fpForearmGeo=new THREE.CylinderGeometry(.030,.046,.54,16);
    const fpWristGeo=new THREE.SphereGeometry(.031,12,10);
    const eyeMat=new THREE.MeshStandardMaterial({map:atlas.map,color:0xffffff,roughness:.35});
    const pupilMat=new THREE.MeshStandardMaterial({color:0x080808,roughness:.55});
    const healthMat=new THREE.MeshStandardMaterial({map:atlas.health,color:0x60ff49,emissive:0x205711});
    const shadeMat=new THREE.MeshBasicMaterial({map:atlas.shadow,transparent:true,opacity:.35,depthWrite:false});
    const overlayMat=bodyMat.clone();
    overlayMat.depthTest=overlayMat.depthWrite=false;
    overlayMat.transparent=true;
    const painted=[bodyMat,overlayMat,fpArmMat];
    const targets={486:torso,488:torso,494:lowerShell,495:jaw,496:lowerShell,497:lowerShell,498:lowerShell};
    for (const [index,{arm,leg,gaze}] of limbs.entries()) {
      targets[index ? 484 : 485]=arm;
      targets[index ? 501 : 502]=leg;
      targets[index ? 489 : 490]=gaze;
      targets[index ? 499 : 500]=gaze;
    }
    let disposed=false;
    const loaded=loadGeometry();
    function attach(parent,geometry,mat,overlayOrder) {
      const mesh=new THREE.Mesh(geometry,mat);
      mesh.castShadow=overlayOrder===undefined && mat!==shadeMat;
      if (overlayOrder!==undefined) mesh.renderOrder=overlayOrder;
      parent.add(mesh);
      return mesh;
    }
    const pingParts = new Map();
    function attachPart(key, parent, geometry, material) {
      const mesh = attach(parent, geometry, material);
      // The hand prefab contains three meshes with the same source ID.
      while (pingParts.has(key)) key += 100;
      mesh.userData.pingPart = key;
      pingParts.set(key, mesh);
    }
    const ready=loaded.then(parts=>{
      if (disposed) return;
      for (const {id,geometry,halves} of parts) {
        if (halves) {
          const limb=limbs[id===501 || id===484 ? 1 : 0];
          attachPart(id,targets[id],halves[0],bodyMat);
          attachPart(id+100,id>=501 ? limb.knee : limb.elbow,halves[1],bodyMat);
          continue;
        }
        if (id===492) {
          attachPart(id,limbs[0].grip,geometry,bodyMat);
          attach(boardHand,geometry,bodyMat);
          continue;
        }
        const mat=({489:eyeMat,490:eyeMat,499:pupilMat,500:pupilMat,496:healthMat,498:shadeMat})[id] || bodyMat;
        attachPart(id,targets[id],geometry,mat);
      }
    });
    ready.catch(console.error);
    function mountTicketHand(card) {
      const hand=pivot(card,.126,-.044,.016);
      hand.scale.setScalar(.42);
      hand.rotation.set(0,-1.84,-.26);
      loaded.then(parts=>{
        if (!disposed) for (const {id,geometry} of parts)
          if (id===492) attach(hand,geometry,overlayMat,card.renderOrder+1);
      }).catch(console.error);
    }
    function addFpClawHand(targetRoot,px,py,pz,rx,ry,rz,scale) {
      const hand=pivot(targetRoot,px,py,pz);
      hand.scale.setScalar(scale);
      hand.rotation.set(rx,ry,rz,'YXZ');
      const wrist=new THREE.Mesh(fpWristGeo,fpArmMat);
      wrist.position.z=-.018;
      wrist.castShadow=false;
      wrist.receiveShadow=false;
      const forearm=new THREE.Mesh(fpForearmGeo,fpArmMat);
      forearm.rotation.x=Math.PI*.5;
      forearm.position.z=-.285;
      forearm.castShadow=false;
      forearm.receiveShadow=false;
      hand.add(wrist,forearm);
      loaded.then(parts=>{
        if (disposed) return;
        for (const {id:partId,geometry} of parts) {
          if (partId!==492) continue;
          const mesh=new THREE.Mesh(geometry,bodyMat);
          mesh.castShadow=false;
          mesh.receiveShadow=false;
          hand.add(mesh);
        }
      }).catch(console.error);
      return hand;
    }
    function mountPropHands(propId,targetRoot) {
      if (!targetRoot) return;
      if (propId==='flashlight') {
        addFpClawHand(targetRoot,-.054,-.058,-.038,-.66,.58,.52,.88);
      } else if (propId==='lightboard' || propId==='artboard') {
        for (const side of [-1,1])
          addFpClawHand(targetRoot,side*.255,-.174,.068,-.34,Math.PI-side*.22,side*(Math.PI*.5),.82);
      } else if (propId==='binoculars') {
        for (const side of [-1,1])
          addFpClawHand(targetRoot,side*.142,-.046,-.018,-.45,-side*.68,side*.15,.82);
      }
    }
    function setColor(hex) { for (const material of painted) material.color.set(hex); }
    let nameLabel=null;
    function removeNameLabel() {
      if (!nameLabel) return;
      nameLabel.removeFromParent();
      nameLabel.material.map.dispose();
      nameLabel.material.dispose();
      nameLabel=null;
    }
    function setNameLabel(value) {
      const text=String(value ?? '').trim();
      if (disposed || text===nameLabel?.material.map.userData.text) return;
      removeNameLabel();
      if (!text) return;
      const canvas=document.createElement('canvas');
      const ctx=canvas.getContext('2d');
      const font='600 48px "Microsoft YaHei", "PingFang SC", sans-serif';
      ctx.font=font;
      canvas.width=Math.ceil(ctx.measureText(text).width)+12;
      canvas.height=76;
      ctx.font=font;
      ctx.textAlign='center';
      ctx.textBaseline='middle';
      ctx.lineJoin='round';
      ctx.lineWidth=4;
      ctx.strokeStyle='rgba(26, 19, 23, .88)';
      ctx.strokeText(text,canvas.width/2,39);
      ctx.fillStyle='#fff4de';
      ctx.fillText(text,canvas.width/2,39);
      const map=new THREE.CanvasTexture(canvas);
      map.colorSpace=THREE.SRGBColorSpace;
      map.userData.text=text;
      const material=new THREE.SpriteMaterial({map,transparent:true,depthWrite:false,toneMapped:false,sizeAttenuation:false});
      nameLabel=new THREE.Sprite(material);
      nameLabel.name='avatar-name-label';
      nameLabel.center.set(.5,0);
      const height=.031/size;
      nameLabel.scale.set(height*canvas.width/canvas.height,height,1);
      nameLabel.position.y=gearViews.head?.view ? .96 : .61;
      neck.add(nameLabel);
    }
    function setGear(loadout) {
      for (const [slot,socket] of Object.entries(gearSockets)) {
        const id=loadout?.[slot];
        if (gearViews[slot]?.id===id) continue;
        gearViews[slot]?.view?.dispose();
        const item=Object.hasOwn(window.cinemaGear.items,id) && window.cinemaGear.items[id];
        const view=item?.slot===slot ? window.cinemaGear.create(id,{team:currentTeam}) : null;
        gearViews[slot]={id,view};
        if(view) {
          socket.add(view.root);
          if (slot==='body' && view.sleeves) {
            view.sleeves.forEach((sl,idx)=>{
              sl.position.set(0,0,0);
              sl.rotation.set(0,0,0);
              sleeveSockets[idx].add(sl);
            });
          }
        }
      }
      if (nameLabel) nameLabel.position.y=gearViews.head?.view ? .96 : .61;
    }
    function setTeam(team) {
      currentTeam=team || 'none';
      gearViews.body?.view?.setTeam?.(currentTeam);
    }
    function setFirstPerson(on) { firstPerson=on; neck.visible=!on; }
    function getVoiceWorld(target) { return neck.localToWorld(target.set(0,jawY-1.19,.23)); }
    const {clamp,lerp,smoothstep}=THREE.MathUtils;
    let mouth=0,speechPhase=0,gazeX=0,gazeY=0,glanceX=0,glanceY=0,nextGlance=0;
    function pose(state,dt=1/60) {
      const {time=0,stride=0,speed=0,turn=0,headTurn=0,cheer=-1,stopPulse=0}=state;
      selectProp(state.item);
      const board=propId==='artboard' || propId==='lightboard';
      const isFlashlight=propId==='flashlight';
      const isBinoculars=propId==='binoculars';
      const raised=(board || isFlashlight || isBinoculars) && state.raised ? 1 : 0;
      raisedAmount=isFlashlight ? raised : lerp(raisedAmount,raised,1-Math.exp(-Math.min(.1,dt)*14));
      propView?.updateLight(time,raisedAmount,firstPerson);
      const aimPitch=clamp((state.gazeY || 0)*1.18,-1.18,1.18);
      const aimYaw=clamp((state.gazeX || 0)*0.78,-0.95,0.95);
      const wave=board ? raisedAmount*Math.sin(time*5.2) : 0;
      const show=clamp(state.ticketShow || 0,0,1), inspect=clamp(state.ticketInspect || 0,0,1);
      const hold=Math.min(1,show+inspect), inward=hold ? inspect/(show+inspect) : 0;
      const armHold=firstPerson ? show : hold, armInward=firstPerson ? 0 : inward;
      const sit=state.seated || 0, stand=1-sit, crouch=smoothstep(state.crouch || 0,0,1)*stand;
      const gait=smoothstep(speed,.03,1.25)*stand;
      const jump=state.jump ?? -1;
      const spring=smoothstep(jump,0,.10)*(1-smoothstep(jump,.10,.22))
        +smoothstep(jump,.8,.91)*(1-smoothstep(jump,.91,1));
      const air=smoothstep(jump,.12,.35)*(1-smoothstep(jump,.65,.90));
      const cheerLift=smoothstep(cheer,.12,.34)*(1-smoothstep(cheer,.69,.98));
      const lean=Math.sin(Math.PI*sit);
      // Retract the chassis and lower face into the cap. The jaw, eyes and gear
      // keep their original proportions and continue to articulate together.
      torso.scale.set(1-.47*crouch,1-.82*crouch,1-.47*crouch);
      lowerShell.scale.set(1-.12*crouch,1-.86*crouch,1-.12*crouch);
      lowerShell.position.y=(jawY-1.19)*(1-lowerShell.scale.y);
      let support=0;
      for (const {side,leg,knee,arm,elbow,grip,eye,gaze} of limbs) {
        const step=side*Math.sin(stride), flex=Math.max(0,step);
        leg.scale.setScalar(1-.67*crouch);
        arm.scale.setScalar(1-.65*crouch);
        arm.position.set(side*lerp(.265,.21,crouch),lerp(shoulderY-hipY,.13,crouch),0);
        leg.rotation.x=-(1.13*crouch+.12*spring)+step*gait*.52-1.22*sit-.42*air-.11*flex*Math.abs(turn);
        leg.rotation.z=side*(.08*sit+.18*crouch);
        knee.rotation.x=2.12*crouch+.22*spring;
        support=Math.max(support,leg.scale.y*(.31*(Math.cos(leg.rotation.x)+Math.cos(leg.rotation.x+knee.rotation.x))
          *Math.cos(leg.rotation.z)+.016*Math.abs(Math.sin(leg.rotation.x+knee.rotation.x))));
        const lift=smoothstep(cheer,side>0?.12:.20,side>0?.34:.44)*(1-smoothstep(cheer,.70,.98));
        arm.rotation.x=lerp(-step*gait*.46-.74*sit-.30*crouch,-.45,lift);
        arm.rotation.y=0;
        arm.rotation.z=side*lerp(.045+.07*Math.abs(turn),2.65+.10*Math.sin(cheer*19),lift);
        elbow.rotation.x=-.92*crouch*(1-lift);
        grip.rotation.x=1.27+.14*Math.sin(stride)*gait;
        if(board && !firstPerson) {
          arm.scale.setScalar(1);
          arm.rotation.set(-.96-.74*raisedAmount-side*.06*wave,0,side*(-.04+.05*wave));
          elbow.rotation.x=-.28+.10*raisedAmount;
          grip.rotation.x=-arm.rotation.x-elbow.rotation.x;
        } else if(isFlashlight && !firstPerson && side<0) {
          // One-handed right arm aiming the flashlight cleanly outside torso & claws.
          arm.scale.setScalar(1);
          arm.rotation.set(-1.14-aimPitch*.68,aimYaw*.45,-.08);
          elbow.rotation.x=-.28;
          grip.rotation.x=1.42;
        } else if(isBinoculars && !firstPerson) {
          // Two-handed pose: both arms smoothly lift & angle inward so claws stay locked on the binocular barrels.
          arm.scale.setScalar(1);
          const liftRot=lerp(-.88,-1.86-aimPitch*.42,raisedAmount);
          const elbowRot=lerp(-.48,-.58,raisedAmount);
          const inwardY=side*lerp(.12,.36,raisedAmount);
          const inwardZ=side*lerp(-.14,-.32,raisedAmount);
          arm.rotation.set(liftRot,inwardY,inwardZ);
          elbow.rotation.x=elbowRot;
          grip.rotation.x=lerp(1.45,2.05,raisedAmount);
        } else if((board || isFlashlight || isBinoculars) && firstPerson) {
          arm.rotation.set(-0.20*crouch,0,side*(0.06+0.07*Math.abs(turn)));
          elbow.rotation.x=0;
        }
        eye.scale.y=1-.90*Math.max(0,1-Math.abs(time%4.2-3.9)/.085);
      }
      const crouchedEyeY=.245;
      const restHip=(1-.67*crouch)*(.31*(Math.cos(1.13*crouch)+Math.cos(.99*crouch))
        *Math.cos(.18*crouch)+.016*Math.sin(.99*crouch));
      const fpSway=firstPerson ? 0 : 1;
      hips.position.set(.025*Math.sin(stride)*gait*fpSway,lerp(firstPerson ? restHip : support,seatedHip,sit),-.10*sit-.07*crouch);
      body.position.y=firstPerson ? 0 : .004*Math.sin(time*2.5);
      body.rotation.set((.10*gait-.12*stopPulse)*fpSway+.22*lean+.035*sit-.09*cheerLift,
        (.13*turn+.06*Math.sin(stride)*gait)*fpSway,-.11*turn*fpSway);
      if (armHold) {
        const {arm,elbow,grip}=limbs[0];
        arm.scale.setScalar(lerp(arm.scale.x,1,armHold));
        // Cancel chassis lean and twist at the shoulder so the wrist follows the player's heading.
        shoulderRotation.copy(body.quaternion).invert().multiply(
          cardRotation.setFromEuler(jointAngles.set(lerp(-2.04,-1.74,armInward)+crouch*lerp(.24,.64,armInward),0,.34)));
        arm.quaternion.slerp(shoulderRotation,armHold);
        elbow.rotation.x=lerp(elbow.rotation.x,lerp(-.05,-1.03,armInward),armHold);
        grip.rotation.x=lerp(grip.rotation.x,lerp(2.00,2.77,armInward),armHold);
      }
      neck.rotation.set(-.6*body.rotation.x,clamp(headTurn,-1,1)+.16*turn,-.45*body.rotation.z);
      neck.position.y=lerp(eyeY,crouchedEyeY,crouch)-(eyeY-1.19)-restHip;
      const speech=clamp(state.speech || 0,0,1);
      if (speech > 0) speechPhase += dt*(22+9*speech);
      else speechPhase=0;
      // Keep syllable-sized closures visible during a sustained voiced sound.
      const articulation=.08+.92*Math.pow(.5-.5*Math.cos(speechPhase+.42*Math.sin(2*speechPhase/3)),1.35);
      const opening=Math.min(1,speech*1.35)*articulation;
      mouth=lerp(mouth,opening,1-Math.exp(-dt*(opening > mouth ? 48 : 39)));
      if (mouth < .004) mouth=0;
      jaw.rotation.x=-.58*mouth-.46*cheerLift;
      if (time>=nextGlance) {
        glanceX=(Math.random()-.5)*.32; glanceY=(Math.random()-.5)*.22; nextGlance=time+.4+Math.random();
      }
      const ease=1-Math.exp(-25*dt);
      gazeX=lerp(gazeX,clamp((state.gazeX || 0)+glanceX,-1,1),ease);
      gazeY=lerp(gazeY,clamp((state.gazeY || 0)+glanceY,-1,1),ease);
      for (const {gaze} of limbs) gaze.rotation.set(-.64*gazeY,.72*gazeX,0,'YXZ');
      toAvatarSpace(limbs[0].grip,ticketSocket.position.set(0,0,.168));
      cardRotation.copy(showTicket).slerp(inspectTicket,armInward);
      ticketSocket.quaternion.copy(restTicket).slerp(cardRotation,armHold);
      // Keep the contact on the lower edge while turning the paper towards the face.
      cardOffset.set(lerp(.099,-.099,armInward),.045,0).applyQuaternion(cardRotation);
      ticketSocket.position.add(cardOffset.lerp(restOffset,1-armHold));
      boardHand.visible=!firstPerson && (propId==='artboard' || propId==='lightboard' || propId==='binoculars');
      if(propView) {
        if(isFlashlight) {
          propSocket.visible=!firstPerson;
          if(!firstPerson) {
            propSocket.scale.setScalar(size);
            toAvatarSpace(limbs[0].grip,propSocket.position.set(0,.012,.095));
            propSocket.rotation.set(-aimPitch,clamp(headTurn,-1,1)*.65+aimYaw*.55,0,'YXZ');
            propSocket.translateZ(.03*size);
          }
        } else if(isBinoculars) {
          propSocket.scale.setScalar(size);
          toAvatarSpace(limbs[0].grip,propSocket.position.set(0,0,.095));
          toAvatarSpace(limbs[1].grip,secondGrip.set(0,0,.095));
          propSocket.position.lerp(secondGrip,.5);
          propSocket.rotation.set(-aimPitch*raisedAmount,clamp(headTurn,-1,1)*raisedAmount,0,'YXZ');
          propSocket.visible=!firstPerson;
        } else {
          propSocket.scale.setScalar(size);
          propSocket.visible=!firstPerson;
          toAvatarSpace(limbs[0].grip,propSocket.position.set(0,0,.095));
          toAvatarSpace(limbs[1].grip,secondGrip.set(0,0,.095));
          secondGrip.sub(propSocket.position);
          propSocket.position.addScaledVector(secondGrip,.5);
          const yaw=Math.atan2(-secondGrip.z,secondGrip.x);
          const roll=Math.atan2(secondGrip.y,Math.hypot(secondGrip.x,secondGrip.z));
          propSocket.rotation.set(0,yaw,roll,'YXZ');
          propSocket.rotateX(.08+.06*raisedAmount);
          // Shift upward in board space so dual lower handles (y=-0.138) seat inside both claw cradles.
          propSocket.translateY(.138*size);
          propSocket.translateZ(.012*size);
        }
      }
        // Use the eye height of the neutral face so speech and blinking cannot shake the camera.
        toAvatarSpace(neck,eyes.set(0,eyeY-1.19,.24));
        cameraEyes.set(0,lerp(lerp(eyeY,crouchedEyeY,smoothstep(state.crouch||0,0,1))*size,seatedEyeHeight,sit),.24*size);
      }
    function dispose() {
      disposed=true;
      for (const view of propCache.values()) view.dispose();
      propCache.clear();
      propView=null;
      removeNameLabel();
      for (const {view} of Object.values(gearViews)) view?.dispose();
      for (const geo of [fpForearmGeo,fpWristGeo]) geo.dispose();
      for (const material of [bodyMat,fpArmMat,eyeMat,pupilMat,healthMat,shadeMat,overlayMat]) material.dispose();
    }
    pose({},0);
    function getPropLight(target) {
      if (propId !== 'lightboard' || !propView) return null;
      const color = propView.getGlowColor?.();
      if (!color) return null;
      root.updateWorldMatrix(true, false);
      propSocket.updateWorldMatrix(true, false);
      propSocket.getWorldPosition(target);
      target.y += 0.12 * size;
      return { color, raised: raisedAmount };
    }
    function getFlashlightBeam(originOut, dirOut) {
      if (propId !== 'flashlight' || !propView || raisedAmount < 0.5 || !propView.getBeamWorld) return null;
      root.updateWorldMatrix(true, false);
      propSocket.updateWorldMatrix(true, false);
      propView.getBeamWorld(originOut, dirOut);
      return { active: true, firstPerson };
    }
    return {root,pingParts,pose,ready,setColor,setTeam,setGear,setPropDesign,setNameLabel,setFirstPerson,getVoiceWorld,getPropLight,getFlashlightBeam,seatedEyeHeight,ticketSocket,mountTicketHand,mountPropHands,dispose,
      getEyeLocal:target=>target.copy(eyes),getCameraEyeLocal:target=>target.copy(cameraEyes)};
  };
})();

