const crypto = require('crypto');

const newObjectId = () => crypto.randomBytes(12).toString('hex');

const getPath = (doc, path) => path.split('.').reduce((value, key) => (value == null ? undefined : value[key]), doc);

const setPath = (doc, path, value) => {
  const keys = path.split('.');
  const last = keys.pop();
  const target = keys.reduce((node, key) => {
    if (node[key] == null) node[key] = {};
    return node[key];
  }, doc);
  target[last] = value;
};

const comparable = (value) => {
  if (value instanceof Date) return value.getTime();
  if (value && typeof value === 'object' && typeof value.toHexString === 'function') return value.toHexString();
  if (value && typeof value === 'object' && value._id !== undefined) return String(value._id);
  return value;
};

const sameValue = (left, right) => {
  const a = comparable(left);
  const b = comparable(right);
  if (typeof a === 'string' || typeof b === 'string') return String(a) === String(b);
  return a === b;
};

const matchesCondition = (value, condition) => {
  const isOperatorObject = condition && typeof condition === 'object' && !(condition instanceof Date) &&
    !Array.isArray(condition) && Object.keys(condition).some(key => key.startsWith('$'));
  if (!isOperatorObject) {
    if (Array.isArray(value)) return value.some(item => sameValue(item, condition));
    return sameValue(value, condition);
  }
  return Object.entries(condition).every(([operator, operand]) => {
    const current = comparable(value);
    const target = comparable(operand);
    switch (operator) {
      case '$eq': return sameValue(value, operand);
      case '$ne': return !sameValue(value, operand);
      case '$gt': return current > target;
      case '$gte': return current >= target;
      case '$lt': return current < target;
      case '$lte': return current <= target;
      case '$in': return operand.some(item => sameValue(value, item));
      case '$nin': return !operand.some(item => sameValue(value, item));
      case '$exists': return (value !== undefined) === Boolean(operand);
      default: throw new Error(`Unsupported query operator ${operator}`);
    }
  });
};

const resolveOperand = (doc, operand) => (
  typeof operand === 'string' && operand.startsWith('$') ? getPath(doc, operand.slice(1)) : operand
);
const evaluateExpr = (doc, expr) => {
  const [operator, args] = Object.entries(expr)[0];
  const [left, right] = args.map(arg => resolveOperand(doc, arg));
  switch (operator) {
    case '$lte': return left <= right;
    case '$lt': return left < right;
    case '$gte': return left >= right;
    case '$gt': return left > right;
    case '$eq': return left === right;
    default: throw new Error(`Unsupported $expr operator ${operator}`);
  }
};
const matches = (doc, filter = {}) => Object.entries(filter || {}).every(([key, condition]) => {
  if (key === '$or') return condition.some(sub => matches(doc, sub));
  if (key === '$and') return condition.every(sub => matches(doc, sub));
  if (key === '$nor') return !condition.some(sub => matches(doc, sub));
  if (key === '$expr') return evaluateExpr(doc, condition);
  return matchesCondition(getPath(doc, key), condition);
});

const applyUpdate = (doc, update = {}) => {
  const hasOperators = Object.keys(update).some(key => key.startsWith('$'));
  const plain = hasOperators ? update.$set || {} : update;
  for (const [path, value] of Object.entries(plain)) setPath(doc, path, value);
  for (const [path, amount] of Object.entries(update.$inc || {})) {
    setPath(doc, path, (getPath(doc, path) || 0) + amount);
  }
  for (const [path, value] of Object.entries(update.$setOnInsert || {})) {
    if (getPath(doc, path) === undefined) setPath(doc, path, value);
  }
};

const selectCalls = [];
const createQuery = (resolver) => {
  const query = {
    populate: () => query,
    select: (fields) => { selectCalls.push(fields); return query; },
    sort: () => query,
    limit: () => query,
    skip: () => query,
    lean: () => query,
    session: () => query,
    exec: () => Promise.resolve().then(resolver),
    then: (resolve, reject) => query.exec().then(resolve, reject),
    catch: (reject) => query.exec().catch(reject)
  };
  return query;
};

const validationError = (path, value) => {
  const error = new Error(`\`${value}\` is not a valid enum value for path \`${path}\``);
  error.name = 'ValidationError';
  return error;
};

/**
 * In-memory stand-in for a Mongoose model. Documents are plain objects with
 * `save`/`deleteOne`, and statics cover the subset of the API the controllers use.
 * `enums` maps paths to allowed values and is only enforced when the caller asks
 * for validation (`save()` or `runValidators: true`), mirroring Mongoose.
 */
const createModel = (name, { defaults = () => ({}), enums = {}, castIds = false } = {}) => {
  const castId = (id) => {
    if (castIds && !/^[0-9a-fA-F]{24}$/.test(String(id))) {
      const error = new Error(`Cast to ObjectId failed for value "${id}" (type string) at path "_id" for model "${name}"`);
      error.name = 'CastError';
      throw error;
    }
  };
  const store = new Map();
  const aggregateCalls = [];
  const countCalls = [];

  const validate = (doc) => {
    for (const [path, allowed] of Object.entries(enums)) {
      const value = getPath(doc, path);
      if (value !== undefined && !allowed.includes(value)) throw validationError(path, value);
    }
  };

  const attach = (doc) => {
    Object.defineProperty(doc, 'save', {
      enumerable: false,
      configurable: true,
      value: async function save() {
        validate(this);
        store.set(String(this._id), this);
        return this;
      }
    });
    Object.defineProperty(doc, 'deleteOne', {
      enumerable: false,
      configurable: true,
      value: async function deleteOne() {
        store.delete(String(this._id));
        return { deletedCount: 1 };
      }
    });
    Object.defineProperty(doc, 'toObject', {
      enumerable: false,
      configurable: true,
      value: function toObject() { return { ...this }; }
    });
    return doc;
  };

  function Model(data = {}) {
    Object.assign(this, defaults(), data);
    if (this._id === undefined) this._id = newObjectId();
    if (this.createdAt === undefined) this.createdAt = new Date();
    attach(this);
  }

  const findAll = (filter) => [...store.values()].filter(doc => matches(doc, filter));

  const updateFirst = (filter, update, options = {}) => {
    const doc = findAll(filter)[0];
    if (!doc) return null;
    const before = { ...doc };
    const candidate = JSON.parse(JSON.stringify(doc));
    applyUpdate(candidate, update);
    if (options.runValidators) validate(candidate);
    applyUpdate(doc, update);
    return options.new || options.returnDocument === 'after' ? doc : before;
  };

  Object.assign(Model, {
    modelName: name,
    insert(data) {
      const doc = new Model(data);
      store.set(String(doc._id), doc);
      return doc;
    },
    all: () => [...store.values()],
    get: (id) => store.get(String(id)),
    reset() {
      store.clear();
      aggregateCalls.length = 0;
      countCalls.length = 0;
      selectCalls.length = 0;
    },
    aggregateCalls,
    countCalls,
    find: jest.fn((filter) => createQuery(() => findAll(filter))),
    findOne: jest.fn((filter) => createQuery(() => findAll(filter)[0] || null)),
    findById: jest.fn((id) => createQuery(() => { castId(id); return store.get(String(id)) || null; })),
    findOneAndUpdate: jest.fn((filter, update, options) => createQuery(() => updateFirst(filter, update, options))),
    findByIdAndUpdate: jest.fn((id, update, options) => createQuery(() => castId(id) || updateFirst({ _id: String(id) }, update, options))),
    updateOne: jest.fn((filter, update, options) => createQuery(() => {
      const result = updateFirst(filter, update, options);
      return { acknowledged: true, matchedCount: result ? 1 : 0, modifiedCount: result ? 1 : 0 };
    })),
    updateMany: jest.fn((filter, update) => createQuery(() => {
      const docs = findAll(filter);
      docs.forEach(doc => applyUpdate(doc, update));
      return { acknowledged: true, matchedCount: docs.length, modifiedCount: docs.length };
    })),
    deleteOne: jest.fn((filter) => createQuery(() => {
      const doc = findAll(filter)[0];
      if (doc) store.delete(String(doc._id));
      return { deletedCount: doc ? 1 : 0 };
    })),
    deleteMany: jest.fn((filter) => createQuery(() => {
      const docs = findAll(filter);
      docs.forEach(doc => store.delete(String(doc._id)));
      return { deletedCount: docs.length };
    })),
    findByIdAndDelete: jest.fn((id) => createQuery(() => {
      const doc = store.get(String(id)) || null;
      if (doc) store.delete(String(id));
      return doc;
    })),
    findOneAndDelete: jest.fn((filter) => createQuery(() => {
      const doc = findAll(filter)[0] || null;
      if (doc) store.delete(String(doc._id));
      return doc;
    })),
    countDocuments: jest.fn((filter) => createQuery(() => {
      countCalls.push(filter);
      return findAll(filter).length;
    })),
    aggregate: jest.fn((pipeline) => createQuery(() => {
      aggregateCalls.push(pipeline);
      return [];
    })),
    create: jest.fn(async (data) => Model.insert(data))
  });

  return Model;
};

const makeResponse = () => {
  const res = {
    statusCode: 200,
    body: undefined,
    status: jest.fn(code => { res.statusCode = code; return res; }),
    json: jest.fn(body => { res.body = body; return res; }),
    send: jest.fn(body => { res.body = body; return res; }),
    sendStatus: jest.fn(code => { res.statusCode = code; return res; }),
    set: jest.fn(() => res),
    setHeader: jest.fn(() => res)
  };
  return res;
};

const makeRequest = ({ body = {}, params = {}, query = {}, headers = {}, user } = {}) => ({
  body,
  params,
  query,
  headers,
  user,
  ip: '203.0.113.10',
  header(name) { return headers[name] ?? headers[String(name).toLowerCase()]; },
  get(name) { return this.header(name); }
});

const ORDER_ENUMS = {
  status: ['pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled'],
  paymentStatus: ['pending', 'completed', 'failed'],
  paymentMethod: ['mercadopago', 'transfer', 'cash', 'cashOnDelivery']
};

module.exports = { createModel, makeResponse, makeRequest, newObjectId, ORDER_ENUMS, selectCalls };
