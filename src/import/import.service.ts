import { EntityManager } from '@mikro-orm/core';
import { MultipartFile } from '@fastify/multipart';
import {
  BadRequestException,
  ForbiddenException,
  Injectable,
  Logger,
  NotFoundException,
  OnApplicationBootstrap,
} from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { AiService } from '../ai/ai.service';
import { File } from '../dal/entity/file.entity';
import {
  ImportBatch,
  ImportBatchStatus,
} from '../dal/entity/import-batch.entity';
import { ImportItem } from '../dal/entity/import-item.entity';
import { ImportAiStatus, ImportPhoto } from '../dal/entity/import-photo.entity';
import { User } from '../dal/entity/user.entity';
import { FileService } from '../file/file-service.abstract';
import { GarmentCategory } from '../wardrobe/garment-category.enum';
import { GarmentColor } from '../wardrobe/garment-color.enum';
import { GarmentService } from '../wardrobe/garment.service';

/** Source photos keep more resolution than garment photos: they get cropped. */
const SOURCE_MAX_PX = 2560;
const CROP_MAX_PX = 1080;
/** Extra margin around each box, as a fraction of the box size. */
const CROP_PADDING = 0.02;
const MIN_BOX = 0.02;
const SAME_BOX_EPSILON = 0.002;
/** A crop this close to the full photo is treated as no crop at all. */
const FULL_CROP_EPSILON = 0.005;

export const MAX_IMPORT_PHOTOS = 20;

export interface BoxInput {
  id?: number;
  x: number;
  y: number;
  w: number;
  h: number;
}

export interface PrepareInput {
  photos: { id: number; rotate?: number; crop?: BoxInput | null }[];
}

export interface BoxesInput {
  photos: { id: number; boxes: BoxInput[] }[];
}

export interface DraftInput {
  id: number;
  include?: boolean;
  name?: string;
  category?: string;
  brand?: string;
  color?: string | string[];
  size?: string;
  notes?: string;
}

const text = (value: unknown, max: number): string | undefined => {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed ? trimmed.slice(0, max) : undefined;
};

const colorString = (value: unknown): string | undefined => {
  const list = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(',')
      : [];
  const cleaned = list
    .filter((c): c is string => typeof c === 'string')
    .map((c) => c.trim())
    .filter(Boolean);
  return cleaned.length ? [...new Set(cleaned)].join(',') : undefined;
};

interface StoredCrop {
  fileName: string;
  hasNobg: boolean;
}

const storedCrop = (item: ImportItem): StoredCrop => ({
  fileName: item.cropFileName!,
  hasNobg: item.hasNobg,
});

@Injectable()
export class ImportService implements OnApplicationBootstrap {
  private readonly logger = new Logger(ImportService.name);

  constructor(
    private readonly em: EntityManager,
    private readonly fileService: FileService,
    private readonly aiService: AiService,
    private readonly garmentService: GarmentService,
  ) {}

  get aiEnabled(): boolean {
    return this.aiService.enabled;
  }

  /**
   * AI passes run in-process, so any still marked pending at startup were
   * interrupted by a restart and will never finish on their own.
   */
  async onApplicationBootstrap(): Promise<void> {
    const em = this.em.fork();
    try {
      await em.nativeUpdate(
        ImportPhoto,
        { detectStatus: ImportAiStatus.PENDING },
        { detectStatus: ImportAiStatus.FAILED },
      );
      await em.nativeUpdate(
        ImportItem,
        { aiStatus: ImportAiStatus.PENDING },
        { aiStatus: ImportAiStatus.FAILED },
      );
    } catch (err) {
      this.logger.warn(`Could not reset interrupted AI passes: ${err}`);
    }
  }

  // ── Access ────────────────────────────────────────────────────────────

  private async loadBatch(
    em: EntityManager,
    id: number,
    userId?: number,
  ): Promise<ImportBatch> {
    const batch = await em.findOne(
      ImportBatch,
      { id },
      { populate: ['photos.items'] },
    );
    if (!batch) throw new NotFoundException('Import not found');
    const ownerId = batch.owner?.id;
    // Mirrors garment access: with auth on, only the owner; with auth off,
    // only rows that belong to no user.
    if (userId != null ? ownerId !== userId : ownerId != null) {
      throw new ForbiddenException();
    }
    return batch;
  }

  async listBatches(userId?: number) {
    const em = this.em.fork();
    const batches = await em.find(
      ImportBatch,
      userId != null ? { owner: { id: userId } } : { owner: null },
      { populate: ['photos.items'], orderBy: { id: 'DESC' } },
    );
    return batches.map((batch) => ({
      id: batch.id,
      status: batch.status,
      step: (Object.values(ImportBatchStatus) as string[]).includes(
        batch.status,
      )
        ? batch.status
        : ImportBatchStatus.BOXES,
      createdAt: batch.createdAt,
      photoCount: batch.photos.length,
      itemCount: batch.photos
        .getItems()
        .reduce((sum, photo) => sum + photo.items.length, 0),
      previewUrl: batch.photos[0] ? `/file/${batch.photos[0].fileName}` : null,
    }));
  }

  async getState(id: number, userId?: number) {
    const batch = await this.loadBatch(this.em.fork(), id, userId);
    return this.serialize(batch);
  }

  private serialize(batch: ImportBatch) {
    return {
      id: batch.id,
      status: batch.status,
      aiEnabled: this.aiEnabled,
      photos: batch.photos
        .getItems()
        .sort((a, b) => a.id - b.id)
        .map((photo) => ({
          id: photo.id,
          url: `/file/${photo.fileName}`,
          width: photo.width,
          height: photo.height,
          detectStatus: photo.detectStatus,
          items: photo.items
            .getItems()
            .sort((a, b) => a.id - b.id)
            .map((item) => ({
              id: item.id,
              x: item.x,
              y: item.y,
              w: item.w,
              h: item.h,
              label: item.label ?? null,
              cropFileName: item.cropFileName ?? null,
              cropUrl: item.cropFileName ? `/file/${item.cropFileName}` : null,
              name: item.name ?? '',
              category: item.category ?? '',
              brand: item.brand ?? '',
              color: item.color ?? '',
              size: item.size ?? '',
              notes: item.notes ?? '',
              aiStatus: item.aiStatus,
              hasNobg: item.hasNobg,
            })),
        })),
    };
  }

  // ── Step 1: upload ────────────────────────────────────────────────────

  async createBatch(
    files: AsyncIterableIterator<MultipartFile>,
    userId?: number,
  ): Promise<ImportBatch> {
    const stored: { fileName: string; width: number; height: number }[] = [];

    for await (const part of files) {
      if (part.fieldname !== 'photos' || !part.mimetype?.startsWith('image/')) {
        // Unconsumed multipart streams stall the parser; always drain.
        part.file.resume();
        continue;
      }
      const input = await part.toBuffer();
      try {
        const { data, info } = await sharp(input)
          .autoOrient()
          .resize(SOURCE_MAX_PX, SOURCE_MAX_PX, {
            fit: 'inside',
            withoutEnlargement: true,
          })
          .webp({ quality: 90 })
          .toBuffer({ resolveWithObject: true });
        const fileName = `import-${randomUUID()}.webp`;
        await this.fileService.storeBuffer(fileName, data);
        stored.push({ fileName, width: info.width, height: info.height });
      } catch (err) {
        this.logger.warn(`Skipping unreadable upload ${part.filename}: ${err}`);
      }
    }

    if (!stored.length) {
      throw new BadRequestException('No readable photos were uploaded');
    }

    const em = this.em.fork();
    const batch = em.create(ImportBatch, {
      owner: userId != null ? em.getReference(User, userId) : undefined,
      // Nothing is sent to the AI until the user has had the chance to
      // straighten and trim the photos.
      status: ImportBatchStatus.PREPARE,
      createdAt: new Date(),
    });
    const photos = stored.map((source) =>
      em.create(ImportPhoto, {
        batch,
        ...source,
        detectStatus: ImportAiStatus.NONE,
      }),
    );
    await em.persistAndFlush([batch, ...photos]);
    return batch;
  }

  // ── Step 2: rotate and crop ───────────────────────────────────────────

  /**
   * Applies the rotation and crop chosen for each photo, then starts garment
   * detection. Can be repeated later: a photo that is changed again loses
   * its boxes, because they no longer line up with the picture.
   */
  async preparePhotos(id: number, input: PrepareInput, userId?: number) {
    const em = this.em.fork();
    const batch = await this.loadBatch(em, id, userId);
    const edits = new Map(
      (Array.isArray(input?.photos) ? input.photos : []).map((edit) => [
        Number(edit?.id),
        edit,
      ]),
    );

    const staleFiles: string[] = [];
    const staleCrops: StoredCrop[] = [];
    const toDetect: number[] = [];

    for (const photo of batch.photos) {
      const edit = edits.get(photo.id);
      const turns = ((Math.round(Number(edit?.rotate) / 90) % 4) + 4) % 4 || 0;
      const crop = edit?.crop ? this.sanitizeBox(edit.crop) : undefined;
      const cropped =
        !!crop &&
        (crop.x > FULL_CROP_EPSILON ||
          crop.y > FULL_CROP_EPSILON ||
          crop.w < 1 - FULL_CROP_EPSILON ||
          crop.h < 1 - FULL_CROP_EPSILON);
      const changed = turns !== 0 || cropped;

      if (changed) {
        const source = await this.fileService.getBuffer(photo.fileName);
        // Two passes, so the crop is unambiguously measured on the rotated
        // picture, which is what the user saw when drawing it.
        let pixels = sharp(source);
        let width = photo.width;
        let height = photo.height;
        if (turns) {
          const rotated = await sharp(source)
            .rotate(turns * 90)
            .png({ compressionLevel: 1 })
            .toBuffer({ resolveWithObject: true });
          pixels = sharp(rotated.data);
          width = rotated.info.width;
          height = rotated.info.height;
        }
        if (cropped) {
          const left = Math.min(width - 1, Math.round(crop.x * width));
          const top = Math.min(height - 1, Math.round(crop.y * height));
          pixels = pixels.extract({
            left,
            top,
            width: Math.max(
              1,
              Math.min(width - left, Math.round(crop.w * width)),
            ),
            height: Math.max(
              1,
              Math.min(height - top, Math.round(crop.h * height)),
            ),
          });
        }
        const { data, info } = await pixels
          .webp({ quality: 92 })
          .toBuffer({ resolveWithObject: true });
        const fileName = `import-${randomUUID()}.webp`;
        await this.fileService.storeBuffer(fileName, data);

        staleFiles.push(photo.fileName);
        photo.fileName = fileName;
        photo.width = info.width;
        photo.height = info.height;
        for (const item of photo.items.getItems()) {
          if (item.cropFileName) staleCrops.push(storedCrop(item));
          em.remove(item);
        }
      }

      if (
        this.aiEnabled &&
        (changed || photo.detectStatus === (ImportAiStatus.NONE as string))
      ) {
        photo.detectStatus = ImportAiStatus.PENDING;
        toDetect.push(photo.id);
      }
    }

    batch.status = ImportBatchStatus.BOXES;
    await em.flush();
    for (const fileName of staleFiles) {
      await this.fileService.delete(fileName).catch(() => undefined);
    }
    await this.deleteCrops(staleCrops);

    if (toDetect.length) void this.runDetection(toDetect);
    return { id: batch.id };
  }

  /** Background pass: propose boxes for each photo. Never throws. */
  private async runDetection(photoIds: number[]): Promise<void> {
    for (const photoId of photoIds) {
      const em = this.em.fork();
      try {
        const photo = await em.findOne(ImportPhoto, { id: photoId });
        if (!photo) continue;
        const detectedFile = photo.fileName;
        const boxes = await this.aiService.detectGarments(
          await this.fileService.getBuffer(detectedFile),
        );

        // The user may have confirmed their own boxes, or discarded the
        // import, while the model was working. Proposals are then moot.
        const fresh = await em.findOne(
          ImportPhoto,
          { id: photoId },
          { populate: ['batch'], refresh: true },
        );
        if (!fresh) continue;
        // Rotated or cropped again meanwhile: a newer pass owns this photo.
        if (fresh.fileName !== detectedFile) continue;
        if (
          fresh.batch.getEntity().status === (ImportBatchStatus.BOXES as string)
        ) {
          for (const box of boxes) {
            em.create(ImportItem, {
              photo: fresh,
              x: box.x,
              y: box.y,
              w: box.w,
              h: box.h,
              label: box.label,
              aiStatus: ImportAiStatus.NONE,
              hasNobg: false,
            });
          }
        }
        fresh.detectStatus = ImportAiStatus.DONE;
        await em.flush();
      } catch (err) {
        this.logger.warn(
          `Garment detection failed for photo ${photoId}: ${err}`,
        );
        await this.em
          .fork()
          .nativeUpdate(
            ImportPhoto,
            { id: photoId },
            { detectStatus: ImportAiStatus.FAILED },
          )
          .catch(() => undefined);
      }
    }
  }

  // ── Step 3: boxes ─────────────────────────────────────────────────────

  /**
   * Replaces the boxes of a batch with the confirmed set and crops each one.
   * A box that still matches an already cropped item keeps that item, so
   * details typed on the review page survive a trip back to this step.
   */
  async saveBoxes(id: number, input: BoxesInput, userId?: number) {
    const em = this.em.fork();
    const batch = await this.loadBatch(em, id, userId);
    const incomingByPhoto = new Map<number, BoxInput[]>();
    for (const photo of Array.isArray(input?.photos) ? input.photos : []) {
      if (!Array.isArray(photo?.boxes)) continue;
      incomingByPhoto.set(
        Number(photo.id),
        photo.boxes.map((box) => this.sanitizeBox(box)).filter((box) => !!box),
      );
    }

    const total = batch.photos
      .getItems()
      .reduce((sum, p) => sum + (incomingByPhoto.get(p.id)?.length ?? 0), 0);
    if (!total) {
      throw new BadRequestException('Draw at least one box before continuing');
    }

    const staleFiles: StoredCrop[] = [];
    const newItems: ImportItem[] = [];

    for (const photo of batch.photos) {
      const existing = new Map(photo.items.getItems().map((i) => [i.id, i]));
      let source: Buffer | undefined;

      for (const box of incomingByPhoto.get(photo.id) ?? []) {
        const previous = box.id != null ? existing.get(box.id) : undefined;
        if (previous?.cropFileName && this.sameBox(previous, box)) {
          existing.delete(previous.id);
          continue;
        }
        source ??= await this.fileService.getBuffer(photo.fileName);
        const cropFileName = `${randomUUID()}.webp`;
        await this.fileService.storeBuffer(
          cropFileName,
          await this.crop(source, photo, box),
        );
        const item = em.create(ImportItem, {
          photo,
          x: box.x,
          y: box.y,
          w: box.w,
          h: box.h,
          label: previous?.label,
          cropFileName,
          aiStatus: this.aiEnabled
            ? ImportAiStatus.PENDING
            : ImportAiStatus.NONE,
          hasNobg: false,
        });
        newItems.push(item);
      }

      // Whatever is left was deleted, moved or resized by the user.
      for (const item of existing.values()) {
        if (item.cropFileName) staleFiles.push(storedCrop(item));
        em.remove(item);
      }
    }

    batch.status = ImportBatchStatus.REVIEW;
    await em.flush();
    await this.deleteCrops(staleFiles);

    if (this.aiEnabled && newItems.length) {
      void this.runDescribe(
        newItems.map((item) => item.id),
        userId,
      );
    }
    return { id: batch.id };
  }

  private sanitizeBox(box: BoxInput): BoxInput | undefined {
    const [x, y, w, h] = [box?.x, box?.y, box?.w, box?.h].map(Number);
    if (![x, y, w, h].every(Number.isFinite)) return undefined;
    const x1 = Math.min(1, Math.max(0, x));
    const y1 = Math.min(1, Math.max(0, y));
    const x2 = Math.min(1, Math.max(0, x + w));
    const y2 = Math.min(1, Math.max(0, y + h));
    if (x2 - x1 < MIN_BOX || y2 - y1 < MIN_BOX) return undefined;
    const id = Number(box.id);
    return {
      id: Number.isInteger(id) ? id : undefined,
      x: x1,
      y: y1,
      w: x2 - x1,
      h: y2 - y1,
    };
  }

  private sameBox(a: BoxInput, b: BoxInput): boolean {
    return (['x', 'y', 'w', 'h'] as const).every(
      (key) => Math.abs(a[key] - b[key]) < SAME_BOX_EPSILON,
    );
  }

  private crop(
    source: Buffer,
    photo: ImportPhoto,
    box: BoxInput,
  ): Promise<Buffer> {
    const padX = box.w * CROP_PADDING;
    const padY = box.h * CROP_PADDING;
    const left = Math.max(0, Math.floor((box.x - padX) * photo.width));
    const top = Math.max(0, Math.floor((box.y - padY) * photo.height));
    const right = Math.min(
      photo.width,
      Math.ceil((box.x + box.w + padX) * photo.width),
    );
    const bottom = Math.min(
      photo.height,
      Math.ceil((box.y + box.h + padY) * photo.height),
    );
    return sharp(source)
      .extract({
        left,
        top,
        width: Math.max(1, right - left),
        height: Math.max(1, bottom - top),
      })
      .resize(CROP_MAX_PX, CROP_MAX_PX, {
        fit: 'inside',
        withoutEnlargement: true,
      })
      .webp({ quality: 95 })
      .toBuffer();
  }

  // ── Step 4: details ───────────────────────────────────────────────────

  /** Background pass: fill empty draft fields from the crop. Never throws. */
  private async runDescribe(itemIds: number[], userId?: number): Promise<void> {
    let categories = Object.values(GarmentCategory) as string[];
    try {
      const filters = await this.garmentService.findAvailableFilters(userId);
      categories = [...new Set([...categories, ...filters.categories])];
    } catch (err) {
      this.logger.warn(`Could not load custom categories: ${err}`);
    }
    const colors = Object.values(GarmentColor) as string[];

    for (const itemId of itemIds) {
      const em = this.em.fork();
      try {
        const item = await em.findOne(ImportItem, { id: itemId });
        if (!item?.cropFileName) continue;
        if (item.aiStatus !== (ImportAiStatus.PENDING as string)) continue;

        const description = await this.aiService.describeGarment(
          await this.fileService.getBuffer(item.cropFileName),
          categories,
          colors,
        );

        const fresh = await em.findOne(
          ImportItem,
          { id: itemId },
          { refresh: true },
        );
        if (!fresh) continue;
        if (description) {
          // Only fill blanks: anything already there was typed by the user.
          fresh.name ||= description.name;
          fresh.category ||= description.category;
          fresh.brand ||= description.brand;
          fresh.size ||= description.size;
          fresh.notes ||= description.notes;
          fresh.color ||= description.colors.join(',') || undefined;
        }
        fresh.aiStatus = description
          ? ImportAiStatus.DONE
          : ImportAiStatus.FAILED;
        await em.flush();
      } catch (err) {
        this.logger.warn(
          `Garment description failed for item ${itemId}: ${err}`,
        );
        await this.em
          .fork()
          .nativeUpdate(
            ImportItem,
            { id: itemId },
            { aiStatus: ImportAiStatus.FAILED },
          )
          .catch(() => undefined);
      }
    }
  }

  /** (Re)runs the AI fill for every cropped item that is not already queued. */
  async requestAi(id: number, userId?: number) {
    if (!this.aiEnabled) {
      throw new BadRequestException('AI assistance is not configured');
    }
    const em = this.em.fork();
    const batch = await this.loadBatch(em, id, userId);
    const items = batch.photos
      .getItems()
      .flatMap((photo) => photo.items.getItems())
      .filter(
        (item) =>
          item.cropFileName &&
          item.aiStatus !== (ImportAiStatus.PENDING as string),
      );
    for (const item of items) item.aiStatus = ImportAiStatus.PENDING;
    await em.flush();
    void this.runDescribe(
      items.map((item) => item.id),
      userId,
    );
    return { queued: items.length };
  }

  /** Persists what the user has typed so far on the review page. */
  async saveDrafts(id: number, drafts: DraftInput[], userId?: number) {
    const em = this.em.fork();
    const batch = await this.loadBatch(em, id, userId);
    this.applyDrafts(batch, drafts);
    await em.flush();
    return { saved: true };
  }

  private applyDrafts(batch: ImportBatch, drafts: DraftInput[]) {
    const items = new Map(
      batch.photos
        .getItems()
        .flatMap((photo) => photo.items.getItems())
        .map((item) => [item.id, item]),
    );
    for (const draft of Array.isArray(drafts) ? drafts : []) {
      const item = items.get(Number(draft?.id));
      if (!item) continue;
      item.name = text(draft.name, 200);
      item.category = text(draft.category, 100);
      item.brand = text(draft.brand, 100);
      item.size = text(draft.size, 50);
      item.notes = text(draft.notes, 2000);
      item.color = colorString(draft.color);
    }
  }

  async storeNobg(
    id: number,
    itemId: number,
    upload: MultipartFile | undefined,
    userId?: number,
  ) {
    const em = this.em.fork();
    const batch = await this.loadBatch(em, id, userId);
    const item = batch.photos
      .getItems()
      .flatMap((photo) => photo.items.getItems())
      .find((candidate) => candidate.id === itemId);
    if (!upload || !item?.cropFileName) {
      upload?.file.resume();
      throw new NotFoundException('Import item not found');
    }
    await this.fileService.storeNobgVariantFromStream(
      upload.file,
      item.cropFileName,
    );
    item.hasNobg = true;
    await em.flush();
    return { stored: true };
  }

  // ── Finish ────────────────────────────────────────────────────────────

  /**
   * Turns every included item into a garment whose photo is the crop, then
   * removes the batch. Items left out are discarded with it.
   */
  async commit(id: number, drafts: DraftInput[], userId?: number) {
    const em = this.em.fork();
    const batch = await this.loadBatch(em, id, userId);
    this.applyDrafts(batch, drafts);
    await em.flush();

    const excluded = new Set(
      (Array.isArray(drafts) ? drafts : [])
        .filter((draft) => draft?.include === false)
        .map((draft) => Number(draft.id)),
    );
    const items = batch.photos
      .getItems()
      .sort((a, b) => a.id - b.id)
      .flatMap((photo) => photo.items.getItems().sort((a, b) => a.id - b.id))
      .filter((item) => item.cropFileName);

    const discarded: StoredCrop[] = [];
    let created = 0;
    for (const item of items) {
      const cropFileName = item.cropFileName!;
      if (excluded.has(item.id)) {
        discarded.push(storedCrop(item));
        continue;
      }
      // The crop already has the name and format of a garment photo, and its
      // background-removed variant sits next to it, so it is adopted as is.
      const file = this.em.create(File, {
        fileName: cropFileName,
        createdOn: new Date().toISOString(),
        createdBy: userId != null ? this.em.getReference(User, userId) : null,
      });
      await this.em.persistAndFlush(file);
      const garment = await this.garmentService.create(
        {
          name: item.name,
          category: item.category || GarmentCategory.OTHER,
          brand: item.brand,
          color: item.color,
          size: item.size,
          notes: item.notes,
        },
        userId,
      );
      garment.photo = file as any;
      await this.em.flush();
      // Detach the crop from the batch so cleanup below leaves it alone.
      item.cropFileName = undefined;
      await em.flush();
      created++;
    }

    await this.deleteCrops(discarded);
    await this.removeBatch(em, batch);
    return { created };
  }

  async discard(id: number, userId?: number) {
    const em = this.em.fork();
    const batch = await this.loadBatch(em, id, userId);
    await this.removeBatch(em, batch);
    return { discarded: true };
  }

  private async deleteCrops(crops: StoredCrop[]) {
    for (const { fileName, hasNobg } of crops) {
      await this.fileService.delete(fileName).catch(() => undefined);
      if (!hasNobg) continue;
      await this.fileService
        .delete(this.fileService.nobgFileName(fileName))
        .catch(() => undefined);
    }
  }

  /** Deletes a batch, its rows and every file it still owns. */
  private async removeBatch(em: EntityManager, batch: ImportBatch) {
    const photos = batch.photos.getItems();
    const items = photos.flatMap((photo) => photo.items.getItems());
    await this.deleteCrops(
      items.filter((item) => item.cropFileName).map(storedCrop),
    );
    for (const photo of photos) {
      await this.fileService.delete(photo.fileName).catch(() => undefined);
    }
    // Explicit order rather than relying on the database to cascade.
    const photoIds = photos.map((photo) => photo.id);
    await em.nativeDelete(ImportItem, { photo: { $in: photoIds } });
    await em.nativeDelete(ImportPhoto, { batch: batch.id });
    await em.nativeDelete(ImportBatch, { id: batch.id });
    em.clear();
  }
}
