process.env.JWT_SECRET = 'integration-flows-secret';
process.env.MERCADO_PAGO_ACCESS_TOKEN = 'TEST-mp-token';
process.env.BACKEND_URL = 'https://api.example.test';
process.env.FRONTEND_URL = 'https://shop.example.test';

jest.mock('mercadopago', () => {
  const preferenceCreate = jest.fn();
  const paymentGet = jest.fn();
  return {
    MercadoPagoConfig: jest.fn(),
    Preference: jest.fn(() => ({ create: preferenceCreate })),
    Payment: jest.fn(() => ({ get: paymentGet })),
    preferenceCreate,
    paymentGet
  };
});
jest.mock('../models/Order', () => {
  const { createModel, ORDER_ENUMS } = require('./helpers/inMemoryModels');
  return createModel('Order', {
    enums: ORDER_ENUMS,
    defaults: () => ({ status: 'pending', paymentStatus: 'pending', stockReleased: false })
  });
});
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product', { castIds: true }));
jest.mock('../models/Inventory', () => require('./helpers/inMemoryModels').createModel('Inventory'));
jest.mock('../models/User', () => require('./helpers/inMemoryModels').createModel('User'));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { preferenceCreate, paymentGet } = require('mercadopago');
const app = require('../server');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const User = require('../models/User');
const { clearCache } = require('../middleware/cacheMiddleware');
const { expireStaleOrders } = require('../services/orderDomain');

const DAY_MS = 24 * 60 * 60 * 1000;
const PRODUCT_ID = '507f1f77bcf86cd799439011';
const ADMIN_ID = '507f1f77bcf86cd799439099';
const asAdmin = (test) => test.set('Authorization', `Bearer ${jwt.sign({ id: ADMIN_ID }, process.env.JWT_SECRET)}`);

const seedCatalog = (stock = 5, pendingProduction = 0) => {
  Product.insert({
    _id: PRODUCT_ID,
    name: 'Torta Rogel',
    description: 'Clásica',
    price: 10000,
    stock,
    category: 'Tortas',
    isPromotion: true,
    discountPercentage: 20
  });
  Inventory.insert({
    product: PRODUCT_ID,
    initialStock: stock,
    currentStock: stock,
    pendingProduction,
    reorderLevel: 2
  });
};

const validOrderBody = (overrides = {}) => {
  const deliveryDate = new Date(Date.now() + 5 * DAY_MS).toISOString().slice(0, 10);
  return {
    customer: { name: 'Ana Pérez', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450, Mar del Plata' },
    products: [{ productId: PRODUCT_ID, quantity: 2 }],
    paymentMethod: 'mercadopago',
    deliveryDate,
    deliveryTime: '11:30',
    pickupDate: deliveryDate,
    ...overrides
  };
};

beforeEach(() => {
  [Order, Product, Inventory, User].forEach(model => model.reset());
  preferenceCreate.mockReset();
  paymentGet.mockReset();
  clearCache();
  User.insert({ _id: ADMIN_ID, username: 'admin', role: 'admin', active: true });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Flujos de integración de punta a punta', () => {
  it('completa una compra con Mercado Pago simulado desde el pedido hasta la consulta pública de estado', async () => {
    seedCatalog(5);
    preferenceCreate.mockResolvedValue({ id: 'pref-123', init_point: 'https://mp.example/checkout' });

    const createRes = await request(app).post('/api/orders').send(validOrderBody());
    expect(createRes.status).toBe(201);
    expect(createRes.body.totalAmount).toBe(16000);
    expect(createRes.body.initPoint).toBe('https://mp.example/checkout');
    expect(createRes.body.orderToken).toBeTruthy();

    const orderId = createRes.body._id;
    const orderToken = createRes.body.orderToken;

    paymentGet.mockResolvedValue({ id: 'pay-999', external_reference: orderId, status: 'approved' });
    const webhookRes = await request(app)
      .post('/api/payments/webhook')
      .send({ type: 'payment', data: { id: 'pay-999' } });
    expect(webhookRes.status).toBe(200);

    const statusRes = await request(app)
      .get(`/api/payments/status/${orderId}`)
      .set('X-Order-Token', orderToken);

    expect(statusRes.status).toBe(200);
    expect(statusRes.body).toMatchObject({
      _id: orderId,
      status: 'confirmed',
      paymentStatus: 'completed',
      paymentMethod: 'mercadopago'
    });
  });

  it('revierte pedido y stock ante falla de preferencia sin acumular pedidos en reintentos', async () => {
    seedCatalog(5);
    preferenceCreate.mockRejectedValue(new Error('MP timeout'));

    for (let i = 0; i < 3; i += 1) {
      const res = await request(app).post('/api/orders').send(validOrderBody());
      expect(res.status).toBe(503);
      expect(res.body.code).toBe('payment_unavailable');
    }

    expect(Order.all()).toHaveLength(0);
    expect(Product.get(PRODUCT_ID).stock).toBe(5);
    expect(Inventory.all()[0]).toMatchObject({ currentStock: 5, pendingProduction: 0 });
  });

  it('vence pedidos pendientes impagos y devuelve el stock una sola vez', async () => {
    seedCatalog(5);
    preferenceCreate.mockResolvedValue({ id: 'pref-123', init_point: 'https://mp.example/checkout' });

    const createRes = await request(app).post('/api/orders').send(validOrderBody());
    expect(createRes.status).toBe(201);
    expect(Product.get(PRODUCT_ID).stock).toBe(3);

    const afterExpiry = new Date(Date.now() + 24 * 60 * 60 * 1000);
    const expired = await expireStaleOrders(afterExpiry);

    expect(expired).toBe(1);
    expect(Order.get(createRes.body._id).status).toBe('cancelled');
    expect(Product.get(PRODUCT_ID).stock).toBe(5);
    expect(Inventory.all()[0]).toMatchObject({ currentStock: 5, pendingProduction: 0 });
  });

  it('ejecuta el flujo administrativo completo: recientes, cambio de estado, reposición y ventas por categoría', async () => {
    seedCatalog(5);
    preferenceCreate.mockResolvedValue({ id: 'pref-123', init_point: 'https://mp.example/checkout' });

    const createRes = await request(app).post('/api/orders').send(validOrderBody());
    const orderId = createRes.body._id;
    Order.get(orderId).paymentStatus = 'completed';
    Order.get(orderId).status = 'confirmed';

    const recentRes = await asAdmin(request(app).get('/api/orders/recent?limit=5'));
    expect(recentRes.status).toBe(200);
    expect(recentRes.body).toHaveLength(1);

    for (const nextStatus of ['preparing', 'ready', 'delivered']) {
      const patchRes = await asAdmin(request(app).patch(`/api/orders/${orderId}/status`)).send({ status: nextStatus });
      expect(patchRes.status).toBe(200);
    }
    expect(Inventory.all()[0].pendingProduction).toBe(0);

    const restockRes = await asAdmin(request(app).post('/api/inventory/restock')).send({
      productId: PRODUCT_ID,
      quantity: '4'
    });
    expect(restockRes.status).toBe(200);
    expect(Product.get(PRODUCT_ID).stock).toBe(7);

    const salesRes = await asAdmin(request(app).get('/api/orders/reports/sales-by-category'));
    expect(salesRes.status).toBe(200);
    expect(salesRes.body).toEqual([{ category: 'Tortas', totalQuantity: 2, totalRevenue: 16000, orderCount: 1 }]);
  });
});
