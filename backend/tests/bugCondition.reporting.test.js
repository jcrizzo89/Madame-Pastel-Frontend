/**
 * Property 1: Bug Condition (área E del backend).
 * **Validates: Requirements 2.14, 2.15, 2.16, 2.17**
 */
const fc = require('fast-check');

jest.mock('../models/Order', () => {
  const { createModel, ORDER_ENUMS } = require('./helpers/inMemoryModels');
  return createModel('Order', { enums: ORDER_ENUMS, defaults: () => ({ status: 'pending', paymentStatus: 'pending' }) });
});
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product'));
jest.mock('../models/Inventory', () => require('./helpers/inMemoryModels').createModel('Inventory'));
jest.mock('../models/Statistic', () => require('./helpers/inMemoryModels').createModel('Statistic', {
  defaults: () => ({
    pageVisits: { home: 0, products: 0, cart: 0, checkout: 0, contact: 0, promotions: 0, other: 0 },
    productViews: [],
    productPurchases: [],
    dailySales: []
  })
}));

const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const Statistic = require('../models/Statistic');
const orderController = require('../controllers/orderController');
const reportController = require('../controllers/reportController');
const statisticController = require('../controllers/statisticController');
const { makeRequest, makeResponse, selectCalls } = require('./helpers/inMemoryModels');

const PRODUCT_ID = '507f1f77bcf86cd799439011';
const ORDER_ID = '507f1f77bcf86cd799439022';

const collectObjects = (node, found = []) => {
  if (Array.isArray(node)) node.forEach(child => collectObjects(child, found));
  else if (node && typeof node === 'object' && !(node instanceof Date)) {
    found.push(node);
    Object.values(node).forEach(child => collectObjects(child, found));
  }
  return found;
};

const matchStages = (pipelines) => pipelines
  .flatMap(pipeline => pipeline)
  .filter(stage => stage.$match)
  .map(stage => stage.$match);

beforeEach(() => {
  [Order, Product, Inventory, Statistic].forEach(model => model.reset());
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Área E: ventas filtradas por el estado de pago real', () => {
  it('suma en ventas por categoría los pedidos con paymentStatus completed', async () => {
    Product.insert({ _id: PRODUCT_ID, name: 'Torta', price: 1000, stock: 1, category: 'Tortas' });
    Order.insert({
      products: [{ productId: PRODUCT_ID, name: 'Torta', price: 1000, quantity: 2 }],
      totalAmount: 2000,
      paymentStatus: 'completed',
      status: 'confirmed'
    });

    const res = makeResponse();
    await orderController.getSalesByCategory(makeRequest(), res);

    expect(res.body).toEqual([{ category: 'Tortas', totalQuantity: 2, totalRevenue: 2000, orderCount: 1 }]);
  });

  it.each([
    ['getSalesStats', () => orderController.getSalesStats(makeRequest({ query: { period: 'monthly' } }), makeResponse())],
    ['getMostSoldProducts', () => orderController.getMostSoldProducts(makeRequest(), makeResponse())],
    ['getDashboardSummary (orderController)', () => orderController.getDashboardSummary(makeRequest(), makeResponse())],
    ['getDashboardSummary (reportController)', () => reportController.getDashboardSummary(makeRequest(), makeResponse())],
    ['getSalesTrends', () => reportController.getSalesTrends(makeRequest(), makeResponse())],
    ['getCurrentCategorySales', () => reportController.getCurrentCategorySales(makeRequest(), makeResponse())]
  ])('%s filtra ventas con paymentStatus completed', async (_name, run) => {
    await run();

    const matches = matchStages([...Order.aggregateCalls]).filter(match => match.paymentStatus !== undefined);
    expect(matches.length).toBeGreaterThan(0);
    matches.forEach(match => expect(match.paymentStatus).toBe('completed'));
  });
});

describe('Área E: sales-stats', () => {
  it.each(['daily', 'weekly', 'monthly', 'yearly'])(
    'no mezcla week con year/month/day en $dateFromParts para el período %s',
    async (period) => {
      await orderController.getSalesStats(makeRequest({ query: { period } }), makeResponse());

      const mixedParts = collectObjects(Order.aggregateCalls[0])
        .filter(node => node.$dateFromParts)
        .map(node => node.$dateFromParts)
        .filter(parts => parts.week !== undefined && (parts.month !== undefined || parts.day !== undefined));
      expect(mixedParts).toEqual([]);
    }
  );
});

describe('Área E: stock bajo, pendientes y actividad reciente', () => {
  it('compara currentStock contra reorderLevel con $expr y no con la cadena "$reorderLevel"', async () => {
    Inventory.insert({ product: PRODUCT_ID, initialStock: 10, currentStock: 2, reorderLevel: 5 });
    Inventory.insert({ product: '507f1f77bcf86cd799439033', initialStock: 10, currentStock: 9, reorderLevel: 5 });

    const res = makeResponse();
    await orderController.getDashboardSummary(makeRequest(), res);

    expect(Inventory.countCalls[0]).toHaveProperty('$expr');
    expect(res.body.lowStockProducts).toBe(1);
  });

  it('cuenta solo estados del esquema como pedidos pendientes', async () => {
    await reportController.getDashboardSummary(makeRequest(), makeResponse());

    const statuses = Order.countCalls.flatMap(filter => JSON.stringify(filter).match(/"(\w+)"/g) || []);
    expect(statuses).not.toContain('"processing"');
  });

  it('lee customer.name en la actividad reciente y no el campo inexistente customerName', async () => {
    await reportController.getRecentActivity(makeRequest(), makeResponse());

    expect(selectCalls.join(' ')).not.toContain('customerName');
  });

  it('obtiene la categoría desde el catálogo y no desde products.category', async () => {
    await reportController.getCurrentCategorySales(makeRequest(), makeResponse());

    expect(JSON.stringify(Order.aggregateCalls[0])).not.toContain('$products.category');
  });
});

describe('Área E: recordPurchase y estadísticas públicas', () => {
  it('registra una compra leyendo products y totalAmount del pedido', async () => {
    Order.insert({
      _id: ORDER_ID,
      products: [{ productId: PRODUCT_ID, name: 'Torta', price: 1000, quantity: 2 }],
      totalAmount: 2000,
      paymentStatus: 'completed'
    });

    const res = makeResponse();
    await statisticController.recordPurchase(makeRequest({ body: { orderId: ORDER_ID } }), res);

    expect(res.statusCode).toBe(200);
    expect(Statistic.all()[0].dailySales[0]).toMatchObject({ count: 1, revenue: 2000 });
  });

  it('recordPageVisit rechaza páginas fuera de la lista conocida', async () => {
    await fc.assert(
      fc.asyncProperty(
        fc.string({ minLength: 1, maxLength: 20 }).filter(page => !['home', 'products', 'cart', 'checkout', 'contact', 'promotions'].includes(page)),
        async (page) => {
          Statistic.reset();
          const res = makeResponse();
          await statisticController.recordPageVisit(makeRequest({ body: { page } }), res);

          expect(res.statusCode).toBe(400);
          expect(Statistic.all()).toHaveLength(0);
        }
      ),
      { numRuns: 10 }
    );
  });

  it('recordProductView rechaza un productId que no es un ObjectId', async () => {
    const res = makeResponse();
    await statisticController.recordProductView(makeRequest({ body: { productId: 'not-an-object-id' } }), res);

    expect(res.statusCode).toBe(400);
    expect(Statistic.all()).toHaveLength(0);
  });
});
