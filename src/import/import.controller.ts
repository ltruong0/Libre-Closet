import {
  Body,
  Controller,
  Get,
  HttpCode,
  Param,
  ParseIntPipe,
  Post,
  Render,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import type { FastifyReply, FastifyRequest } from 'fastify';
import { I18n, I18nContext } from 'nestjs-i18n';
import { ConditionalAuthGuard } from '../auth/conditional-auth.guard';
import { Payload } from '../auth/dto/payload.dto';
import { GarmentCategory } from '../wardrobe/garment-category.enum';
import { GarmentColor } from '../wardrobe/garment-color.enum';
import { GarmentService } from '../wardrobe/garment.service';
import type { BoxesInput, DraftInput, PrepareInput } from './import.service';
import { ImportService, MAX_IMPORT_PHOTOS } from './import.service';

/**
 * Bulk import wizard: upload photos that each show several garments, rotate
 * and crop them if needed, confirm
 * a box around every garment, then fill in the details and create them all.
 */
@UseGuards(ConditionalAuthGuard)
@Controller('wardrobe/import')
export class ImportController {
  constructor(
    private readonly importService: ImportService,
    private readonly garmentService: GarmentService,
  ) {}

  private userId(req: any): number | undefined {
    return (req['user'] as Payload | undefined)?.userId;
  }

  @Get()
  @Render('wardrobe/import-upload')
  async uploadForm(@Req() req: FastifyRequest) {
    return {
      aiEnabled: this.importService.aiEnabled,
      maxPhotos: MAX_IMPORT_PHOTOS,
      batches: await this.importService.listBatches(this.userId(req)),
    };
  }

  @Post()
  async upload(@Req() req: FastifyRequest, @Res() reply: FastifyReply) {
    const batch = await this.importService.createBatch(
      req.files({
        limits: { files: MAX_IMPORT_PHOTOS, fileSize: 100 * 1024 * 1024 },
      }),
      this.userId(req),
    );
    return reply.redirect(`/wardrobe/import/${batch.id}/prepare`, 303);
  }

  @Get(':id/prepare')
  @Render('wardrobe/import-prepare')
  async prepare(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
  ) {
    const state = await this.importService.getState(id, this.userId(req));
    return {
      batch: state,
      aiEnabled: state.aiEnabled,
      hasBoxes: state.photos.some((photo) => photo.items.length > 0),
    };
  }

  @Post(':id/prepare')
  @HttpCode(200)
  savePrepare(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: PrepareInput,
    @Req() req: FastifyRequest,
  ) {
    return this.importService.preparePhotos(id, body, this.userId(req));
  }

  @Get(':id/boxes')
  @Render('wardrobe/import-boxes')
  async boxes(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
  ) {
    const state = await this.importService.getState(id, this.userId(req));
    return { batch: state, aiEnabled: state.aiEnabled };
  }

  @Get(':id/review')
  @Render('wardrobe/import-review')
  async review(
    @Param('id', ParseIntPipe) id: number,
    @Req() req: FastifyRequest,
    @I18n() i18n: I18nContext,
  ) {
    const userId = this.userId(req);
    const [state, filters] = await Promise.all([
      this.importService.getState(id, userId),
      this.garmentService.findAvailableFilters(userId),
    ]);
    const enumValues = Object.values(GarmentCategory) as string[];
    const categories = [
      ...enumValues,
      ...filters.categories.filter((c) => !enumValues.includes(c)),
    ].map((value) => ({
      value,
      label: this.garmentService.resolveCategoryLabel(value, i18n),
    }));
    return {
      batch: state,
      aiEnabled: state.aiEnabled,
      items: state.photos
        .flatMap((photo) => photo.items)
        .filter((item) => item.cropUrl),
      categories,
      colors: Object.values(GarmentColor),
    };
  }

  @Get(':id/state')
  state(@Param('id', ParseIntPipe) id: number, @Req() req: FastifyRequest) {
    return this.importService.getState(id, this.userId(req));
  }

  @Post(':id/boxes')
  @HttpCode(200)
  saveBoxes(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: BoxesInput,
    @Req() req: FastifyRequest,
  ) {
    return this.importService.saveBoxes(id, body, this.userId(req));
  }

  @Post(':id/drafts')
  @HttpCode(200)
  saveDrafts(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { items: DraftInput[] },
    @Req() req: FastifyRequest,
  ) {
    return this.importService.saveDrafts(id, body?.items, this.userId(req));
  }

  @Post(':id/ai')
  @HttpCode(200)
  requestAi(@Param('id', ParseIntPipe) id: number, @Req() req: FastifyRequest) {
    return this.importService.requestAi(id, this.userId(req));
  }

  @Post(':id/items/:itemId/nobg')
  @HttpCode(200)
  async storeNobg(
    @Param('id', ParseIntPipe) id: number,
    @Param('itemId', ParseIntPipe) itemId: number,
    @Req() req: FastifyRequest,
  ) {
    return this.importService.storeNobg(
      id,
      itemId,
      await req.file(),
      this.userId(req),
    );
  }

  @Post(':id/commit')
  @HttpCode(200)
  commit(
    @Param('id', ParseIntPipe) id: number,
    @Body() body: { items: DraftInput[] },
    @Req() req: FastifyRequest,
  ) {
    return this.importService.commit(id, body?.items, this.userId(req));
  }

  @Post(':id/discard')
  @HttpCode(200)
  discard(@Param('id', ParseIntPipe) id: number, @Req() req: FastifyRequest) {
    return this.importService.discard(id, this.userId(req));
  }
}
