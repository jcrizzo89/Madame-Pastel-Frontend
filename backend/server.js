require('./config/loadEnv');

const express = require('express');
const mongoose = require('mongoose');
const cors = require('cors');
const helmet = require('helmet');
const rateLimit = require('express-rate-limit');
const { getMongoUri } = require('./config/databaseConfig');
const { expireStaleOrders } = require('./services/orderDomain');

const productRoutes = require('./routes/productRoutes');
const orderRoutes = require('./routes/orderRoutes');
const inventoryRoutes = require('./routes/inventoryRoutes');
const paymentRoutes = require('./routes/paymentRoutes');
const authRoutes = require('./routes/authRoutes');
const statisticRoutes = require('./routes/statisticRoutes');
const userRoutes = require('./routes/userRoutes');
const categoryRoutes = require('./routes/categoryRoutes');
const configRoutes = require('./routes/configRoutes');
const reportRoutes = require('./routes/reportRoutes');
const notificationRoutes = require('./routes/notificationRoutes');

const app = express();
app.set('trust proxy', 1);
const PORT = process.env.PORT || 5000;

if (process.env.NODE_ENV === 'production' && (!process.env.FRONTEND_URL || !process.env.FRONTEND_URL.trim())) {
  console.error('FATAL: FRONTEND_URL must be configured in production');
  process.exit(1);
  throw new Error('FRONTEND_URL must be configured in production');
}

// Security Middlewares
app.use(helmet());

// CORS configuration
const parseAllowedOrigins = (frontendUrl = process.env.FRONTEND_URL, nodeEnv = process.env.NODE_ENV) => {
  if (frontendUrl && String(frontendUrl).trim()) {
    return String(frontendUrl)
      .split(',')
      .map((origin) => origin.trim())
      .filter(Boolean);
  }
  return nodeEnv === 'production' ? [] : '*';
};

const createDbReadinessMiddleware = (mongooseInstance = mongoose, { bypassInTest = true } = {}) => (req, res, next) => {
  if (bypassInTest && process.env.NODE_ENV === 'test') {
    return next();
  }
  if (mongooseInstance.connection.readyState !== 1) {
    return res.status(503).json({
      success: false,
      message: 'Base de datos temporalmente no disponible. Intentá nuevamente en unos segundos.'
    });
  }
  return next();
};

const allowedOrigins = parseAllowedOrigins();
app.use(cors({
  origin: (origin, callback) => {
    if (!origin) return callback(null, true);
    if (process.env.NODE_ENV !== 'production' && /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) {
      return callback(null, true);
    }
    if (allowedOrigins === '*' || (Array.isArray(allowedOrigins) && allowedOrigins.includes(origin))) {
      return callback(null, true);
    }
    return callback(new Error('Bloqueado por política CORS'));
  },
  credentials: true
}));

app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Rate Limiters for sensitive endpoints
const sensitiveLimiter = rateLimit({
  windowMs: 15 * 60 * 1000, // 15 minutos
  max: 100, // máximo 100 peticiones por ventana
  standardHeaders: true,
  legacyHeaders: false,
  message: {
    error: 'Demasiadas solicitudes desde esta IP, por favor intente nuevamente más tarde.'
  }
});

// MongoDB Connection (evitar conexión automática en entorno de testing)
if (process.env.NODE_ENV !== 'test') {
  mongoose.connect(getMongoUri())
    .then(() => console.log('MongoDB Connected'))
    .catch(err => {
      console.error('MongoDB Connection Error:', err);
      process.exit(1);
    });
}

// Health Check Endpoint
app.get('/health', (req, res) => {
  const databaseConnected = mongoose.connection.readyState === 1;
  res.status(databaseConnected ? 200 : 503).json({
    status: databaseConnected ? 'ok' : 'unavailable',
    timestamp: new Date().toISOString(),
    database: databaseConnected ? 'connected' : 'disconnected'
  });
});

app.get('/', (req, res) => {
  res.send('Madame Pastel API is running...');
});

// Routes
app.use('/api', createDbReadinessMiddleware());
app.use('/api/products', productRoutes);
app.use('/api/orders', orderRoutes);
app.use('/api/users', userRoutes);
app.use('/api/auth', sensitiveLimiter, authRoutes);
app.use('/api/categories', categoryRoutes);
app.use('/api/config', configRoutes);
app.use('/api/reports', reportRoutes);
app.use('/api/inventory', inventoryRoutes);
app.use('/api/payments', sensitiveLimiter, paymentRoutes);
app.use('/api/statistics', statisticRoutes);
app.use('/api/notifications', notificationRoutes);

// Centralized Error Handling Middleware
app.use((err, req, res, next) => {
  console.error('Unhandled Server Error:', err);
  const status = err.status || err.statusCode || 500;
  res.status(status).json({
    success: false,
    message: status >= 500 ? 'Error interno del servidor' : (err.message || 'Error en la solicitud')
  });
});

if (process.env.NODE_ENV !== 'test') {
  app.listen(PORT, () => {
    console.log(`Server running on port ${PORT}`);
  });
  const sweepIntervalMs = Number(process.env.ORDER_SWEEP_INTERVAL_MS) || 5 * 60 * 1000;
  setInterval(() => {
    expireStaleOrders().catch(err => console.error('Order expiration sweep failed:', err));
  }, sweepIntervalMs).unref();
}

app.parseAllowedOrigins = parseAllowedOrigins;
app.createDbReadinessMiddleware = createDbReadinessMiddleware;

module.exports = app;
