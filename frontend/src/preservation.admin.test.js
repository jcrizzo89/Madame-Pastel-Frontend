/**
 * Property 2: Preservation (sesión de administrador).
 * **Validates: Requirements 3.8**
 */
import React from 'react';
import { render, screen, waitFor, fireEvent } from '@testing-library/react';
import fc from 'fast-check';
import axios from 'axios';

const { TextEncoder, TextDecoder } = require('util');
Object.assign(global, { TextEncoder, TextDecoder });

const mockNavigate = jest.fn();

jest.mock('axios', () => ({
  get: jest.fn(),
  post: jest.fn(),
  interceptors: { response: { use: jest.fn() } }
}));
jest.mock('react-router/dom', () => jest.requireActual('../node_modules/react-router/dist/development/dom-export.js'), { virtual: true });
jest.mock('react-router-dom', () => ({
  ...jest.requireActual('../node_modules/react-router-dom/dist/index.js'),
  useNavigate: () => mockNavigate
}));
jest.mock('./components/admin/AdminLayout', () => {
  const { Outlet } = require('react-router-dom');
  return () => <Outlet />;
});
jest.mock('./pages/admin/LogoutPage', () => () => <div>logout-screen</div>);
jest.mock('./pages/admin/DashboardPage', () => () => <div>dashboard-screen</div>);
jest.mock('./pages/admin/ProductsPage', () => () => <div>products-screen</div>);
jest.mock('./pages/admin/StatisticsPage', () => () => <div>statistics-screen</div>);
jest.mock('./pages/admin/CategoriesPage', () => () => <div>categories-screen</div>);
jest.mock('./pages/admin/OrdersPage', () => () => <div>orders-screen</div>);
jest.mock('./pages/admin/InventoryPage', () => () => <div>inventory-screen</div>);
jest.mock('./pages/admin/ReportsPage', () => () => <div>reports-screen</div>);
jest.mock('./pages/admin/SettingsPage', () => () => <div>settings-screen</div>);
jest.mock('./pages/admin/PromotionsPage', () => () => <div>promotions-screen</div>);
jest.mock('./pages/admin/NotificationsPage', () => () => <div>notifications-screen</div>);
jest.mock('./pages/admin/UsersPage', () => () => <div>users-screen</div>);
jest.mock('./App', () => () => null);
jest.mock('./reportWebVitals', () => () => {});

const { MemoryRouter, Routes, Route } = require('react-router-dom');
const AdminRoutes = require('./routes/AdminRoutes').default;
const LoginPage = require('./pages/admin/LoginPage').default;

const jwtWith = (payload) => {
  const encode = (value) => btoa(JSON.stringify(value)).replace(/=+$/, '').replace(/\+/g, '-').replace(/\//g, '_');
  return `${encode({ alg: 'HS256', typ: 'JWT' })}.${encode(payload)}.signature`;
};
const validToken = () => jwtWith({ id: 'u1', exp: Math.floor(Date.now() / 1000) + 3600 });

const ACCESS = {
  superadmin: ['dashboard', 'products', 'statistics', 'categories', 'orders', 'inventory', 'promotions', 'notifications', 'reports', 'settings', 'users'],
  admin: ['dashboard', 'products', 'statistics', 'categories', 'orders', 'inventory', 'promotions', 'notifications', 'reports'],
  staff: ['orders']
};
const HOME = { superadmin: 'dashboard', admin: 'dashboard', staff: 'orders' };
const ALL_SECTIONS = ACCESS.superadmin;

beforeEach(() => {
  localStorage.clear();
  mockNavigate.mockClear();
  axios.post.mockReset();
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Redirección por rol en el panel (3.8)', () => {
  const mountAdmin = (path) => render(
    <MemoryRouter initialEntries={[`/admin${path}`]}>
      <Routes><Route path="/admin/*" element={<AdminRoutes />} /></Routes>
    </MemoryRouter>
  );

  const renderAdmin = (path, role) => {
    localStorage.setItem('adminToken', validToken());
    if (role) localStorage.setItem('adminUser', JSON.stringify({ username: 'user', role }));
    return mountAdmin(path);
  };

  it('muestra cada sección solo a los roles con permiso y envía al resto a su pantalla de inicio', async () => {
    await fc.assert(
      fc.asyncProperty(fc.constantFrom('superadmin', 'admin', 'staff'), fc.constantFrom(...ALL_SECTIONS), async (role, section) => {
        const { unmount } = renderAdmin(`/${section}`, role);

        const expected = ACCESS[role].includes(section) ? section : HOME[role];
        expect(await screen.findByText(`${expected}-screen`)).toBeInTheDocument();
        unmount();
      }),
      { numRuns: 25 }
    );
  });

  it.each(Object.keys(HOME))('la raíz del panel lleva al rol %s a su pantalla de inicio', async (role) => {
    renderAdmin('/', role);

    expect(await screen.findByText(`${HOME[role]}-screen`)).toBeInTheDocument();
  });

  it('sin token envía al login', async () => {
    mountAdmin('/dashboard');

    expect(await screen.findByText('Panel de Administración')).toBeInTheDocument();
    expect(screen.queryByText('dashboard-screen')).not.toBeInTheDocument();
  });
});

describe('Pantalla de inicio de sesión (3.8)', () => {
  const fillAndSubmit = (container) => {
    fireEvent.change(container.querySelector('#email'), { target: { value: 'owner@example.com' } });
    fireEvent.change(container.querySelector('#password'), { target: { value: 'a-long-valid-password' } });
    fireEvent.submit(container.querySelector('form'));
  };

  it('guarda token y usuario y entra al panel con credenciales válidas', async () => {
    axios.post.mockResolvedValue({ data: { _id: 'u1', username: 'owner', email: 'owner@example.com', role: 'admin', token: 'jwt-token' } });
    const { container } = render(<MemoryRouter><LoginPage /></MemoryRouter>);

    fillAndSubmit(container);

    await waitFor(() => expect(mockNavigate).toHaveBeenCalledWith(expect.stringMatching(/^\/admin\//)));
    expect(localStorage.getItem('adminToken')).toBe('jwt-token');
    expect(JSON.parse(localStorage.getItem('adminUser'))).toMatchObject({ username: 'owner', role: 'admin' });
  });

  it('muestra el mensaje del servidor y no guarda sesión con credenciales inválidas', async () => {
    axios.post.mockRejectedValue({ response: { status: 401, data: { message: 'Credenciales inválidas' } } });
    const { container } = render(<MemoryRouter><LoginPage /></MemoryRouter>);

    fillAndSubmit(container);

    expect(await screen.findByText('Credenciales inválidas')).toBeInTheDocument();
    expect(localStorage.getItem('adminToken')).toBeNull();
    expect(mockNavigate).not.toHaveBeenCalled();
  });
});

describe('Vencimiento de sesión ante un 401 (3.8)', () => {
  const originalLocation = window.location;
  let handleError;

  beforeAll(() => {
    jest.isolateModules(() => {
      jest.doMock('react-dom/client', () => ({ createRoot: () => ({ render: () => {} }) }));
      const isolatedAxios = require('axios');
      require('./index');
      handleError = isolatedAxios.interceptors.response.use.mock.calls[0][1];
    });
  });

  afterEach(() => {
    window.location = originalLocation;
  });

  const goTo = (pathname) => {
    delete window.location;
    window.location = { pathname, href: pathname };
    localStorage.setItem('adminToken', 'token');
    localStorage.setItem('adminUser', '{"role":"admin"}');
  };

  it('limpia la sesión y envía a /admin/login cuando un 401 llega dentro del panel', async () => {
    goTo('/admin/orders');

    await expect(handleError({ response: { status: 401 } })).rejects.toBeDefined();

    expect(localStorage.getItem('adminToken')).toBeNull();
    expect(localStorage.getItem('adminUser')).toBeNull();
    expect(window.location.href).toBe('/admin/login');
  });

  it.each([
    ['en la pantalla de login', '/admin/login', 401],
    ['en la tienda pública', '/productos', 401],
    ['ante un error distinto de 401', '/admin/orders', 500]
  ])('no toca la sesión %s', async (_label, pathname, status) => {
    goTo(pathname);

    await expect(handleError({ response: { status } })).rejects.toBeDefined();

    expect(localStorage.getItem('adminToken')).toBe('token');
    expect(window.location.href).toBe(pathname);
  });
});
