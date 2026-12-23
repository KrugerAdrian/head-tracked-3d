const FACE_OVAL = [10, 338, 297, 332, 284, 251, 389, 356, 454, 323, 361, 288, 397, 365, 379, 378, 400, 377, 152, 148, 176, 149, 150, 136, 172, 58, 132, 93, 234, 127, 162, 21, 54, 103, 67, 109];
const EYE_A = [33, 7, 163, 144, 145, 153, 154, 155, 133, 173, 157, 158, 159, 160, 161, 246];
const EYE_B = [263, 249, 390, 373, 374, 380, 381, 382, 362, 398, 384, 385, 386, 387, 388, 466];

function prepare(canvas) {
  const cw = canvas.clientWidth;
  const ch = canvas.clientHeight;
  if (!cw || !ch) return null;
  const dpr = Math.min(window.devicePixelRatio || 1, 2);
  const bw = Math.round(cw * dpr);
  const bh = Math.round(ch * dpr);
  if (canvas.width !== bw || canvas.height !== bh) {
    canvas.width = bw;
    canvas.height = bh;
  }
  const ctx = canvas.getContext('2d');
  ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  ctx.clearRect(0, 0, cw, ch);
  return { ctx, cw, ch };
}

/**
 * Draw mirrored face contours over the mirrored webcam preview.
 * Raw landmarks are image-space; (1 − x) flips them to match the selfie view.
 */
export function drawTrackingOverlay(canvas, landmarks, { accent = '#d8ff6a', found = true } = {}) {
  const surface = prepare(canvas);
  if (!surface) return;
  const { ctx, cw, ch } = surface;
  if (!found || !landmarks || landmarks.length < 468) return;

  const point = (index) => {
    const lm = landmarks[index];
    return [(1 - lm.x) * cw, lm.y * ch];
  };
  const trace = (indices, close = true) => {
    ctx.beginPath();
    indices.forEach((index, i) => {
      const [x, y] = point(index);
      if (i === 0) ctx.moveTo(x, y);
      else ctx.lineTo(x, y);
    });
    if (close) ctx.closePath();
  };

  // Corner brackets around the head, computed from the oval.
  let minX = Infinity, minY = Infinity, maxX = -Infinity, maxY = -Infinity;
  for (const index of FACE_OVAL) {
    const [x, y] = point(index);
    minX = Math.min(minX, x);
    maxX = Math.max(maxX, x);
    minY = Math.min(minY, y);
    maxY = Math.max(maxY, y);
  }
  const padX = (maxX - minX) * 0.1 + 6;
  const padY = (maxY - minY) * 0.07 + 5;
  const left = Math.max(4, minX - padX);
  const right = Math.min(cw - 4, maxX + padX);
  const top = Math.max(4, minY - padY);
  const bottom = Math.min(ch - 4, maxY + padY);
  const arm = Math.min(18, (right - left) * 0.16);

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Brackets.
  ctx.strokeStyle = accent;
  ctx.lineWidth = 1.6;
  ctx.globalAlpha = 0.95;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 8;
  const corners = [
    [left, top, 1, 1],
    [right, top, -1, 1],
    [right, bottom, -1, -1],
    [left, bottom, 1, -1],
  ];
  for (const [cx, cy, sx, sy] of corners) {
    ctx.beginPath();
    ctx.moveTo(cx + sx * arm, cy);
    ctx.lineTo(cx, cy);
    ctx.lineTo(cx, cy + sy * arm);
    ctx.stroke();
  }

  // Face oval.
  ctx.globalAlpha = 0.72;
  ctx.lineWidth = 1.15;
  ctx.shadowBlur = 7;
  trace(FACE_OVAL);
  ctx.stroke();

  // Eyes.
  ctx.globalAlpha = 0.6;
  ctx.strokeStyle = '#ffffff';
  ctx.lineWidth = 0.95;
  ctx.shadowBlur = 3;
  trace(EYE_A);
  ctx.stroke();
  trace(EYE_B);
  ctx.stroke();

  // Irises and nose tip as crisp anchor points.
  ctx.shadowColor = accent;
  ctx.shadowBlur = 10;
  ctx.fillStyle = accent;
  ctx.globalAlpha = 1;
  for (const index of [468, 473]) {
    if (landmarks[index]) {
      const [x, y] = point(index);
      ctx.beginPath();
      ctx.arc(x, y, 2.5, 0, Math.PI * 2);
      ctx.fill();
    }
  }
  ctx.fillStyle = '#ffffff';
  ctx.shadowColor = '#ffffff';
  ctx.shadowBlur = 6;
  {
    const [x, y] = point(1);
    ctx.beginPath();
    ctx.arc(x, y, 1.8, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}

/**
 * Small 2D "view offset" pad: the dot shows where the virtual camera sits.
 * nx > 0 = to the right, ny > 0 = up, nz > 0 = leaned in toward the scene.
 */
export function drawViewPad(canvas, normalized, { accent = '#d8ff6a', active = true } = {}) {
  const surface = prepare(canvas);
  if (!surface) return;
  const { ctx, cw, ch } = surface;
  const cx = cw / 2;
  const cy = ch / 2;
  const halfW = cw * 0.39;
  const halfH = ch * 0.36;

  ctx.save();
  ctx.lineCap = 'round';
  ctx.lineJoin = 'round';

  // Reticle grid.
  ctx.strokeStyle = 'rgba(255,255,255,0.11)';
  ctx.lineWidth = 1;
  for (const f of [-0.5, 0, 0.5]) {
    ctx.globalAlpha = f === 0 ? 0.9 : 0.55;
    ctx.setLineDash(f === 0 ? [2, 5] : []);
    ctx.beginPath();
    ctx.moveTo(cx + f * halfW * 2, cy - halfH * 0.72);
    ctx.lineTo(cx + f * halfW * 2, cy + halfH * 0.72);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(cx - halfW * 0.72, cy + f * halfH * 2);
    ctx.lineTo(cx + halfW * 0.72, cy + f * halfH * 2);
    ctx.stroke();
  }
  ctx.setLineDash([]);

  // Frame rails.
  ctx.strokeStyle = 'rgba(255,255,255,0.16)';
  ctx.globalAlpha = 1;
  const railW = halfW * 1.65;
  const railH = halfH * 1.55;
  ctx.beginPath();
  ctx.roundRect(cx - railW / 2, cy - railH / 2, railW, railH, 10);
  ctx.stroke();

  // Subtle "depth rails" either side of the pad.
  for (const side of [-1, 1]) {
    const x = cx + side * (railW / 2 - 8);
    ctx.fillStyle = 'rgba(255,255,255,0.1)';
    ctx.fillRect(x - 1, cy - railH / 2 + 10, 2, railH - 20);
    if (active) {
      const z = Math.max(-1, Math.min(1, normalized.z || 0));
      ctx.fillStyle = accent;
      ctx.globalAlpha = 0.8;
      ctx.beginPath();
      ctx.roundRect(x - 2.5, cy - z * (railH / 2 - 15) - 5, 5, 10, 2.5);
      ctx.fill();
      ctx.globalAlpha = 1;
    }
  }

  if (!active) {
    ctx.fillStyle = 'rgba(255,255,255,0.28)';
    ctx.font = '500 10px "Space Grotesk", sans-serif';
    ctx.textAlign = 'center';
    ctx.fillText('VIEW OFFSET', cx, cy + 4);
    ctx.restore();
    return;
  }

  const x = Math.max(-1.05, Math.min(1.05, normalized.x || 0));
  const y = Math.max(-1.05, Math.min(1.05, normalized.y || 0));
  const px = cx + x * halfW;
  const py = cy - y * halfH;

  // Guides from centre.
  ctx.strokeStyle = accent;
  ctx.globalAlpha = 0.28;
  ctx.lineWidth = 1;
  ctx.beginPath();
  ctx.moveTo(cx, cy);
  ctx.lineTo(px, py);
  ctx.stroke();

  // Glow + dot.
  const halo = ctx.createRadialGradient(px, py, 0, px, py, 28);
  halo.addColorStop(0, accent);
  halo.addColorStop(0.28, `${accent}66`);
  halo.addColorStop(1, 'transparent');
  ctx.globalAlpha = 0.7;
  ctx.fillStyle = halo;
  ctx.beginPath();
  ctx.arc(px, py, 28, 0, Math.PI * 2);
  ctx.fill();

  ctx.globalAlpha = 1;
  ctx.fillStyle = accent;
  ctx.shadowColor = accent;
  ctx.shadowBlur = 14;
  ctx.beginPath();
  ctx.arc(px, py, 4.5, 0, Math.PI * 2);
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.strokeStyle = 'rgba(8,10,13,0.85)';
  ctx.lineWidth = 1.5;
  ctx.stroke();
  ctx.restore();
}
