/**
 * Pure helpers that turn loosely formatted vision-model output into
 * validated data. Kept free of I/O so they can be unit tested directly.
 */

export interface NormalizedBox {
  label?: string;
  /** Fractions (0..1) of the source photo's width/height. */
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface GarmentDescription {
  name?: string;
  category?: string;
  colors: string[];
  brand?: string;
  size?: string;
  notes?: string;
}

/** Side length of the square, letterboxed image sent for detection. */
export const DETECT_CANVAS = 1008;

const BOX_KEYS = ['bbox_2d', 'box', 'bbox', 'box_2d', 'bounding_box'];

/** Pulls the first JSON value out of a reply that may be fenced or chatty. */
export function extractJson(text: string): unknown {
  const cleaned = text.replace(/```(?:json)?/gi, '').trim();
  const start = cleaned.search(/[[{]/);
  if (start === -1) return undefined;
  const open = cleaned[start];
  const close = open === '[' ? ']' : '}';
  const end = cleaned.lastIndexOf(close);
  if (end <= start) return undefined;
  try {
    return JSON.parse(cleaned.slice(start, end + 1));
  } catch {
    return undefined;
  }
}

interface RawDetection {
  label?: string;
  coords: number[];
  /** True when the model used the [y1, x1, y2, x2] ordering. */
  yFirst: boolean;
}

function rawDetectionsFromJson(json: unknown): RawDetection[] {
  let list: unknown = json;
  if (list && !Array.isArray(list) && typeof list === 'object') {
    const obj = list as Record<string, unknown>;
    list =
      Object.values(obj).find((value) => Array.isArray(value)) ??
      (BOX_KEYS.some((key) => key in obj) ? [obj] : []);
  }
  if (!Array.isArray(list)) return [];

  const out: RawDetection[] = [];
  for (const entry of list) {
    if (!entry || typeof entry !== 'object') continue;
    const obj = entry as Record<string, unknown>;
    const key = BOX_KEYS.find((k) => Array.isArray(obj[k]));
    if (!key) continue;
    const coords = (obj[key] as unknown[]).map(Number);
    if (coords.length !== 4 || coords.some((n) => !Number.isFinite(n))) {
      continue;
    }
    const label = [obj.label, obj.name, obj.item].find(
      (value) => typeof value === 'string',
    );
    out.push({ label, coords, yFirst: key === 'box_2d' });
  }
  return out;
}

/** Fallback for replies that are almost, but not quite, valid JSON. */
function rawDetectionsFromText(text: string): RawDetection[] {
  const out: RawDetection[] = [];
  const pattern =
    /"(?:label|name|item)"\s*:\s*"([^"]*)"[^[\]{}]*\[\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*,\s*(-?[\d.]+)\s*\]/g;
  for (const match of text.matchAll(pattern)) {
    const coords = match.slice(2, 6).map(Number);
    if (coords.some((n) => !Number.isFinite(n))) continue;
    out.push({ label: match[1], coords, yFirst: false });
  }
  return out;
}

const clamp01 = (n: number) => Math.min(1, Math.max(0, n));

function iou(a: NormalizedBox, b: NormalizedBox): number {
  const x1 = Math.max(a.x, b.x);
  const y1 = Math.max(a.y, b.y);
  const x2 = Math.min(a.x + a.w, b.x + b.w);
  const y2 = Math.min(a.y + a.h, b.y + b.h);
  const inter = Math.max(0, x2 - x1) * Math.max(0, y2 - y1);
  const union = a.w * a.h + b.w * b.h - inter;
  return union > 0 ? inter / union : 0;
}

/**
 * Parses a detection reply into boxes expressed as fractions of the original
 * photo.
 *
 * The photo is sent letterboxed onto a DETECT_CANVAS square. On a square of
 * roughly 1000px, the three coordinate conventions vision models use
 * (absolute pixels, 0..1000 normalised, 0..1 fractions) all describe the same
 * position, so the reply can be read without knowing which model produced it.
 */
export function parseDetections(
  text: string,
  photoWidth: number,
  photoHeight: number,
): NormalizedBox[] {
  let raw = rawDetectionsFromJson(extractJson(text));
  if (!raw.length) raw = rawDetectionsFromText(text);
  if (!raw.length) return [];

  const fractional = raw.every((r) => r.coords.every((n) => n <= 1));
  const unit = fractional ? 1 : DETECT_CANVAS;

  // Undo the letterboxing: the photo occupies a centred strip of the square.
  const longest = Math.max(photoWidth, photoHeight);
  const stripW = photoWidth / longest;
  const stripH = photoHeight / longest;
  const offsetX = (1 - stripW) / 2;
  const offsetY = (1 - stripH) / 2;

  const boxes: NormalizedBox[] = [];
  for (const { label, coords, yFirst } of raw) {
    const [a, b, c, d] = coords.map((n) => n / unit);
    const [sx1, sy1, sx2, sy2] = yFirst ? [b, a, d, c] : [a, b, c, d];
    const x1 = clamp01((Math.min(sx1, sx2) - offsetX) / stripW);
    const x2 = clamp01((Math.max(sx1, sx2) - offsetX) / stripW);
    const y1 = clamp01((Math.min(sy1, sy2) - offsetY) / stripH);
    const y2 = clamp01((Math.max(sy1, sy2) - offsetY) / stripH);
    const box = {
      label: label?.trim().slice(0, 80) || undefined,
      x: x1,
      y: y1,
      w: x2 - x1,
      h: y2 - y1,
    };
    // Drop slivers and exact repeats; models sometimes list an item twice.
    if (box.w < 0.03 || box.h < 0.03) continue;
    if (boxes.some((other) => iou(other, box) > 0.85)) continue;
    boxes.push(box);
  }
  return boxes.slice(0, 40);
}

const optionalText = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  if (!trimmed) return undefined;
  if (/^(null|none|n\/a|unknown|not visible|unbranded)$/i.test(trimmed)) {
    return undefined;
  }
  return trimmed.slice(0, max);
};

/**
 * Parses a description reply, keeping only values the app can store:
 * the category must be one of `categories` and colours one of `colors`.
 */
export function parseDescription(
  text: string,
  categories: string[],
  colors: string[],
): GarmentDescription | undefined {
  const json = extractJson(text);
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return undefined;
  }
  const obj = json as Record<string, unknown>;

  const rawCategory = optionalText(obj.category, 60)?.toLowerCase();
  const category = categories.find((c) => c.toLowerCase() === rawCategory);

  const rawColors = Array.isArray(obj.colors)
    ? obj.colors
    : typeof obj.colors === 'string'
      ? obj.colors.split(',')
      : typeof obj.color === 'string'
        ? obj.color.split(',')
        : [];
  const normalizedColors = rawColors
    .filter((c): c is string => typeof c === 'string')
    .map((c) => c.trim().toLowerCase())
    .map((c) => (c === 'gray' ? 'grey' : c));
  const pickedColors = [
    ...new Set(normalizedColors.filter((c) => colors.includes(c))),
  ].slice(0, 4);

  return {
    name: optionalText(obj.name, 80),
    category,
    colors: pickedColors,
    brand: optionalText(obj.brand, 60),
    size: optionalText(obj.size, 20),
    notes: optionalText(obj.notes ?? obj.description, 400),
  };
}
