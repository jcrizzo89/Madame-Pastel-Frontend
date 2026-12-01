process.env.JWT_SECRET = 'inventory-validation-unit-secret';

jest.mock('mercadopago', () => ({
  MercadoPagoConfig: jest.fn(),
  Preference: jest.fn(() => ({ create: jest.fn() })),
  Payment: jest.fn(() => ({ get: jest.fn() }))
}));
jest.mock('../models/Product', () => require('./helpers/inMemoryModels').createModel('Product', { castIds: true }));
jest.mock('../models/Inventory', () => require('./helpers/inMemoryModels').createModel('Inventory'));
jest.mock('../models/User', () => require('./helpers/inMemoryModels').createModel('User'));
jest.mock('../models/Order', () => require('./helpers/inMemoryModels').createModel('Order'));

const request = require('supertest');
const jwt = require('jsonwebtoken');
const app = require('../server');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const User = require('../models/User');
const { validateObjectId } = require('../middleware/validateObjectId');
const { sendServerError } = require('../utils/httpErrors');
const { makeRequest, makeResponse } = require('./helpers/inMemoryModels');

const PRODUCT_ID = '507f1f77bcf86cd799439011';
const ADMIN_ID = '507f1f77bcf86cd799439099';
const asAdmin = (test) => test.set('Authorization', `Bearer ${jwt.sign({ id: ADMIN_ID }, process.env.JWT_SECRET)}`);

beforeEach(() => {
  [Product, Inventory, User].forEach(model => model.reset());
  User.insert({ _id: ADMIN_ID, username: 'admin', role: 'admin', active: true });
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('updateProduct y pendingProduction (1.23)', () => {
  it('sincroniza currentStock sin borrar ni alterar pendingProduction', async () => {
    Product.insert({ _id: PRODUCT_ID, name: 'Torta', description: 'Rica', price: 1000, stock: 5, category: 'Tortas' });
    const inventory = Inventory.insert({
      product: PRODUCT_ID,
      initialStock: 10,
      currentStock: 5,
      pendingProduction: 4,
      reorderLevel: 3
    });

    const res = await asAdmin(request(app).put(`/api/products/${PRODUCT_ID}`)).send({ stock: 12 });

    expect(res.status).toBe(200);
    expect(Product.get(PRODUCT_ID).stock).toBe(12);
    expect(inventory.currentStock).toBe(12);
    expect(inventory.pendingProduction).toBe(4);
  });
});

describe('validateObjectId y sendServerError (1.24)', () => {
  it('validateObjectId responde 400 con ID inválido y llama next con ID válido', () => {
    const middleware = validateObjectId('id');
    const badRes = makeResponse();
    const badNext = jest.fn();
    middleware(makeRequest({ params: { id: 'bad-id' } }), badRes, badNext);
    expect(badRes.statusCode).toBe(400);
    expect(badNext).not.toHaveBeenCalled();

    const okRes = makeResponse();
    const okNext = jest.fn();
    middleware(makeRequest({ params: { id: PRODUCT_ID } }), okRes, okNext);
    expect(okNext).toHaveBeenCalledTimes(1);
  });

  it('sendServerError devuelve 400 en CastError/ValidationError y oculta error.message en 500', () => {
    const castRes = makeResponse();
    sendServerError(castRes, Object.assign(new Error('cast'), { name: 'CastError' }));
    expect(castRes.statusCode).toBe(400);

    const valRes = makeResponse();
    sendServerError(valRes, Object.assign(new Error('val'), { name: 'ValidationError' }));
    expect(valRes.statusCode).toBe(400);

    const errRes = makeResponse();
    sendServerError(errRes, new Error('secret-db-connection-string'), 'Error controlado');
    expect(errRes.statusCode).toBe(500);
    expect(errRes.body).toEqual({ message: 'Error controlado' });
    expect(JSON.stringify(errRes.body)).not.toContain('secret-db-connection-string');
  });

  it('createProduct y updateProduct rechazan campos no permitidos y valores negativos', async () => {
    const badField = await asAdmin(request(app).post('/api/products')).send({
      name: 'Torta', description: 'Rica', price: 1000, stock: 2, category: 'Tortas', __protoPollutionTest: true
    });
    const negativePrice = await asAdmin(request(app).post('/api/products')).send({
      name: 'Torta', description: 'Rica', price: -5, stock: 2, category: 'Tortas'
    });

    expect(badField.status).toBe(400);
    expect(negativePrice.status).toBe(400);
    expect(Product.all()).toHaveLength(0);
  });
});
