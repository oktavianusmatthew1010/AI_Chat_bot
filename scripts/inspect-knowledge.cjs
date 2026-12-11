require('dotenv').config();
const { Pool } = require('pg');

const term = process.argv[2] || '';
const lang = process.argv[3] || '';

(async () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL });
  const params = [`%${term}%`];
  let where = "source_file = 'C9 PHP All Reply Templates' AND (heading ILIKE $1 OR chunk_text ILIKE $1)";
  if (lang) {
    params.push(lang);
    where += ` AND lang = $${params.length}`;
  }
  const r = await pool.query(
    `SELECT id, lang, heading, left(chunk_text, 260) AS preview
       FROM sop_chunks
      WHERE ${where}
      ORDER BY id
      LIMIT 30`,
    params,
  );
  console.log(JSON.stringify(r.rows, null, 2));
  await pool.end();
})().catch((err) => {
  console.error(err.message);
  process.exit(1);
});
