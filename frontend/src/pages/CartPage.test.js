import React, { useEffect } from 'react';
import { render, screen, waitFor } from '@testing-library/react';
import { CartProvider, useCart } from '../context/CartContext';
import CartPage from './CartPage';

jest.mock('react-router-dom', () => ({
  Link: ({ children, to, ...props }) => <a href={to} {...props}>{children}</a>
}), { virtual: true });

const Seed = ({ item }) => {
  const { addToCart } = useCart();
  useEffect(() => { addToCart(item, item.quantity); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  return null;
};

describe('CartPage stock limit', () => {
  beforeEach(() => localStorage.clear());

  it('disables the plus button when item quantity reaches stock', async () => {
    render(
      <CartProvider>
        <Seed item={{ id: 'p1', name: 'Torta Rogel', price: 10000, stock: 2, quantity: 2 }} />
        <CartPage />
      </CartProvider>
    );

    const plusButton = await screen.findByLabelText('Sumar una unidad de Torta Rogel');
    await waitFor(() => expect(plusButton).toBeDisabled());
  });
});
