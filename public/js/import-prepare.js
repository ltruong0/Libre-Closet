/**
 * Rotate and crop for the bulk import wizard (step 2).
 *
 * Each photo has a rotation in quarter turns and a crop frame, kept as
 * fractions (0..1) of the photo as it is currently shown, i.e. after
 * rotation. The server applies the rotation first and the crop second, then
 * starts looking for garments.
 */

const batchId = window.IMPORT_BATCH_ID;
const MIN_SIZE = 0.1;

const nextBtn = document.getElementById('ipNext');
const errorEl = document.getElementById('ipError');
const photos = [];

const clamp = (n, lo, hi) => Math.min(hi, Math.max(lo, n));
const fullCrop = () => ({ x: 0, y: 0, w: 1, h: 1 });

function render(photo) {
  const sideways = photo.turns % 2 === 1;
  const shownW = sideways ? photo.height : photo.width;
  const shownH = sideways ? photo.width : photo.height;
  photo.stage.style.aspectRatio = `${shownW} / ${shownH}`;
  // The image is sized before it is turned, so when sideways its width has
  // to match the height of the stage.
  photo.img.style.width = sideways ? `${(shownH / shownW) * 100}%` : '100%';
  photo.img.style.transform = `translate(-50%, -50%) rotate(${photo.turns * 90}deg)`;

  const { x, y, w, h } = photo.crop;
  photo.cropEl.style.left = x * 100 + '%';
  photo.cropEl.style.top = y * 100 + '%';
  photo.cropEl.style.width = w * 100 + '%';
  photo.cropEl.style.height = h * 100 + '%';
}

/** Turns the photo a quarter turn and carries the crop frame along with it. */
function rotate(photo, direction) {
  const { x, y, w, h } = photo.crop;
  photo.crop =
    direction > 0
      ? { x: 1 - y - h, y: x, w: h, h: w }
      : { x: y, y: 1 - x - w, w: h, h: w };
  photo.turns = (photo.turns + direction + 4) % 4;
  render(photo);
}

function startResize(photo, corner, event) {
  const handle = event.currentTarget;
  event.preventDefault();
  handle.setPointerCapture(event.pointerId);
  const start = { ...photo.crop };
  const right = start.x + start.w;
  const bottom = start.y + start.h;

  const move = (e) => {
    const rect = photo.stage.getBoundingClientRect();
    const px = clamp((e.clientX - rect.left) / rect.width, 0, 1);
    const py = clamp((e.clientY - rect.top) / rect.height, 0, 1);
    const crop = photo.crop;
    if (corner.includes('w')) {
      crop.x = Math.min(px, right - MIN_SIZE);
      crop.w = right - crop.x;
    } else {
      crop.w = Math.max(px, start.x + MIN_SIZE) - start.x;
    }
    if (corner.includes('n')) {
      crop.y = Math.min(py, bottom - MIN_SIZE);
      crop.h = bottom - crop.y;
    } else {
      crop.h = Math.max(py, start.y + MIN_SIZE) - start.y;
    }
    render(photo);
  };
  const end = (e) => {
    handle.removeEventListener('pointermove', move);
    handle.removeEventListener('pointerup', end);
    handle.removeEventListener('pointercancel', end);
    if (handle.hasPointerCapture(e.pointerId)) {
      handle.releasePointerCapture(e.pointerId);
    }
  };
  handle.addEventListener('pointermove', move);
  handle.addEventListener('pointerup', end);
  handle.addEventListener('pointercancel', end);
}

function initPhoto(section) {
  const photo = {
    id: Number(section.dataset.photoId),
    width: Number(section.dataset.width),
    height: Number(section.dataset.height),
    stage: section.querySelector('.ip-stage'),
    img: section.querySelector('.ip-stage img'),
    cropEl: section.querySelector('.ip-crop'),
    turns: 0,
    crop: fullCrop(),
  };
  photos.push(photo);

  section.querySelectorAll('.ip-rotate').forEach((btn) => {
    btn.addEventListener('click', () =>
      rotate(photo, Number(btn.dataset.turn)),
    );
  });
  section.querySelector('.ip-reset').addEventListener('click', () => {
    photo.turns = 0;
    photo.crop = fullCrop();
    render(photo);
  });
  section.querySelectorAll('.ip-handle').forEach((handle) => {
    handle.addEventListener('pointerdown', (e) =>
      startResize(photo, handle.dataset.corner, e),
    );
  });
  render(photo);
}

function showError(message) {
  errorEl.textContent = message;
  errorEl.classList.toggle('hidden', !message);
}

async function submit() {
  showError('');
  const idleText = nextBtn.textContent;
  nextBtn.disabled = true;
  nextBtn.textContent = nextBtn.dataset.textBusy;
  try {
    const res = await fetch(`/wardrobe/import/${batchId}/prepare`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        photos: photos.map((photo) => ({
          id: photo.id,
          rotate: photo.turns * 90,
          crop: photo.crop,
        })),
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    location.href = `/wardrobe/import/${batchId}/boxes`;
  } catch (err) {
    console.warn('[import] preparing photos failed', err);
    showError(nextBtn.dataset.textError);
    nextBtn.disabled = false;
    nextBtn.textContent = idleText;
  }
}

document.querySelectorAll('.ip-photo').forEach(initPhoto);
nextBtn.addEventListener('click', submit);
