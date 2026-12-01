
import 'dotenv/config';
import pg from 'pg';
import dns from 'node:dns';
import net from 'node:net';

const { Pool } = pg;

// Use the same Neon connection settings as Knex
dns.setDefaultResultOrder('ipv4first');
net.setDefaultAutoSelectFamily(false);

const connectionString =
  process.env.DB_MODE === 'online'
    ? process.env.DATABASE_ONLINE_URL
    : process.env.DATABASE_OFFLINE_URL;

if (!connectionString) {
  throw new Error(
    'Database URL is missing. Check DATABASE_OFFLINE_URL and DATABASE_ONLINE_URL.',
  );
}

export const pool = new Pool({
  connectionString,
  max: 10,
  connectionTimeoutMillis: 15000,
  idleTimeoutMillis: 30000,
});

pool.on('error', (error) => {
  console.error('Unexpected PostgreSQL pool error:', error.message);
});
