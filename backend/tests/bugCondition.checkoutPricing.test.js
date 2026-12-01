/**
 * Property 1: Bug Condition (áreas A y B del backend).
 * **Validates: Requirements 2.1, 2.2, 2.9, 2.18**
 */
const fc = require('fast-check');

jest.mock('mercadopago', () => {
  const preferenceCreate = jest.fn();
  return {
    MercadoPagoConfig: jest.fn(),
    Preference: jest.fn(() => ({ create: preferenceCreate })),
    Payment: jest.fn(() => ({ get: jest.fn() })),
    preferenceCreate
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

const { preferenceCreate } = require('mercadopago');
const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const { createOrder } = require('../controllers/orderController');
const { getPromotions } = require('../controllers/productController');
const { makeRequest, makeResponse } = require('./helpers/inMemoryModels');

const DAY_MS = 24 * 60 * 60 * 1000;
const PRODUCT_ID = '507f1f77bcf86cd799439011';

const seedProduct = (overrides = {}) => {
  const product = Product.insert({
    _id: PRODUCT_ID,
    name: 'Torta Rogel',
    price: 10000,
    stock: 5,
    category: 'Tortas',
    isPromotion: false,
    discountPercentage: 0,
    seasonalPromotion: false,
    ...overrides
  });
  Inventory.insert({ product: PRODUCT_ID, initialStock: product.stock, currentStock: product.stock, pendingProduction: 0, reorderLevel: 5 });
  return product;
};

const orderRequest = (overrides = {}) => {
  const deliveryDate = new Date(Date.now() + 5 * DAY_MS).toISOString();
  return makeRequest({
    body: {
      customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450, Mar del Plata' },
      products: [{ productId: PRODUCT_ID, quantity: 2 }],
      paymentMethod: 'transfer',
      pickupDate: deliveryDate,
      deliveryDate,
      deliveryTime: '10:00',
      ...overrides
    }
  });
};

const resetStores = () => {
  Order.reset();
  Product.reset();
  Inventory.reset();
  preferenceCreate.mockReset();
};

describe('Área A: checkout con Mercado Pago y datos de entrega', () => {
  const originalToken = process.env.MERCADO_PAGO_ACCESS_TOKEN;

  beforeEach(resetStores);
  afterAll(() => {
    if (originalToken === undefined) delete process.env.MERCADO_PAGO_ACCESS_TOKEN;
    else process.env.MERCADO_PAGO_ACCESS_TOKEN = originalToken;
  });

  it('no deja pedidos ni stock reservado cuando la preferencia de pago falla, aun con reintentos', async () => {
    delete process.env.MERCADO_PAGO_ACCESS_TOKEN;
    preferenceCreate.mockRejectedValue(new Error('Mercado Pago unavailable'));
    seedProduct();

    const responses = [];
    for (let attempt = 0; attempt < 3; attempt += 1) {
      const res = makeResponse();
      await createOrder(orderRequest({ paymentMethod: 'mercadopago' }), res);
      responses.push(res.statusCode);
    }

    expect({
      persistedOrders: Order.all().length,
      productStock: Product.get(PRODUCT_ID).stock,
      inventoryStock: Inventory.all()[0].currentStock
    }).toEqual({ persistedOrders: 0, productStock: 5, inventoryStock: 5 });
    expect(responses.every(code => code >= 400)).toBe(true);
  });

  it.each([
    ['una fecha pasada', -1 * DAY_MS],
    ['una fecha con menos de 72 hs de anticipación', 24 * 60 * 60 * 1000]
  ])('rechaza %s sin guardar el pedido', async (_label, offsetMs) => {
    seedProduct();
    const date = new Date(Date.now() + offsetMs).toISOString();
    const res = makeResponse();

    await createOrder(orderRequest({ pickupDate: date, deliveryDate: date }), res);

    expect(res.statusCode).toBe(400);
    expect(Order.all()).toHaveLength(0);
    expect(Product.get(PRODUCT_ID).stock).toBe(5);
  });

  it('guarda el horario y arma la dirección sin "(CP: )" vacío', async () => {
    seedProduct();
    const res = makeResponse();

    await createOrder(orderRequest({ deliveryTime: '10:30' }), res);

    const saved = Order.all()[0];
    expect(JSON.stringify(saved)).toContain('10:30');
    expect(saved.customer.address).not.toMatch(/\(CP:\s*\)/);
  });
});

describe('Área B: precio de promoción y vigencia', () => {
  beforeEach(resetStores);

  it('cobra en el servidor el precio con descuento de una promoción vigente', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.integer({ min: 10, max: 1000 }).map(units => units * 100),
        fc.integer({ min: 1, max: 18 }).map(step => step * 5),
        fc.integer({ min: 1, max: 5 }),
        fc.boolean(),
        async (price, discountPercentage, quantity, seasonal) => {
          resetStores();
          const now = Date.now();
          seedProduct({
            price,
            stock: 10,
            discountPercentage,
            isPromotion: !seasonal,
            seasonalPromotion: seasonal,
            promotionStartDate: seasonal ? new Date(now - DAY_MS) : null,
            promotionEndDate: seasonal ? new Date(now + 10 * DAY_MS) : null
          });
          const res = makeResponse();

          await createOrder(orderRequest({ products: [{ productId: PRODUCT_ID, quantity }] }), res);

          const unitPrice = price * (1 - discountPercentage / 100);
          const saved = Order.all()[0];
          expect(saved).toBeDefined();
          expect(saved.products[0].price).toBe(unitPrice);
          expect(saved.totalAmount).toBe(unitPrice * quantity);
        }
      ),
      { numRuns: 25 }
    );
  });

  it('getPromotions excluye promociones estacionales vencidas o que aún no empezaron', async () => {
    const now = Date.now();
    const base = { price: 1000, stock: 3, category: 'Tortas', discountPercentage: 20 };
    Product.insert({ ...base, _id: 'regular', name: 'Regular', isPromotion: true, seasonalPromotion: false });
    Product.insert({ ...base, _id: 'active', name: 'Vigente', seasonalPromotion: true, promotionStartDate: new Date(now - DAY_MS), promotionEndDate: new Date(now + DAY_MS) });
    Product.insert({ ...base, _id: 'expired', name: 'Vencida', seasonalPromotion: true, promotionStartDate: new Date(now - 10 * DAY_MS), promotionEndDate: new Date(now - DAY_MS) });
    Product.insert({ ...base, _id: 'future', name: 'Futura', seasonalPromotion: true, promotionStartDate: new Date(now + DAY_MS), promotionEndDate: new Date(now + 10 * DAY_MS) });
    const res = makeResponse();

    await getPromotions(makeRequest(), res);

    expect(res.body.map(product => product._id).sort()).toEqual(['active', 'regular']);
  });
});
