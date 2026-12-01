const { createTransporter } = require('../config/emailConfig');
const Configuration = require('../models/Configuration');

const normalizeOrigin = (url) => (typeof url === 'string' && url.trim() ? url.trim().replace(/\/+$/, '') : null);

// Servicio de email para la aplicación
class EmailService {
  constructor() {
    this.transporterPromise = null;
    this.defaultEmail = process.env.EMAIL_FROM || null;
  }

  getTransporter() {
    if (!this.transporterPromise) this.transporterPromise = createTransporter();
    return this.transporterPromise;
  }

  async getBusinessInfo() {
    let config = null;
    try {
      config = await Configuration.findOne({ isDefault: true });
    } catch (_) {
      config = null;
    }

    const baseUrl = normalizeOrigin(process.env.FRONTEND_URL);
    const whatsapp = config?.socialLinks?.whatsapp || process.env.STORE_WHATSAPP || null;
    const storePhone = config?.contactInfo?.phone || whatsapp || process.env.STORE_PHONE || null;
    const storeAddress = config?.contactInfo?.address || process.env.STORE_ADDRESS || null;
    const storeEmail = config?.contactInfo?.email || process.env.STORE_EMAIL || this.defaultEmail || null;
    const instagramLink = config?.socialLinks?.instagram || null;
    const facebookLink = config?.socialLinks?.facebook || null;
    const bankDetailsText = config?.paymentOptions?.bankTransfer?.accountDetails || null;

    return {
      storeName: config?.storeName || 'Madame Pastel',
      storeLogo: baseUrl && config?.logoUrl ? `${baseUrl}${config.logoUrl.startsWith('/') ? '' : '/'}${config.logoUrl}` : null,
      storeEmail,
      storePhone,
      storeAddress,
      whatsappNumber: whatsapp,
      instagramLink,
      facebookLink,
      baseUrl,
      bankAccountDetails: bankDetailsText,
      bankAccountName: process.env.BANK_ACCOUNT_NAME || null,
      bankAccountCBU: process.env.BANK_CBU || null,
      bankAccountAlias: process.env.BANK_ALIAS || null,
      bankName: process.env.BANK_NAME || null
    };
  }

  // Función para enviar un correo genérico
  async sendEmail(options) {
    try {
      const business = await this.getBusinessInfo();
      const mailOptions = {
        from: options.from || this.defaultEmail || business.storeEmail,
        to: options.to,
        subject: options.subject,
        template: options.template,
        context: {
          ...options.context,
          storeName: business.storeName,
          storeLogo: business.storeLogo,
          storeEmail: business.storeEmail,
          storePhone: business.storePhone,
          storeAddress: business.storeAddress,
          currentYear: new Date().getFullYear(),
          instagramLink: business.instagramLink,
          facebookLink: business.facebookLink,
          unsubscribeLink: business.baseUrl ? `${business.baseUrl}/unsubscribe` : null
        }
      };

      const transporter = await this.getTransporter();
      const info = await transporter.sendMail(mailOptions);
      console.log('Email sent:', info.messageId);
      return { success: true, messageId: info.messageId };
    } catch (error) {
      console.error('Error sending email:', error);
      return { success: false, error: error.message };
    }
  }

  // Enviar confirmación de pedido
  async sendOrderConfirmation(order, customerArg) {
    const business = await this.getBusinessInfo();
    const customer = customerArg || order.customer || {};
    const paymentMethod = order.paymentMethod || 'transfer';
    const rawItems = order.products || order.items || [];

    const items = rawItems.map(item => {
      const price = Number(item.price || 0);
      const quantity = Number(item.quantity || 0);
      return {
        name: item.name,
        quantity,
        price: price.toFixed(2),
        subtotal: (price * quantity).toFixed(2),
        options: item.options || null
      };
    });

    const computedSubtotal = rawItems.reduce((sum, item) => sum + Number(item.price || 0) * Number(item.quantity || 0), 0);
    const totalAmount = Number(order.totalAmount ?? order.total ?? computedSubtotal);

    const orderDate = new Date(order.createdAt || Date.now()).toLocaleDateString('es-AR', {
      day: '2-digit', month: '2-digit', year: 'numeric'
    });

    const targetDate = order.pickupDate ? new Date(order.pickupDate) : new Date(Date.now() + 3 * 24 * 60 * 60 * 1000);
    const formattedDeliveryDate = targetDate.toLocaleDateString('es-AR', {
      day: '2-digit', month: '2-digit', year: 'numeric'
    });

    const context = {
      customerName: customer.name || customer.username || customer.firstName || 'Cliente',
      orderNumber: String(order._id).slice(-8).toUpperCase(),
      orderDate,
      orderStatus: this.getOrderStatusText(order.status),
      items,
      subtotal: computedSubtotal.toFixed(2),
      deliveryFee: order.deliveryFee ? Number(order.deliveryFee).toFixed(2) : null,
      discountAmount: order.discountAmount ? Number(order.discountAmount).toFixed(2) : null,
      total: totalAmount.toFixed(2),
      delivery: true,
      deliveryAddress: customer.address || order.shippingAddress?.street || null,
      deliveryCity: order.shippingAddress?.city || null,
      deliveryZipCode: order.shippingAddress?.zipCode || null,
      deliveryInstructions: order.notes || order.shippingAddress?.instructions || 'Sin instrucciones adicionales',
      deliveryDate: formattedDeliveryDate,
      deliveryTime: order.deliveryTime || null,
      paymentMethod: this.getPaymentMethodText(paymentMethod),
      transferInstructions: paymentMethod === 'transfer' && Boolean(business.bankAccountDetails || business.bankAccountCBU || business.bankAccountAlias),
      bankAccountDetails: business.bankAccountDetails,
      bankAccountName: business.bankAccountName,
      bankAccountCBU: business.bankAccountCBU,
      bankAccountAlias: business.bankAccountAlias,
      bankName: business.bankName,
      whatsappNumber: business.whatsappNumber,
      orderTrackingLink: business.baseUrl ? `${business.baseUrl}/checkout/success?external_reference=${order._id}` : null
    };

    return this.sendEmail({
      to: customer.email,
      subject: '¡Tu pedido ha sido confirmado! - Madame Pastel',
      template: 'order-confirmation',
      context
    });
  }

  // Enviar notificación de cambio de estado del pedido
  async sendOrderStatusUpdate(order, customerArg) {
    const business = await this.getBusinessInfo();
    const customer = customerArg || order.customer || {};
    const statusText = this.getOrderStatusText(order.status);
    const statusDescription = this.getOrderStatusDescription(order.status);

    const context = {
      customerName: customer.name || customer.username || customer.firstName || 'Cliente',
      orderNumber: String(order._id).slice(-8).toUpperCase(),
      orderStatus: statusText,
      statusDescription,
      orderDate: new Date(order.createdAt || Date.now()).toLocaleDateString('es-AR'),
      whatsappNumber: business.whatsappNumber,
      orderTrackingLink: business.baseUrl ? `${business.baseUrl}/checkout/success?external_reference=${order._id}` : null
    };

    return this.sendEmail({
      to: customer.email,
      subject: `Tu pedido ha sido ${statusText.toLowerCase()} - Madame Pastel`,
      template: 'order-status-update',
      context
    });
  }

  // Enviar notificación de promoción
  async sendPromotionNotification(promotion, customer) {
    const business = await this.getBusinessInfo();
    const startDate = promotion.promotionStartDate
      ? new Date(promotion.promotionStartDate).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })
      : null;

    const endDate = promotion.promotionEndDate
      ? new Date(promotion.promotionEndDate).toLocaleDateString('es-AR', { day: '2-digit', month: '2-digit' })
      : null;

    const products = (promotion.products || []).map(product => ({
      name: product.name,
      image: product.image,
      originalPrice: Number(product.price || 0).toFixed(2),
      discountedPrice: (Number(product.price || 0) * (1 - Number(promotion.discountPercentage || 0) / 100)).toFixed(2)
    }));

    const context = {
      customerName: customer.name || customer.username || customer.firstName || 'Estimado/a',
      promotionName: promotion.promotionName || 'Ofertas Especiales',
      promotionDescription: promotion.promotionDescription || 'Aprovechá estas ofertas por tiempo limitado',
      promotionImage: promotion.promotionImage || null,
      discountPercentage: promotion.discountPercentage,
      startDate,
      endDate,
      products,
      promotionLink: business.baseUrl ? `${business.baseUrl}/promociones` : null
    };

    return this.sendEmail({
      to: customer.email,
      subject: `${promotion.promotionName || 'Ofertas Especiales'} - Madame Pastel`,
      template: 'promotion-notification',
      context
    });
  }

  // Enviar recordatorio de carrito abandonado
  async sendAbandonedCartReminder(cart, customer) {
    const business = await this.getBusinessInfo();
    const items = (cart.items || []).map(item => ({
      name: item.product.name,
      image: item.product.image,
      price: Number(item.product.price || 0).toFixed(2),
      quantity: item.quantity
    }));

    const context = {
      customerName: customer.name || customer.username || customer.firstName || 'Estimado/a',
      items,
      cartTotal: Number(cart.total || 0).toFixed(2),
      cartLink: business.baseUrl ? `${business.baseUrl}/carrito` : null
    };

    return this.sendEmail({
      to: customer.email,
      subject: '¿Olvidaste algo en tu carrito? - Madame Pastel',
      template: 'abandoned-cart',
      context
    });
  }

  // Enviar bienvenida al cliente
  async sendWelcome(customer) {
    const business = await this.getBusinessInfo();
    const context = {
      customerName: customer.name || customer.username || customer.firstName || 'Estimado/a',
      loginLink: business.baseUrl ? `${business.baseUrl}/login` : null
    };

    return this.sendEmail({
      to: customer.email,
      subject: '¡Bienvenido/a a Madame Pastel!',
      template: 'welcome',
      context
    });
  }

  // Obtener texto de estado del pedido
  getOrderStatusText(status) {
    const statusMap = {
      pending: 'Pendiente',
      confirmed: 'Confirmado',
      preparing: 'En preparación',
      ready: 'Listo para enviar',
      delivered: 'Entregado',
      cancelled: 'Cancelado'
    };

    return statusMap[status] || 'Procesando';
  }

  // Obtener descripción de estado del pedido
  getOrderStatusDescription(status) {
    const descriptionMap = {
      pending: 'Tu pedido está pendiente de confirmación.',
      confirmed: 'Hemos confirmado tu pedido y pronto comenzaremos a prepararlo.',
      preparing: 'Tu pedido está siendo preparado con todo el cariño y detalle que caracteriza a Madame Pastel.',
      ready: 'Tu pedido está listo para ser enviado a la dirección indicada.',
      delivered: 'Tu pedido ha sido entregado con éxito.',
      cancelled: 'Tu pedido ha sido cancelado.'
    };

    return descriptionMap[status] || 'Tu pedido está siendo procesado.';
  }

  // Obtener texto de método de pago
  getPaymentMethodText(method) {
    const methodMap = {
      card: 'Tarjeta de crédito/débito',
      transfer: 'Transferencia bancaria',
      mercadopago: 'Mercado Pago',
      cash: 'Efectivo',
      cashOnDelivery: 'Efectivo contra entrega'
    };

    return methodMap[method] || 'Método de pago no especificado';
  }
}

module.exports = new EmailService();
