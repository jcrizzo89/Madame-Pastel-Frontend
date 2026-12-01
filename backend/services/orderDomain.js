const crypto = require('crypto');
const Order = require('../models/Order');
const { clearCache } = require('../middleware/cacheMiddleware');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');

const ORDER_STATUSES = Object.freeze({
  PENDING: 'pending',
  CONFIRMED: 'confirmed',
  PREPARING: 'preparing',
  READY: 'ready',
  DELIVERED: 'delivered',
  CANCELLED: 'cancelled'
});

const PAYMENT_STATUSES = Object.freeze({
  PENDING: 'pending',
  COMPLETED: 'completed',
  FAILED: 'failed'
});

const ALLOWED_TRANSITIONS = {
  [ORDER_STATUSES.PENDING]: [ORDER_STATUSES.CONFIRMED, ORDER_STATUSES.CANCELLED],
  [ORDER_STATUSES.CONFIRMED]: [ORDER_STATUSES.PREPARING, ORDER_STATUSES.CANCELLED],
  [ORDER_STATUSES.PREPARING]: [ORDER_STATUSES.READY, ORDER_STATUSES.DELIVERED],
  [ORDER_STATUSES.READY]: [ORDER_STATUSES.DELIVERED],
  [ORDER_STATUSES.DELIVERED]: [],
  [ORDER_STATUSES.CANCELLED]: []
};

const canTransition = (from, to) =>
  Object.prototype.hasOwnProperty.call(ALLOWED_TRANSITIONS, from) && ALLOWED_TRANSITIONS[from].includes(to);

const isSeasonalPromotionActive = (product, now) => {
  if (!product.seasonalPromotion || !product.promotionStartDate || !product.promotionEndDate) return false;
  const start = new Date(product.promotionStartDate);
  const end = new Date(product.promotionEndDate);
  return now >= start && now <= end;
};

const computeUnitPrice = (product, now = new Date()) => {
  const discount = Number(product.discountPercentage);
  const hasDiscount = Number.isFinite(discount) && discount > 0;
  const onPromotion = product.isPromotion || isSeasonalPromotionActive(product, now);
  return onPromotion && hasDiscount ? product.price * (1 - discount / 100) : product.price;
};

const releaseReservedStock = async (order) => {
  const claimed = await Order.findOneAndUpdate(
    { _id: order._id, stockReleased: { $ne: true } },
    { $set: { stockReleased: true } },
    { new: true }
  );
  if (!claimed) return false;

  for (const item of order.products) {
    await Product.updateOne({ _id: item.productId }, { $inc: { stock: item.quantity } });
    await Inventory.updateOne(
      { product: item.productId },
      { $inc: { currentStock: item.quantity, pendingProduction: -item.quantity } }
    );
  }
  return true;
};

const generateOrderToken = () => crypto.randomBytes(32).toString('hex');

const hashOrderToken = (token) => crypto.createHash('sha256').update(String(token)).digest('hex');

const isValidOrderToken = (order, token) => {
  if (!token || typeof order.orderTokenHash !== 'string') return false;
  const expected = Buffer.from(order.orderTokenHash);
  const received = Buffer.from(hashOrderToken(token));
  return expected.length === received.length && crypto.timingSafeEqual(expected, received);
};

const expireStaleOrders = async (now = new Date()) => {
  const filter = {
    status: ORDER_STATUSES.PENDING,
    paymentStatus: PAYMENT_STATUSES.PENDING,
    expiresAt: { $lte: now }
  };
  const stale = await Order.find(filter);
  let expired = 0;
  for (const candidate of stale) {
    const order = await Order.findOneAndUpdate(
      { _id: candidate._id, ...filter },
      { $set: { status: ORDER_STATUSES.CANCELLED } },
      { new: true }
    );
    if (!order) continue;
    await releaseReservedStock(order);
    expired += 1;
  }
  if (expired) clearCache(['/api/products']);
  return expired;
};

module.exports = {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  canTransition,
  computeUnitPrice,
  releaseReservedStock,
  generateOrderToken,
  hashOrderToken,
  isValidOrderToken,
  expireStaleOrders
};
