import React from 'react';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';
import axios from 'axios';
import ProductsPage from './ProductsPage';
import {
  fetchProductsWithCache,
  invalidateClientProductsCache
} from '../utils/productCache';

jest.mock('axios', () => ({
  get: jest.fn()
}));
jest.mock('../context/ConfigContext', () => ({
  useConfig: () => ({ config: {} })
}));
jest.mock('../components/products/ProductCard', () => ({ product }) => (
  <div data-testid="product-card">{product.name}</div>
));

describe('Catalog resilience (productCache & ProductsPage)', () => {
  beforeEach(() => {
    jest.clearAllMocks();
    invalidateClientProductsCache();
  });

  test('fetchProductsWithCache retries on 503 and resolves when backend recovers', async () => {
    const sampleProducts = [
      { _id: 'p1', name: 'Torta Marquise', price: 34000, category: 'Tortas', stock: 5 }
    ];

    axios.get
      .mockRejectedValueOnce({ response: { status: 503 } })
      .mockResolvedValueOnce({ data: sampleProducts });

    const result = await fetchProductsWithCache({ retries: 2, retryDelayMs: 0 });

    expect(axios.get).toHaveBeenCalledTimes(2);
    expect(result).toEqual(sampleProducts);
  });

  test('ProductsPage renders Reintentar button on error and loads products on retry', async () => {
    const sampleProducts = [
      { _id: 'p2', name: 'Cheesecake Clásico', price: 32000, category: 'Tortas', stock: 4 }
    ];

    // Fail with non-transient 500 so it resolves immediately to error state
    axios.get
      .mockRejectedValueOnce({ response: { status: 500 } })
      .mockResolvedValueOnce({ data: sampleProducts });

    render(<ProductsPage />);

    const retryButton = await screen.findByRole('button', { name: /reintentar/i });
    expect(screen.getByText(/No pudimos cargar el catálogo/i)).toBeInTheDocument();

    fireEvent.click(retryButton);

    await waitFor(() => {
      expect(screen.getByText('Cheesecake Clásico')).toBeInTheDocument();
    });
    expect(axios.get).toHaveBeenCalledTimes(2);
  });
});
