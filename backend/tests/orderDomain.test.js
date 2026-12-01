jest.mock('../models/Order', () => {
  const { createModel, ORDER_ENUMS } = require('./helpers/inMemoryModels');
  return createModel('Order', {
    enums: ORDER_ENUMS,
    defaults: () => ({ status: 'pending', paymentStatus: 'pending' })
  });
});
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product'));
jest.mock('../models/Inventory', () => require('./helpers/inMemoryModels').createModel('Inventory'));

const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  canTransition,
  computeUnitPrice,
  releaseReservedStock
} = require('../services/orderDomain');

const ALL_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled'];

describe('orderDomain constants', () => {
  it('exposes the schema statuses', () => {
    expect(Object.values(ORDER_STATUSES).sort()).toEqual([...ALL_STATUSES].sort());
    expect(PAYMENT_STATUSES).toEqual({ PENDING: 'pending', COMPLETED: 'completed', FAILED: 'failed' });
  });
});

describe('canTransition', () => {
  const allowed = {
    pending: ['confirmed', 'cancelled'],
    confirmed: ['preparing', 'cancelled'],
    preparing: ['ready', 'delivered'],
    ready: ['delivered'],
    delivered: [],
    cancelled: []
  };

  for (const from of ALL_STATUSES) {
    for (const to of ALL_STATUSES) {
      const expected = allowed[from].includes(to);
      it(`${from} -> ${to} is ${expected ? 'allowed' : 'rejected'}`, () => {
        expect(canTransition(from, to)).toBe(expected);
      });
    }
  }

  it('has no exit from cancelled', () => {
    expect(ALL_STATUSES.some(to => canTransition('cancelled', to))).toBe(false);
  });

  it('rejects statuses outside the schema', () => {
    expect(canTransition('pending', 'enviado')).toBe(false);
    expect(canTransition('shipped', 'delivered')).toBe(false);
    expect(canTransition(undefined, 'pending')).toBe(false);
  });
});

describe('computeUnitPrice', () => {
  const now = new Date('2025-06-15T12:00:00Z');
  const base = { price: 10000, isPromotion: false, discountPercentage: 0, seasonalPromotion: false };

  it('returns the list price without promotion', () => {
    expect(computeUnitPrice(base, now)).toBe(10000);
  });

  it('ignores the discount when no promotion applies', () => {
    expect(computeUnitPrice({ ...base, discountPercentage: 20 }, now)).toBe(10000);
  });

  it('applies the discount when isPromotion is set, without dates', () => {
    expect(computeUnitPrice({ ...base, isPromotion: true, discountPercentage: 20 }, now)).toBe(8000);
  });

  it('applies a seasonal promotion within its dates', () => {
    const product = {
      ...base,
      seasonalPromotion: true,
      discountPercentage: 20,
      promotionStartDate: '2025-06-01T00:00:00Z',
      promotionEndDate: '2025-06-30T23:59:59Z'
    };
    expect(computeUnitPrice(product, now)).toBe(8000);
  });

  it('charges the list price when the seasonal promotion expired', () => {
    const product = {
      ...base,
      seasonalPromotion: true,
      discountPercentage: 20,
      promotionStartDate: '2025-05-01T00:00:00Z',
      promotionEndDate: '2025-05-31T23:59:59Z'
    };
    expect(computeUnitPrice(product, now)).toBe(10000);
  });

  it('charges the list price when the seasonal promotion has not started', () => {
    const product = {
      ...base,
      seasonalPromotion: true,
      discountPercentage: 20,
      promotionStartDate: '2025-07-01T00:00:00Z',
      promotionEndDate: '2025-07-31T23:59:59Z'
    };
    expect(computeUnitPrice(product, now)).toBe(10000);
  });

  it('charges the list price when a seasonal promotion lacks dates', () => {
    expect(computeUnitPrice({ ...base, seasonalPromotion: true, discountPercentage: 20 }, now)).toBe(10000);
  });
});

describe('releaseReservedStock', () => {
  const PRODUCT_A = '5f0000000000000000000001';
  const PRODUCT_B = '5f0000000000000000000002';

  beforeEach(() => {
    Order.reset();
    Product.reset();
    Inventory.reset();
    Product.insert({ _id: PRODUCT_A, stock: 2 });
    Product.insert({ _id: PRODUCT_B, stock: 0 });
    Inventory.insert({ product: PRODUCT_A, currentStock: 2, pendingProduction: 3 });
    Inventory.insert({ product: PRODUCT_B, currentStock: 0, pendingProduction: 1 });
  });

  const seedOrder = (extra = {}) => Order.insert({
    products: [
      { productId: PRODUCT_A, quantity: 3 },
      { productId: PRODUCT_B, quantity: 1 }
    ],
    ...extra
  });

  it('returns stock to products and inventory', async () => {
    const order = seedOrder();

    await expect(releaseReservedStock(order)).resolves.toBe(true);

    expect(Product.get(PRODUCT_A).stock).toBe(5);
    expect(Product.get(PRODUCT_B).stock).toBe(1);
    expect(Inventory.all().find(i => i.product === PRODUCT_A)).toMatchObject({ currentStock: 5, pendingProduction: 0 });
    expect(Inventory.all().find(i => i.product === PRODUCT_B)).toMatchObject({ currentStock: 1, pendingProduction: 0 });
    expect(Order.get(order._id).stockReleased).toBe(true);
  });

  it('is idempotent across repeated and concurrent calls', async () => {
    const order = seedOrder();

    const results = await Promise.all([releaseReservedStock(order), releaseReservedStock(order)]);
    await releaseReservedStock(order);

    expect(results.filter(Boolean)).toHaveLength(1);
    expect(Product.get(PRODUCT_A).stock).toBe(5);
    expect(Inventory.all().find(i => i.product === PRODUCT_A).currentStock).toBe(5);
  });

  it('does nothing when the order already has stockReleased', async () => {
    const order = seedOrder({ stockReleased: true });

    await expect(releaseReservedStock(order)).resolves.toBe(false);

    expect(Product.get(PRODUCT_A).stock).toBe(2);
  });

  it('releases legacy orders that have no stockReleased field', async () => {
    const order = seedOrder();
    delete Order.get(order._id).stockReleased;

    await expect(releaseReservedStock(order)).resolves.toBe(true);
    expect(Product.get(PRODUCT_A).stock).toBe(5);
  });
});
