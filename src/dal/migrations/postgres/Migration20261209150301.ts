import { Migration } from '@mikro-orm/migrations';

export class Migration20261209150301 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table "import_batch" ("id" serial primary key, "owner_id" int null, "status" varchar(255) not null default 'boxes', "created_at" timestamptz not null);`);

    this.addSql(`create table "import_photo" ("id" serial primary key, "batch_id" int not null, "file_name" varchar(255) not null, "width" int not null, "height" int not null, "detect_status" varchar(255) not null default 'none');`);

    this.addSql(`create table "import_item" ("id" serial primary key, "photo_id" int not null, "x" double precision not null, "y" double precision not null, "w" double precision not null, "h" double precision not null, "label" varchar(255) null, "crop_file_name" varchar(255) null, "name" varchar(255) null, "category" varchar(255) null, "brand" varchar(255) null, "color" varchar(255) null, "size" varchar(255) null, "notes" text null, "ai_status" varchar(255) not null default 'none', "has_nobg" boolean not null default false);`);

    this.addSql(`alter table "import_batch" add constraint "import_batch_owner_id_foreign" foreign key ("owner_id") references "user" ("id") on update cascade on delete cascade;`);

    this.addSql(`alter table "import_photo" add constraint "import_photo_batch_id_foreign" foreign key ("batch_id") references "import_batch" ("id") on update cascade on delete cascade;`);

    this.addSql(`alter table "import_item" add constraint "import_item_photo_id_foreign" foreign key ("photo_id") references "import_photo" ("id") on update cascade on delete cascade;`);
  }

  override async down(): Promise<void> {
    this.addSql(`alter table "import_photo" drop constraint "import_photo_batch_id_foreign";`);

    this.addSql(`alter table "import_item" drop constraint "import_item_photo_id_foreign";`);

    this.addSql(`drop table if exists "import_batch" cascade;`);

    this.addSql(`drop table if exists "import_photo" cascade;`);

    this.addSql(`drop table if exists "import_item" cascade;`);
  }

}
