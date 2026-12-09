/**
 * Review page of the bulk import wizard (step 3).
 *
 * One card per cropped garment. This script
 *  - merges AI suggestions into fields the user has not touched,
 *  - autosaves what the user types, so the import can be resumed later,
 *  - removes the background of each crop in the browser, as a single
 *    garment upload does, and
 *  - creates all ticked garments at the end.
 */

const batchId = window.IMPORT_BATCH_ID;
const base = `/wardrobe/import/${batchId}`;
const TEXT_FIELDS = ['name', 'category', 'brand', 'size', 'notes'];
const POLL_MS = 2500;
const AUTOSAVE_MS = 1200;

// Opened directly while still on the boxes step: nothing to review yet.
if (window.IMPORT_BATCH_STATUS !== 'review') location.replace(`${base}/boxes`);

const cards = [...document.querySelectorAll('.import-card')].map((el) => ({
  el,
  id: Number(el.dataset.itemId),
  aiStatus: el.dataset.aiStatus,
  /** Fields the user edited by hand; AI suggestions never overwrite these. */
  touched: new Set(),
  applying: false,
}));
const cardById = new Map(cards.map((card) => [card.id, card]));

const commitBtn = document.getElementById('irCommit');
const countEl = document.getElementById('irCount');
const errorEl = document.getElementById('irError');
const autofillBtn = document.getElementById('irAutofill');
const nobgEl = document.getElementById('irNobg');
const nobgCountEl = document.getElementById('irNobgCount');
const skipBtn = document.getElementById('irSkipNobg');

const field = (card, name) => card.el.querySelector(`[data-field="${name}"]`);
const colorInputs = (card) => [
  ...card.el.querySelectorAll('.color-ms input[type="checkbox"]'),
];
const included = (card) => card.el.querySelector('.ir-include').checked;

function readCard(card) {
  const draft = { id: card.id, include: included(card) };
  for (const name of TEXT_FIELDS) draft[name] = field(card, name).value;
  draft.color = colorInputs(card)
    .filter((input) => input.checked)
    .map((input) => input.value);
  return draft;
}

function renderStatus(card) {
  const show = (cls, on) =>
    card.el.querySelector(cls).classList.toggle('hidden', !on);
  show('.ir-ai-pending', card.aiStatus === 'pending');
  show('.ir-ai-done', card.aiStatus === 'done');
  show('.ir-ai-failed', card.aiStatus === 'failed');
}

function renderCount() {
  countEl.textContent = String(cards.filter(included).length);
  commitBtn.disabled = !cards.some(included);
}

/** Fills still-empty, untouched fields of a card from the server's item. */
function mergeItem(card, item) {
  for (const name of TEXT_FIELDS) {
    const input = field(card, name);
    if (!card.touched.has(name) && !input.value && item[name]) {
      input.value = item[name];
    }
  }
  const inputs = colorInputs(card);
  if (
    item.color &&
    !card.touched.has('color') &&
    !inputs.some((input) => input.checked)
  ) {
    const wanted = new Set(item.color.split(',').map((c) => c.trim()));
    card.applying = true;
    let changed;
    for (const input of inputs) {
      if (!wanted.has(input.value)) continue;
      input.checked = true;
      changed = input;
    }
    // The multiselect re-renders its pills on a bubbling change event.
    changed?.dispatchEvent(new Event('change', { bubbles: true }));
    card.applying = false;
  }
  card.aiStatus = item.aiStatus;
  renderStatus(card);
}

async function fetchAndMerge() {
  const res = await fetch(`${base}/state`, {
    headers: { Accept: 'application/json' },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const state = await res.json();
  for (const photo of state.photos) {
    for (const item of photo.items) {
      const card = cardById.get(item.id);
      if (card) mergeItem(card, item);
    }
  }
}

let pollTimer = null;
function schedulePoll() {
  if (pollTimer || !cards.some((card) => card.aiStatus === 'pending')) return;
  pollTimer = setTimeout(async () => {
    pollTimer = null;
    try {
      await fetchAndMerge();
    } catch (err) {
      console.warn('[import] state poll failed', err);
    }
    schedulePoll();
  }, POLL_MS);
}

// ── Autosave ────────────────────────────────────────────────────────────

/**
 * Cards whose AI pass is still running are left out: saving their empty
 * fields could race with, and wipe, the suggestion the server is writing.
 */
function saveDrafts() {
  const items = cards
    .filter((card) => card.aiStatus !== 'pending')
    .map(readCard);
  if (!items.length) return Promise.resolve();
  return fetch(`${base}/drafts`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ items }),
  }).catch((err) => console.warn('[import] autosave failed', err));
}

let saveTimer = null;
function scheduleSave() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(saveDrafts, AUTOSAVE_MS);
}

for (const card of cards) {
  for (const name of TEXT_FIELDS) {
    field(card, name).addEventListener('input', () => {
      card.touched.add(name);
      scheduleSave();
    });
  }
  card.el.querySelector('.color-ms')?.addEventListener('change', () => {
    if (card.applying) return;
    card.touched.add('color');
    scheduleSave();
  });
  // "Clear all" in the multiselect unticks without firing change events.
  card.el.querySelector('.ms-clear')?.addEventListener('click', () => {
    card.touched.add('color');
    scheduleSave();
  });
  card.el.querySelector('.ir-include').addEventListener('change', () => {
    card.el.querySelector('.ir-fields').classList.toggle('opacity-40', !included(card));
    renderCount();
  });
  renderStatus(card);
}

document.querySelectorAll('.ir-back').forEach((link) => {
  link.addEventListener('click', async (event) => {
    event.preventDefault();
    clearTimeout(saveTimer);
    await saveDrafts();
    location.href = link.href;
  });
});

// ── AI auto-fill ────────────────────────────────────────────────────────

autofillBtn?.addEventListener('click', async () => {
  autofillBtn.disabled = true;
  try {
    clearTimeout(saveTimer);
    await saveDrafts();
    const res = await fetch(`${base}/ai`, { method: 'POST' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    for (const card of cards) {
      card.aiStatus = 'pending';
      renderStatus(card);
    }
    schedulePoll();
  } catch (err) {
    console.warn('[import] auto-fill request failed', err);
  } finally {
    autofillBtn.disabled = false;
  }
});

// ── Background removal ──────────────────────────────────────────────────

/**
 * Runs through the crops one at a time. Failure is not fatal: a garment
 * without a background-removed variant simply shows its plain photo.
 */
async function removeBackgrounds() {
  const todo = cards.filter((card) => card.el.dataset.hasNobg !== 'true');
  if (!todo.length) return;

  let bg;
  try {
    bg = await import('/js/background-removal.js');
  } catch (err) {
    console.warn('[import] background removal unavailable', err);
    return;
  }
  if (!bg.isBgRemovalEnabled() || !bg.removeBackgroundFromBlob) return;

  nobgEl.classList.remove('hidden');
  let done = 0;
  for (const card of todo) {
    if (nobgCancelled) break;
    nobgCountEl.textContent = `${done + 1}/${todo.length}`;
    try {
      const original = await (await fetch(card.el.dataset.cropUrl)).blob();
      const nobg = await bg.removeBackgroundFromBlob(original);
      const form = new FormData();
      form.append('nobgPhoto', new File([nobg], 'nobg.png', { type: nobg.type }));
      const res = await fetch(`${base}/items/${card.id}/nobg`, {
        method: 'POST',
        body: form,
      });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      card.el.dataset.hasNobg = 'true';
      card.el.querySelector('.ir-thumb').src = URL.createObjectURL(nobg);
    } catch (err) {
      console.warn(`[import] background removal failed for item ${card.id}`, err);
    }
    done++;
  }
  nobgEl.classList.add('hidden');
}

let nobgCancelled = false;
let nobgRunning = true;
const nobgFinished = removeBackgrounds().finally(() => (nobgRunning = false));

// ── Commit ──────────────────────────────────────────────────────────────

function showError(message) {
  errorEl.textContent = message;
  errorEl.classList.toggle('hidden', !message);
}

commitBtn.addEventListener('click', async () => {
  const idleHtml = commitBtn.innerHTML;
  commitBtn.disabled = true;
  commitBtn.textContent = commitBtn.dataset.textBusy;
  showError('');
  clearTimeout(saveTimer);
  try {
    // Pick up suggestions that landed since the last poll, so the commit
    // below does not overwrite them with blanks.
    await fetchAndMerge().catch(() => undefined);
    if (nobgRunning) {
      // Background removal can take a while per item on slow devices, so
      // waiting for it is the default but never mandatory.
      commitBtn.textContent = commitBtn.dataset.textWaiting;
      skipBtn.classList.remove('hidden');
      await Promise.race([
        nobgFinished,
        new Promise((resolve) =>
          skipBtn.addEventListener('click', resolve, { once: true }),
        ),
      ]);
      nobgCancelled = true;
      skipBtn.classList.add('hidden');
      commitBtn.textContent = commitBtn.dataset.textBusy;
    }

    const res = await fetch(`${base}/commit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ items: cards.map(readCard) }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    location.href = '/wardrobe';
  } catch (err) {
    console.warn('[import] commit failed', err);
    showError(commitBtn.dataset.textError);
    commitBtn.innerHTML = idleHtml;
    commitBtn.disabled = false;
  }
});

renderCount();
schedulePoll();
