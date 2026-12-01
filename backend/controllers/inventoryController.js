const mongoose = require('mongoose');
const Inventory = require('../models/Inventory');
const Product = require('../models/Product');
const { clearCache } = require('../middleware/cacheMiddleware');
const { sendServerError } = require('../utils/httpErrors');

const parseNonNegativeNumber = (value) => {
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) && parsed >= 0 ? parsed : null;
};

// Obtener todo el inventario
exports.getInventory = async (req, res) => {
  try {
    const inventory = await Inventory.find().populate('product');
    res.status(200).json(inventory);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener el inventario');
  }
};

// Obtener inventario por ID de producto
exports.getInventoryByProduct = async (req, res) => {
  try {
    const inventory = await Inventory.findOne({ product: req.params.productId }).populate('product');
    if (!inventory) {
      return res.status(404).json({ message: 'Inventario no encontrado para este producto' });
    }
    res.status(200).json(inventory);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener el inventario');
  }
};

// Crear o actualizar inventario para un producto
exports.updateInventory = async (req, res) => {
  try {
    const { productId, initialStock, currentStock, reorderLevel, notes } = req.body || {};

    if (!productId || !mongoose.isValidObjectId(productId)) {
      return res.status(400).json({ message: 'Se requiere un ID de producto válido' });
    }

    const parsedInitial = initialStock !== undefined ? parseNonNegativeNumber(initialStock) : undefined;
    const parsedCurrent = currentStock !== undefined ? parseNonNegativeNumber(currentStock) : undefined;
    const parsedReorder = reorderLevel !== undefined ? parseNonNegativeNumber(reorderLevel) : undefined;

    if (
      (initialStock !== undefined && parsedInitial === null) ||
      (currentStock !== undefined && parsedCurrent === null) ||
      (reorderLevel !== undefined && parsedReorder === null)
    ) {
      return res.status(400).json({ message: 'Los valores de stock y nivel de reposición deben ser números mayores o iguales a cero' });
    }

    const product = await Product.findById(productId);
    if (!product) {
      return res.status(404).json({ message: 'Producto no encontrado' });
    }

    let inventory = await Inventory.findOne({ product: productId });

    if (inventory) {
      if (parsedInitial !== undefined) inventory.initialStock = parsedInitial;
      if (parsedCurrent !== undefined) inventory.currentStock = parsedCurrent;
      if (parsedReorder !== undefined) inventory.reorderLevel = parsedReorder;
      if (notes !== undefined) inventory.notes = notes;
      inventory.lastRestocked = new Date();

      await inventory.save();
    } else {
      const resolvedInitial = parsedInitial !== undefined
        ? parsedInitial
        : (parsedCurrent !== undefined ? parsedCurrent : Number(product.stock || 0));
      const resolvedCurrent = parsedCurrent !== undefined ? parsedCurrent : resolvedInitial;
      const resolvedReorder = parsedReorder !== undefined ? parsedReorder : 5;

      inventory = new Inventory({
        product: productId,
        initialStock: resolvedInitial,
        currentStock: resolvedCurrent,
        reorderLevel: resolvedReorder,
        notes
      });

      await inventory.save();
    }

    product.stock = inventory.currentStock;
    await product.save();
    clearCache(['/api/products']);

    res.status(200).json(inventory);
  } catch (error) {
    sendServerError(res, error, 'Error al actualizar el inventario');
  }
};

// Registrar reabastecimiento de inventario
exports.restockInventory = async (req, res) => {
  try {
    const { productId, quantity, notes, action } = req.body || {};

    if (!productId || !mongoose.isValidObjectId(productId)) {
      return res.status(400).json({ message: 'Se requiere un ID de producto válido' });
    }

    const parsedQuantity = Number(quantity);
    if (
      quantity === '' ||
      quantity === null ||
      quantity === undefined ||
      typeof quantity === 'boolean' ||
      !Number.isInteger(parsedQuantity) ||
      parsedQuantity <= 0
    ) {
      return res.status(400).json({ message: 'Se requiere una cantidad entera positiva' });
    }

    const inventory = await Inventory.findOne({ product: productId });
    if (!inventory) {
      return res.status(404).json({ message: 'Inventario no encontrado para este producto' });
    }

    inventory.currentStock = Number(inventory.currentStock || 0) + parsedQuantity;
    if (action === 'receive') {
      inventory.pendingProduction = Math.max(0, Number(inventory.pendingProduction || 0) - parsedQuantity);
    }
    inventory.lastRestocked = new Date();
    if (notes !== undefined && notes !== '') inventory.notes = notes;
    await inventory.save();

    const product = await Product.findById(productId);
    if (product) {
      product.stock = inventory.currentStock;
      await product.save();
    }
    clearCache(['/api/products']);

    res.status(200).json(inventory);
  } catch (error) {
    sendServerError(res, error, 'Error al reabastecer el inventario');
  }
};

// Obtener productos con bajo inventario
exports.getLowInventory = async (req, res) => {
  try {
    const lowInventory = await Inventory.find().populate('product');

    const lowStockItems = lowInventory.filter(item =>
      item.currentStock <= item.reorderLevel
    );

    res.status(200).json(lowStockItems);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener productos con bajo inventario');
  }
};

// Obtener reporte de producción pendiente
exports.getPendingProduction = async (req, res) => {
  try {
    const inventory = await Inventory.find({ pendingProduction: { $gt: 0 } }).populate('product');
    res.status(200).json(inventory);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener la producción pendiente');
  }
};

// Sincronizar todos los productos con el inventario
exports.syncAllProductsWithInventory = async (req, res) => {
  try {
    const products = await Product.find();
    const syncResults = [];

    for (const product of products) {
      let inventory = await Inventory.findOne({ product: product._id });

      if (inventory) {
        inventory.currentStock = product.stock;
        await inventory.save();
        syncResults.push({
          productId: product._id,
          productName: product.name,
          status: 'updated',
          stock: product.stock
        });
      } else {
        inventory = new Inventory({
          product: product._id,
          initialStock: product.stock,
          currentStock: product.stock,
          reorderLevel: 5,
          notes: 'Inventario creado automáticamente durante la sincronización'
        });
        await inventory.save();
        syncResults.push({
          productId: product._id,
          productName: product.name,
          status: 'created',
          stock: product.stock
        });
      }
    }

    res.status(200).json({
      message: 'Sincronización completada correctamente',
      totalSynchronized: syncResults.length,
      results: syncResults
    });
  } catch (error) {
    sendServerError(res, error, 'Error al sincronizar productos con inventario');
  }
};
