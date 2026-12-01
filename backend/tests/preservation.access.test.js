/**
 * Property 2: Preservation (acceso, login, salud, pagos aprobados, configuración y caché).
 * **Validates: Requirements 3.3, 3.5, 3.8, 3.9, 3.10, 3.11**
 */
const fc = require('fast-check');

process.env.JWT_SECRET = 'preservation-secret-for-tests-only';
process.env.MERCADO_PAGO_ACCESS_TOKEN = 'TEST-token';
process.env.BACKEND_URL = 'https://api.example.test';

jest.mock('mercadopago', () => {
  const paymentGet = jest.fn();
  return {
    MercadoPagoConfig: jest.fn(),
    Preference: jest.fn(() => ({ create: jest.fn() })),
    Payment: jest.fn(() => ({ get: paymentGet })),
    paymentGet
  };
});
jest.mock('../services/emailService', () => ({}));
jest.mock('../models/Order', () => {
  const { createModel, ORDER_ENUMS } = require('./helpers/inMemoryModels');
  return createModel('Order', {
    enums: ORDER_ENUMS,
    defaults: () => ({ status: 'pending', paymentStatus: 'pending', stockReleased: false })
  });
});
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product'));
jest.mock('../models/Inventory', () => require('./helpers/inMemoryModels').createModel('Inventory'));
jest.mock('../models/User', () => require('./helpers/inMemoryModels').createModel('User'));
jest.mock('../models/Configuration', () => require('./helpers/inMemoryModels').createModel('Configuration'));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const mongoose = require('mongoose');
const { paymentGet } = require('mercadopago');
const app = require('../server');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const User = require('../models/User');
const Configuration = require('../models/Configuration');
const { loginAdmin } = require('../controllers/authController');
const { clearCache } = require('../middleware/cacheMiddleware');
const { getJwtSecret } = require('../config/authConfig');
const { getMongoUri } = require('../config/databaseConfig');
const { makeRequest, makeResponse } = require('./helpers/inMemoryModels');

const DAY_MS = 24 * 60 * 60 * 1000;
const ID = '507f1f77bcf86cd799439011';
const ORDER_ID = '507f1f77bcf86cd799439022';
const USERS = {
  superadmin: '507f1f77bcf86cd799439091',
  admin: '507f1f77bcf86cd799439092',
  staff: '507f1f77bcf86cd799439093'
};
const tokenFor = (role) => jwt.sign({ id: USERS[role], role }, process.env.JWT_SECRET, { expiresIn: '1d' });
const asRole = (call, role) => call.set('Authorization', `Bearer ${tokenFor(role)}`);

const send = (verb, path) => request(app)[verb](path.replace('ID', ID));

const seedOrder = (overrides = {}) => Order.insert({
  _id: ORDER_ID,
  customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450' },
  products: [{ productId: ID, name: 'Torta', price: 1000, quantity: 1 }],
  totalAmount: 1000,
  paymentMethod: 'transfer',
  pickupDate: new Date(Date.now() + 5 * DAY_MS),
  ...overrides
});

beforeEach(() => {
  [Order, Product, Inventory, User, Configuration].forEach(model => model.reset());
  Object.entries(USERS).forEach(([role, id]) => User.insert({ _id: id, username: role, email: `${role}@example.com`, role, active: true }));
  paymentGet.mockReset();
  clearCache();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Rutas administrativas sin token o sin rol (3.3)', () => {
  const adminRoutes = [
    ['post', '/api/products'],
    ['put', '/api/products/ID'],
    ['delete', '/api/products/ID'],
    ['patch', '/api/orders/ID/cancel'],
    ['patch', '/api/orders/ID/payment'],
    ['patch', '/api/payments/transfer/confirm/ID'],
    ['post', '/api/inventory/update'],
    ['post', '/api/inventory/restock'],
    ['post', '/api/inventory/sync-all'],
    ['post', '/api/notifications/send-promotion']
  ];
  const superadminRoutes = [
    ['post', '/api/auth/register'],
    ['get', '/api/users/all'],
    ['post', '/api/config'],
    ['delete', '/api/config/ID']
  ];
  const staffRoutes = [
    ['get', '/api/orders'],
    ['get', '/api/orders/ID'],
    ['patch', '/api/orders/ID/status']
  ];

  it.each([...adminRoutes, ...superadminRoutes, ...staffRoutes])('%s %s responde 401 sin token', async (verb, path) => {
    const res = await send(verb, path);

    expect(res.status).toBe(401);
  });

  it('responde 403 al personal en toda ruta de administrador o superadmin', async () => {
    const routes = [...adminRoutes, ...superadminRoutes];
    await fc.assert(
      fc.asyncProperty(fc.constantFrom(...routes), async ([verb, path]) => {
        const res = await asRole(send(verb, path), 'staff');

        expect(res.status).toBe(403);
      }),
      { numRuns: routes.length }
    );
  });

  it.each(superadminRoutes)('%s %s responde 403 a un administrador común', async (verb, path) => {
    const res = await asRole(send(verb, path), 'admin');

    expect(res.status).toBe(403);
  });

  it.each(staffRoutes)('%s %s no responde 401 ni 403 al personal', async (verb, path) => {
    const res = await asRole(send(verb, path), 'staff');

    expect([401, 403]).not.toContain(res.status);
  });
});

describe('Inicio de sesión de administrador (3.8)', () => {
  const insertLoginUser = async ({ role, active = true }) => {
    const password = 'a-long-valid-password';
    const hash = await bcrypt.hash(password, 4);
    return User.insert({
      username: 'owner',
      email: 'owner@example.com',
      password: hash,
      role,
      active,
      comparePassword: (candidate) => bcrypt.compare(candidate, hash)
    });
  };

  it('devuelve un token de 1 día con id y rol para credenciales válidas, sin exponer la contraseña', async () => {
    const roles = ['superadmin', 'admin', 'staff'];
    for (const role of roles) {
      User.reset();
      const user = await insertLoginUser({ role });
      const res = makeResponse();

      await loginAdmin(makeRequest({ body: { email: 'owner@example.com', password: 'a-long-valid-password' } }), res);

      const payload = jwt.verify(res.body.token, process.env.JWT_SECRET);
      expect(payload.exp - payload.iat).toBe(24 * 60 * 60);
      expect(payload).toMatchObject({ id: String(user._id), role });
      expect(res.body).toMatchObject({ username: 'owner', email: 'owner@example.com', role });
      expect(res.body).not.toHaveProperty('password');
    }
  });

  it('rechaza con 401 una contraseña incorrecta, un usuario inactivo y un correo desconocido', async () => {
    await insertLoginUser({ role: 'admin', active: false });
    const inactive = makeResponse();
    await loginAdmin(makeRequest({ body: { email: 'owner@example.com', password: 'a-long-valid-password' } }), inactive);

    User.reset();
    await insertLoginUser({ role: 'admin' });
    const wrongPassword = makeResponse();
    await loginAdmin(makeRequest({ body: { email: 'owner@example.com', password: 'incorrect-password' } }), wrongPassword);
    const unknown = makeResponse();
    await loginAdmin(makeRequest({ body: { email: 'nobody@example.com', password: 'a-long-valid-password' } }), unknown);

    expect([inactive.statusCode, wrongPassword.statusCode, unknown.statusCode]).toEqual([401, 401, 401]);
  });
});

describe('Salud y configuración obligatoria (3.9)', () => {
  it.each([
    [1, 200, 'ok', 'connected'],
    [0, 503, 'unavailable', 'disconnected']
  ])('/health con readyState %i responde %i', async (readyState, status, label, database) => {
    Object.defineProperty(mongoose.connection, 'readyState', { value: readyState, configurable: true });

    const res = await request(app).get('/health');
    delete mongoose.connection.readyState;

    expect(res.status).toBe(status);
    expect(res.body).toMatchObject({ status: label, database });
  });

  it('JWT_SECRET y MONGODB_URI no tienen valor de respaldo', () => {
    const saved = { jwt: process.env.JWT_SECRET, mongo: process.env.MONGODB_URI };
    delete process.env.JWT_SECRET;
    delete process.env.MONGODB_URI;
    try {
      expect(() => getJwtSecret()).toThrow();
      expect(() => getMongoUri()).toThrow();
    } finally {
      process.env.JWT_SECRET = saved.jwt;
      if (saved.mongo !== undefined) process.env.MONGODB_URI = saved.mongo;
    }
  });
});

describe('Pagos aprobados sobre pedidos vigentes (3.10)', () => {
  it('confirmar una transferencia como administrador deja pago completed y pedido confirmed', async () => {
    seedOrder({ paymentMethod: 'transfer' });

    const res = await asRole(request(app).patch(`/api/payments/transfer/confirm/${ORDER_ID}`), 'admin');

    expect(res.status).toBe(200);
    expect(Order.get(ORDER_ID)).toMatchObject({ paymentStatus: 'completed', status: 'confirmed' });
  });

  it('una notificación aprobada de Mercado Pago deja pago completed y pedido confirmed', async () => {
    seedOrder({ paymentMethod: 'mercadopago' });
    paymentGet.mockResolvedValue({ id: '123', external_reference: ORDER_ID, status: 'approved' });

    const res = await request(app).post('/api/payments/webhook?topic=payment&id=123');

    expect(res.status).toBe(200);
    expect(Order.get(ORDER_ID)).toMatchObject({ paymentStatus: 'completed', status: 'confirmed' });
  });
});

describe('Configuración pública (3.11)', () => {
  it('crea la configuración por defecto si no existe y la devuelve sin autenticación', async () => {
    const res = await request(app).get('/api/config');

    expect(res.status).toBe(200);
    expect(res.body.isDefault).toBe(true);
    expect(Configuration.all()).toHaveLength(1);
  });

  it('devuelve la configuración activa existente sin crear otra', async () => {
    const existing = Configuration.insert({ isDefault: true, siteName: 'Madame Pastel' });

    const res = await request(app).get('/api/config');

    expect(res.status).toBe(200);
    expect(res.body._id).toBe(String(existing._id));
    expect(Configuration.all()).toHaveLength(1);
  });
});

describe('Catálogo, promociones y caché de servidor (3.5)', () => {
  const seedCatalog = () => {
    const now = Date.now();
    const base = { price: 1000, stock: 3, category: 'Tortas', discountPercentage: 20 };
    Product.insert({ ...base, _id: 'regular', name: 'Regular', isPromotion: true, seasonalPromotion: false });
    Product.insert({ ...base, _id: 'active', name: 'Vigente', seasonalPromotion: true, promotionStartDate: new Date(now - DAY_MS), promotionEndDate: new Date(now + DAY_MS) });
    Product.insert({ ...base, _id: 'plain', name: 'Sin promoción', discountPercentage: 0 });
  };

  it('el listado conserva precios y descuentos, y el detalle devuelve el producto o 404', async () => {
    seedCatalog();

    const list = await request(app).get('/api/products');
    const detail = await request(app).get('/api/products/regular');
    const missing = await request(app).get('/api/products/absent');

    expect(list.body.map(product => [product._id, product.price, product.discountPercentage])).toEqual([
      ['regular', 1000, 20], ['active', 1000, 20], ['plain', 1000, 0]
    ]);
    expect(detail.body).toMatchObject({ _id: 'regular', price: 1000 });
    expect(missing.status).toBe(404);
  });

  it('las promociones vigentes con stock aparecen en /promotions', async () => {
    seedCatalog();

    const res = await request(app).get('/api/products/promotions');

    expect(res.body.map(product => product._id)).toEqual(expect.arrayContaining(['regular', 'active']));
    expect(res.body.map(product => product._id)).not.toContain('plain');
  });

  it('sirve el segundo pedido de lectura desde la caché y vuelve a leer tras invalidarla', async () => {
    seedCatalog();
    Product.find.mockClear();

    await request(app).get('/api/products');
    await request(app).get('/api/products');
    const readsWhileCached = Product.find.mock.calls.length;
    clearCache(['/api/products']);
    await request(app).get('/api/products');

    expect([readsWhileCached, Product.find.mock.calls.length]).toEqual([1, 2]);
  });

  it('crear un producto como administrador invalida la caché del listado', async () => {
    seedCatalog();
    await request(app).get('/api/products');

    const created = await asRole(request(app).post('/api/products'), 'admin')
      .send({ name: 'Nueva', description: 'Rica', price: 2500, stock: 4, category: 'Tortas' });
    const list = await request(app).get('/api/products');

    expect(created.status).toBe(201);
    expect(list.body.map(product => product.name)).toContain('Nueva');
    expect(Inventory.all()[0]).toMatchObject({ initialStock: 4, currentStock: 4 });
  });

  it('vender un producto invalida la caché del listado', async () => {
    Product.insert({ _id: ID, name: 'Vendible', price: 500, stock: 4, category: 'Tortas' });
    const date = new Date(Date.now() + 5 * DAY_MS).toISOString();
    const before = await request(app).get('/api/products');

    const sale = await request(app).post('/api/orders').send({
      customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450' },
      products: [{ productId: ID, quantity: 1 }],
      paymentMethod: 'transfer',
      pickupDate: date,
      deliveryDate: date,
      deliveryTime: '10:00'
    });
    const after = await request(app).get('/api/products');

    expect(sale.status).toBe(201);
    expect([before.body[0].stock, after.body[0].stock]).toEqual([4, 3]);
  });
});
