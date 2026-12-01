const express = require('express');
const router = express.Router();
const { protect, isAdmin, isStaffOrAdmin } = require('../middleware/authMiddleware');
const { validateObjectId } = require('../middleware/validateObjectId');
const inventoryController = require('../controllers/inventoryController');

// Rutas para inventario
router.get('/', protect, isStaffOrAdmin, inventoryController.getInventory);
router.get('/low', protect, isStaffOrAdmin, inventoryController.getLowInventory);
router.get('/pending-production', protect, isStaffOrAdmin, inventoryController.getPendingProduction);
router.get('/product/:productId', protect, isStaffOrAdmin, validateObjectId('productId'), inventoryController.getInventoryByProduct);
router.post('/update', protect, isAdmin, inventoryController.updateInventory);
router.post('/restock', protect, isAdmin, inventoryController.restockInventory);
router.post('/sync-all', protect, isAdmin, inventoryController.syncAllProductsWithInventory);

module.exports = router;
