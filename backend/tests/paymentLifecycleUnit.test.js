process.env.JWT_SECRET = 'payment-lifecycle-unit-secret';
process.env.MERCADO_PAGO_ACCESS_TOKEN = 'TEST-token';
process.env.BACKEND_URL = 'https://api.example.test';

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
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product'));
jest.mock('../models/Inventory', () => require('./helpers/inMemoryModels').createModel('Inventory'));
jest.mock('../models/User', () => require('./helpers/inMemoryModels').createModel('User'));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const { preferenceCreate } = require('mercadopago');
const app = require('../server');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const User = require('../models/User');
const {
  expireStaleOrders,
  generateOrderToken,
  hashOrderToken
} = require('../services/orderDomain');

const PRODUCT_ID = '507f1f77bcf86cd799439011';
const ADMIN_ID = '507f1f77bcf86cd799439099';
const ORDER_ID = '507f1f77bcf86cd799439022';
const adminToken = () => jwt.sign({ id: ADMIN_ID }, process.env.JWT_SECRET);

const seedProduct = (stock = 3, pendingProduction = 2) => {
  Product.insert({ _id: PRODUCT_ID, name: 'Torta Rogel', price: 10000, stock, category: 'Tortas' });
  Inventory.insert({ product: PRODUCT_ID, initialStock: 5, currentStock: stock, pendingProduction, reorderLevel: 5 });
};

const seedOrder = (id, overrides = {}) => {
  const token = generateOrderToken();
  const order = Order.insert({
    _id: id,
    customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450' },
    products: [{ productId: PRODUCT_ID, name: 'Torta Rogel', price: 10000, quantity: 2 }],
    totalAmount: 20000,
    paymentMethod: 'mercadopago',
    pickupDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
    orderTokenHash: hashOrderToken(token),
    ...overrides
  });
  return { order, token };
};

beforeEach(() => {
  [Order, Product, Inventory, User].forEach(model => model.reset());
  preferenceCreate.mockReset();
  User.insert({ _id: ADMIN_ID, username: 'admin', role: 'admin', active: true });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('expireStaleOrders (1.4)', () => {
  it('cancela pedidos pending vencidos, devuelve stock una sola vez y respeta los no vencidos o sin expiresAt', async () => {
    seedProduct(3, 8);
    const now = new Date('2026-12-01T12:00:00Z');
    const past = new Date(now.getTime() - 60 * 1000);
    const future = new Date(now.getTime() + 60 * 60 * 1000);

    seedOrder('507f1f77bcf86cd799439001', { expiresAt: past });
    seedOrder('507f1f77bcf86cd799439002', { expiresAt: future });
    seedOrder('507f1f77bcf86cd799439003', { expiresAt: undefined });
    seedOrder('507f1f77bcf86cd799439004', { expiresAt: past, status: 'confirmed', paymentStatus: 'completed' });

    const firstCount = await expireStaleOrders(now);
    const secondCount = await expireStaleOrders(now);

    expect(firstCount).toBe(1);
    expect(secondCount).toBe(0);
    expect(Order.get('507f1f77bcf86cd799439001')).toMatchObject({ status: 'cancelled', stockReleased: true });
    expect(Order.get('507f1f77bcf86cd799439002').status).toBe('pending');
    expect(Order.get('507f1f77bcf86cd799439003').status).toBe('pending');
    expect(Order.get('507f1f77bcf86cd799439004').status).toBe('confirmed');
    expect(Product.get(PRODUCT_ID).stock).toBe(5);
    expect(Inventory.all()[0]).toMatchObject({ currentStock: 5, pendingProduction: 6 });
  });
});

describe('X-Order-Token y estados cerrados en pagos (1.6)', () => {
  it('permite crear preferencia y datos de transferencia con el X-Order-Token válido', async () => {
    seedProduct();
    const { token } = seedOrder(ORDER_ID);
    preferenceCreate.mockResolvedValue({ id: 'pref-1', init_point: 'https://mp.example/init' });

    const prefRes = await request(app)
      .post('/api/payments/preference')
      .set('X-Order-Token', token)
      .send({ orderId: ORDER_ID });

    expect(prefRes.status).toBe(200);
    expect(prefRes.body).toEqual({ preferenceId: 'pref-1', initPoint: 'https://mp.example/init' });

    const transferRes = await request(app)
      .post('/api/payments/transfer')
      .set('X-Order-Token', token)
      .send({ orderId: ORDER_ID, transactionDetails: { reference: 'tx-1' } });

    expect(transferRes.status).toBe(200);
    expect(Order.get(ORDER_ID).paymentMethod).toBe('transfer');
  });

  it('responde 401 sin token, 403 con token incorrecto y 409 en pedido pagado o cancelado', async () => {
    seedProduct();
    const { token } = seedOrder(ORDER_ID);

    const missing = await request(app).post('/api/payments/preference').send({ orderId: ORDER_ID });
    const wrong = await request(app)
      .post('/api/payments/preference')
      .set('X-Order-Token', 'wrong-token')
      .send({ orderId: ORDER_ID });

    Order.get(ORDER_ID).paymentStatus = 'completed';
    const paid = await request(app)
      .post('/api/payments/transfer')
      .set('X-Order-Token', token)
      .send({ orderId: ORDER_ID, transactionDetails: {} });

    Order.get(ORDER_ID).paymentStatus = 'pending';
    Order.get(ORDER_ID).status = 'cancelled';
    const cancelled = await request(app)
      .post('/api/payments/preference')
      .set('X-Order-Token', token)
      .send({ orderId: ORDER_ID });

    expect([missing.status, wrong.status, paid.status, cancelled.status]).toEqual([401, 403, 409, 409]);
  });

  it('confirmTransferPayment rechaza pedidos cancelados o cerrados con 409', async () => {
    seedOrder(ORDER_ID, { paymentMethod: 'transfer', status: 'cancelled' });

    const res = await request(app)
      .patch(`/api/payments/transfer/confirm/${ORDER_ID}`)
      .set('Authorization', `Bearer ${adminToken()}`);

    expect(res.status).toBe(409);
  });
});

describe('updatePaymentStatus (1.10)', () => {
  it('rechaza un paymentStatus fuera del esquema con 400', async () => {
    seedOrder(ORDER_ID);

    const res = await request(app)
      .patch(`/api/orders/${ORDER_ID}/payment`)
      .set('Authorization', `Bearer ${adminToken()}`)
      .send({ paymentStatus: 'paid' });

    expect(res.status).toBe(400);
    expect(Order.get(ORDER_ID).paymentStatus).toBe('pending');
  });
});
