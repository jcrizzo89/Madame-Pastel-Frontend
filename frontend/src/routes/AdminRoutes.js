import React from 'react';
import { Route, Routes, Navigate, useLocation } from 'react-router-dom';

// Componentes de administración
import AdminLayout from '../components/admin/AdminLayout';
import LoginPage from '../pages/admin/LoginPage';
import DashboardPage from '../pages/admin/DashboardPage';
import ProductsPage from '../pages/admin/ProductsPage';
import StatisticsPage from '../pages/admin/StatisticsPage';
import LogoutPage from '../pages/admin/LogoutPage';
import CategoriesPage from '../pages/admin/CategoriesPage';
import OrdersPage from '../pages/admin/OrdersPage';
import InventoryPage from '../pages/admin/InventoryPage';
import ReportsPage from '../pages/admin/ReportsPage';
import SettingsPage from '../pages/admin/SettingsPage';
import PromotionsPage from '../pages/admin/PromotionsPage';
import NotificationsPage from '../pages/admin/NotificationsPage';
import UsersPage from '../pages/admin/UsersPage';
import { canAccessAdminPath, getDefaultAdminPath } from '../utils/adminAccess';
import { clearAdminSession, getStoredAdminUser, isValidAdminToken } from '../utils/adminAuth';

// Componente para rutas protegidas
const ProtectedRoute = ({ loginPath, children }) => {
  const token = localStorage.getItem('adminToken');
  const { corrupt } = getStoredAdminUser();
  if (!isValidAdminToken(token) || corrupt) {
    clearAdminSession();
    return <Navigate to={loginPath} replace />;
  }
  return children;
};

const RoleProtectedRoute = ({ path, children }) => {
  const { user } = getStoredAdminUser();
  return canAccessAdminPath(user.role, path) ? children : <Navigate to={getDefaultAdminPath(user.role)} replace />;
};

const AdminHomeRedirect = () => {
  const { user } = getStoredAdminUser();
  return <Navigate to={getDefaultAdminPath(user.role)} replace />;
};

const AdminRoutes = () => {
  const { pathname } = useLocation();
  const loginPath = pathname === '/admin' || pathname.startsWith('/admin/') ? '/admin/login' : '/login';

  return (
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/logout" element={<LogoutPage />} />

      {/* Rutas protegidas con AdminLayout como wrapper */}
      <Route
        path="/"
        element={
          <ProtectedRoute loginPath={loginPath}>
            <AdminLayout />
          </ProtectedRoute>
        }
      >
        <Route index element={<AdminHomeRedirect />} />
        <Route path="dashboard" element={<RoleProtectedRoute path="/admin/dashboard"><DashboardPage /></RoleProtectedRoute>} />
        <Route path="products" element={<RoleProtectedRoute path="/admin/products"><ProductsPage /></RoleProtectedRoute>} />
        <Route path="statistics" element={<RoleProtectedRoute path="/admin/statistics"><StatisticsPage /></RoleProtectedRoute>} />
        <Route path="categories" element={<RoleProtectedRoute path="/admin/categories"><CategoriesPage /></RoleProtectedRoute>} />
        <Route path="orders" element={<RoleProtectedRoute path="/admin/orders"><OrdersPage /></RoleProtectedRoute>} />
        <Route path="inventory" element={<RoleProtectedRoute path="/admin/inventory"><InventoryPage /></RoleProtectedRoute>} />
        <Route path="promotions" element={<RoleProtectedRoute path="/admin/promotions"><PromotionsPage /></RoleProtectedRoute>} />
        <Route path="notifications" element={<RoleProtectedRoute path="/admin/notifications"><NotificationsPage /></RoleProtectedRoute>} />
        <Route path="reports" element={<RoleProtectedRoute path="/admin/reports"><ReportsPage /></RoleProtectedRoute>} />
        <Route path="settings" element={<RoleProtectedRoute path="/admin/settings"><SettingsPage /></RoleProtectedRoute>} />
        <Route path="users" element={<RoleProtectedRoute path="/admin/users"><UsersPage /></RoleProtectedRoute>} />
      </Route>

      {/* Redirección por defecto para rutas no encontradas dentro de /admin */}
      <Route path="*" element={<Navigate to="/admin/dashboard" />} />
    </Routes>
  );
};

export default AdminRoutes;
