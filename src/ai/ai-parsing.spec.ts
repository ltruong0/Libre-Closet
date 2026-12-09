import {
  DETECT_CANVAS,
  extractJson,
  parseDescription,
  parseDetections,
} from './ai-parsing';

const CATEGORIES = ['tops', 'bottoms', 'footwear', 'other'];
const COLORS = ['black', 'white', 'grey', 'blue', 'pattern'];

describe('extractJson', () => {
  it('reads JSON wrapped in a markdown fence and prose', () => {
    expect(extractJson('Sure!\n```json\n[{"a": 1}]\n```\nDone.')).toEqual([
      { a: 1 },
    ]);
  });

  it('returns undefined when there is no JSON', () => {
    expect(extractJson('I could not find anything.')).toBeUndefined();
  });
});

describe('parseDetections', () => {
  it('maps pixel boxes on a square photo to fractions', () => {
    const half = DETECT_CANVAS / 2;
    const reply = JSON.stringify([
      { label: 'shirt', bbox_2d: [0, 0, half, half] },
    ]);
    const [box] = parseDetections(reply, 1000, 1000);
    expect(box.label).toBe('shirt');
    expect(box.x).toBeCloseTo(0);
    expect(box.y).toBeCloseTo(0);
    expect(box.w).toBeCloseTo(0.5);
    expect(box.h).toBeCloseTo(0.5);
  });

  it('undoes the letterboxing of a landscape photo', () => {
    // A 2:1 photo fills the middle half of the square canvas vertically,
    // so canvas y from 25% to 75% is the photo's full height.
    const reply = JSON.stringify([
      {
        label: 'skirt',
        bbox_2d: [0, DETECT_CANVAS * 0.25, DETECT_CANVAS, DETECT_CANVAS * 0.75],
      },
    ]);
    const [box] = parseDetections(reply, 2000, 1000);
    expect(box.x).toBeCloseTo(0);
    expect(box.y).toBeCloseTo(0);
    expect(box.w).toBeCloseTo(1);
    expect(box.h).toBeCloseTo(1);
  });

  it('accepts fractional coordinates and an {items: []} wrapper', () => {
    const reply = '{"items":[{"name":"hat","box":[0.1,0.2,0.5,0.6]}]}';
    const [box] = parseDetections(reply, 800, 800);
    expect(box.label).toBe('hat');
    expect(box.x).toBeCloseTo(0.1);
    expect(box.y).toBeCloseTo(0.2);
    expect(box.w).toBeCloseTo(0.4);
    expect(box.h).toBeCloseTo(0.4);
  });

  it('reads the y-first ordering used by box_2d', () => {
    const reply = '[{"label":"bag","box_2d":[100,200,300,600]}]';
    const [box] = parseDetections(reply, 1000, 1000);
    expect(box.x).toBeCloseTo(200 / DETECT_CANVAS);
    expect(box.y).toBeCloseTo(100 / DETECT_CANVAS);
  });

  it('recovers boxes from malformed JSON', () => {
    const reply = `[
      {"label":"shirt","box":[0,165,618,588]},
      {"label":"book","box="[95,480,465,842]"}
    ]`;
    const boxes = parseDetections(reply, 1000, 1000);
    expect(boxes.map((b) => b.label)).toEqual(['shirt', 'book']);
  });

  it('drops slivers and repeated boxes, and clamps to the photo', () => {
    const reply = JSON.stringify([
      { label: 'a', bbox_2d: [100, 100, 500, 500] },
      { label: 'a again', bbox_2d: [101, 101, 501, 501] },
      { label: 'speck', bbox_2d: [10, 10, 12, 400] },
      { label: 'edge', bbox_2d: [900, 900, 1500, 1500] },
    ]);
    const boxes = parseDetections(reply, 1000, 1000);
    expect(boxes.map((b) => b.label)).toEqual(['a', 'edge']);
    expect(boxes[1].x + boxes[1].w).toBeLessThanOrEqual(1);
  });

  it('returns nothing for an unusable reply', () => {
    expect(parseDetections('no clothes here', 100, 100)).toEqual([]);
  });
});

describe('parseDescription', () => {
  it('keeps only categories and colours the app knows', () => {
    const reply = `\`\`\`json
    {"name":"Navy Polo","category":"Tops","colors":["Blue","teal","gray"],
     "brand":null,"size":"unknown","notes":"Cotton pique."}
    \`\`\``;
    expect(parseDescription(reply, CATEGORIES, COLORS)).toEqual({
      name: 'Navy Polo',
      category: 'tops',
      colors: ['blue', 'grey'],
      brand: undefined,
      size: undefined,
      notes: 'Cotton pique.',
    });
  });

  it('leaves an unknown category empty rather than guessing', () => {
    const reply =
      '{"name":"Thing","category":"swimwear","colors":"black, white"}';
    const result = parseDescription(reply, CATEGORIES, COLORS);
    expect(result?.category).toBeUndefined();
    expect(result?.colors).toEqual(['black', 'white']);
  });

  it('returns undefined when the reply is not an object', () => {
    expect(parseDescription('[1,2,3]', CATEGORIES, COLORS)).toBeUndefined();
    expect(parseDescription('sorry', CATEGORIES, COLORS)).toBeUndefined();
  });
});
