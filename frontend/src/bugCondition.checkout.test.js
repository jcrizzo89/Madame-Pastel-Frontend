/**
 * Property 1: Bug Condition (áreas A y B del frontend).
 * **Validates: Requirements 2.1, 2.3, 2.8, 2.18, 2.19**
 */
import React, { useEffect } from 'react';
import { render, screen, waitFor, fireEvent, act } from '@testing-library/react';
import fc from 'fast-check';
import axios from 'axios';
import { CartProvider, useCart } from './context/CartContext';
import CheckoutPage from './pages/CheckoutPage';
import CheckoutSuccessPage from './pages/CheckoutSuccessPage';
import ProductCard from './components/products/ProductCard';
import ProductsPage from './pages/ProductsPage';
import PromotionsPage from './pages/PromotionsPage';
import { invalidateClientProductsCache } from './utils/productCache';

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
  useLocation: () => ({ pathname: '/checkout/success', search: globalThis.location.search, state: null }),
  useSearchParams: () => [new URLSearchParams(globalThis.location.search), jest.fn()]
}), { virtual: true });

const ORDER_ID = '507f1f77bcf86cd799439022';
const PRODUCT_ID = '507f1f77bcf86cd799439011';

const CartSeed = ({ item }) => {
  const { addToCart } = useCart();
  useEffect(() => { addToCart(item, item.quantity); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
};

const CartCount = () => {
  const { cart } = useCart();
  return <span data-testid="cart-count">{cart.totalItems}</span>;
};

const toDateInput = (date) => {
  const pad = (value) => String(value).padStart(2, '0');
  return `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`;
};

const fill = (container, values) => {
  Object.entries(values).forEach(([name, value]) => {
    fireEvent.change(container.querySelector(`[name="${name}"]`), { target: { value } });
  });
};

const renderCheckout = async (paymentMethod) => {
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
    zipCode: '',
    deliveryDate: toDateInput(new Date(Date.now() + 5 * 24 * 60 * 60 * 1000)),
    deliveryTime: '10:30',
    paymentMethod
  });
  return view;
};

beforeEach(() => {
  localStorage.clear();
  sessionStorage.clear();
  invalidateClientProductsCache();
  jest.clearAllMocks();
  window.history.pushState({}, '', '/');
  jest.spyOn(console, 'warn').mockImplementation(() => {});
  jest.spyOn(console, 'error').mockImplementation(() => {});
});

afterEach(() => jest.restoreAllMocks());

describe('Área A: checkout', () => {
  it('conserva el carrito cuando el navegador bloquea la ventana de WhatsApp', async () => {
    window.open = jest.fn(() => null);
    const { container } = await renderCheckout('transfer');

    await act(async () => { fireEvent.submit(container.querySelector('form')); });

    expect(window.open).toHaveBeenCalled();
    expect(screen.getByTestId('cart-count')).toHaveTextContent('2');
  });

  it('muestra el mensaje exacto del servidor ante un 409 por stock', async () => {
    axios.post.mockRejectedValue({ response: { status: 409, data: { message: 'Stock insuficiente para Torta Rogel' } } });
    const { container } = await renderCheckout('mercadopago');

    await act(async () => { fireEvent.submit(container.querySelector('form')); });

    expect((await screen.findByRole('alert')).textContent).toContain('Stock insuficiente para Torta Rogel');
    expect(screen.getByTestId('cart-count')).toHaveTextContent('2');
  });

  it('envía el horario y arma la dirección sin "(CP: )" cuando el código postal está vacío', async () => {
    axios.post.mockRejectedValue(new Error('stop after first request'));
    const { container } = await renderCheckout('mercadopago');

    await act(async () => { fireEvent.submit(container.querySelector('form')); });

    const [, payload] = axios.post.mock.calls[0];
    expect(JSON.stringify(payload)).toContain('10:30');
    expect(payload.customer.address).not.toMatch(/\(CP:\s*\)/);
  });
});

describe('Área A: regreso desde Mercado Pago', () => {
  const renderSuccess = () => render(<CheckoutSuccessPage />);

  it('muestra el número y el estado real del pedido identificado por external_reference', async () => {
    window.history.pushState({}, '', `/checkout/success?external_reference=${ORDER_ID}&status=approved`);
    axios.get.mockResolvedValue({ data: { _id: ORDER_ID, status: 'confirmed', paymentStatus: 'completed' } });

    const { container } = renderSuccess();

    await waitFor(() => expect(container.textContent.toUpperCase()).toContain(ORDER_ID.slice(-8).toUpperCase()));
  });

  it('no habla de retirar ni promete un correo que ningún flujo envía', () => {
    window.history.pushState({}, '', `/checkout/success?external_reference=${ORDER_ID}&status=approved`);

    const { container } = renderSuccess();

    expect(container.textContent).not.toMatch(/retirar/i);
    expect(container.textContent).not.toMatch(/te enviaremos un correo/i);
  });
});

describe('Área B: stock y carrito', () => {
  const unavailableProduct = { _id: PRODUCT_ID, name: 'Torta Rogel', price: 10000, category: 'Tortas', stock: 0, inStock: false };

  it('deshabilita "Agregar" cuando el producto no tiene stock', () => {
    render(<CartProvider><ProductCard product={unavailableProduct} /></CartProvider>);

    const addButton = screen.queryByRole('button', { name: /agregar/i });
    expect(addButton === null || addButton.disabled).toBe(true);
  });

  it('limita la cantidad del carrito al stock disponible', async () => {
    const Probe = ({ requested, stock }) => {
      const { cart, addToCart, updateQuantity } = useCart();
      useEffect(() => {
        addToCart({ id: PRODUCT_ID, name: 'Torta Rogel', price: 100, stock }, 1);
        updateQuantity(PRODUCT_ID, requested);
      }, []); // eslint-disable-line react-hooks/exhaustive-deps
      return <span data-testid="quantity">{cart.items[0]?.quantity ?? 0}</span>;
    };

    await fc.assert(
      fc.asyncProperty(fc.integer({ min: 1, max: 20 }), fc.integer({ min: 1, max: 20 }), async (stock, extra) => {
        localStorage.clear();
        const { unmount } = render(<CartProvider><Probe requested={stock + extra} stock={stock} /></CartProvider>);
        await waitFor(() => expect(Number(screen.getByTestId('quantity').textContent)).toBeLessThanOrEqual(stock));
        unmount();
      }),
      { numRuns: 10 }
    );
  });
});

describe('Área B: promociones coherentes entre pantallas', () => {
  it('el catálogo muestra el descuento de una promoción estacional vigente', async () => {
    axios.get.mockResolvedValue({
      data: [{
        _id: PRODUCT_ID, name: 'Torta Pascua', price: 10000, stock: 3, category: 'Tortas',
        seasonalPromotion: true, isPromotionActive: true, discountPercentage: 20
      }]
    });

    render(<CartProvider><ProductsPage /></CartProvider>);

    expect(await screen.findByText('20% OFF')).toBeInTheDocument();
  });

  it('la página de promociones no aplica descuento a una promoción fuera de fecha', async () => {
    axios.get.mockResolvedValue({
      data: [{
        _id: PRODUCT_ID, name: 'Torta Pascua', price: 10000, stock: 3, category: 'Tortas',
        seasonalPromotion: true, isPromotionActive: false, discountPercentage: 20
      }]
    });

    render(<CartProvider><PromotionsPage /></CartProvider>);

    await waitFor(() => expect(screen.getByText('Torta Pascua')).toBeInTheDocument());
    expect(screen.queryByText('20% OFF')).not.toBeInTheDocument();
  });
});
