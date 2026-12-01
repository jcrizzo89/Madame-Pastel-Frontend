/**
 * Property 1: Bug Condition (área C del backend).
 * **Validates: Requirements 2.4, 2.5, 2.6, 2.7, 2.10**
 */
process.env.JWT_SECRET = 'bug-condition-secret-for-tests-only';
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
const { preferenceCreate, paymentGet } = require('mercadopago');
const app = require('../server');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const User = require('../models/User');

const PRODUCT_ID = '507f1f77bcf86cd799439011';
const ADMIN_ID = '507f1f77bcf86cd799439099';
const ORDER_ID = '507f1f77bcf86cd799439022';
const adminToken = () => jwt.sign({ id: ADMIN_ID }, process.env.JWT_SECRET);

const seedReservedOrder = (overrides = {}) => {
  Product.insert({ _id: PRODUCT_ID, name: 'Torta Rogel', price: 10000, stock: 3, category: 'Tortas' });
  Inventory.insert({ product: PRODUCT_ID, initialStock: 5, currentStock: 3, pendingProduction: 2, reorderLevel: 5 });
  return Order.insert({
    _id: ORDER_ID,
    customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450' },
    products: [{ productId: PRODUCT_ID, name: 'Torta Rogel', price: 10000, quantity: 2 }],
    totalAmount: 20000,
    paymentMethod: 'mercadopago',
    pickupDate: new Date(Date.now() + 5 * 24 * 60 * 60 * 1000),
    ...overrides
  });
};

const stocks = () => ({
  product: Product.get(PRODUCT_ID).stock,
  inventory: Inventory.all()[0].currentStock,
  pendingProduction: Inventory.all()[0].pendingProduction
});

const notifyPayment = (status, { format = 'query' } = {}) => {
  paymentGet.mockResolvedValue({ id: '123', external_reference: ORDER_ID, status });
  return format === 'query'
    ? request(app).post('/api/payments/webhook?topic=payment&id=123')
    : request(app).post('/api/payments/webhook').send({ type: 'payment', data: { id: '123' } });
};

beforeEach(() => {
  [Order, Product, Inventory, User].forEach(model => model.reset());
  preferenceCreate.mockReset();
  paymentGet.mockReset();
  User.insert({ _id: ADMIN_ID, username: 'admin', role: 'admin', active: true });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Área C: ciclo de vida del pago', () => {
  it('devuelve el stock una sola vez cuando Mercado Pago rechaza el pago, aunque el webhook se repita', async () => {
    seedReservedOrder();

    await notifyPayment('rejected');
    const afterFirst = stocks();
    await notifyPayment('rejected');

    expect({ afterFirst, afterSecond: stocks(), status: Order.get(ORDER_ID).status }).toEqual({
      afterFirst: { product: 5, inventory: 5, pendingProduction: 0 },
      afterSecond: { product: 5, inventory: 5, pendingProduction: 0 },
      status: 'cancelled'
    });
  });

  it('procesa notificaciones con formato body.type y data.id', async () => {
    seedReservedOrder({ paymentStatus: 'pending' });

    await notifyPayment('approved', { format: 'body' });

    expect(paymentGet).toHaveBeenCalled();
    expect(Order.get(ORDER_ID)).toMatchObject({ paymentStatus: 'completed', status: 'confirmed' });
  });

  it('no reactiva un pedido cancelado cuando llega un pago aprobado', async () => {
    seedReservedOrder({ status: 'cancelled', stockReleased: true });

    await notifyPayment('approved');

    expect(Order.get(ORDER_ID).status).toBe('cancelled');
  });
});

describe('Área C: autorización y límite de frecuencia', () => {
  it('rechaza crear una preferencia de pago sin prueba de pertenencia y no pisa paymentDetails', async () => {
    seedReservedOrder({ paymentDetails: { preferenceId: 'original' } });
    preferenceCreate.mockResolvedValue({ id: 'attacker-pref', init_point: 'https://pay.example/attacker' });

    const res = await request(app).post('/api/payments/preference').send({ orderId: ORDER_ID });

    expect([401, 403]).toContain(res.status);
    expect(Order.get(ORDER_ID).paymentDetails).toEqual({ preferenceId: 'original' });
  });

  it('rechaza datos de transferencia sobre un pedido ya pagado sin token del pedido', async () => {
    seedReservedOrder({ paymentStatus: 'completed', status: 'confirmed', paymentMethod: 'mercadopago' });

    const res = await request(app)
      .post('/api/payments/transfer')
      .send({ orderId: ORDER_ID, transactionDetails: { reference: 'forged' } });

    expect([401, 403]).toContain(res.status);
    expect(Order.get(ORDER_ID)).toMatchObject({ paymentMethod: 'mercadopago', paymentStatus: 'completed' });
  });

  it('responde 429 a una ráfaga anónima de POST /api/orders desde la misma IP', async () => {
    const statuses = [];
    for (let attempt = 0; attempt < 300; attempt += 1) {
      const res = await request(app).post('/api/orders').send({});
      statuses.push(res.status);
    }

    expect(statuses).toContain(429);
  });
});

describe('Área C: cambios de estado de pedido', () => {
  const patchStatus = (status) => request(app)
    .patch(`/api/orders/${ORDER_ID}/status`)
    .set('Authorization', `Bearer ${adminToken()}`)
    .send({ status });

  it('rechaza un estado que no existe en el esquema', async () => {
    seedReservedOrder();

    const res = await patchStatus('enviado');

    expect(res.status).toBe(400);
    expect(Order.get(ORDER_ID).status).toBe('pending');
  });

  it('no permite salir de cancelled', async () => {
    seedReservedOrder({ status: 'cancelled', stockReleased: true });

    const res = await patchStatus('confirmed');

    expect(res.status).toBe(400);
    expect(Order.get(ORDER_ID).status).toBe('cancelled');
  });

  it('devuelve el stock al cancelar por la ruta de estado', async () => {
    seedReservedOrder();

    await patchStatus('cancelled');

    expect(stocks()).toEqual({ product: 5, inventory: 5, pendingProduction: 0 });
  });

  it('descuenta pendingProduction una sola vez cuando delivered se repite', async () => {
    seedReservedOrder({ status: 'ready' });

    await patchStatus('delivered');
    const afterFirst = stocks().pendingProduction;
    await patchStatus('delivered');

    expect({ afterFirst, afterSecond: stocks().pendingProduction }).toEqual({ afterFirst: 0, afterSecond: 0 });
  });
});
