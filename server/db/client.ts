import postgres, { type Sql } from 'postgres';

export interface DatabaseConnectionConfig {
  mode: 'url' | 'cloudsql-socket' | 'tcp';
  connectionUrl?: string;
  socketPath?: string;
  host?: string;
  port?: number;
  database: string;
  username: string;
  password: string;
  ssl: boolean | 'require';
  maxPoolSize: number;
  instanceConnectionName?: string;
}

export function isDatabaseConfigured(env: NodeJS.ProcessEnv = process.env): boolean {
  const url = (env.DATABASE_URL || '').trim();
  if (url) return true;
  const instance = (env.CLOUDSQL_INSTANCE || '').trim();
  if (instance && (env.DB_PASSWORD || '').length > 0) return true;
  const host = (env.DB_HOST || '').trim();
  if (host && (env.DB_PASSWORD || '').length > 0) return true;
  return false;
}

function detectSslFromDatabaseUrl(databaseUrl: string, dbSslEnv?: string): boolean | 'require' {
  const explicit = (dbSslEnv || '').trim().toLowerCase();
  if (explicit === 'true' || explicit === 'require') return 'require';
  if (explicit === 'false' || explicit === 'disable') return false;
  try {
    const parsed = new URL(databaseUrl);
    const sslmode = (parsed.searchParams.get('sslmode') || '').trim().toLowerCase();
    if (sslmode === 'require' || sslmode === 'verify-ca' || sslmode === 'verify-full') {
      return 'require';
    }
    if (sslmode === 'disable') return false;
  } catch {
    // Ignore non-URL connection strings
  }
  return false;
}

export function resolveDatabaseConfig(
  env: NodeJS.ProcessEnv = process.env
): DatabaseConnectionConfig | null {
  const maxPoolRaw = Number(env.DB_POOL_MAX || 8);
  const maxPoolSize =
    Number.isInteger(maxPoolRaw) && maxPoolRaw >= 1 && maxPoolRaw <= 30 ? maxPoolRaw : 8;

  const databaseUrl = (env.DATABASE_URL || '').trim();
  if (databaseUrl) {
    let parsedDbName = (env.DB_NAME || 'offgridpwa').trim();
    try {
      const u = new URL(databaseUrl);
      const pathDb = u.pathname.replace(/^\/+/, '');
      if (pathDb) parsedDbName = decodeURIComponent(pathDb);
    } catch {
      // Keep default
    }
    return {
      mode: 'url',
      connectionUrl: databaseUrl,
      database: parsedDbName,
      username: (env.DB_USER || 'offgridpwa').trim(),
      password: env.DB_PASSWORD || '',
      ssl: detectSslFromDatabaseUrl(databaseUrl, env.DB_SSL),
      maxPoolSize,
    };
  }

  const instance = (env.CLOUDSQL_INSTANCE || '').trim();
  const database = (env.DB_NAME || 'offgridpwa').trim();
  const username = (env.DB_USER || 'offgridpwa').trim();
  const password = env.DB_PASSWORD || '';

  if (instance) {
    if (!password) {
      throw new Error('CLOUDSQL_INSTANCE is set, but DB_PASSWORD is missing.');
    }
    const socketDir = (env.CLOUDSQL_SOCKET_DIR || '/cloudsql').trim().replace(/\/+$/, '');
    const portNum = Number(env.DB_PORT || 5432);
    const safePort = Number.isInteger(portNum) && portNum > 0 ? portNum : 5432;
    return {
      mode: 'cloudsql-socket',
      socketPath: `${socketDir}/${instance}/.s.PGSQL.${safePort}`,
      database,
      username,
      password,
      ssl: false, // Cloud SQL Auth Proxy terminates mTLS on the Unix socket
      maxPoolSize,
      instanceConnectionName: instance,
    };
  }

  const host = (env.DB_HOST || '').trim();
  if (host) {
    if (!password) {
      throw new Error('DB_HOST is set, but DB_PASSWORD is missing.');
    }
    const portNum = Number(env.DB_PORT || 5432);
    const safePort = Number.isInteger(portNum) && portNum > 0 ? portNum : 5432;
    if (host.startsWith('/')) {
      return {
        mode: 'cloudsql-socket',
        socketPath: host.includes('.s.PGSQL.')
          ? host
          : `${host.replace(/\/+$/, '')}/.s.PGSQL.${safePort}`,
        database,
        username,
        password,
        ssl: false,
        maxPoolSize,
      };
    }
    return {
      mode: 'tcp',
      host,
      port: safePort,
      database,
      username,
      password,
      ssl: env.DB_SSL === 'true' || env.DB_SSL === 'require' ? 'require' : false,
      maxPoolSize,
    };
  }

  return null;
}

export function createPostgresClient(config: DatabaseConnectionConfig): Sql {
  const shared = {
    max: config.maxPoolSize,
    idle_timeout: 20,
    connect_timeout: 12,
    max_lifetime: 60 * 30,
    prepare: false,
    onnotice: () => {
      // Suppress noisy PostgreSQL IF NOT EXISTS notices during idempotent boot migrations
    },
  };

  if (config.mode === 'url' && config.connectionUrl) {
    return postgres(config.connectionUrl, {
      ...shared,
      ssl: config.ssl,
    });
  }

  if (config.mode === 'cloudsql-socket' && config.socketPath) {
    return postgres({
      ...shared,
      path: config.socketPath,
      database: config.database,
      username: config.username,
      password: config.password,
      ssl: false,
    });
  }

  return postgres({
    ...shared,
    host: config.host || '127.0.0.1',
    port: config.port || 5432,
    database: config.database,
    username: config.username,
    password: config.password,
    ssl: config.ssl,
  });
}

export async function pingDatabase(sql: Sql, timeoutMs = 2500): Promise<boolean> {
  try {
    const queryPromise = sql`SELECT 1 AS ok`.then(
      (rows) => rows.length === 1 && Number(rows[0].ok) === 1
    );
    const timeoutPromise = new Promise<boolean>((resolve) => {
      const t = setTimeout(() => resolve(false), timeoutMs);
      t.unref?.();
    });
    return await Promise.race([queryPromise, timeoutPromise]);
  } catch {
    return false;
  }
}
