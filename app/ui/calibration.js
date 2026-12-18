'use strict';

function setupCalibration(api, act) {
  const view = document.getElementById('calibration');
  const get = id => document.getElementById(id);
  const fields = ['eye-height', 'room-width', 'room-depth'].map(get);
  const list = get('calibration-sensors');
  const map = get('tracking-map');
  let state;
  let live;
  let polling = false;
  let dirty = false;

  function update(next) {
    if (!next) return;
    state = next;
    if (!state.running) live = null;
    if (!dirty) {
      const room = state.settings.room;
      fields[0].value = String(Math.round(room.eyeHeight * 1000) / 10);
      fields[1].value = room.width || '';
      fields[2].value = room.depth || '';
    }
    render();
  }

  function render() {
    if (!state || view.hidden) return;
    const { ready, running, busy, usb, captureEndsAt } = state;
    const sensors = live?.sensors ?? [];
    const calibrated = sensors.filter(sensor => sensor.placement).length;
    const tracking = sensors.filter(sensor => sensor.seeingHeadset).length;
    const detected = usb.sensors;
    let summary;
    if (!detected) summary = detected === 0 ? 'Connect at least one Rift Sensor to position-track the headset.' : 'Checking for Rift Sensors…';
    else if (!running) summary = detected + ' connected by USB. Start the headset to check tracking.';
    else if (!sensors.length) summary = detected + ' connected by USB. Waiting for the camera streams.';
    else summary = calibrated + ' of ' + detected + ' sensors calibrated · ' + tracking + ' seeing the Rift';
    if (get('calibration-sensor-summary').textContent !== summary) get('calibration-sensor-summary').textContent = summary;
    list.hidden = sensors.length === 0;
    list.replaceChildren(...sensors.map((sensor, index) => {
      const row = document.createElement('div');
      const name = document.createElement('dt');
      const status = document.createElement('dd');
      name.textContent = 'Sensor ' + (index + 1) + (sensor.serial ? ' · ' + sensor.serial.slice(-6) : '');
      status.textContent = !sensor.streaming ? 'Waiting for frames'
        : sensor.seeingHeadset ? 'Seeing the Rift'
        : sensor.placement ? 'Calibrated · Rift out of view' : 'Calibrating · Point at the Rift';
      row.append(name, status);
      return row;
    }));
    get('calibration-start').hidden = running;
    get('calibration-start').disabled = Boolean(busy);
    get('calibration-rescan').disabled = !running || !detected || Boolean(busy);
    get('calibration-rescan').textContent = busy === 'calibration-rescan' ? 'Restarting sensors…' : 'Recalibrate sensors';

    const capturing = captureEndsAt > 0;
    const roomStatus = !capturing ? (live?.roomAligned
      ? 'Floor and forward direction captured for this session.'
      : live?.head ? 'Tracking ready. Capture sets the floor and forward direction for this session.'
      : 'Capture is available when sensors can see the headset.')
      : 'Face forward. Capturing in ' + Math.max(0, Math.ceil((captureEndsAt - Date.now()) / 1000)) + ' s.';
    if (get('room-status').textContent !== roomStatus) get('room-status').textContent = roomStatus;
    get('capture-room').disabled = !ready || !live?.head || Boolean(busy);
    get('cancel-room').hidden = !capturing;

    get('calibration-slider').textContent = ready && live?.sliderIpd > 0 ? live.sliderIpd.toFixed(1) + ' mm' : 'Waiting for slider';
    get('calibration-ipd').textContent = ready && live?.renderIpd > 0 ? live.renderIpd.toFixed(1) + ' mm' : 'Waiting for headset';
    get('calibration-grid').disabled = !ready || !live || Boolean(busy);
    get('calibration-grid').textContent = live?.grid ? 'Hide lens grid' : 'Show lens grid';
    get('calibration-grid').setAttribute('aria-pressed', String(Boolean(live?.grid)));

    ['left', 'right'].forEach((side, index) => {
      const hand = live?.hands[index];
      get(side + '-controller-status').textContent = hand?.ready ? 'Ready' : hand?.connected ? 'Reading controller calibration…' : 'Waiting for controller';
      const inputs = get(side + '-controller-inputs');
      inputs.hidden = !hand?.connected;
      if (hand?.connected) {
        const buttons = (index === 0 ? ['X', 'Y'] : ['A', 'B']).filter((_, bit) => hand.buttons & (1 << bit));
        if (hand.buttons & 64) buttons.push('Stick click');
        inputs.textContent = 'Trigger ' + Math.round(hand.trigger * 100) + '% · Grip ' + Math.round(hand.grip * 100) +
          '% · Stick ' + hand.stick.map(value => value.toFixed(1)).join(', ') + (buttons.length ? ' · ' + buttons.join(', ') : '');
      }
      get(side + '-controller-vibrate').disabled = !ready || !hand?.connected || Boolean(busy);
    });

    map.hidden = !calibrated;
    if (calibrated) drawTrackingMap(map.firstElementChild, live);
  }

  async function poll() {
    if (polling || view.hidden || !state?.running || !api) return;
    polling = true;
    try {
      const next = await api.calibration();
      if (state.running) live = next;
      render();
    } finally { polling = false; }
  }

  get('calibration-start').onclick = () => void act('start').then(poll);
  get('calibration-rescan').onclick = () => void act('calibration-rescan').then(poll);
  get('calibration-grid').onclick = () => void act('calibration-grid', !live?.grid).then(poll);
  get('cancel-room').onclick = () => void act('calibration-cancel');
  for (const side of ['left', 'right']) {
    get(side + '-controller-vibrate').onclick = () => void act('calibration-vibrate', side);
  }
  get('room-form').oninput = () => { dirty = true; };
  get('room-form').onsubmit = event => {
    event.preventDefault();
    const [eyeHeight, width, depth] = fields.map(field => field.value);
    void act('calibration-room', { eyeHeight, width, depth }).then(() => {
      if (!state?.error && state?.settings.room.eyeHeight === Number(eyeHeight) / 100) dirty = false;
      void poll();
    });
  };
  setInterval(() => { void poll(); }, 500);
  return { update, poll };
}

function drawTrackingMap(canvas, status) {
  const w = canvas.clientWidth, h = canvas.clientHeight;
  const scale = window.devicePixelRatio || 1;
  if (canvas.width !== Math.round(w * scale) || canvas.height !== Math.round(h * scale)) {
    canvas.width = Math.round(w * scale);
    canvas.height = Math.round(h * scale);
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(scale, 0, 0, scale, 0, 0);
  ctx.clearRect(0, 0, w, h);
  const style = getComputedStyle(canvas);
  const foreground = style.getPropertyValue('--text');
  const accent = style.getPropertyValue('--focus');
  const positioned = status.sensors.map((sensor, index) => ({ index, pose: sensor.placement })).filter(sensor => sensor.pose);
  const poses = positioned.map(sensor => sensor.pose);
  if (status.head) poses.push(status.head);
  const { width, depth } = status.playArea;
  const radiusX = Math.max(width / 2, 1, ...poses.map(pose => Math.abs(pose[0])));
  const radiusZ = Math.max(depth / 2, 1, ...poses.map(pose => Math.abs(pose[2])));
  const unit = Math.min((w - 58) / (radiusX * 2), (h - 48) / (radiusZ * 2));
  if (unit <= 0) return;
  const point = (x, z) => [w / 2 + x * unit, h / 2 + z * unit];

  if (width > 0 && depth > 0) {
    ctx.strokeStyle = style.getPropertyValue('--boundary');
    ctx.strokeRect(...point(-width / 2, -depth / 2), width * unit, depth * unit);
  }
  ctx.font = '700 13px Roboto';
  ctx.textAlign = 'center';
  ctx.lineWidth = 2;
  for (const sensor of positioned) {
    const [x, , z, qx, qy, qz, qw] = sensor.pose;
    const [px, py] = point(x, z);
    const dx = -2 * (qx * qz + qw * qy);
    const dz = -1 + 2 * (qx * qx + qy * qy);
    const length = Math.hypot(dx, dz) || 1;
    const vx = dx * 22 / length, vy = dz * 22 / length;
    ctx.fillStyle = accent;
    ctx.strokeStyle = accent;
    ctx.fillRect(px - 4, py - 4, 8, 8);
    ctx.beginPath();
    ctx.moveTo(px, py);
    ctx.lineTo(px + vx, py + vy);
    ctx.moveTo(px + vx - vx * 0.25 - vy * 0.18, py + vy - vy * 0.25 + vx * 0.18);
    ctx.lineTo(px + vx, py + vy);
    ctx.lineTo(px + vx - vx * 0.25 + vy * 0.18, py + vy - vy * 0.25 - vx * 0.18);
    ctx.stroke();
    ctx.fillStyle = foreground;
    ctx.fillText('S' + (sensor.index + 1), px, py - 10);
  }
  if (status.head) {
    const [x, y] = point(status.head[0], status.head[2]);
    ctx.fillStyle = foreground;
    ctx.beginPath();
    ctx.arc(x, y, 4, 0, 2 * Math.PI);
    ctx.fill();
    ctx.fillText('Rift', x, y - 10);
  }
}
