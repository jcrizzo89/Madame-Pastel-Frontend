import React, { useEffect } from 'react';
import { BrowserRouter as Router, Routes, Route, useLocation } from 'react-router-dom';
import axios from 'axios';
import { CartProvider } from './context/CartContext';
import { ConfigProvider } from './context/ConfigContext';
import { API_ENDPOINTS } from './utils/constants';
import './styles/global.css';
import './styles/layout.css';

// Componentes de Layout
import Header from './components/layout/Header';
import Footer from './components/layout/Footer';
import ScrollToTop from './components/common/ScrollToTop';

// Páginas
import HomePage from './pages/HomePage';
import ProductsPage from './pages/ProductsPage';
import ProductDetailPage from './pages/ProductDetailPage';
import PromotionsPage from './pages/PromotionsPage';
import CartPage from './pages/CartPage';
import CheckoutPage from './pages/CheckoutPage';
import CheckoutSuccessPage from './pages/CheckoutSuccessPage';
import CheckoutFailurePage from './pages/CheckoutFailurePage';
import CheckoutPendingPage from './pages/CheckoutPendingPage';
import ContactPage from './pages/ContactPage';
import CustomCakePage from './pages/CustomCakePage';
import CakeStudioPage from './pages/CakeStudioPage';
import TriviaPage from './pages/TriviaPage';
import PersonalityQuizPage from './pages/PersonalityQuizPage';
import FortuneMacaronPage from './pages/FortuneMacaronPage';
import NotFoundPage from './pages/NotFoundPage';

// Importación diferida (lazy load) de rutas de administrador para no sobrecargar el bundle de la tienda pública
const AdminRoutes = React.lazy(() => import('./routes/AdminRoutes'));

const resolvePublicPageName = (pathname) => {
  if (pathname === '/') return 'home';
  if (pathname.startsWith('/productos')) return 'products';
  if (pathname.startsWith('/promociones')) return 'promotions';
  if (pathname.startsWith('/carrito')) return 'cart';
  if (pathname.startsWith('/checkout')) return 'checkout';
  if (pathname.startsWith('/contacto')) return 'contact';
  return null;
};

const PageVisitTracker = () => {
  const { pathname } = useLocation();
  useEffect(() => {
    const page = resolvePublicPageName(pathname);
    if (!page || typeof axios?.post !== 'function') return;
    Promise.resolve(axios.post(API_ENDPOINTS.STATISTICS.PAGE_VISIT, { page })).catch(() => {});
  }, [pathname]);
  return null;
};

function App() {
  return (
    <ConfigProvider>
      <CartProvider>
        <Router>
          <ScrollToTop />
          <PageVisitTracker />
          <div className="App">
            {/* Contenido principal del sitio (solo se muestra si no estamos en rutas de admin) */}
            <Routes>
              {/* Rutas del administrador con carga diferida */}
              <Route
                path="/admin/*"
                element={
                  <React.Suspense
                    fallback={
                      <div
                        style={{
                          minHeight: '60vh',
                          display: 'grid',
                          placeItems: 'center',
                          color: 'var(--text-color)',
                          fontSize: '1rem'
                        }}
                      >
                        Cargando panel de administración...
                      </div>
                    }
                  >
                    <AdminRoutes />
                  </React.Suspense>
                }
              />
              
              {/* Rutas públicas del sitio */}
              <Route path="/*" element={
                <>
                  <Header />
                  <main className="main-content">
                    <Routes>
                      <Route path="/" element={<HomePage />} />
                      <Route path="/productos" element={<ProductsPage />} />
                      <Route path="/productos/:id" element={<ProductDetailPage />} />
                      <Route path="/promociones" element={<PromotionsPage />} />
                      <Route path="/armar-torta" element={<CustomCakePage />} />
                      <Route path="/crea-tu-pastel" element={<CakeStudioPage />} />
                      <Route path="/trivia" element={<TriviaPage />} />
                      <Route path="/que-dulce-sos" element={<PersonalityQuizPage />} />
                      <Route path="/macaron-de-la-suerte" element={<FortuneMacaronPage />} />
                      <Route path="/carrito" element={<CartPage />} />
                      <Route path="/checkout" element={<CheckoutPage />} />
                      <Route path="/checkout/success" element={<CheckoutSuccessPage />} />
                      <Route path="/checkout/failure" element={<CheckoutFailurePage />} />
                      <Route path="/checkout/pending" element={<CheckoutPendingPage />} />
                      <Route path="/contacto" element={<ContactPage />} />
                      <Route path="*" element={<NotFoundPage />} />
                    </Routes>
                  </main>
                  <Footer />
                </>
              } />
            </Routes>
          </div>
        </Router>
      </CartProvider>
    </ConfigProvider>
  );
}

export default App;
