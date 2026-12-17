const app = require('../server');

const { parseAllowedOrigins, createDbReadinessMiddleware } = app;

describe('CORS multi-origin parsing (parseAllowedOrigins)', () => {
  test('parses a single origin', () => {
    expect(parseAllowedOrigins('https://madamepastemdp.onrender.com', 'production')).toEqual([
      'https://madamepastemdp.onrender.com'
    ]);
  });

  test('parses comma-separated origins trimming whitespace and ignoring empties', () => {
    expect(
      parseAllowedOrigins(
        ' https://madame-pastel-web.onrender.com , , https://madamepastemdp.onrender.com ',
        'production'
      )
    ).toEqual([
      'https://madame-pastel-web.onrender.com',
      'https://madamepastemdp.onrender.com'
    ]);
  });

  test('returns empty array in production when FRONTEND_URL is missing', () => {
    expect(parseAllowedOrigins('', 'production')).toEqual([]);
  });

  test('returns wildcard in development when FRONTEND_URL is missing', () => {
    expect(parseAllowedOrigins('', 'development')).toBe('*');
  });
});

describe('DB readiness middleware (createDbReadinessMiddleware)', () => {
  const createRes = () => {
    const res = {};
    res.status = jest.fn().mockReturnValue(res);
    res.json = jest.fn().mockReturnValue(res);
    return res;
  };

  test('returns 503 immediately when mongoose readyState is disconnected (0)', () => {
    const middleware = createDbReadinessMiddleware(
      { connection: { readyState: 0 } },
      { bypassInTest: false }
    );
    const res = createRes();
    const next = jest.fn();

    middleware({}, res, next);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(res.json).toHaveBeenCalledWith(
      expect.objectContaining({
        success: false,
        message: expect.stringMatching(/Base de datos temporalmente no disponible/i)
      })
    );
    expect(next).not.toHaveBeenCalled();
  });

  test('returns 503 immediately when mongoose readyState is connecting (2)', () => {
    const middleware = createDbReadinessMiddleware(
      { connection: { readyState: 2 } },
      { bypassInTest: false }
    );
    const res = createRes();
    const next = jest.fn();

    middleware({}, res, next);

    expect(res.status).toHaveBeenCalledWith(503);
    expect(next).not.toHaveBeenCalled();
  });

  test('calls next() when mongoose readyState is connected (1)', () => {
    const middleware = createDbReadinessMiddleware(
      { connection: { readyState: 1 } },
      { bypassInTest: false }
    );
    const res = createRes();
    const next = jest.fn();

    middleware({}, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });

  test('bypasses check in NODE_ENV=test by default', () => {
    const middleware = createDbReadinessMiddleware({ connection: { readyState: 0 } });
    const res = createRes();
    const next = jest.fn();

    middleware({}, res, next);

    expect(next).toHaveBeenCalledTimes(1);
    expect(res.status).not.toHaveBeenCalled();
  });
});
