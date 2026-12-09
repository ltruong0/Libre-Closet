import {
  Entity,
  ManyToOne,
  PrimaryKey,
  Property,
  type Ref,
} from '@mikro-orm/core';
import { ImportPhoto } from './import-photo.entity';

/**
 * One box on a source photo, i.e. one garment-to-be. The box is stored as
 * fractions (0..1) of the photo's width and height. Once the boxes are
 * confirmed the box is cropped into `cropFileName` and the draft garment
 * fields are filled in by the user and/or the AI.
 */
@Entity()
export class ImportItem {
  @PrimaryKey()
  public id!: number;

  @ManyToOne({
    entity: () => ImportPhoto,
    deleteRule: 'cascade',
    ref: true,
  })
  public photo!: Ref<ImportPhoto>;

  @Property({ type: 'double' })
  public x!: number;

  @Property({ type: 'double' })
  public y!: number;

  @Property({ type: 'double' })
  public w!: number;

  @Property({ type: 'double' })
  public h!: number;

  /** Short label from the detection pass, shown on the box. */
  @Property({ nullable: true })
  public label?: string;

  @Property({ nullable: true })
  public cropFileName?: string;

  @Property({ nullable: true })
  public name?: string;

  @Property({ nullable: true })
  public category?: string;

  @Property({ nullable: true })
  public brand?: string;

  @Property({ nullable: true })
  public color?: string;

  @Property({ nullable: true })
  public size?: string;

  @Property({ nullable: true, columnType: 'text' })
  public notes?: string;

  /** State of the AI pass that fills in the draft garment fields. */
  @Property()
  public aiStatus: string = 'none';

  /** True once a background-removed variant of the crop has been stored. */
  @Property({ default: false })
  public hasNobg = false;
}
