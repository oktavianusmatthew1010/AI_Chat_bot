require('dotenv').config();
const { Pool } = require('pg');

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const sources = await pool.query(`
    SELECT source_file, category, count(*)::int AS chunks
      FROM sop_chunks
     GROUP BY source_file, category
     ORDER BY source_file
  `);
  console.log(JSON.stringify(sources.rows, null, 2));

  const columns = await pool.query(`
    SELECT column_name, udt_name
      FROM information_schema.columns
     WHERE table_name = 'sop_chunks'
       AND column_name IN ('embedding', 'embedding_vector')
     ORDER BY column_name
  `);
  console.log(JSON.stringify(columns.rows, null, 2));

  const langs = await pool.query(`
    SELECT source_file, lang, count(*)::int AS chunks
      FROM sop_chunks
     GROUP BY source_file, lang
     ORDER BY source_file, lang
  `);
  console.log(JSON.stringify(langs.rows, null, 2));
  await pool.end();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
