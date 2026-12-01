/**
 * Property 1: Bug Condition (área F del backend).
 * **Validates: Requirements 2.22, 2.23, 2.24, 2.25**
 */
process.env.JWT_SECRET = 'bug-condition-secret-for-tests-only';

jest.mock('mercadopago', () => ({
  MercadoPagoConfig: jest.fn(),
  Preference: jest.fn(() => ({ create: jest.fn() })),
  Payment: jest.fn(() => ({ get: jest.fn() }))
}));
jest.mock('../models/Order', () => {
  const { createModel, ORDER_ENUMS } = require('./helpers/inMemoryModels');
  return createModel('Order', { enums: ORDER_ENUMS, castIds: true });
});
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product', { castIds: true }));
jest.mock('../models/Inventory', () => require('./helpers/inMemoryModels').createModel('Inventory'));
jest.mock('../models/User', () => require('./helpers/inMemoryModels').createModel('User'));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../server');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const User = require('../models/User');
const userRoutes = require('../routes/userRoutes');
const { createOrder } = require('../controllers/orderController');
const { makeRequest, makeResponse } = require('./helpers/inMemoryModels');

const PRODUCT_ID = '507f1f77bcf86cd799439011';
const SECOND_PRODUCT_ID = '507f1f77bcf86cd799439012';
const ADMIN_ID = '507f1f77bcf86cd799439099';
const asAdmin = (test) => test.set('Authorization', `Bearer ${jwt.sign({ id: ADMIN_ID }, process.env.JWT_SECRET)}`);

const seedInventory = (overrides = {}) => {
  Product.insert({ _id: PRODUCT_ID, name: 'Torta', price: 1000, stock: 10, category: 'Tortas' });
  return Inventory.insert({
    product: PRODUCT_ID,
    initialStock: 10,
    currentStock: 10,
    pendingProduction: 0,
    reorderLevel: 5,
    ...overrides
  });
};

beforeEach(() => {
  [Order, Product, Inventory, User].forEach(model => model.reset());
  User.insert({ _id: ADMIN_ID, username: 'admin', role: 'admin', active: true });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Área F: lectura de inventario autenticada', () => {
  it.each([
    '/api/inventory',
    '/api/inventory/low',
    '/api/inventory/pending-production',
    `/api/inventory/product/${PRODUCT_ID}`
  ])('GET %s sin token responde 401 o 403', async (path) => {
    seedInventory();

    const res = await request(app).get(path);

    expect([401, 403]).toContain(res.status);
  });
});

describe('Área F: validación numérica del inventario', () => {
  it('guarda reorderLevel e initialStock en 0 cuando el administrador los envía', async () => {
    const inventory = seedInventory();

    await asAdmin(request(app).post('/api/inventory/update')).send({
      productId: PRODUCT_ID,
      reorderLevel: 0,
      initialStock: 0
    });

    expect({ reorderLevel: inventory.reorderLevel, initialStock: inventory.initialStock }).toEqual({
      reorderLevel: 0,
      initialStock: 0
    });
  });

  it('suma numéricamente cuando quantity llega como texto, o lo rechaza', async () => {
    const inventory = seedInventory();

    await asAdmin(request(app).post('/api/inventory/restock')).send({ productId: PRODUCT_ID, quantity: '5' });

    expect([10, 15]).toContain(inventory.currentStock);
  });

  it('rechaza un currentStock negativo con 400', async () => {
    const inventory = seedInventory();

    const res = await asAdmin(request(app).post('/api/inventory/update')).send({
      productId: PRODUCT_ID,
      currentStock: -3
    });

    expect(res.status).toBe(400);
    expect(inventory.currentStock).toBe(10);
  });
});

describe('Área F: consistencia entre pedido e inventario', () => {
  it('revierte el pedido y el inventario ya descontado si falla la actualización de otro producto', async () => {
    const firstInventory = seedInventory({ currentStock: 5, initialStock: 5 });
    Product.get(PRODUCT_ID).stock = 5;
    Product.insert({ _id: SECOND_PRODUCT_ID, name: 'Alfajores', price: 500, stock: 5, category: 'Dulces' });
    const secondInventory = Inventory.insert({
      product: SECOND_PRODUCT_ID, initialStock: 5, currentStock: 5, pendingProduction: 0, reorderLevel: 5
    });
    Object.defineProperty(secondInventory, 'save', {
      configurable: true,
      value: jest.fn().mockRejectedValue(new Error('inventory write failed'))
    });
    const deliveryDate = new Date(Date.now() + 5 * 24 * 60 * 60 * 1000).toISOString();

    const res = makeResponse();
    await createOrder(makeRequest({
      body: {
        customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450' },
        products: [{ productId: PRODUCT_ID, quantity: 1 }, { productId: SECOND_PRODUCT_ID, quantity: 1 }],
        paymentMethod: 'transfer',
        pickupDate: deliveryDate,
        deliveryDate,
        deliveryTime: '10:00'
      }
    }), res);

    expect(res.statusCode).toBeGreaterThanOrEqual(400);
    expect(Order.all()).toHaveLength(0);
    expect(Product.get(PRODUCT_ID).stock).toBe(5);
    expect({ currentStock: firstInventory.currentStock, pendingProduction: firstInventory.pendingProduction })
      .toEqual({ currentStock: 5, pendingProduction: 0 });
  });
});

describe('Área F: errores y entradas inválidas', () => {
  it('responde 400 o 404 ante un ID de producto mal formado', async () => {
    const res = await request(app).get('/api/products/not-an-object-id');

    expect([400, 404]).toContain(res.status);
  });

  it('responde 400 o 404 ante un ID de pedido mal formado', async () => {
    const res = await asAdmin(request(app).get('/api/orders/not-an-object-id'));

    expect([400, 404]).toContain(res.status);
  });

  it.each([
    ['GET /api/products', () => { Product.find.mockImplementationOnce(() => { throw new Error('internal-detail mongodb://user:pass@host'); }); return request(app).get('/api/products'); }],
    ['GET /api/orders', () => { Order.find.mockImplementationOnce(() => { throw new Error('internal-detail mongodb://user:pass@host'); }); return asAdmin(request(app).get('/api/orders')); }]
  ])('%s no expone error.message en un 500', async (_label, send) => {
    const res = await send();

    expect(res.status).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('internal-detail');
  });
});

describe('Área D (backend): pedidos recientes del panel', () => {
  it('GET /api/orders/recent responde 200 con un listado para personal o administrador', async () => {
    const res = await asAdmin(request(app).get('/api/orders/recent?limit=5'));

    expect(res.status).toBe(200);
    expect(Array.isArray(res.body)).toBe(true);
  });
});

describe('Área F: perfil de usuario', () => {
  it('GET /api/users/profile devuelve username', () => {
    const layer = userRoutes.stack.find(item => item.route?.path === '/profile' && item.route.methods.get);
    const handler = layer.route.stack[layer.route.stack.length - 1].handle;
    const res = makeResponse();

    handler({ user: { _id: ADMIN_ID, username: 'admin', email: 'admin@example.com', role: 'admin' } }, res);

    expect(res.body).toMatchObject({ username: 'admin' });
  });
});
