import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import sharp from 'sharp';
import {
  DETECT_CANVAS,
  GarmentDescription,
  NormalizedBox,
  parseDescription,
  parseDetections,
} from './ai-parsing';

const DETECT_PROMPT = `Locate every separate wearable item in this photo: each garment, each pair of shoes, each bag, each wearable accessory. One entry per item (a pair of shoes is one item). Do not include things that are not worn, such as books, hangers, furniture or the floor.
Output a JSON array only, one object per item: [{"label": "short name", "bbox_2d": [x1, y1, x2, y2]}]`;

const describePrompt = (
  categories: string[],
  colors: string[],
) => `This photo shows one item from a wardrobe. Describe it for a clothing catalogue.
Output a JSON object only, with these keys:
"name": a short specific name of 2 to 5 words, e.g. "Navy Striped Polo",
"category": exactly one of: ${categories.join(', ')},
"colors": an array of 1 to 3 of: ${colors.join(', ')} (use "pattern" for prints, stripes or checks),
"brand": the brand only if a logo or label is clearly readable, otherwise null,
"size": the size only if a size label is clearly readable, otherwise null,
"notes": one short factual sentence on material, cut or distinguishing details. No opinions or sales language.`;

/**
 * Optional vision-model client used by the bulk import wizard.
 *
 * Talks to any OpenAI-compatible `/chat/completions` endpoint. Calls are run
 * one at a time: self-hosted models typically serve a single request at once
 * and a bulk import would otherwise queue dozens of requests behind a timeout.
 */
@Injectable()
export class AiService {
  private readonly logger = new Logger(AiService.name);
  private queue: Promise<unknown> = Promise.resolve();

  constructor(private readonly configService: ConfigService) {}

  get enabled(): boolean {
    return !!(this.baseUrl && this.model);
  }

  private get baseUrl(): string | undefined {
    return this.configService
      .get<string>('AI_BASE_URL')
      ?.trim()
      .replace(/\/+$/, '');
  }

  private get model(): string | undefined {
    return this.configService.get<string>('AI_MODEL')?.trim() || undefined;
  }

  private get detectModel(): string | undefined {
    return (
      this.configService.get<string>('AI_DETECT_MODEL')?.trim() || this.model
    );
  }

  /** Proposes one box per wearable item found in a photo. */
  async detectGarments(photo: Buffer): Promise<NormalizedBox[]> {
    const meta = await sharp(photo).metadata();
    const letterboxed = await sharp(photo)
      .resize(DETECT_CANVAS, DETECT_CANVAS, {
        fit: 'contain',
        background: '#808080',
      })
      .jpeg({ quality: 85 })
      .toBuffer();
    const reply = await this.chat(
      this.detectModel!,
      DETECT_PROMPT,
      letterboxed,
    );
    return parseDetections(reply, meta.width, meta.height);
  }

  /** Suggests catalogue fields for a photo of a single item. */
  async describeGarment(
    crop: Buffer,
    categories: string[],
    colors: string[],
  ): Promise<GarmentDescription | undefined> {
    const image = await sharp(crop)
      .resize(768, 768, { fit: 'inside', withoutEnlargement: true })
      .jpeg({ quality: 85 })
      .toBuffer();
    const reply = await this.chat(
      this.model!,
      describePrompt(categories, colors),
      image,
    );
    return parseDescription(reply, categories, colors);
  }

  private chat(model: string, prompt: string, jpeg: Buffer): Promise<string> {
    const run = () => this.request(model, prompt, jpeg);
    const result = this.queue.then(run, run);
    this.queue = result.catch(() => undefined);
    return result;
  }

  private async request(
    model: string,
    prompt: string,
    jpeg: Buffer,
  ): Promise<string> {
    const apiKey = this.configService.get<string>('AI_API_KEY');
    const response = await fetch(`${this.baseUrl}/chat/completions`, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}),
      },
      signal: AbortSignal.timeout(
        this.configService.get<number>('AI_TIMEOUT_MS') ?? 120000,
      ),
      body: JSON.stringify({
        model,
        temperature: 0,
        // Always cap the reply. Without a cap, a model that fails to stop
        // can generate until the request times out.
        max_tokens: 1500,
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: prompt },
              {
                type: 'image_url',
                image_url: {
                  url: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
                },
              },
            ],
          },
        ],
      }),
    });
    if (!response.ok) {
      const body = await response.text().catch(() => '');
      throw new Error(
        `AI request failed with ${response.status}: ${body.slice(0, 300)}`,
      );
    }
    const json = (await response.json()) as {
      choices?: { message?: { content?: string } }[];
    };
    const content = json.choices?.[0]?.message?.content;
    if (typeof content !== 'string') {
      throw new Error('AI response had no message content');
    }
    this.logger.debug(`AI reply: ${content.slice(0, 500)}`);
    return content;
  }
}
