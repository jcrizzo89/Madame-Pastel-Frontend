/**
 * Property 2: Preservation (pedidos y cancelación).
 * **Validates: Requirements 3.2, 3.4**
 */
const fc = require('fast-check');

jest.mock('../models/Order', () => {
  const { createModel, ORDER_ENUMS } = require('./helpers/inMemoryModels');
  return createModel('Order', {
    enums: ORDER_ENUMS,
    defaults: () => ({ status: 'pending', paymentStatus: 'pending', stockReleased: false })
  });
});
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product'));
jest.mock('../models/Inventory', () => require('./helpers/inMemoryModels').createModel('Inventory'));

const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const { createOrder, cancelOrder } = require('../controllers/orderController');
const { makeRequest, makeResponse } = require('./helpers/inMemoryModels');

const DAY_MS = 24 * 60 * 60 * 1000;
const productId = (index) => `5f0000000000000000000${String(index).padStart(3, '0')}`;
const ORDER_ID = '507f1f77bcf86cd799439022';

const seedProduct = (index, { price, stock, pendingProduction = 0 }) => {
  Product.insert({
    _id: productId(index),
    name: `Producto ${index}`,
    price,
    stock,
    category: 'Tortas',
    isPromotion: false,
    discountPercentage: 0,
    seasonalPromotion: false
  });
  Inventory.insert({
    product: productId(index),
    initialStock: stock,
    currentStock: stock,
    pendingProduction,
    reorderLevel: 5
  });
};

const orderRequest = (products, overrides = {}) => {
  const date = new Date(Date.now() + 5 * DAY_MS).toISOString();
  return makeRequest({
    body: {
      customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450, Mar del Plata' },
      products,
      paymentMethod: 'transfer',
      pickupDate: date,
      deliveryDate: date,
      deliveryTime: '10:00',
      ...overrides
    }
  });
};

const resetStores = () => {
  [Order, Product, Inventory].forEach(model => model.reset());
};

beforeEach(resetStores);

describe('Pedido válido sin promoción (3.2)', () => {
  const lineArbitrary = fc.record({
    price: fc.integer({ min: 100, max: 200000 }),
    stock: fc.integer({ min: 1, max: 20 }),
    pendingProduction: fc.integer({ min: 0, max: 5 }),
    quantityShare: fc.integer({ min: 1, max: 20 })
  });

  it('cobra la suma de precio de catálogo por cantidad, ignora los precios del cliente y descuenta lo pedido', async () => {
    await fc.assert(
      fc.asyncProperty(fc.array(lineArbitrary, { minLength: 1, maxLength: 3 }), async (lines) => {
        resetStores();
        const items = lines.map((line, index) => ({ ...line, index, quantity: Math.min(line.quantityShare, line.stock) }));
        items.forEach(item => seedProduct(item.index, item));
        const res = makeResponse();

        await createOrder(orderRequest(
          items.map(item => ({ productId: productId(item.index), name: 'Precio falso', price: 1, quantity: item.quantity })),
          { totalAmount: 1 }
        ), res);

        expect(res.statusCode).toBe(201);
        const saved = Order.all();
        expect(saved).toHaveLength(1);
        expect(saved[0].totalAmount).toBe(items.reduce((sum, item) => sum + item.price * item.quantity, 0));
        items.forEach(item => {
          const line = saved[0].products.find(entry => String(entry.productId) === productId(item.index));
          expect(line).toMatchObject({ price: item.price, quantity: item.quantity });
          expect(Product.get(productId(item.index)).stock).toBe(item.stock - item.quantity);
          const inventory = Inventory.all().find(entry => String(entry.product) === productId(item.index));
          expect(inventory.currentStock).toBe(item.stock - item.quantity);
          expect(inventory.pendingProduction).toBe(item.pendingProduction + item.quantity);
        });
      }),
      { numRuns: 30 }
    );
  });

  it('reserva con una condición atómica: dos pedidos simultáneos por el último stock no lo sobrevenden', async () => {
    seedProduct(1, { price: 1000, stock: 5 });
    const first = makeResponse();
    const second = makeResponse();

    await Promise.all([
      createOrder(orderRequest([{ productId: productId(1), quantity: 3 }]), first),
      createOrder(orderRequest([{ productId: productId(1), quantity: 3 }]), second)
    ]);

    expect([first.statusCode, second.statusCode].sort()).toEqual([201, 409]);
    expect(Order.all()).toHaveLength(1);
    expect(Product.get(productId(1)).stock).toBe(2);
  });
});

describe('Pedidos rechazados sin efectos (3.2)', () => {
  const cases = [
    ['carrito vacío', () => [], 400],
    ['cantidad cero', () => [{ productId: productId(1), quantity: 0 }], 400],
    ['cantidad negativa', () => [{ productId: productId(1), quantity: -2 }], 400],
    ['cantidad decimal', () => [{ productId: productId(1), quantity: 1.5 }], 400],
    ['cantidad no numérica', () => [{ productId: productId(1), quantity: 'muchas' }], 400],
    ['producto inexistente', () => [{ productId: productId(99), quantity: 1 }], 400],
    ['stock insuficiente', () => [{ productId: productId(1), quantity: 6 }], 409]
  ];

  it.each(cases)('rechaza %s sin guardar pedido ni tocar el stock', async (_label, buildProducts, expectedStatus) => {
    seedProduct(1, { price: 1000, stock: 5 });
    const res = makeResponse();

    await createOrder(orderRequest(buildProducts()), res);

    expect(res.statusCode).toBe(expectedStatus);
    expect(Order.all()).toHaveLength(0);
    expect(Product.get(productId(1)).stock).toBe(5);
    expect(Inventory.all()[0].currentStock).toBe(5);
  });
});

describe('Cancelación de pedidos (3.4)', () => {
  const seedOrder = ({ status, quantity, stock, pendingProduction }) => {
    seedProduct(1, { price: 1000, stock, pendingProduction });
    return Order.insert({
      _id: ORDER_ID,
      customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450' },
      products: [{ productId: productId(1), name: 'Producto 1', price: 1000, quantity }],
      totalAmount: 1000 * quantity,
      paymentMethod: 'transfer',
      pickupDate: new Date(Date.now() + 5 * DAY_MS),
      status
    });
  };

  it('devuelve el stock a producto e inventario al cancelar un pedido pending o confirmed', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom('pending', 'confirmed'),
        fc.integer({ min: 1, max: 10 }),
        fc.integer({ min: 0, max: 20 }),
        fc.integer({ min: 0, max: 5 }),
        async (status, quantity, stock, extraPending) => {
          resetStores();
          seedOrder({ status, quantity, stock, pendingProduction: quantity + extraPending });
          const res = makeResponse();

          await cancelOrder(makeRequest({ params: { id: ORDER_ID } }), res);

          expect(res.statusCode).toBe(200);
          expect(Order.get(ORDER_ID).status).toBe('cancelled');
          expect(Product.get(productId(1)).stock).toBe(stock + quantity);
          expect(Inventory.all()[0].currentStock).toBe(stock + quantity);
          expect(Inventory.all()[0].pendingProduction).toBe(extraPending);
        }
      ),
      { numRuns: 25 }
    );
  });

  it.each(['preparing', 'ready', 'delivered'])('rechaza cancelar un pedido en estado %s sin tocar el stock', async (status) => {
    seedOrder({ status, quantity: 2, stock: 3, pendingProduction: 2 });
    const res = makeResponse();

    await cancelOrder(makeRequest({ params: { id: ORDER_ID } }), res);

    expect(res.statusCode).toBe(400);
    expect(Order.get(ORDER_ID).status).toBe(status);
    expect(Product.get(productId(1)).stock).toBe(3);
    expect(Inventory.all()[0]).toMatchObject({ currentStock: 3, pendingProduction: 2 });
  });
});
