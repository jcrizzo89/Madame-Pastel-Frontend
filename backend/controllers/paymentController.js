const { MercadoPagoConfig, Preference, Payment } = require('mercadopago');
const Order = require('../models/Order');
const mongoose = require('mongoose');
require('../config/loadEnv');
const { clearCache } = require('../middleware/cacheMiddleware');
const {
  ORDER_STATUSES,
  PAYMENT_STATUSES,
  canTransition,
  releaseReservedStock,
  isValidOrderToken
} = require('../services/orderDomain');
const { getMercadoPagoAccessToken, getWebhookUrl } = require('../config/paymentConfig');
const { sendServerError } = require('../utils/httpErrors');

const createMercadoPagoClient = () => new MercadoPagoConfig({
  accessToken: getMercadoPagoAccessToken()
});

const CLOSED_ORDER_STATUSES = [ORDER_STATUSES.CANCELLED, ORDER_STATUSES.DELIVERED];

// Responds and returns null when the caller cannot modify the order's payment.
const loadOrderForPayment = async (req, res) => {
  const { orderId } = req.body || {};
  if (!mongoose.isValidObjectId(orderId)) {
    res.status(400).json({ message: 'Se requiere un ID de orden válido' });
    return null;
  }
  const order = await Order.findById(orderId).select('+orderTokenHash');
  if (!order) {
    res.status(404).json({ message: 'Orden no encontrada' });
    return null;
  }
  const token = req.get('X-Order-Token');
  if (!token) {
    res.status(401).json({ message: 'Se requiere el token del pedido' });
    return null;
  }
  if (!isValidOrderToken(order, token)) {
    res.status(403).json({ message: 'Token de pedido inválido' });
    return null;
  }
  if (CLOSED_ORDER_STATUSES.includes(order.status) || order.paymentStatus === PAYMENT_STATUSES.COMPLETED) {
    res.status(409).json({ message: 'El pedido ya no admite cambios de pago' });
    return null;
  }
  return order;
};

// Crea la preferencia en Mercado Pago para un pedido existente
const createPreferenceForOrder = async (order) => {
  const orderId = String(order._id);
  const preference = {
    items: order.products.map(item => ({
      id: item.productId.toString(),
      title: item.name,
      quantity: item.quantity,
      unit_price: item.price,
      currency_id: 'ARS'
    })),
    back_urls: {
      success: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/checkout/success`,
      failure: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/checkout/failure`,
      pending: `${process.env.FRONTEND_URL || 'http://localhost:3000'}/checkout/pending`
    },
    auto_return: 'approved',
    external_reference: orderId,
    notification_url: getWebhookUrl()
  };

  const preferenceClient = new Preference(createMercadoPagoClient());
  const response = await preferenceClient.create({ body: preference });
  return { preferenceId: response.id, initPoint: response.init_point };
};

exports.createPreferenceForOrder = createPreferenceForOrder;

// Crear preferencia de pago para MercadoPago
exports.createPaymentPreference = async (req, res) => {
  try {
    const order = await loadOrderForPayment(req, res);
    if (!order) return;

    const { preferenceId, initPoint } = await createPreferenceForOrder(order);

    // Actualizar orden con detalles de pago
    order.paymentDetails = {
      preferenceId,
      initPoint,
      status: 'created'
    };
    await order.save();

    res.status(200).json({
      preferenceId,
      initPoint
    });
  } catch (error) {
    sendServerError(res, error, 'Error al crear preferencia de pago');
  }
};

// Consultar el estado público de un pedido usando su X-Order-Token
exports.getPublicOrderStatus = async (req, res) => {
  try {
    const { orderId } = req.params;
    if (!mongoose.isValidObjectId(orderId)) {
      return res.status(400).json({ message: 'Se requiere un ID de orden válido' });
    }
    const order = await Order.findById(orderId).select('+orderTokenHash');
    if (!order) {
      return res.status(404).json({ message: 'Orden no encontrada' });
    }
    const token = req.get('X-Order-Token');
    if (!token) {
      return res.status(401).json({ message: 'Se requiere el token del pedido' });
    }
    if (!isValidOrderToken(order, token)) {
      return res.status(403).json({ message: 'Token de pedido inválido' });
    }
    return res.status(200).json({
      _id: order._id,
      status: order.status,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod
    });
  } catch (error) {
    return res.status(500).json({ message: 'Error al consultar el estado del pedido' });
  }
};

// Procesar pagos por transferencia
exports.processTransferPayment = async (req, res) => {
  try {
    const order = await loadOrderForPayment(req, res);
    if (!order) return;
    const { transactionDetails } = req.body;

    order.paymentMethod = 'transfer';
    order.expiresAt = undefined;
    order.paymentStatus = 'pending'; // Requiere verificación manual
    order.paymentDetails = {
      ...transactionDetails,
      timestamp: new Date()
    };
    await order.save();
    
    res.status(200).json({
      message: 'Datos de transferencia recibidos, pendiente de verificación',
      order
    });
  } catch (error) {
    sendServerError(res, error, 'Error al procesar pago por transferencia');
  }
};

// Confirmar pago por transferencia (para el admin)
exports.confirmTransferPayment = async (req, res) => {
  try {
    const { orderId } = req.params;
    
    const order = await Order.findById(orderId);
    if (!order) {
      return res.status(404).json({ message: 'Orden no encontrada' });
    }
    
    if (order.paymentMethod !== 'transfer') {
      return res.status(400).json({ message: 'Esta orden no utiliza pago por transferencia' });
    }

    if (CLOSED_ORDER_STATUSES.includes(order.status) || !canTransition(order.status, ORDER_STATUSES.CONFIRMED)) {
      return res.status(409).json({ message: 'El pedido no admite confirmación de pago' });
    }
    
    // Actualizar estado de pago
    order.paymentStatus = 'completed';
    order.status = 'confirmed';
    await order.save();
    
    res.status(200).json({
      message: 'Pago por transferencia confirmado',
      order
    });
  } catch (error) {
    sendServerError(res, error, 'Error al confirmar pago por transferencia');
  }
};

// Recibir notificaciones de MercadoPago
exports.handleWebhook = async (req, res) => {
  try {
    const { query, body } = req;
    const topic = query.topic ?? body?.type;
    const paymentId = query.id ?? body?.data?.id;

    if (topic === 'payment' && paymentId) {
      const paymentClient = new Payment(createMercadoPagoClient());
      const payment = await paymentClient.get({ id: paymentId });

      if (payment && payment.id && mongoose.isValidObjectId(payment.external_reference)) {
        const { external_reference, status } = payment;
        const order = await Order.findById(external_reference);
        const isOpen = order && !CLOSED_ORDER_STATUSES.includes(order.status) &&
          order.paymentStatus !== PAYMENT_STATUSES.COMPLETED;

        if (isOpen) {
          const failed = status === 'rejected' || status === 'cancelled';
          if (status === 'approved') {
            order.paymentStatus = PAYMENT_STATUSES.COMPLETED;
            if (canTransition(order.status, ORDER_STATUSES.CONFIRMED)) order.status = ORDER_STATUSES.CONFIRMED;
          } else if (failed && canTransition(order.status, ORDER_STATUSES.CANCELLED)) {
            order.paymentStatus = PAYMENT_STATUSES.FAILED;
            order.status = ORDER_STATUSES.CANCELLED;
          }
          order.paymentDetails = {
            ...order.paymentDetails,
            mercadopagoStatus: status,
            paymentId,
            lastUpdated: new Date()
          };
          await order.save();

          if (order.status === ORDER_STATUSES.CANCELLED) {
            await releaseReservedStock(order);
            clearCache(['/api/products']);
          }
        }
      }
    }
    
    res.status(200).send('OK');
  } catch (error) {
    console.error('Error en webhook de MercadoPago:', error);
    res.status(500).send('Error processing webhook');
  }
};
