const { Pool, types } = require('pg');

// Return IDs, counts, and prices as numbers, like the other adapters.
types.setTypeParser(20, Number);
types.setTypeParser(1700, Number);

// The app writes ? placeholders. Postgres expects $1, $2, and so on.
function numbered(sql) {
  let count = 0;
  return sql.replace(/'(?:[^']|'')*'|\?/g, match => match === '?' ? `$${++count}` : match);
}

function commands(connection) {
  const query = (sql, params) => connection.query(numbered(sql), params);
  return {
    get: async (sql, ...params) => (await query(sql, params)).rows[0],
    all: async (sql, ...params) => (await query(sql, params)).rows,
    run: async (sql, ...params) => ({ changes: (await query(sql, params)).rowCount }),
    async insert(sql, params, conflictColumns = []) {
      const conflict = conflictColumns.length ? ` ON CONFLICT (${conflictColumns.join(', ')}) DO NOTHING` : '';
      return (await query(`${sql}${conflict} RETURNING id`, params)).rows[0]?.id;
    },
    exec: sql => connection.query(sql)
  };
}

function connectionOptions(url) {
  // An sslmode in the URL would override the ssl settings below.
  const parsed = new URL(url);
  parsed.searchParams.delete('sslmode');
  const ca = process.env.DATABASE_CA?.replace(/\\n/g, '\n');
  // DATABASE_SSL=false is only for a local database. Without DATABASE_CA the
  // connection is encrypted, but the server certificate is not verified.
  const ssl = process.env.DATABASE_SSL === 'false' ? false : ca ? { ca } : { rejectUnauthorized: false };
  return { connectionString: parsed.href, ssl };
}

async function connectPostgres(url) {
  const pool = new Pool({
    ...connectionOptions(url),
    max: process.env.VERCEL ? 2 : 5,
    connectionTimeoutMillis: 10000,
    idleTimeoutMillis: 10000
  });
  // An idle connection closed by the server must not stop the process.
  pool.on('error', error => console.error(error));
  const access = commands(pool);
  let schema;
  try {
    schema = await access.get('SELECT version FROM schema_version WHERE version = 6');
  } catch (error) {
    await pool.end();
    const message = error.code === '42P01'
      ? 'Run supabase/schema.sql in the Supabase SQL Editor first.'
      : 'Could not connect to Supabase. Check DATABASE_URL and the database password.';
    throw new Error(message, { cause: error });
  }
  if (!schema) {
    await pool.end();
    throw new Error('Run supabase/schema.sql in the Supabase SQL Editor first.');
  }

  return {
    ...access,
    dialect: 'postgres',
    async transaction(work) {
      const connection = await pool.connect();
      const tx = commands(connection);
      // These locks end with the transaction, so they work with Supabase's transaction pooler.
      tx.lock = async key => {
        try {
          await tx.get('SELECT pg_advisory_xact_lock(hashtextextended(?, 0))', key);
        } catch (error) {
          if (error.code !== '55P03') throw error;
          throw Object.assign(new Error('This action is busy. Please try again.'), { status: 503 });
        }
      };
      let broken = false;
      try {
        await connection.query("BEGIN; SET LOCAL lock_timeout = '10s'");
        const result = await work(tx);
        await connection.query('COMMIT');
        return result;
      } catch (error) {
        try {
          await connection.query('ROLLBACK');
        } catch {
          broken = true;
        }
        throw error;
      } finally {
        connection.release(broken);
      }
    },
    close: () => pool.end()
  };
}

module.exports = { connectPostgres };
