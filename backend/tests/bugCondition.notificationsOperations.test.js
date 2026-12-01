/**
 * Property 1: Bug Condition (áreas G, H e I del backend, más validación del modelo Product).
 * **Validates: Requirements 2.20, 2.21, 2.24, 2.26, 2.27, 2.29**
 */
const fs = require('fs');
const path = require('path');
const vm = require('vm');

process.env.JWT_SECRET = 'bug-condition-secret-for-tests-only';

jest.mock('mercadopago', () => ({
  MercadoPagoConfig: jest.fn(),
  Preference: jest.fn(() => ({ create: jest.fn() })),
  Payment: jest.fn(() => ({ get: jest.fn() }))
}));
jest.mock('../config/emailConfig', () => ({ createTransporter: jest.fn() }));
jest.mock('../services/emailService', () => ({
  sendOrderConfirmation: jest.fn(),
  sendOrderStatusUpdate: jest.fn(),
  sendPromotionNotification: jest.fn()
}));
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product'));
jest.mock('../models/User', () => require('./helpers/inMemoryModels').createModel('User'));
jest.mock('../models/Order', () => require('./helpers/inMemoryModels').createModel('Order'));
jest.mock('../models/Category', () => require('./helpers/inMemoryModels').createModel('Category'));
jest.mock('../models/Configuration', () => require('./helpers/inMemoryModels').createModel('Configuration'));

const { createTransporter } = require('../config/emailConfig');
const emailService = require('../services/emailService');
const realEmailService = jest.requireActual('../services/emailService');
const Product = require('../models/Product');
const User = require('../models/User');
const Order = require('../models/Order');
const Category = require('../models/Category');
const Configuration = require('../models/Configuration');
const notificationRoutes = require('../routes/notificationRoutes');
const categoryController = require('../controllers/categoryController');
const configController = require('../controllers/configController');
const app = require('../server');
const { makeRequest, makeResponse } = require('./helpers/inMemoryModels');

const ROOT = path.resolve(__dirname, '..', '..');
const ORDER_ID = '507f1f77bcf86cd799439022';
const PROMOTION_ID = '507f1f77bcf86cd799439033';

const lastHandler = (router, routePath, method) => {
  const layer = router.stack.find(item => item.route?.path === routePath && item.route.methods[method]);
  return layer.route.stack[layer.route.stack.length - 1].handle;
};

const flush = () => new Promise(resolve => setImmediate(resolve));

beforeEach(() => {
  [Product, User, Order, Category, Configuration].forEach(model => model.reset());
  jest.clearAllMocks();
  jest.spyOn(console, 'error').mockImplementation(() => {});
  jest.spyOn(console, 'log').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Área G: correos de pedido', () => {
  const order = {
    _id: ORDER_ID,
    createdAt: new Date(),
    status: 'confirmed',
    paymentMethod: 'transfer',
    customer: { name: 'Ana', email: 'ana@example.com', phone: '2235551234', address: 'San Martín 2450' },
    products: [{ productId: PROMOTION_ID, name: 'Torta', quantity: 2, price: 1000 }],
    totalAmount: 2000
  };
  let sendMail;

  beforeEach(() => {
    sendMail = jest.fn().mockResolvedValue({ messageId: 'message-1' });
    createTransporter.mockResolvedValue({ sendMail });
    realEmailService.transporterPromise = null;
  });

  it('arma la confirmación con products, totalAmount y customer.name', async () => {
    await realEmailService.sendOrderConfirmation(order, order.customer);

    const { context } = sendMail.mock.calls[0][0];
    expect(context).toMatchObject({ customerName: 'Ana', total: '2000.00' });
    expect(context.items).toHaveLength(1);
  });

  it('usa customer.name como nombre en la actualización de estado', async () => {
    await realEmailService.sendOrderStatusUpdate(order, order.customer);

    expect(sendMail.mock.calls[0][0].context.customerName).toBe('Ana');
  });

  it('no envía datos de ejemplo del negocio en el correo', async () => {
    await realEmailService.sendOrderStatusUpdate(order, order.customer);

    const serialized = JSON.stringify(sendMail.mock.calls[0][0].context);
    ['Calle Ejemplo 123', '0000000000000000000000', '+54 9 223 123 4567', 'madamepastel.com']
      .forEach(placeholder => expect(serialized).not.toContain(placeholder));
  });
});

describe('Área G: rutas de notificación', () => {
  it('envía la notificación de pedido usando el cliente embebido en el pedido', async () => {
    Order.insert({ _id: ORDER_ID, customer: { name: 'Ana', email: 'ana@example.com', phone: '1' }, products: [], totalAmount: 0 });
    emailService.sendOrderConfirmation.mockResolvedValue({ success: true, messageId: 'message-1' });

    const res = makeResponse();
    await lastHandler(notificationRoutes, '/order-notification', 'post')(
      makeRequest({ body: { orderId: ORDER_ID, notificationType: 'confirmation' } }), res
    );

    expect(res.statusCode).toBe(200);
    expect(emailService.sendOrderConfirmation).toHaveBeenCalled();
  });

  it('exige userSegment o excluye a los administradores de los destinatarios de una promoción', async () => {
    Product.insert({ _id: PROMOTION_ID, name: 'Pascua', price: 1000, seasonalPromotion: true, promotionName: 'Pascua' });
    User.insert({ username: 'admin', email: 'admin@example.com', role: 'admin', active: true });
    User.insert({ username: 'customer', email: 'customer@example.com', role: 'customer', active: true });
    emailService.sendPromotionNotification.mockResolvedValue({ success: true });

    const res = makeResponse();
    await lastHandler(notificationRoutes, '/send-promotion', 'post')(
      makeRequest({ body: { promotionId: PROMOTION_ID } }), res
    );
    await flush();

    const adminRecipients = emailService.sendPromotionNotification.mock.calls
      .map(([, user]) => user)
      .filter(user => ['admin', 'superadmin', 'staff'].includes(user.role));
    if (res.statusCode !== 400) expect(adminRecipients).toEqual([]);
  });
});

describe('Área H: eliminación con la API vigente de Mongoose', () => {
  it('deleteCategory elimina con deleteOne y responde 200', async () => {
    const category = Category.insert({ name: 'Tortas' });

    const res = makeResponse();
    await categoryController.deleteCategory(makeRequest({ params: { id: category._id } }), res);

    expect(res.statusCode).toBe(200);
    expect(Category.all()).toHaveLength(0);
  });

  it('deleteConfig elimina con deleteOne y responde 200', async () => {
    const config = Configuration.insert({ isDefault: false });

    const res = makeResponse();
    await configController.deleteConfig(makeRequest({ params: { id: config._id } }), res);

    expect(res.statusCode).toBe(200);
    expect(Configuration.all()).toHaveLength(0);
  });
});

describe('Modelo Product', () => {
  it('rechaza price y stock negativos', () => {
    const RealProduct = jest.requireActual('../models/Product');

    const error = new RealProduct({ name: 'Torta', price: -1, stock: -1 }).validateSync();

    expect(error.errors.price).toBeDefined();
    expect(error.errors.stock).toBeDefined();
  });
});

describe('Área I: arranque y despliegue', () => {
  const originalEnv = { ...process.env };

  const bootServer = async ({ env, mongoConnect }) => {
    Object.assign(process.env, { NODE_ENV: 'production', MONGODB_URI: 'mongodb://localhost:27017/madame-test' }, env);
    const exit = jest.spyOn(process, 'exit').mockImplementation(() => undefined);
    let thrown;
    let listen;
    jest.isolateModules(() => {
      const express = require('express');
      const mongoose = require('mongoose');
      listen = jest.spyOn(express.application, 'listen').mockReturnValue({});
      jest.spyOn(mongoose, 'connect').mockImplementation(mongoConnect);
      try {
        require('../server');
      } catch (error) {
        thrown = error;
      }
    });
    await flush();
    await flush();
    return { exit, thrown, listen };
  };

  afterEach(() => {
    Object.keys(process.env).forEach(key => { if (!(key in originalEnv)) delete process.env[key]; });
    Object.assign(process.env, originalEnv);
  });

  it('configura trust proxy para ver la IP real detrás de Render', () => {
    expect(app.get('trust proxy')).toBeTruthy();
  });

  it('se niega a iniciar en producción sin FRONTEND_URL', async () => {
    delete process.env.FRONTEND_URL;

    const { exit, thrown, listen } = await bootServer({ env: {}, mongoConnect: () => Promise.resolve() });

    const aborted = Boolean(thrown) || exit.mock.calls.some(([code]) => code !== 0 && code !== undefined);
    expect({ aborted, listening: listen.mock.calls.length > 0 && !aborted }).toEqual({ aborted: true, listening: false });
  });

  it('termina el proceso con código distinto de 0 si falla la conexión a MongoDB', async () => {
    const { exit } = await bootServer({
      env: { FRONTEND_URL: 'https://shop.example.test' },
      mongoConnect: () => Promise.reject(new Error('connection refused'))
    });

    expect(exit).toHaveBeenCalled();
    expect(exit.mock.calls[0][0]).not.toBe(0);
  });

  it('render.yaml declara MERCADO_PAGO_ACCESS_TOKEN', () => {
    const renderConfig = fs.readFileSync(path.join(ROOT, 'render.yaml'), 'utf8');

    expect(renderConfig).toContain('MERCADO_PAGO_ACCESS_TOKEN');
  });

  it('no incluye backend/error.txt en el repositorio', () => {
    expect(fs.existsSync(path.join(ROOT, 'backend', 'error.txt'))).toBe(false);
  });

  it('la documentación no afirma que el sistema no procesa pagos en línea', () => {
    const doc = fs.readFileSync(path.join(ROOT, 'AUDITORIA_Y_PLAN.md'), 'utf8');

    expect(doc).not.toMatch(/no conserva los pedidos dentro del sistema ni procesa pagos en l[ií]nea/);
  });
});

describe('Área I: service worker', () => {
  const runNavigation = async () => {
    const source = fs.readFileSync(path.join(ROOT, 'frontend', 'public', 'service-worker.js'), 'utf8');
    const listeners = {};
    const cached = { body: 'STALE_INDEX' };
    const fresh = { body: 'FRESH_INDEX', status: 200, clone: () => fresh };
    const sandbox = {
      console,
      Promise,
      fetch: jest.fn().mockResolvedValue(fresh),
      caches: {
        match: jest.fn().mockResolvedValue(cached),
        open: jest.fn().mockResolvedValue({ put: jest.fn(), addAll: jest.fn() }),
        keys: jest.fn().mockResolvedValue([]),
        delete: jest.fn()
      }
    };
    sandbox.self = { addEventListener: (type, handler) => { listeners[type] = handler; }, skipWaiting: jest.fn(), clients: { claim: jest.fn() } };
    vm.runInNewContext(source, sandbox);

    let response;
    listeners.fetch({
      request: { method: 'GET', url: 'https://shop.example.test/productos', mode: 'navigate' },
      respondWith: (promise) => { response = promise; }
    });
    return response;
  };

  it('sirve la navegación con la red primero para no mostrar un index.html viejo', async () => {
    const response = await runNavigation();

    expect(response.body).toBe('FRESH_INDEX');
  });
});
