/**
 * Property 2: Preservation (checkout por WhatsApp y /armar-torta).
 * **Validates: Requirements 3.7**
 */
import React, { useEffect } from 'react';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import fc from 'fast-check';
import axios from 'axios';
import { CartProvider, useCart } from './context/CartContext';
import CheckoutPage from './pages/CheckoutPage';
import CustomCakePage from './pages/CustomCakePage';

jest.mock('axios', () => ({ get: jest.fn(), post: jest.fn() }));
jest.mock('./context/ConfigContext', () => ({
  useConfig: () => ({ config: { socialLinks: { whatsapp: '5492235512021' } } })
}));
jest.mock('./components/common/GoogleAddressInput', () => ({ id, name, value, onChange }) => (
  <input id={id} name={name} value={value} onChange={onChange} aria-label="Dirección" />
));
jest.mock('react-router-dom', () => ({
  Link: ({ children, to }) => <a href={to}>{children}</a>,
  useNavigate: () => jest.fn(),
  useParams: () => ({}),
  useLocation: () => ({ pathname: '/armar-torta', search: '?size=mediana', state: null })
}), { virtual: true });

const DAY_MS = 24 * 60 * 60 * 1000;
const PRODUCT_ID = '507f1f77bcf86cd799439011';

const toDateInput = (date) => {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};
const dateInDays = (days) => toDateInput(new Date(Date.now() + days * DAY_MS));

const fill = (container, values) => {
  Object.entries(values).forEach(([name, value]) => {
    fireEvent.change(container.querySelector(`[name="${name}"]`), { target: { value } });
  });
};

const CartSeed = ({ item }) => {
  const { addToCart } = useCart();
  useEffect(() => { addToCart(item, item.quantity); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
};

const CartCount = () => {
  const { cart } = useCart();
  return <span data-testid="cart-count">{cart.totalItems}</span>;
};

const renderCheckout = async (values) => {
  const view = render(
    <CartProvider>
      <CartSeed item={{ id: PRODUCT_ID, name: 'Torta Rogel', price: 10000, stock: 5, quantity: 2 }} />
      <CartCount />
      <CheckoutPage />
    </CartProvider>
  );
  await waitFor(() => expect(view.container.querySelector('form')).toBeInTheDocument());
  fill(view.container, {
    name: 'Ana Pérez',
    email: 'ana@example.com',
    phone: '2235551234',
    address: 'San Martín 2450',
    deliveryDate: dateInDays(5),
    deliveryTime: '10:30',
    paymentMethod: 'transfer',
    ...values
  });
  return view;
};

const submit = async (container) => {
  await act(async () => { fireEvent.submit(container.querySelector('form')); });
};

const openedMessage = () => {
  const url = new URL(window.open.mock.calls[0][0]);
  return { host: url.hostname, path: url.pathname, text: url.searchParams.get('text') };
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  window.open = jest.fn(() => ({}));
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Checkout por transferencia o efectivo (3.7)', () => {
  it.each([
    ['transfer', 'Transferencia'],
    ['cashOnDelivery', 'Efectivo']
  ])('con fecha válida y pago %s abre WhatsApp con productos, datos de entrega y horario', async (paymentMethod, label) => {
    const date = dateInDays(5);
    const { container } = await renderCheckout({ paymentMethod, deliveryDate: date });

    await submit(container);

    expect(window.open).toHaveBeenCalledTimes(1);
    const { host, path, text } = openedMessage();
    expect([host, path]).toEqual(['wa.me', '/5492235512021']);
    expect(text).toContain('2 × Torta Rogel');
    expect(text).toContain('Ana Pérez');
    expect(text).toContain('San Martín 2450');
    expect(text).toContain(`Fecha solicitada: ${date}`);
    expect(text).toContain('Horario solicitado: 10:30 hs');
    expect(text).toContain(`Medio de pago preferido: ${label}`);
    expect(axios.post).not.toHaveBeenCalled();
  });

  it('rechaza fechas con menos de 72 hs de anticipación y acepta las posteriores', async () => {
    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 0, max: 2 }), fc.integer({ min: 4, max: 30 }), async (tooSoon, enough) => {
        window.open = jest.fn(() => ({}));
        const rejected = await renderCheckout({ deliveryDate: dateInDays(tooSoon) });
        await submit(rejected.container);
        expect((await screen.findByRole('alert')).textContent).toContain('72 hs');
        expect(window.open).not.toHaveBeenCalled();
        rejected.unmount();

        const accepted = await renderCheckout({ deliveryDate: dateInDays(enough) });
        await submit(accepted.container);
        expect(window.open).toHaveBeenCalledTimes(1);
        accepted.unmount();
      }),
      { numRuns: 5 }
    );
  });

  it('rechaza horarios anteriores a las 09:00', async () => {
    const { container } = await renderCheckout({ deliveryTime: '08:15' });

    await submit(container);

    expect((await screen.findByRole('alert')).textContent).toContain('09:00');
    expect(window.open).not.toHaveBeenCalled();
  });
});

describe('/armar-torta (3.7)', () => {
  const choose = (container, selector, index = 0) => {
    fireEvent.click(container.querySelectorAll(selector)[index]);
  };

  const renderCake = (values = {}) => {
    const view = render(<CustomCakePage />);
    const { container } = view;
    choose(container, 'input[name="sponge"]', 0);
    choose(container, '.filling-choice input', 0);
    choose(container, '.filling-choice input', 1);
    choose(container, 'input[name="decoration"]', 0);
    fill(container, {
      name: 'Ana Pérez',
      phone: '2235551234',
      address: 'San Martín 2450',
      deliveryDate: dateInDays(5),
      deliveryTime: '10:30',
      ...values
    });
    return view;
  };

  it('con datos válidos abre WhatsApp con tamaño, precio, rellenos y datos del cliente', () => {
    const { container } = renderCake();

    fireEvent.submit(container.querySelector('form'));

    const { host, text } = openedMessage();
    expect(host).toBe('wa.me');
    expect(text).toContain('Tamaño: Mediana');
    expect(text).toContain('Subtotal estimado: $85.000');
    expect(text).toContain('Bizcochuelo: Vainilla');
    expect(text).toContain('Rellenos: Ganache de chocolate semiamargo, Ganache de chocolate con leche');
    expect(text).toContain('Nombre: Ana Pérez');
    expect(text).toContain('Dirección: San Martín 2450, Mar del Plata');
  });

  it('rechaza una fecha con menos de 72 hs y un horario anterior a las 09:00', () => {
    const tooSoon = renderCake({ deliveryDate: dateInDays(1) });
    fireEvent.submit(tooSoon.container.querySelector('form'));
    const dateMessage = screen.getByRole('alert').textContent;
    tooSoon.unmount();

    const tooEarly = renderCake({ deliveryTime: '07:00' });
    fireEvent.submit(tooEarly.container.querySelector('form'));
    const timeMessage = screen.getByRole('alert').textContent;

    expect(dateMessage).toContain('72 hs');
    expect(timeMessage).toContain('09:00');
    expect(window.open).not.toHaveBeenCalled();
  });
});
