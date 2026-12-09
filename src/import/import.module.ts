import { MikroOrmModule } from '@mikro-orm/nestjs';
import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AuthModule } from '../auth/auth.module';
import { File } from '../dal/entity/file.entity';
import { ImportBatch } from '../dal/entity/import-batch.entity';
import { ImportItem } from '../dal/entity/import-item.entity';
import { ImportPhoto } from '../dal/entity/import-photo.entity';
import { User } from '../dal/entity/user.entity';
import { FileModule } from '../file/file.module';
import { WardrobeModule } from '../wardrobe/wardrobe.module';
import { ImportController } from './import.controller';
import { ImportService } from './import.service';

@Module({
  imports: [
    AuthModule,
    AiModule,
    FileModule,
    WardrobeModule,
    MikroOrmModule.forFeature([
      ImportBatch,
      ImportPhoto,
      ImportItem,
      File,
      User,
    ]),
  ],
  controllers: [ImportController],
  providers: [ImportService],
})
export class ImportModule {}
