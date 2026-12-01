/**
 * Script manual para verificar contra una base MongoDB de desarrollo las consultas
 * que dependen del motor de agregación/operadores ($dateToString y $expr).
 *
 * Uso:
 *   MONGODB_URI="mongodb://127.0.0.1:27017/madame-pastel-dev" node backend/tests/verifyAggregations.script.js
 */
const mongoose = require('mongoose');
const Order = require('../models/Order');
const Inventory = require('../models/Inventory');
const { ORDER_STATUSES, PAYMENT_STATUSES } = require('../services/orderDomain');

const PERIOD_FORMATS = {
  daily: '%Y-%m-%d',
  weekly: '%G-W%V',
  monthly: '%Y-%m',
  yearly: '%Y'
};

async function verify() {
  const uri = process.env.MONGODB_URI;
  if (!uri) {
    throw new Error('Definí MONGODB_URI apuntando a una base de desarrollo antes de ejecutar este script.');
  }

  await mongoose.connect(uri);
  try {
    for (const [period, format] of Object.entries(PERIOD_FORMATS)) {
      const rows = await Order.aggregate([
        {
          $match: {
            paymentStatus: PAYMENT_STATUSES.COMPLETED,
            status: { $nin: [ORDER_STATUSES.CANCELLED] }
          }
        },
        {
          $group: {
            _id: { $dateToString: { format, date: '$createdAt' } },
            count: { $sum: 1 },
            totalSales: { $sum: '$totalAmount' },
            averageOrder: { $avg: '$totalAmount' }
          }
        },
        { $sort: { _id: 1 } },
        { $project: { _id: 0, period: '$_id', count: 1, totalSales: 1, averageOrder: 1 } }
      ]);
      console.log(`[sales-stats:${period}] OK (${rows.length} buckets)`, rows.slice(0, 3));
    }

    const lowStockCount = await Inventory.countDocuments({
      $expr: { $lte: ['$currentStock', '$reorderLevel'] }
    });
    console.log(`[inventory:$expr lowStock] OK -> ${lowStockCount} productos con stock bajo`);
  } finally {
    await mongoose.disconnect();
  }
}

verify().catch((error) => {
  console.error('Error al verificar agregaciones en MongoDB:', error);
  process.exit(1);
});
