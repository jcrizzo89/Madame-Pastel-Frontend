/**
 * Property 1: Bug Condition (área D del frontend).
 * **Validates: Requirements 2.11, 2.12, 2.13, 2.28**
 */
process.env.REACT_APP_API_URL = 'https://api.example.test';
Object.assign(global, require('util').TextEncoder ? { TextEncoder: require('util').TextEncoder, TextDecoder: require('util').TextDecoder } : {});

jest.mock('axios', () => {
  const instance = {
    get: jest.fn(),
    post: jest.fn(),
    put: jest.fn(),
    patch: jest.fn(),
    delete: jest.fn(),
    defaults: { headers: { common: {} } },
    interceptors: { request: { use: jest.fn() }, response: { use: jest.fn() } }
  };
  instance.create = jest.fn(() => instance);
  return instance;
});
jest.mock('chart.js', () => ({ Chart: { register: jest.fn() } }));
jest.mock('react-chartjs-2', () => {
  const Chart = () => null;
  return { Line: Chart, Bar: Chart, Pie: Chart, Doughnut: Chart };
});
jest.mock('react-toastify', () => ({
  toast: { error: jest.fn(), success: jest.fn(), info: jest.fn(), warn: jest.fn() }
}));
jest.mock('react-router/dom', () => jest.requireActual('../node_modules/react-router/dist/development/dom-export.js'), { virtual: true });
jest.mock('react-router-dom', () => jest.requireActual('../node_modules/react-router-dom/dist/index.js'));
jest.mock('./components/admin/AdminLayout', () => {
  const { Outlet } = require('react-router-dom');
  return () => <Outlet />;
});
jest.mock('./pages/admin/LoginPage', () => () => <div>login-screen</div>);
jest.mock('./pages/admin/DashboardPage', () => () => <div>dashboard-screen</div>);

const { render, screen, waitFor, fireEvent } = require('@testing-library/react');
const { MemoryRouter } = require('react-router-dom');
const axios = require('axios');
const OrdersPage = require('./pages/admin/OrdersPage').default;
const InventoryPage = require('./pages/admin/InventoryPage').default;
const DashboardPageActual = jest.requireActual('./pages/admin/DashboardPage').default;
const DashboardStats = require('./components/admin/dashboard/DashboardStats').default;
const SalesReportComponent = require('./components/admin/reports/SalesReportComponent').default;
const TopProductsReportComponent = require('./components/admin/reports/TopProductsReportComponent').default;
const CategorySalesReportComponent = require('./components/admin/reports/CategorySalesReportComponent').default;
const TrendsReportComponent = require('./components/admin/reports/TrendsReportComponent').default;
const InventoryReportComponent = require('./components/admin/reports/InventoryReportComponent').default;
const AdminRoutes = require('./routes/AdminRoutes').default;
const SideBar = require('./components/admin/SideBar').default;

const API_BASE = 'https://api.example.test/api';
const ORDER_ID = '507f1f77bcf86cd799439022';
const PRODUCT_ID = '507f1f77bcf86cd799439011';
const ORDER_STATUSES = ['pending', 'confirmed', 'preparing', 'ready', 'delivered', 'cancelled'];

const BACKEND_ROUTES = [
  ['get', '/orders'],
  ['get', '/orders/recent'],
  ['patch', '/orders/:id/status'],
  ['get', '/orders/reports/sales-stats'],
  ['get', '/orders/reports/sales-by-category'],
  ['get', '/orders/reports/most-sold'],
  ['get', '/orders/reports/dashboard-summary'],
  ['get', '/inventory'],
  ['post', '/inventory/update'],
  ['post', '/inventory/restock'],
  ['post', '/inventory/sync-all'],
  ['get', '/products'],
  ['get', '/categories'],
  ['get', '/statistics/summary'],
  ['get', '/statistics/most-sold']
];

const routeOf = (url) => String(url).replace(API_BASE, '').split('?')[0].replace(/\/[0-9a-f]{24}(?=\/|$)/g, '/:id');
const routeExists = (verb, url) => String(url).startsWith(API_BASE) &&
  BACKEND_ROUTES.some(([routeVerb, route]) => routeVerb === verb && route === routeOf(url));
const hasAuthorization = (config) => Boolean(config?.headers?.Authorization || axios.defaults.headers.common.Authorization);

const buildOrder = (overrides = {}) => ({
  _id: ORDER_ID,
  customer: { name: 'Ana Pérez', firstName: 'Ana', lastName: 'Pérez', email: 'ana@example.com', phone: '2235551234' },
  shippingAddress: { street: 'San Martín', number: '2450', city: 'Mar del Plata', postalCode: '7600' },
  products: [{ productId: PRODUCT_ID, name: 'Torta Rogel', price: 10000, quantity: 1 }],
  totalAmount: 10000,
  status: 'pending',
  paymentMethod: 'transfer',
  paymentStatus: 'completed',
  createdAt: new Date().toISOString(),
  ...overrides
});

const jwtWith = (payload) => {
  const encode = (value) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
};

const inRouter = (ui, path = '/') => <MemoryRouter initialEntries={[path]}>{ui}</MemoryRouter>;

beforeEach(() => {
  localStorage.clear();
  localStorage.setItem('adminToken', 'token-123');
  Object.values(axios).forEach(value => { if (value?.mockReset) value.mockReset(); });
  axios.create.mockImplementation(() => axios);
  window.alert = jest.fn();
  window.prompt = jest.fn();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Área D: pedidos', () => {
  it('cambia el estado con el verbo PATCH que define el backend', async () => {
    axios.get.mockResolvedValue({ data: [buildOrder()] });
    axios.patch.mockResolvedValue({ data: {} });
    axios.put.mockResolvedValue({ data: {} });
    const { container } = render(<OrdersPage />);

    fireEvent.click(await screen.findByTitle('Ver detalles'));
    fireEvent.click(container.ownerDocument.querySelector('.admin-status-button:not([disabled])'));

    await waitFor(() => expect(window.alert).toHaveBeenCalled());
    const usedVerbs = ['put', 'patch'].filter(verb => axios[verb].mock.calls.some(([url]) => /\/orders\/.+\/status$/.test(url)));
    expect(usedVerbs).toEqual(['patch']);
  });

  it('muestra los seis estados del esquema y "Pagado" cuando el pago está completed', async () => {
    axios.get.mockResolvedValue({ data: ORDER_STATUSES.map(status => buildOrder({ status, _id: `${ORDER_ID.slice(0, -1)}${ORDER_STATUSES.indexOf(status)}` })) });

    const { container } = render(<OrdersPage />);

    expect((await screen.findAllByText('Pagado')).length).toBe(ORDER_STATUSES.length);
    const filterValues = [...container.querySelectorAll('select[name="status"] option')].map(option => option.value);
    expect(filterValues.filter(value => value !== 'all').sort()).toEqual([...ORDER_STATUSES].sort());
  });
});

describe('Área D: inventario', () => {
  it('llama solo a rutas de inventario que existen al reordenar y al recibir stock', async () => {
    axios.get.mockImplementation(async (url) => (
      String(url).endsWith('/products')
        ? { data: [{ _id: PRODUCT_ID, name: 'Torta Rogel', category: 'Tortas', price: 10000, stock: 3 }] }
        : { data: [{ _id: 'inv-1', product: { _id: PRODUCT_ID }, initialStock: 10, currentStock: 3, pendingProduction: 4, reorderLevel: 5 }] }
    ));
    axios.post.mockResolvedValue({ data: { _id: 'inv-1' } });
    window.prompt.mockReturnValue('2');
    render(<InventoryPage />);

    fireEvent.click(await screen.findByTitle('Reordenar'));
    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(1));
    fireEvent.click(await screen.findByTitle('Recibir stock'));
    await waitFor(() => expect(axios.post).toHaveBeenCalledTimes(2));

    axios.post.mock.calls.forEach(([url]) => expect({ url, exists: routeExists('post', url) }).toEqual({ url, exists: true }));
  });
});

describe('Área D: dashboard', () => {
  it('muestra un error visible cuando falla la carga de pedidos recientes', async () => {
    axios.get.mockImplementation(async (url) => {
      if (String(url).includes('/orders/recent')) throw new Error('Request failed with status code 500');
      if (String(url).includes('dashboard-summary')) {
        return { data: { currentMonth: { sales: 0, orders: 0 }, lastMonth: { sales: 0, orders: 0 }, today: { sales: 0, orders: 0 }, pendingOrders: 0, lowStockProducts: 0, topProducts: [], percentChange: { sales: 0, orders: 0 } } };
      }
      if (String(url).includes('/statistics/summary')) {
        return { data: { totalVisits: 0, totalSales: 0, totalRevenue: 0, lastWeekSales: [], pageVisitsSummary: {} } };
      }
      return { data: [] };
    });

    render(inRouter(<DashboardPageActual />));

    await waitFor(() => expect(axios.get).toHaveBeenCalledWith(expect.stringContaining('/orders/recent'), expect.anything()));
    expect(await screen.findByText(/no se pudo|no pudimos|error al cargar|falló/i)).toBeInTheDocument();
  });
});

describe('Área D: reportes', () => {
  const dateRange = { from: '2025-01-01', to: '2025-01-31' };

  it.each([
    ['DashboardStats', () => <DashboardStats />],
    ['SalesReportComponent', () => <SalesReportComponent dateRange={dateRange} />],
    ['TopProductsReportComponent', () => <TopProductsReportComponent dateRange={dateRange} />],
    ['CategorySalesReportComponent', () => <CategorySalesReportComponent dateRange={dateRange} />],
    ['TrendsReportComponent', () => <TrendsReportComponent dateRange={dateRange} />],
    ['InventoryReportComponent', () => <InventoryReportComponent />]
  ])('%s consulta rutas reales con API_URL y Authorization', async (_name, renderComponent) => {
    axios.get.mockRejectedValue(new Error('stop after request'));

    render(inRouter(renderComponent()));

    await waitFor(() => expect(axios.get).toHaveBeenCalled());
    axios.get.mock.calls.forEach(([url, config]) => {
      expect({ url, exists: routeExists('get', url) }).toEqual({ url, exists: true });
      if (routeOf(url) !== '/categories') expect({ url, authorized: hasAuthorization(config) }).toEqual({ url, authorized: true });
    });
  });
});

describe('Área D: sesión de administrador', () => {
  const renderAdmin = (path) => render(inRouter(<AdminRoutes />, path));

  it('limpia la sesión y redirige al login cuando adminUser tiene JSON corrupto', async () => {
    localStorage.setItem('adminToken', jwtWith({ id: 'u1', exp: Math.floor(Date.now() / 1000) + 3600 }));
    localStorage.setItem('adminUser', '{corrupt');

    renderAdmin('/dashboard');

    expect(await screen.findByText('login-screen')).toBeInTheDocument();
    expect(localStorage.getItem('adminUser')).toBeNull();
  });

  it('redirige al login cuando el token venció', async () => {
    localStorage.setItem('adminToken', jwtWith({ id: 'u1', exp: Math.floor(Date.now() / 1000) - 60 }));
    localStorage.setItem('adminUser', JSON.stringify({ username: 'admin', role: 'admin' }));

    renderAdmin('/dashboard');

    expect(await screen.findByText('login-screen')).toBeInTheDocument();
    expect(localStorage.getItem('adminToken')).toBeNull();
  });

  it('redirige al login cuando el token no tiene forma de JWT', async () => {
    localStorage.setItem('adminToken', 'not-a-jwt');
    localStorage.setItem('adminUser', JSON.stringify({ username: 'admin', role: 'admin' }));

    renderAdmin('/dashboard');

    expect(await screen.findByText('login-screen')).toBeInTheDocument();
  });

  it('la barra lateral no se rompe con adminUser corrupto', () => {
    localStorage.setItem('adminUser', '{corrupt');

    expect(() => render(inRouter(<SideBar />))).not.toThrow();
  });
});
