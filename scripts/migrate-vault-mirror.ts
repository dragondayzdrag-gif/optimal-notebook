import { readFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { loadEnvFile } from 'node:process';
import { Pool } from 'pg';

const migrations = ['002_vault_mirror.sql', '003_vault_backups.sql', '004_attachments.sql'];
try {
  if (!process.env.DATABASE_URL && existsSync('.env')) loadEnvFile('.env');
  const connectionString = process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('Задайте DATABASE_URL или выполните миграции из packages/db/migrations вручную.');
    process.exitCode = 1;
  } else {
    const local = ['localhost', '127.0.0.1', '[::1]'].includes(new URL(connectionString).hostname);
    const pool = new Pool({connectionString, ssl: local ? false : {rejectUnauthorized: true}, max: 1});
    try {
      const files = await Promise.all(migrations.map(name => readFile(`packages/db/migrations/${name}`, 'utf8')));
      await pool.query(`BEGIN;\n${files.join('\n')}\nCOMMIT;`);
      console.log(JSON.stringify({operation: 'vault_mirror_migration', migrations, status: 'applied'}));
    } finally {
      await pool.end();
    }
  }
} catch {
  console.error('Миграции не подтверждены. Проверьте подключение к базе и права на создание таблиц.');
  process.exitCode = 1;
}
