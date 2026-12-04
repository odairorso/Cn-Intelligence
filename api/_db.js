import pg from 'pg';
import { AsyncLocalStorage } from 'async_hooks';

// Evita mudança de fuso horário (timezone shift) em colunas do tipo DATE
pg.types.setTypeParser(pg.types.builtins.DATE, (val) => val);

export const dbStorage = new AsyncLocalStorage();

let connectionString = process.env.DATABASE_URL;
const poolMax = (() => {
  const raw = process.env.PG_POOL_MAX || process.env.DB_POOL_MAX || '2';
  const n = Number.parseInt(String(raw), 10);
  return Number.isFinite(n) && n > 0 ? Math.min(n, 4) : 2;
})();

// SSL: por padrão exige certificado válido. Em ambiente local com certificado self-signed,
// defina PG_SSL_REJECT_UNAUTHORIZED=false (nunca faça isso em produção).
const sslRejectUnauthorized = String(process.env.PG_SSL_REJECT_UNAUTHORIZED ?? 'true').toLowerCase() !== 'false';

// Remove any sslmode that might conflict with our manual ssl config.
// When local development opts out of certificate validation, keep the connection
// string aligned so pg-connection-string does not override the ssl object below.
if (connectionString) {
  connectionString = connectionString.replace(
    /sslmode=[^&?]+/g,
    sslRejectUnauthorized ? 'sslmode=require' : 'sslmode=no-verify'
  );
}

const pool = new pg.Pool({
  connectionString,
  max: poolMax,
  idleTimeoutMillis: 10_000,
  connectionTimeoutMillis: 10_000,
  allowExitOnIdle: true,
  // Item 6 da auditoria: trava consultas travadas (~8s) em vez de deixar
  // segurar conexão do pool até estourar o timeout do serverless.
  statement_timeout: 8000,
  ssl: connectionString
    ? {
        rejectUnauthorized: sslRejectUnauthorized,
      }
    : false,
});

export async function transaction(callback) {
  const client = await pool.connect();
  const store = dbStorage.getStore();
  const uid = store && typeof store === 'object' ? store.uid : store;
  const role = store && typeof store === 'object' ? store.role : null;
  try {
    await client.query('BEGIN');
    const currentUid = uid || '';
    const currentRole = role || 'user';
    await client.query(
      "SELECT set_config('app.current_uid', $1, true), set_config('app.current_role', $2, true)",
      [currentUid, currentRole]
    );
    const result = await dbStorage.run({ uid, role, client }, async () => {
      return await callback(client);
    });
    await client.query('COMMIT');
    return result;
  } catch (e) {
    await client.query('ROLLBACK');
    throw e;
  } finally {
    client.release();
  }
}

export class SqlQuery {
  constructor(strings, values) {
    this.strings = strings;
    this.values = values;
    this._isSqlQuery = true;
  }

  // Thenable implementation
  then(resolve, reject) {
    const { query, params } = this.build();
    const store = dbStorage.getStore();
    const uid = store && typeof store === 'object' ? store.uid : store;
    const role = store && typeof store === 'object' ? store.role : null;
    const clientFromTx = store && typeof store === 'object' ? store.client : null;

    if (clientFromTx) {
      clientFromTx.query(query, params)
        .then(res => resolve(res.rows))
        .catch(err => {
          console.error('[DB Error] Transaction Query:', query);
          console.error('[DB Error] Object:', err);
          reject(err);
        });
    } else {
      pool.connect()
        .then(async client => {
          try {
            // set_config(..., is_local=true) fora de BEGIN morre no fim do próprio
            // statement — não vale para a query seguinte. Era 1 round-trip extra
            // por query sem efeito algum. O contexto de RLS real fica em transaction().
            const res = await client.query(query, params);
            resolve(res.rows);
          } catch (err) {
            console.error('[DB Error] Query:', query);
            console.error('[DB Error] Object:', err);
            reject(err);
          } finally {
            client.release();
          }
        })
        .catch(reject);
    }
  }

  build() {
    const finalStrings = [];
    const finalValues = [];
    let pIdx = 1;

    const _build = (strs, vals) => {
      strs.forEach((str, i) => {
        finalStrings.push(str);
        if (i < vals.length) {
          const v = vals[i];
          if (v && v._isSqlQuery) {
            _build(v.strings, v.values);
          } else {
            finalStrings.push(`$${pIdx++}`);
            finalValues.push(v);
          }
        }
      });
    };

    _build(this.strings, this.values);
    return { query: finalStrings.join(''), params: finalValues };
  }
}

export const sql = (strings, ...values) => {
  if (!Array.isArray(strings)) {
    const store = dbStorage.getStore();
    const uid = store && typeof store === 'object' ? store.uid : store;
    const role = store && typeof store === 'object' ? store.role : null;
    const clientFromTx = store && typeof store === 'object' ? store.client : null;

    if (clientFromTx) {
      return clientFromTx.query(strings, values).then(res => res.rows);
    }

    return pool.connect().then(async client => {
      try {
        // Idem acima: sem set_config por statement (round-trip inútil).
        const res = await client.query(strings, values);
        return res.rows;
      } finally {
        client.release();
      }
    });
  }
  return new SqlQuery(strings, values);
};

sql.join = (queries, separator = '') => {
  if (!Array.isArray(queries) || queries.length === 0) {
    return new SqlQuery([''], []);
  }

  const values = [];
  const strings = [''];
  const sep = (separator && separator._isSqlQuery) 
    ? separator 
    : new SqlQuery([String(separator)], []);

  queries.forEach((q, idx) => {
    if (idx > 0) {
      values.push(sep);
      strings.push('');
    }
    values.push(q);
    strings.push('');
  });

  return new SqlQuery(strings, values);
};

// Executa SQL raw (sem prepared statements) — usar APENAS para nomes de tabelas/colunas
// que não podem ser parametrizados. Os valores continuam usando parameterized queries.
sql.unsafe = (rawSql, params = []) => sql(rawSql, ...params);

export const parseDateToPg = (val) => {
  if (!val) return null;
  const s = String(val).trim();
  if (s.includes('-')) {
    const parts = s.split('-');
    if (parts.length === 3 && parts[0].length === 4) return s.slice(0, 10);
  }
  const sep = s.includes('/') ? '/' : s.includes('.') ? '.' : null;
  if (sep) {
    const parts = s.split(sep);
    if (parts.length === 3) {
      let [d, m, y] = parts;
      d = d.padStart(2, '0'); m = m.padStart(2, '0');
      if (y.length === 2) y = '20' + y;
      return `${y}-${m}-${d}`;
    }
  }
  return null;
};

const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'http://localhost:5173,http://localhost:3000')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);

export const setCors = (req, res) => {
  const origin = req?.headers?.origin || '';
  const safeOrigin = origin && ALLOWED_ORIGINS.includes(origin) ? origin : ALLOWED_ORIGINS[0];
  if (safeOrigin) {
    res.setHeader('Access-Control-Allow-Origin', safeOrigin);
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,DELETE,OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, x-cn-security, x-cn-backup-token');
  res.setHeader('X-Robots-Tag', 'noindex, nofollow');
  // Dados financeiros nunca devem ficar em cache de navegador/proxy.
  res.setHeader('Cache-Control', 'no-store, max-age=0');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('X-XSS-Protection', '1; mode=block');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
};
