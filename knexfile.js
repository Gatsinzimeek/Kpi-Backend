
import 'dotenv/config';
import path from 'node:path';
import dns from 'node:dns';
import net from 'node:net';

// Neon connection compatibility
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily(false);

// Select database based on DB_MODE
const connection =
  process.env.DB_MODE === 'online'
    ? process.env.DATABASE_ONLINE_URL
    : process.env.DATABASE_OFFLINE_URL;

if (!connection) {
  throw new Error(
    'Database URL is missing. Check DATABASE_OFFLINE_URL and DATABASE_ONLINE_URL.',
  );
}

const config = {
  development: {
    client: 'pg',

    connection: {
      connectionString: connection,
    },

    searchPath: ['public'],

    pool: {
      min: 0,
      max: 10,
      acquireTimeoutMillis: 30000,
    },

    migrations: {
      directory: path.resolve(process.cwd(), 'src/db/migrations'),
      tableName: 'knex_migrations',
      extension: 'js',
      schemaName: 'public',
    },

    seeds: {
      directory: path.resolve(process.cwd(), 'src/db/seeds'),
      extension: 'js',
    },
  },
};

export default config;
