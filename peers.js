/* Each connected spectator uses the same articulated rig as the local player. */
function createRemoteAudience(scene, plan) {
  const people = new Map();
  const positions = new Map();
  const mouth = new THREE.Vector3();
  const angleDelta = (a, b) => Math.atan2(Math.sin(b-a), Math.cos(b-a));
  function add(peer) {
    if (people.has(peer.id)) return;
    const avatar = createAvatar();
    avatar.setColor(peer.avatarColor || '#15baa5');
    avatar.setTeam(peer.team || 'none');
    avatar.setGear(peer.gear);
    avatar.setPropDesign(peer.propDesign || {team:peer.team,art:''});
    const ticket = createTicketProp({auditoriumLighting:true});
    ticket.print(peer.ticket || {username:peer.name, seat:peer.seat, team:peer.team});
    avatar.ticketSocket.add(ticket.mesh);
    avatar.root.name = peer.name;
    avatar.root.visible = false;
    scene.add(avatar.root);
    people.set(peer.id, {avatar, ticket, peer, ready:false, clock:0, yaw:0, stride:0});
  }
  function remove(id) {
    const person = people.get(id);
    if (!person) return;
    scene.remove(person.avatar.root);
    person.ticket.release();
    person.avatar.dispose();
    positions.delete(id);
    people.delete(id);
  }
  function tick(dt, voice) {
    for (const [id, p] of people) {
      const s = p.peer.state;
      if (!s || !Number.isFinite(s.x)) continue;
      const root = p.avatar.root;
      p.ticket.mesh.visible = !!s.heldTicket;
      const cut = !p.ready || Math.hypot(root.position.x - s.x, root.position.z - s.z) > 1.6;
      const weight = cut ? 1 : 1 - Math.exp(-18 * dt);
      root.position.x += (s.x - root.position.x) * weight;
      root.position.z += (s.z - root.position.z) * weight;
      const jump = Number.isFinite(s.jumpHeight) ? Math.max(0, Math.min(3, s.jumpHeight)) : 0;
      const targetY = plan.floorHeight(s.x, s.z) + jump;
      root.position.y += (targetY - root.position.y) * weight;
      p.yaw += angleDelta(p.yaw, s.yaw) * weight;
      root.rotation.y = p.yaw;
      p.clock += dt;
      p.stride += angleDelta(p.stride, s.stride) * weight;
      const wireSpeech = performance.now() - p.peer.speechAt < 300 ? s.speech || 0 : 0;
      p.avatar.pose({...s, stride:p.stride, time:p.clock, speech: Math.max(wireSpeech, voice.remoteLevel(id))}, dt);
      p.ready = root.visible = true;
      p.avatar.getVoiceWorld(mouth);
      positions.set(id, {x:mouth.x, z:mouth.z, y:mouth.y});
    }
    return positions;
  }
  return {add, remove, tick, *avatars() { for (const [id, p] of people) yield [id,p.avatar]; }, setNameLabel(id, label){people.get(id)?.avatar.setNameLabel(label);},
    setColor(id, color){people.get(id)?.avatar.setColor(color);},
    setTeam(id, team){people.get(id)?.avatar.setTeam(team);},
    setPropDesign(id, design){people.get(id)?.avatar.setPropDesign(design);},
    setGear(id, gear){people.get(id)?.avatar.setGear(gear);}};
}
