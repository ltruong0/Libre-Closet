import { Migration } from '@mikro-orm/migrations';

export class Migration20261209150239 extends Migration {

  override async up(): Promise<void> {
    this.addSql(`create table \`import_batch\` (\`id\` integer not null primary key autoincrement, \`owner_id\` integer null, \`status\` text not null default 'boxes', \`created_at\` datetime not null, constraint \`import_batch_owner_id_foreign\` foreign key(\`owner_id\`) references \`user\`(\`id\`) on delete cascade on update cascade);`);
    this.addSql(`create index \`import_batch_owner_id_index\` on \`import_batch\` (\`owner_id\`);`);

    this.addSql(`create table \`import_photo\` (\`id\` integer not null primary key autoincrement, \`batch_id\` integer not null, \`file_name\` text not null, \`width\` integer not null, \`height\` integer not null, \`detect_status\` text not null default 'none', constraint \`import_photo_batch_id_foreign\` foreign key(\`batch_id\`) references \`import_batch\`(\`id\`) on delete cascade on update cascade);`);
    this.addSql(`create index \`import_photo_batch_id_index\` on \`import_photo\` (\`batch_id\`);`);

    this.addSql(`create table \`import_item\` (\`id\` integer not null primary key autoincrement, \`photo_id\` integer not null, \`x\` double not null, \`y\` double not null, \`w\` double not null, \`h\` double not null, \`label\` text null, \`crop_file_name\` text null, \`name\` text null, \`category\` text null, \`brand\` text null, \`color\` text null, \`size\` text null, \`notes\` text null, \`ai_status\` text not null default 'none', \`has_nobg\` integer not null default false, constraint \`import_item_photo_id_foreign\` foreign key(\`photo_id\`) references \`import_photo\`(\`id\`) on delete cascade on update cascade);`);
    this.addSql(`create index \`import_item_photo_id_index\` on \`import_item\` (\`photo_id\`);`);
  }

}
