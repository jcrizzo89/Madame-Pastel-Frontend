/**
 * Property 2: Preservation (catálogo, carrito y caché de cliente).
 * **Validates: Requirements 3.5, 3.6**
 */
import React from 'react';
import { render, screen, fireEvent, act } from '@testing-library/react';
import fc from 'fast-check';
import { CartProvider, useCart } from './context/CartContext';
import ProductCard from './components/products/ProductCard';

jest.mock('axios', () => ({ get: jest.fn() }));

const CART_KEY = 'madamepastel_cart';
const IDS = ['a', 'b', 'c'];
const LARGE_STOCK = 1000;

let cartApi;
const Harness = () => {
  cartApi = useCart();
  return null;
};

const mountCart = () => render(<CartProvider><Harness /></CartProvider>);

const applyToModel = (model, operation) => {
  const entry = model.get(operation.id);
  switch (operation.type) {
    case 'add':
      model.set(operation.id, (entry || 0) + operation.quantity);
      break;
    case 'remove':
      if (entry > 1) model.set(operation.id, entry - 1);
      else model.delete(operation.id);
      break;
    case 'update':
      if (entry !== undefined) model.set(operation.id, operation.quantity);
      break;
    default:
      model.clear();
  }
};

const runOperation = (operation, prices) => act(() => {
  if (operation.type === 'add') {
    cartApi.addToCart({ id: operation.id, name: `Producto ${operation.id}`, price: prices[operation.id], stock: LARGE_STOCK }, operation.quantity);
  } else if (operation.type === 'remove') cartApi.removeFromCart(operation.id);
  else if (operation.type === 'update') cartApi.updateQuantity(operation.id, operation.quantity);
  else cartApi.clearCart();
});

const operationArbitrary = fc.oneof(
  fc.record({ type: fc.constant('add'), id: fc.constantFrom(...IDS), quantity: fc.integer({ min: 1, max: 5 }) }),
  fc.record({ type: fc.constant('remove'), id: fc.constantFrom(...IDS) }),
  fc.record({ type: fc.constant('update'), id: fc.constantFrom(...IDS), quantity: fc.integer({ min: 1, max: 9 }) }),
  fc.record({ type: fc.constant('clear') })
);

beforeEach(() => localStorage.clear());

describe('Carrito (3.6)', () => {
  it('mantiene subtotales y totales coherentes con las líneas y los persiste en localStorage', () => {
    fc.assert(
      fc.property(
        fc.array(operationArbitrary, { maxLength: 15 }),
        fc.tuple(...IDS.map(() => fc.integer({ min: 100, max: 90000 }))),
        (operations, priceList) => {
          localStorage.clear();
          const prices = Object.fromEntries(IDS.map((id, index) => [id, priceList[index]]));
          const model = new Map();
          const { unmount } = mountCart();

          operations.forEach(operation => {
            runOperation(operation, prices);
            applyToModel(model, operation);
          });

          const expectedItems = [...model].reduce((sum, [, quantity]) => sum + quantity, 0);
          const expectedAmount = [...model].reduce((sum, [id, quantity]) => sum + prices[id] * quantity, 0);
          expect(cartApi.cart.totalItems).toBe(expectedItems);
          expect(cartApi.cart.totalAmount).toBe(expectedAmount);
          expect(Object.fromEntries(cartApi.cart.items.map(item => [item.id, item.quantity])))
            .toEqual(Object.fromEntries(model));

          const persisted = JSON.parse(localStorage.getItem(CART_KEY));
          expect(persisted.totalItems).toBe(expectedItems);
          expect(persisted.totalAmount).toBe(expectedAmount);

          unmount();
          mountCart();
          expect(cartApi.cart.totalItems).toBe(expectedItems);
          expect(cartApi.cart.totalAmount).toBe(expectedAmount);
        }
      ),
      { numRuns: 20 }
    );
  });
});

describe('Tarjeta de producto con promoción vigente y stock (3.5)', () => {
  const CartTotal = () => {
    const { cart } = useCart();
    return <span data-testid="cart-total">{cart.totalAmount}</span>;
  };
  const baseProduct = { _id: 'p1', name: 'Torta Rogel', price: 10000, category: 'Tortas', stock: 5, inStock: true };

  it('muestra el descuento y agrega al carrito el precio con descuento', () => {
    render(
      <CartProvider>
        <ProductCard product={{ ...baseProduct, isPromotion: true, discountPercentage: 20 }} />
        <CartTotal />
      </CartProvider>
    );

    expect(screen.getByText('20% OFF')).toBeInTheDocument();
    expect(screen.getByText('$10.000')).toBeInTheDocument();
    expect(screen.getByText('$8.000')).toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /agregar/i }));
    expect(screen.getByTestId('cart-total')).toHaveTextContent('8000');
  });

  it('muestra el precio de lista sin insignia cuando no hay promoción', () => {
    render(
      <CartProvider>
        <ProductCard product={baseProduct} />
        <CartTotal />
      </CartProvider>
    );

    expect(screen.queryByText(/% OFF/)).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /agregar/i }));
    expect(screen.getByTestId('cart-total')).toHaveTextContent('10000');
  });
});

describe('Caché de productos del cliente (3.5)', () => {
  const FIVE_MINUTES = 5 * 60 * 1000;
  let axios;
  let cache;

  beforeEach(() => {
    sessionStorage.clear();
    jest.resetModules();
    axios = require('axios');
    axios.get.mockResolvedValue({ data: [{ _id: 'p1', name: 'Torta' }] });
    cache = require('./utils/productCache');
  });

  afterEach(() => jest.restoreAllMocks());

  it('reutiliza la lista dentro de los 5 minutos y la vuelve a pedir pasado el vencimiento', async () => {
    const start = 1_700_000_000_000;
    const now = jest.spyOn(Date, 'now').mockReturnValue(start);

    await cache.fetchProductsWithCache();
    now.mockReturnValue(start + FIVE_MINUTES - 1000);
    await cache.fetchProductsWithCache();
    const callsWithinTtl = axios.get.mock.calls.length;
    now.mockReturnValue(start + FIVE_MINUTES + 1000);
    await cache.fetchProductsWithCache();

    expect([callsWithinTtl, axios.get.mock.calls.length]).toEqual([1, 2]);
  });

  it('vuelve a pedir la lista después de invalidar la caché', async () => {
    await cache.fetchProductsWithCache();
    cache.invalidateClientProductsCache();
    await cache.fetchProductsWithCache();

    expect(axios.get).toHaveBeenCalledTimes(2);
  });
});
