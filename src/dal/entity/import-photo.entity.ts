import {
  Collection,
  Entity,
  ManyToOne,
  OneToMany,
  PrimaryKey,
  Property,
  type Ref,
} from '@mikro-orm/core';
import { ImportBatch } from './import-batch.entity';
import { ImportItem } from './import-item.entity';

export enum ImportAiStatus {
  NONE = 'none',
  PENDING = 'pending',
  DONE = 'done',
  FAILED = 'failed',
}

/** One uploaded source photo of a bulk import. */
@Entity()
export class ImportPhoto {
  @PrimaryKey()
  public id!: number;

  @ManyToOne({
    entity: () => ImportBatch,
    deleteRule: 'cascade',
    ref: true,
  })
  public batch!: Ref<ImportBatch>;

  @Property()
  public fileName!: string;

  @Property()
  public width!: number;

  @Property()
  public height!: number;

  /** State of the AI pass that proposes boxes for this photo. */
  @Property()
  public detectStatus: string = ImportAiStatus.NONE;

  @OneToMany(() => ImportItem, (item) => item.photo)
  public items = new Collection<ImportItem>(this);
}
