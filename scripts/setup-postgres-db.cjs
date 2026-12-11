const { Pool } = require('pg');

const adminUrl = 'postgres://postgres:ilovek1m@localhost:5432/postgres';
const appUrl = 'postgres://postgres:ilovek1m@localhost:5432/ai_cs_platform';

(async () => {
  const admin = new Pool({ connectionString: adminUrl });
  const dbs = await admin.query('SELECT datname FROM pg_database');
  if (!dbs.rows.some((row) => row.datname === 'ai_cs_platform')) {
    await admin.query('CREATE DATABASE ai_cs_platform');
    console.log('created database ai_cs_platform');
  } else {
    console.log('database exists');
  }
  await admin.end();

  const app = new Pool({ connectionString: appUrl });
  const version = await app.query('SELECT version() AS version');
  console.log(version.rows[0].version);
  const ext = await app.query("SELECT name, installed_version FROM pg_available_extensions WHERE name = 'vector'");
  console.log(`pgvector available: ${ext.rows.length > 0}${ext.rows[0]?.installed_version ? ` (${ext.rows[0].installed_version})` : ''}`);
  await app.end();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
