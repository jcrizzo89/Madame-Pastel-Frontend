export const clearAdminSession = () => {
  localStorage.removeItem('adminToken');
  localStorage.removeItem('adminUser');
};

export const isValidAdminToken = (token) => {
  if (typeof token !== 'string' || !token.trim()) return false;
  const parts = token.split('.');
  if (parts.length !== 3 || parts.some(part => !part)) return false;

  try {
    const base64 = parts[1].replace(/-/g, '+').replace(/_/g, '/');
    const padded = base64.padEnd(base64.length + ((4 - (base64.length % 4)) % 4), '=');
    const payload = JSON.parse(atob(padded));
    if (!payload || typeof payload !== 'object' || Array.isArray(payload)) return false;
    if (typeof payload.exp === 'number' && payload.exp * 1000 <= Date.now()) return false;
    return true;
  } catch (_) {
    return false;
  }
};

export const getStoredAdminUser = ({ clearOnCorrupt = true } = {}) => {
  const raw = localStorage.getItem('adminUser');
  if (!raw) return { user: {}, corrupt: false };
  try {
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      if (clearOnCorrupt) clearAdminSession();
      return { user: {}, corrupt: true };
    }
    return { user: parsed, corrupt: false };
  } catch (_) {
    if (clearOnCorrupt) clearAdminSession();
    return { user: {}, corrupt: true };
  }
};

export const getAdminAuthConfig = (params) => {
  const token = localStorage.getItem('adminToken');
  return {
    headers: token ? { Authorization: `Bearer ${token}` } : {},
    ...(params ? { params } : {})
  };
};
