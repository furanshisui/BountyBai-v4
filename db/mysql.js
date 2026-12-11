const { createHash } = require('node:crypto');
const { createPool } = require('mysql2/promise');

// Match the SQLite adapter's query and write return values.
function commands(connection) {
  return {
    get: async (sql, ...params) => (await connection.execute(sql, params))[0][0],
    all: async (sql, ...params) => (await connection.execute(sql, params))[0],
    async run(sql, ...params) {
      const [result] = await connection.execute(sql, params);
      return { changes: result.affectedRows, lastInsertRowid: result.insertId };
    },
    async insert(sql, params, conflictColumns = []) {
      let result;
      try {
        [result] = await connection.execute(sql, params);
      } catch (error) {
        // These statements generate their primary key and have one business key.
        if (conflictColumns.length && error.code === 'ER_DUP_ENTRY') return undefined;
        throw error;
      }
      const id = Number(result.insertId);
      if (!Number.isSafeInteger(id) || id < 1) throw new Error('The database did not return a usable ID.');
      return id;
    },
    exec: sql => connection.query(sql)
  };
}

async function connectMysql(config) {
  const pool = createPool({
    ...config,
    charset: 'UTF8MB4_UNICODE_CI',
    connectionLimit: 5,
    connectTimeout: 10000,
    decimalNumbers: true,
    supportBigNumbers: true,
    flags: '-FOUND_ROWS'
  });
  const access = commands(pool);
  // Check the schema before the app tries to read or write records.
  const setupMessage = 'Paste wamp/bountybai.sql into the phpMyAdmin SQL tab and use the matching MYSQL_DATABASE before starting BountyBai.';
  let schema;
  try {
    schema = await access.get('SELECT version FROM schema_version WHERE version = 6');
  } catch (error) {
    await pool.end();
    if (['ER_BAD_DB_ERROR', 'ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'].includes(error.code)) {
      throw new Error(setupMessage);
    }
    if (['ER_ACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_TABLEACCESS_DENIED_ERROR',
      'AUTH_SWITCH_PLUGIN_ERROR', 'ER_NOT_SUPPORTED_AUTH_MODE'].includes(error.code)) {
      throw new Error('WAMP denied database access. Check MYSQL_USER, MYSQL_PASSWORD, password authentication, and the account permissions for MYSQL_DATABASE.');
    }
    throw new Error('Could not connect to WAMP. Start MySQL or MariaDB and check MYSQL_HOST and MYSQL_PORT.');
  }
  if (!schema) {
    await pool.end();
    throw new Error(setupMessage);
  }

  return {
    ...access,
    dialect: 'mysql',
    async transaction(work) {
      // Run every query in this transaction on the same pooled connection.
      const connection = await pool.getConnection();
      const tx = commands(connection);
      const locks = new Set();
      let discard = false;
      tx.lock = async key => {
        // MySQL lock names are shared across databases and limited to 64 characters.
        const name = createHash('sha256').update(`${config.database}:${key}`).digest('hex');
        if (locks.has(name)) return;
        const row = await tx.get('SELECT GET_LOCK(?, 10) AS acquired', name);
        if (row.acquired !== 1) {
          const error = new Error('This action is busy. Please try again.');
          error.status = 503;
          throw error;
        }
        locks.add(name);
      };
      try {
        await connection.beginTransaction();
        const result = await work(tx);
        await connection.commit();
        return result;
      } catch (error) {
        try {
          await connection.rollback();
        } catch {
          discard = true;
        }
        throw error;
      } finally {
        // Named locks survive COMMIT and ROLLBACK and must be released before reuse.
        try {
          for (const name of locks) {
            if (discard) break;
            const row = await tx.get('SELECT RELEASE_LOCK(?) AS released', name);
            discard = row.released !== 1;
          }
        } catch {
          discard = true;
        }
        if (discard) connection.destroy();
        else connection.release();
      }
    },
    close: () => pool.end()
  };
}

module.exports = { connectMysql };
