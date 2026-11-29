import express from 'express';
import cors from 'cors';
import helmet from 'helmet';
import rateLimit from 'express-rate-limit';
import session from 'express-session';
import connectPgSimple from 'connect-pg-simple';
import { pool } from './db/pool.js';
import { env } from './config/env.js';
import routes from './routes.js';
import { notFoundHandler, errorHandler } from './middleware/error.js';
import { forbidden } from './utils/AppError.js';

export const app = express();
const PgStore = connectPgSimple(session);

app.disable('x-powered-by');
if (env.isProd) app.set('trust proxy', 1);
app.use(helmet());
app.use(cors({
  origin: env.allowedOrigins,
  credentials: true,
  methods: ['GET', 'POST', 'PATCH', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization'],
}));
app.use(express.json({ limit: '1mb' }));
app.use(rateLimit({ windowMs: 15 * 60 * 1000, limit: 600, standardHeaders: 'draft-8', legacyHeaders: false }));

app.use(
  session({
    name: 'sid',
    store: new PgStore({ pool, tableName: 'session', createTableIfMissing: true }),
    secret: env.sessionSecret,
    resave: false,
    saveUninitialized: false,
    rolling: true, // idle timeout: every request extends the session
    cookie: {
      httpOnly: true,
      secure: env.isProd,
      sameSite: env.isProd ? 'none' : 'lax', // 'none' needed when the frontend is on another domain (needs HTTPS)
      maxAge: env.sessionTimeoutMs,
    },
  }),
);

// CSRF defence for cookie auth: browsers always send Origin on cross-site writes
// app.use((req, _res, next) => {
//   if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
//   const origin = req.get('origin');
//   if (origin && origin !== env.CLIENT_OFFLINE_URL && origin !== env.CLIENT_ONLINE_URL) throw forbidden('Origin not allowed');
//   next();
// });


app.use((req, _res, next) => {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.get('origin');
  if (origin && !env.allowedOrigins.includes(origin)) throw forbidden('Origin not allowed');
  next();
});

app.get('/api/v1/health', async (_req, res, next) => {
  try {
    await pool.query('SELECT 1');
    res.status(200).json({ success: true, message: 'KPI API is running', database: 'connected' });
  } catch (error) {
    next(error);
  }
});

app.use('/api/v1', routes);
app.use(notFoundHandler);
app.use(errorHandler);
