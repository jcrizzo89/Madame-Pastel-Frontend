import React, { useCallback, useEffect, useRef, useState } from 'react';
import ProductCard from '../components/products/ProductCard';
import { PLACEHOLDER_IMAGES } from '../utils/constants';
import {
  fetchProductsWithCache,
  getCachedProductsSnapshot,
  isProductsCacheFresh
} from '../utils/productCache';
import { useConfig } from '../context/ConfigContext';
import '../styles/ProductsPage.css';

const mapCatalogProduct = (item) => ({
  id: item._id,
  _id: item._id,
  name: item.name,
  price: item.price,
  category: item.category,
  description: item.description || '',
  image: item.image || PLACEHOLDER_IMAGES.PRODUCT_SMALL,
  inStock: item.stock > 0 || item.madeToOrder,
  madeToOrder: item.madeToOrder,
  customCakeSizeId: item.customCakeSizeId,
  stock: item.stock,
  isPromotion: item.isPromotion,
  seasonalPromotion: item.seasonalPromotion,
  isPromotionActive: item.isPromotionActive,
  discountPercentage: item.discountPercentage
});

export default function ProductsPage() {
  const { config } = useConfig();
  const initialSnapshot = getCachedProductsSnapshot();
  const [products, setProducts] = useState(() =>
    initialSnapshot ? initialSnapshot.map(mapCatalogProduct) : []
  );
  const [loading, setLoading] = useState(() => !initialSnapshot);
  const [error, setError] = useState(false);
  const [category, setCategory] = useState('todos');
  const [search, setSearch] = useState('');

  const bannerImage = config?.siteSettings?.productsBannerImage || '/images/products-banner.jpg';
  const bannerTitle = config?.siteSettings?.productsBannerTitle || 'Nuestros productos';
  const bannerSubtitle = config?.siteSettings?.productsBannerSubtitle || 'Consultá disponibilidad y coordiná el envío por WhatsApp.';

  const isMountedRef = useRef(true);

  useEffect(() => {
    isMountedRef.current = true;
    return () => {
      isMountedRef.current = false;
    };
  }, []);

  const loadProducts = useCallback(({ forceRefresh = false } = {}) => {
    if (!forceRefresh && isProductsCacheFresh()) {
      setLoading(false);
      return;
    }

    if (forceRefresh || !getCachedProductsSnapshot()) {
      setLoading(true);
    }
    setError(false);

    fetchProductsWithCache({ forceRefresh })
      .then((data) => {
        if (!isMountedRef.current) return;
        setProducts(data.map(mapCatalogProduct));
        setError(false);
      })
      .catch(() => {
        if (isMountedRef.current && (!getCachedProductsSnapshot() || forceRefresh)) {
          setError(true);
        }
      })
      .finally(() => {
        if (isMountedRef.current) setLoading(false);
      });
  }, []);

  useEffect(() => {
    loadProducts();
  }, [loadProducts]);

  const categories = [...new Set(products.map((item) => item.category).filter(Boolean))];

  const searchLower = search.trim().toLowerCase();
  const filtered = products.filter((item) => {
    const matchesCategory = category === 'todos' || item.category === category;
    const matchesSearch =
      !searchLower ||
      `${item.name} ${item.description}`.toLowerCase().includes(searchLower);
    return matchesCategory && matchesSearch;
  });

  return (
    <div className="products-page">
      <div
        className="products-banner"
        style={{
          backgroundImage: `linear-gradient(rgba(0, 0, 0, 0.45), rgba(0, 0, 0, 0.45)), url("${bannerImage}")`
        }}
      >
        <div className="container">
          <h1>{bannerTitle}</h1>
          <p>{bannerSubtitle}</p>
        </div>
      </div>

      <div className="container">
        <div className="products-filter">
          <div className="search-box">
            <input
              type="search"
              aria-label="Buscar productos"
              placeholder="Buscar por nombre o ingrediente..."
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className="form-control"
            />
          </div>
          <div className="category-filter" role="tablist" aria-label="Filtrar por categoría">
            <button
              type="button"
              className={`category-btn ${category === 'todos' ? 'active' : ''}`}
              onClick={() => setCategory('todos')}
            >
              Todos
            </button>
            {categories.map((item) => (
              <button
                type="button"
                key={item}
                className={`category-btn ${category === item ? 'active' : ''}`}
                onClick={() => setCategory(item)}
              >
                {item}
              </button>
            ))}
          </div>
        </div>

        {loading ? (
          <p className="loading-message">Cargando productos...</p>
        ) : error ? (
          <div className="no-results text-center" style={{ padding: '40px 20px' }}>
            <p>
              No pudimos cargar el catálogo. Volvé a intentar más tarde o escribinos por WhatsApp.
            </p>
            <button
              type="button"
              className="btn-primary"
              style={{ marginTop: '16px' }}
              onClick={() => loadProducts({ forceRefresh: true })}
            >
              Reintentar
            </button>
          </div>
        ) : (
          <>
            <div className="results-info">
              <p>
                Mostrando {filtered.length} {filtered.length === 1 ? 'producto' : 'productos'}
              </p>
            </div>
            {filtered.length > 0 ? (
              <div className="products-grid">
                {filtered.map((item) => (
                  <ProductCard key={item.id} product={item} />
                ))}
              </div>
            ) : (
              <div className="no-results text-center" style={{ padding: '40px 20px' }}>
                <p>Todavía no hay productos publicados para esta selección.</p>
              </div>
            )}
          </>
        )}
      </div>
    </div>
  );
}
