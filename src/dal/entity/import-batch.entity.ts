import {
  Collection,
  Entity,
  ManyToOne,
  OneToMany,
  PrimaryKey,
  Property,
  type Ref,
} from '@mikro-orm/core';
import { User } from './user.entity';
import { ImportPhoto } from './import-photo.entity';

export enum ImportBatchStatus {
  /** Photos are uploaded; the user may rotate and crop them before AI runs. */
  PREPARE = 'prepare',
  /** The user is confirming the boxes drawn around each garment. */
  BOXES = 'boxes',
  /** Boxes are confirmed and cropped; the user is filling in details. */
  REVIEW = 'review',
}

/**
 * A bulk import in progress: one or more uploaded photos, each of which may
 * show several garments. Rows are deleted once the import is committed or
 * discarded.
 */
@Entity()
export class ImportBatch {
  @PrimaryKey()
  public id!: number;

  @ManyToOne({
    entity: () => User,
    deleteRule: 'cascade',
    ref: true,
    nullable: true,
  })
  public owner?: Ref<User>;

  @Property()
  public status: string = ImportBatchStatus.BOXES;

  @Property()
  public createdAt: Date = new Date();

  @OneToMany(() => ImportPhoto, (photo) => photo.batch)
  public photos = new Collection<ImportPhoto>(this);
}
