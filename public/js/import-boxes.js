/**
 * Box editor for the bulk import wizard (step 3).
 *
 * Every box is one garment-to-be. Boxes are kept as fractions (0..1) of the
 * photo so they are independent of how large the photo is displayed.
 *
 * Mouse: drag on empty photo to draw, drag a box to move, drag a corner to
 * resize. Touch: the same, except that drawing needs the "Draw box" toggle,
 * because otherwise a finger on the photo could no longer scroll the page.
 */

const batchId = window.IMPORT_BATCH_ID;
const MIN_SIZE = 0.03;
const POLL_MS = 2000;

const drawBtn = document.getElementById('ibDraw');
const clearBtn = document.getElementById('ibClear');
const nextBtn = document.getElementById('ibNext');
const countEl = document.getElementById('ibCount');
const errorEl = document.getElementById('ibError');

/** photoId -> { layer, statusEl, failedEl, boxes: Box[] } */
const photos = new Map();
/** Server item ids already shown, so polling never adds a box twice. */
const seenItemIds = new Set();
let selected = null;
let drawMode = false;

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));

function updateCount() {
  let count = 0;
  photos.forEach((photo) => (count += photo.boxes.length));
  countEl.textContent = String(count);
}

function select(box) {
  if (selected) selected.el.classList.remove('ib-selected');
  selected = box;
  if (box) box.el.classList.add('ib-selected');
}

function place(box) {
  box.el.style.left = box.x * 100 + '%';
  box.el.style.top = box.y * 100 + '%';
  box.el.style.width = box.w * 100 + '%';
  box.el.style.height = box.h * 100 + '%';
}

function removeBox(photo, box) {
  photo.boxes.splice(photo.boxes.indexOf(box), 1);
  box.el.remove();
  if (selected === box) selected = null;
  updateCount();
}

/** Pointer position as fractions of the photo. */
function pointerPos(layer, event) {
  const rect = layer.getBoundingClientRect();
  return {
    x: clamp((event.clientX - rect.left) / rect.width, 0, 1),
    y: clamp((event.clientY - rect.top) / rect.height, 0, 1),
  };
}

/**
 * Follows the pointer until release, calling onMove with the current
 * position. Pointer capture keeps the drag alive outside the element.
 */
function trackPointer(target, event, onMove, onEnd) {
  event.preventDefault();
  event.stopPropagation();
  target.setPointerCapture(event.pointerId);
  const move = (e) => onMove(e);
  const end = (e) => {
    target.removeEventListener('pointermove', move);
    target.removeEventListener('pointerup', end);
    target.removeEventListener('pointercancel', end);
    if (target.hasPointerCapture(e.pointerId)) {
      target.releasePointerCapture(e.pointerId);
    }
    if (onEnd) onEnd(e);
  };
  target.addEventListener('pointermove', move);
  target.addEventListener('pointerup', end);
  target.addEventListener('pointercancel', end);
}

/** Resizes a box by dragging one corner; the opposite corner stays put. */
function startResize(photo, box, corner, event, target) {
  const anchorX = corner.includes('w') ? box.x + box.w : box.x;
  const anchorY = corner.includes('n') ? box.y + box.h : box.y;
  select(box);
  trackPointer(
    target,
    event,
    (e) => {
      const p = pointerPos(photo.layer, e);
      box.x = Math.min(anchorX, p.x);
      box.y = Math.min(anchorY, p.y);
      box.w = Math.abs(p.x - anchorX);
      box.h = Math.abs(p.y - anchorY);
      place(box);
    },
    () => {
      // A click without a real drag leaves a speck: not a box.
      if (box.w < MIN_SIZE || box.h < MIN_SIZE) removeBox(photo, box);
    },
  );
}

function startMove(photo, box, event) {
  const start = pointerPos(photo.layer, event);
  const origin = { x: box.x, y: box.y };
  select(box);
  trackPointer(box.el, event, (e) => {
    const p = pointerPos(photo.layer, e);
    box.x = clamp(origin.x + p.x - start.x, 0, 1 - box.w);
    box.y = clamp(origin.y + p.y - start.y, 0, 1 - box.h);
    place(box);
  });
}

function addBox(photo, data) {
  const el = document.createElement('div');
  el.className = 'ib-box';
  const box = {
    id: data.id ?? null,
    x: data.x,
    y: data.y,
    w: data.w,
    h: data.h,
    el,
  };

  if (data.label) {
    const label = document.createElement('span');
    label.className = 'ib-label';
    label.textContent = data.label;
    el.appendChild(label);
  }

  const del = document.createElement('button');
  del.type = 'button';
  del.className = 'ib-delete';
  del.setAttribute('aria-label', 'Delete box');
  del.textContent = '×';
  del.addEventListener('pointerdown', (e) => e.stopPropagation());
  del.addEventListener('click', (e) => {
    e.stopPropagation();
    removeBox(photo, box);
  });
  el.appendChild(del);

  for (const corner of ['nw', 'ne', 'sw', 'se']) {
    const handle = document.createElement('div');
    handle.className = 'ib-handle';
    handle.dataset.corner = corner;
    handle.addEventListener('pointerdown', (e) =>
      startResize(photo, box, corner, e, handle),
    );
    el.appendChild(handle);
  }

  el.addEventListener('pointerdown', (e) => startMove(photo, box, e));

  place(box);
  photo.layer.appendChild(el);
  photo.boxes.push(box);
  updateCount();
  return box;
}

function setDrawMode(on) {
  drawMode = on;
  drawBtn.setAttribute('aria-pressed', String(on));
  drawBtn.classList.toggle('btn-accent', on);
  drawBtn.textContent = on ? drawBtn.dataset.textActive : drawBtn.dataset.textIdle;
  photos.forEach((photo) => photo.layer.classList.toggle('ib-drawing', on));
}

function initPhoto(section) {
  const photo = {
    id: Number(section.dataset.photoId),
    layer: section.querySelector('.ib-layer'),
    statusEl: section.querySelector('.ib-status'),
    failedEl: section.querySelector('.ib-failed'),
    boxes: [],
  };
  photos.set(photo.id, photo);

  photo.layer.addEventListener('pointerdown', (event) => {
    if (event.target !== photo.layer) return;
    // A finger on the photo scrolls the page unless drawing was asked for.
    if (event.pointerType !== 'mouse' && !drawMode) {
      select(null);
      return;
    }
    if (event.button !== 0) return;
    const p = pointerPos(photo.layer, event);
    const box = addBox(photo, { x: p.x, y: p.y, w: 0, h: 0 });
    startResize(photo, box, 'se', event, photo.layer);
    if (event.pointerType !== 'mouse') setDrawMode(false);
  });
}

/** Merges server state: shows new AI proposals and per-photo progress. */
function applyState(state) {
  // Photos have not been through rotate and crop yet: that step comes first.
  if (state.status === 'prepare') {
    location.replace(`/wardrobe/import/${batchId}/prepare`);
    return false;
  }
  let pending = false;
  for (const serverPhoto of state.photos) {
    const photo = photos.get(serverPhoto.id);
    if (!photo) continue;
    for (const item of serverPhoto.items) {
      if (seenItemIds.has(item.id)) continue;
      seenItemIds.add(item.id);
      addBox(photo, item);
    }
    const isPending = serverPhoto.detectStatus === 'pending';
    pending = pending || isPending;
    photo.statusEl.classList.toggle('hidden', !isPending);
    photo.failedEl.classList.toggle(
      'hidden',
      serverPhoto.detectStatus !== 'failed' || photo.boxes.length > 0,
    );
  }
  return pending;
}

async function poll() {
  try {
    const res = await fetch(`/wardrobe/import/${batchId}/state`, {
      headers: { Accept: 'application/json' },
    });
    if (!res.ok) return;
    if (applyState(await res.json())) setTimeout(poll, POLL_MS);
  } catch (err) {
    console.warn('[import] state poll failed', err);
    setTimeout(poll, POLL_MS * 2);
  }
}

function showError(message) {
  errorEl.textContent = message;
  errorEl.classList.toggle('hidden', !message);
}

async function submit() {
  const payload = { photos: [] };
  let total = 0;
  photos.forEach((photo) => {
    total += photo.boxes.length;
    payload.photos.push({
      id: photo.id,
      boxes: photo.boxes.map(({ id, x, y, w, h }) => ({ id, x, y, w, h })),
    });
  });
  if (!total) {
    showError(nextBtn.dataset.textEmpty);
    return;
  }
  showError('');
  const idleText = nextBtn.textContent;
  nextBtn.disabled = true;
  nextBtn.textContent = nextBtn.dataset.textBusy;
  try {
    const res = await fetch(`/wardrobe/import/${batchId}/boxes`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    location.href = `/wardrobe/import/${batchId}/review`;
  } catch (err) {
    console.warn('[import] saving boxes failed', err);
    showError(nextBtn.dataset.textError);
    nextBtn.disabled = false;
    nextBtn.textContent = idleText;
  }
}

document.querySelectorAll('.ib-photo').forEach(initPhoto);

drawBtn.addEventListener('click', () => setDrawMode(!drawMode));
clearBtn.addEventListener('click', () => {
  photos.forEach((photo) => {
    [...photo.boxes].forEach((box) => removeBox(photo, box));
  });
});
nextBtn.addEventListener('click', submit);

document.addEventListener('keydown', (event) => {
  if (!selected) return;
  if (event.key !== 'Delete' && event.key !== 'Backspace') return;
  if (/^(INPUT|TEXTAREA)$/.test(document.activeElement?.tagName ?? '')) return;
  event.preventDefault();
  photos.forEach((photo) => {
    if (photo.boxes.includes(selected)) removeBox(photo, selected);
  });
});

poll();
