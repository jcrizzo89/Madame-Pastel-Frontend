const Order = require('../models/Order');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const { clearCache } = require('../middleware/cacheMiddleware');
const mongoose = require('mongoose');
const {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  canTransition,
  computeUnitPrice,
  releaseReservedStock,
  generateOrderToken,
  hashOrderToken
} = require('../services/orderDomain');
const { createPreferenceForOrder } = require('./paymentController');
const { sendServerError } = require('../utils/httpErrors');

const ORDER_EXPIRATION_MINUTES = Number(process.env.ORDER_EXPIRATION_MINUTES) || 120;
const MIN_ADVANCE_MS = 72 * 60 * 60 * 1000;

const sanitizeAddress = (address) => {
  if (typeof address !== 'string') return address;
  return address.replace(/\s*\(CP:\s*\)/g, '').replace(/,\s*$/g, '').trim();
};

const parseDeliveryDate = (rawDate, deliveryTime) => {
  if (!rawDate) return null;
  if (typeof rawDate === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(rawDate.trim())) {
    const timePart = typeof deliveryTime === 'string' && /^\d{2}:\d{2}$/.test(deliveryTime.trim())
      ? `${deliveryTime.trim()}:00`
      : '23:59:59';
    return new Date(`${rawDate.trim()}T${timePart}`);
  }
  return new Date(rawDate);
};

// Obtener todos los pedidos
exports.getOrders = async (req, res) => {
  try {
    const orders = await Order.find().sort({ createdAt: -1 });
    res.status(200).json(orders);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener los pedidos');
  }
};

// Obtener los pedidos más recientes para el dashboard
exports.getRecentOrders = async (req, res) => {
  try {
    const parsedLimit = parseInt(req.query?.limit, 10);
    const limit = Number.isInteger(parsedLimit) && parsedLimit > 0 ? Math.min(parsedLimit, 50) : 5;
    const orders = await Order.find().sort({ createdAt: -1 }).limit(limit);
    res.status(200).json(orders);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener los pedidos recientes');
  }
};

// Obtener un pedido por ID
exports.getOrderById = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    if (!order) {
      return res.status(404).json({ message: 'Pedido no encontrado' });
    }
    res.status(200).json(order);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener el pedido');
  }
};

// Crear un nuevo pedido
exports.createOrder = async (req, res) => {
  const reservedProducts = [];
  const updatedInventories = [];
  let savedOrder;
  try {
    const { customer, products, paymentMethod, pickupDate, deliveryDate, deliveryTime, notes } = req.body || {};
    const rawDate = deliveryDate || pickupDate;
    const trimmedTime = typeof deliveryTime === 'string' ? deliveryTime.trim() : '';
    const dateForValidation = parseDeliveryDate(rawDate, trimmedTime);

    if (!customer || typeof customer.name !== 'string' || !customer.name.trim() ||
        typeof customer.email !== 'string' || !/^\S+@\S+\.\S+$/.test(customer.email) ||
        typeof customer.phone !== 'string' || !customer.phone.trim() ||
        (customer.address != null && typeof customer.address !== 'string') ||
        !Array.isArray(products) || products.length === 0 ||
        !['mercadopago', 'transfer', 'cash', 'cashOnDelivery'].includes(paymentMethod) ||
        !dateForValidation || Number.isNaN(dateForValidation.getTime())) {
      return res.status(400).json({ code: 'validation', message: 'Faltan datos válidos del cliente, productos, pago o fecha del pedido' });
    }

    const now = new Date();
    if (dateForValidation.getTime() < now.getTime() + MIN_ADVANCE_MS) {
      return res.status(400).json({ code: 'validation', message: 'La fecha de entrega debe tener una anticipación mínima de 72 hs' });
    }

    if (trimmedTime && (!/^\d{2}:\d{2}$/.test(trimmedTime) || trimmedTime < '09:00')) {
      return res.status(400).json({ code: 'validation', message: 'El horario de entrega debe ser a partir de las 09:00 hs' });
    }

    const quantities = new Map();
    for (const item of products) {
      const quantity = Number(item?.quantity);
      const productId = String(item?.productId || '');
      if (!mongoose.isValidObjectId(productId) || !Number.isInteger(quantity) || quantity < 1) {
        return res.status(400).json({ code: 'validation', message: 'Cada producto debe tener un identificador y una cantidad entera mayor a cero' });
      }
      quantities.set(productId, (quantities.get(productId) || 0) + quantity);
    }

    const catalogProducts = new Map();
    for (const productId of quantities.keys()) {
      const product = await Product.findById(productId);
      if (!product) return res.status(400).json({ code: 'validation', message: 'El pedido contiene un producto inexistente' });
      const quantity = quantities.get(productId);
      if (!Number.isFinite(product.price) || product.price < 0) {
        return res.status(400).json({ code: 'validation', message: 'El producto tiene un precio inválido' });
      }
      if (product.stock < quantity) {
        return res.status(409).json({ code: 'stock', message: `Stock insuficiente para ${product.name}` });
      }
      catalogProducts.set(productId, product);
    }

    const normalizedProducts = [...quantities].map(([productId, quantity]) => {
      const product = catalogProducts.get(productId);
      return { productId, name: product.name, price: computeUnitPrice(product, now), quantity };
    });
    const totalAmount = normalizedProducts.reduce((total, item) => total + item.price * item.quantity, 0);

    // Reservar stock con una condición atómica para no vender unidades ya agotadas.
    for (const [productId, quantity] of quantities) {
      const reserved = await Product.findOneAndUpdate(
        { _id: productId, stock: { $gte: quantity } },
        { $inc: { stock: -quantity } },
        { new: true }
      );
      if (!reserved) {
        await Promise.all(reservedProducts.map(entry => Product.updateOne(
          { _id: entry.productId }, { $inc: { stock: entry.quantity } }
        )));
        return res.status(409).json({ code: 'stock', message: `El stock cambió mientras se procesaba el pedido para ${catalogProducts.get(productId).name}` });
      }
      reservedProducts.push({ productId, quantity });
    }

    const orderToken = generateOrderToken();
    const order = new Order({
      customer: {
        name: customer.name,
        email: customer.email,
        phone: customer.phone,
        address: sanitizeAddress(customer.address)
      },
      products: normalizedProducts,
      totalAmount,
      paymentMethod,
      pickupDate: dateForValidation,
      ...(trimmedTime && { deliveryTime: trimmedTime }),
      notes,
      orderTokenHash: hashOrderToken(orderToken),
      ...(paymentMethod === 'mercadopago' && { expiresAt: new Date(now.getTime() + ORDER_EXPIRATION_MINUTES * 60 * 1000) })
    });
    savedOrder = await order.save();

    for (const { productId, quantity } of reservedProducts) {
      const inventory = await Inventory.findOne({ product: productId });
      if (inventory) {
        inventory.currentStock -= quantity;
        inventory.pendingProduction += quantity;
        await inventory.save();
        updatedInventories.push({ productId, quantity });
      }
    }

    if (paymentMethod === 'mercadopago') {
      try {
        const { preferenceId, initPoint } = await createPreferenceForOrder(savedOrder);
        savedOrder.paymentDetails = { preferenceId, initPoint, status: 'created' };
        await savedOrder.save();
        clearCache(['/api/products']);
        const { orderTokenHash, ...publicOrder } = savedOrder.toObject ? savedOrder.toObject() : savedOrder;
        return res.status(201).json({ ...publicOrder, orderToken, preferenceId, initPoint });
      } catch (mpError) {
        await releaseReservedStock(savedOrder).catch(() => {});
        if (typeof Order.deleteOne === 'function') {
          await Order.deleteOne({ _id: savedOrder._id }).catch(() => {});
        }
        return res.status(503).json({
          code: 'payment_unavailable',
          message: 'Mercado Pago no está disponible en este momento. Podés finalizar tu pedido por WhatsApp.'
        });
      }
    }

    clearCache(['/api/products']);
    const { orderTokenHash, ...publicOrder } = savedOrder.toObject ? savedOrder.toObject() : savedOrder;
    res.status(201).json({ ...publicOrder, orderToken });
  } catch (error) {
    if (savedOrder?._id && typeof Order.deleteOne === 'function') {
      await Order.deleteOne({ _id: savedOrder._id }).catch(() => {});
    }
    if (updatedInventories.length && typeof Inventory.updateOne === 'function') {
      await Promise.all(updatedInventories.map(entry => Inventory.updateOne(
        { product: entry.productId },
        { $inc: { currentStock: entry.quantity, pendingProduction: -entry.quantity } }
      ))).catch(() => {});
    }
    if (reservedProducts.length) {
      await Promise.all(reservedProducts.map(entry => Product.updateOne(
        { _id: entry.productId }, { $inc: { stock: entry.quantity } }
      ))).catch(() => {});
    }
    sendServerError(res, error, 'Error al crear el pedido');
  }
};

// Actualizar el estado de un pedido
exports.updateOrderStatus = async (req, res) => {
  try {
    const { status } = req.body || {};

    if (!Object.values(ORDER_STATUSES).includes(status)) {
      return res.status(400).json({ message: 'Se requiere proporcionar un estado válido' });
    }

    const current = await Order.findById(req.params.id);
    if (!current) {
      return res.status(404).json({ message: 'Pedido no encontrado' });
    }
    if (!canTransition(current.status, status)) {
      return res.status(400).json({ message: `No se puede pasar un pedido de ${current.status} a ${status}` });
    }

    const order = await Order.findOneAndUpdate(
      { _id: current._id, status: current.status },
      { status },
      { new: true, runValidators: true }
    );
    if (!order) {
      return res.status(409).json({ message: 'El estado del pedido cambió, intentá nuevamente' });
    }

    if (status === ORDER_STATUSES.CANCELLED) {
      await releaseReservedStock(order);
      clearCache(['/api/products']);
    } else if (status === ORDER_STATUSES.DELIVERED) {
      for (const item of order.products) {
        await Inventory.updateOne({ product: item.productId }, { $inc: { pendingProduction: -item.quantity } });
      }
    }

    res.status(200).json(order);
  } catch (error) {
    sendServerError(res, error, 'Error al actualizar el estado del pedido');
  }
};

// Actualizar el estado de pago de un pedido
exports.updatePaymentStatus = async (req, res) => {
  try {
    const { paymentStatus, paymentDetails } = req.body || {};

    if (!Object.values(PAYMENT_STATUSES).includes(paymentStatus)) {
      return res.status(400).json({ message: 'Se requiere proporcionar un estado de pago válido' });
    }

    const order = await Order.findByIdAndUpdate(
      req.params.id,
      {
        paymentStatus,
        ...(paymentDetails && { paymentDetails })
      },
      { new: true, runValidators: true }
    );

    if (!order) {
      return res.status(404).json({ message: 'Pedido no encontrado' });
    }

    res.status(200).json(order);
  } catch (error) {
    sendServerError(res, error, 'Error al actualizar el estado de pago');
  }
};

// Cancelar un pedido
exports.cancelOrder = async (req, res) => {
  try {
    const order = await Order.findById(req.params.id);
    
    if (!order) {
      return res.status(404).json({ message: 'Pedido no encontrado' });
    }
    
    // Solo se pueden cancelar pedidos pendientes o confirmados
    if (order.status !== 'pending' && order.status !== 'confirmed') {
      return res.status(400).json({ 
        message: 'No se puede cancelar un pedido que ya está en preparación o entregado' 
      });
    }
    
    order.status = 'cancelled';
    await order.save();
    
    await releaseReservedStock(order);

    clearCache(['/api/products']);
    res.status(200).json(order);
  } catch (error) {
    sendServerError(res, error, 'Error al cancelar el pedido');
  }
};

const PERIOD_DATE_FORMATS = {
  daily: '%Y-%m-%d',
  weekly: '%G-W%V',
  monthly: '%Y-%m',
  yearly: '%Y'
};

const buildCreatedAtFilter = ({ dateFrom, dateTo, fromDate, toDate } = {}) => {
  const start = dateFrom || fromDate;
  const end = dateTo || toDate;
  if (!start && !end) return {};
  const createdAt = {};
  if (start) createdAt.$gte = new Date(start);
  if (end) createdAt.$lte = new Date(end);
  return { createdAt };
};

// Obtener estadísticas de ventas por período
exports.getSalesStats = async (req, res) => {
  try {
    const { period, groupBy, dateFrom, dateTo, fromDate, toDate } = req.query || {};
    const selectedPeriod = PERIOD_DATE_FORMATS[period] ? period : (PERIOD_DATE_FORMATS[groupBy] ? groupBy : 'yearly');
    const dateFormat = PERIOD_DATE_FORMATS[selectedPeriod];
    const dateFilter = buildCreatedAtFilter({ dateFrom, dateTo, fromDate, toDate });

    const stats = await Order.aggregate([
      {
        $match: {
          ...dateFilter,
          paymentStatus: PAYMENT_STATUSES.COMPLETED,
          status: { $nin: [ORDER_STATUSES.CANCELLED] }
        }
      },
      {
        $group: {
          _id: {
            $dateToString: {
              format: dateFormat,
              date: '$createdAt'
            }
          },
          count: { $sum: 1 },
          totalSales: { $sum: '$totalAmount' },
          averageOrder: { $avg: '$totalAmount' }
        }
      },
      {
        $sort: { _id: 1 }
      },
      {
        $project: {
          _id: 0,
          period: '$_id',
          count: 1,
          totalSales: 1,
          averageOrder: 1
        }
      }
    ]);

    res.status(200).json(stats);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener estadísticas de ventas');
  }
};

// Obtener productos más vendidos
exports.getMostSoldProducts = async (req, res) => {
  try {
    const { limit = 10, dateFrom, dateTo, fromDate, toDate, sortBy } = req.query || {};
    const dateFilter = buildCreatedAtFilter({ dateFrom, dateTo, fromDate, toDate });
    const sortStage = sortBy === 'revenue' ? { totalRevenue: -1 } : { totalSold: -1 };

    const mostSoldProducts = await Order.aggregate([
      {
        $match: {
          ...dateFilter,
          status: { $nin: [ORDER_STATUSES.CANCELLED] },
          paymentStatus: PAYMENT_STATUSES.COMPLETED
        }
      },
      { $unwind: '$products' },
      {
        $group: {
          _id: '$products.productId',
          name: { $first: '$products.name' },
          totalSold: { $sum: '$products.quantity' },
          totalRevenue: { $sum: { $multiply: ['$products.price', '$products.quantity'] } },
          image: { $first: '$products.image' }
        }
      },
      { $sort: sortStage },
      { $limit: parseInt(limit, 10) || 10 }
    ]);

    res.status(200).json(mostSoldProducts);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener productos más vendidos');
  }
};

// Obtener reporte de ventas por categoría
exports.getSalesByCategory = async (req, res) => {
  try {
    const { dateFrom, dateTo, fromDate, toDate, sortBy } = req.query || {};
    const dateFilter = buildCreatedAtFilter({ dateFrom, dateTo, fromDate, toDate });

    // Obtener todos los productos para mapear IDs a categorías
    const products = await Product.find({}, 'category');
    const productCategories = {};

    products.forEach(product => {
      productCategories[product._id.toString()] = product.category;
    });

    // Obtener pedidos y agrupar por categoría
    const orders = await Order.find({
      ...dateFilter,
      status: { $nin: [ORDER_STATUSES.CANCELLED] },
      paymentStatus: PAYMENT_STATUSES.COMPLETED
    });

    // Procesar pedidos manualmente para agrupar por categoría
    const categorySales = {};

    orders.forEach(order => {
      order.products.forEach(product => {
        const productId = product.productId.toString();
        const category = productCategories[productId] || 'Sin categoría';

        if (!categorySales[category]) {
          categorySales[category] = {
            totalQuantity: 0,
            totalRevenue: 0,
            orderCount: 0
          };
        }

        categorySales[category].totalQuantity += product.quantity;
        categorySales[category].totalRevenue += product.price * product.quantity;
        categorySales[category].orderCount += 1;
      });
    });

    // Convertir a array y ordenar según métrica
    const result = Object.entries(categorySales)
      .map(([category, stats]) => ({
        category,
        ...stats
      }))
      .sort((a, b) => (sortBy === 'quantity' ? b.totalQuantity - a.totalQuantity : b.totalRevenue - a.totalRevenue));

    res.status(200).json(result);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener ventas por categoría');
  }
};

// Obtener resumen completo para el dashboard
exports.getDashboardSummary = async (req, res) => {
  try {
    // Obtener fecha actual y fechas para comparar períodos
    const today = new Date();
    const yesterday = new Date(today);
    yesterday.setDate(yesterday.getDate() - 1);

    const currentMonth = new Date(today.getFullYear(), today.getMonth(), 1);
    const lastMonth = new Date(today.getFullYear(), today.getMonth() - 1, 1);
    const nextMonth = new Date(today.getFullYear(), today.getMonth() + 1, 1);

    // 1. Ventas totales (mes actual)
    const totalSalesMonth = await Order.aggregate([
      {
        $match: {
          createdAt: { $gte: currentMonth, $lt: nextMonth },
          paymentStatus: PAYMENT_STATUSES.COMPLETED,
          status: { $nin: [ORDER_STATUSES.CANCELLED] }
        }
      },
      {
        $group: {
          _id: null,
          totalAmount: { $sum: '$totalAmount' },
          orderCount: { $sum: 1 }
        }
      }
    ]);

    // 2. Ventas totales (mes anterior para comparación)
    const totalSalesLastMonth = await Order.aggregate([
      {
        $match: {
          createdAt: { $gte: lastMonth, $lt: currentMonth },
          paymentStatus: PAYMENT_STATUSES.COMPLETED,
          status: { $nin: [ORDER_STATUSES.CANCELLED] }
        }
      },
      {
        $group: {
          _id: null,
          totalAmount: { $sum: '$totalAmount' },
          orderCount: { $sum: 1 }
        }
      }
    ]);

    // 3. Ventas de hoy
    const todayStart = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 0, 0, 0, 0);
    const todayEnd = new Date(today.getFullYear(), today.getMonth(), today.getDate(), 23, 59, 59, 999);
    const todaySales = await Order.aggregate([
      {
        $match: {
          createdAt: {
            $gte: todayStart,
            $lt: todayEnd
          },
          paymentStatus: PAYMENT_STATUSES.COMPLETED,
          status: { $nin: [ORDER_STATUSES.CANCELLED] }
        }
      },
      {
        $group: {
          _id: null,
          totalAmount: { $sum: '$totalAmount' },
          orderCount: { $sum: 1 }
        }
      }
    ]);

    // 4. Pedidos pendientes
    const pendingOrders = await Order.countDocuments({
      status: ORDER_STATUSES.PENDING
    });

    // 5. Productos con stock bajo
    const lowStockProducts = await Inventory.countDocuments({
      $expr: { $lte: ['$currentStock', '$reorderLevel'] }
    });

    // 6. Top 5 productos más vendidos (mes actual)
    const topProducts = await Order.aggregate([
      {
        $match: {
          createdAt: { $gte: currentMonth, $lt: nextMonth },
          status: { $nin: [ORDER_STATUSES.CANCELLED] },
          paymentStatus: PAYMENT_STATUSES.COMPLETED
        }
      },
      { $unwind: '$products' },
      {
        $group: {
          _id: '$products.productId',
          name: { $first: '$products.name' },
          totalSold: { $sum: '$products.quantity' },
          totalRevenue: { $sum: { $multiply: ['$products.price', '$products.quantity'] } },
          image: { $first: '$products.image' }
        }
      },
      { $sort: { totalSold: -1 } },
      { $limit: 5 }
    ]);
    
    // Construir objeto de respuesta
    const response = {
      currentMonth: {
        sales: totalSalesMonth.length > 0 ? totalSalesMonth[0].totalAmount : 0,
        orders: totalSalesMonth.length > 0 ? totalSalesMonth[0].orderCount : 0
      },
      lastMonth: {
        sales: totalSalesLastMonth.length > 0 ? totalSalesLastMonth[0].totalAmount : 0,
        orders: totalSalesLastMonth.length > 0 ? totalSalesLastMonth[0].orderCount : 0
      },
      today: {
        sales: todaySales.length > 0 ? todaySales[0].totalAmount : 0,
        orders: todaySales.length > 0 ? todaySales[0].orderCount : 0
      },
      pendingOrders,
      lowStockProducts,
      topProducts,
      percentChange: {
        sales: totalSalesLastMonth.length > 0 && totalSalesLastMonth[0].totalAmount > 0
          ? ((totalSalesMonth.length > 0 ? totalSalesMonth[0].totalAmount : 0) - totalSalesLastMonth[0].totalAmount) / totalSalesLastMonth[0].totalAmount * 100
          : 0,
        orders: totalSalesLastMonth.length > 0 && totalSalesLastMonth[0].orderCount > 0
          ? ((totalSalesMonth.length > 0 ? totalSalesMonth[0].orderCount : 0) - totalSalesLastMonth[0].orderCount) / totalSalesLastMonth[0].orderCount * 100
          : 0
      }
    };
    
    res.status(200).json(response);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener resumen del dashboard');
  }
};
