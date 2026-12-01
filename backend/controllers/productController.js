const mongoose = require('mongoose');
const Product = require('../models/Product');
const Inventory = require('../models/Inventory');
const { clearCache } = require('../middleware/cacheMiddleware');
const { sendServerError } = require('../utils/httpErrors');

const ALLOWED_PRODUCT_FIELDS = [
  'name',
  'description',
  'price',
  'image',
  'category',
  'stock',
  'madeToOrder',
  'customCakeSizeId',
  'illustrativeImage',
  'seedKey',
  'isPromotion',
  'discountPercentage',
  'seasonalPromotion',
  'promotionStartDate',
  'promotionEndDate',
  'promotionName',
  'promotionDescription',
  'featured',
  'ingredients',
  'allergens',
  'preparationTime'
];

const invalidateProductCache = () => {
  clearCache(['/api/products']);
};

const parseProductPayload = (body) => {
  if (!body || typeof body !== 'object' || Array.isArray(body)) {
    return { error: 'Cuerpo de solicitud inválido' };
  }

  const disallowed = Object.keys(body).filter(key => !ALLOWED_PRODUCT_FIELDS.includes(key));
  if (disallowed.length > 0) {
    return { error: `Campos no permitidos: ${disallowed.join(', ')}` };
  }

  const data = {};
  for (const field of ALLOWED_PRODUCT_FIELDS) {
    if (body[field] !== undefined) data[field] = body[field];
  }

  if (data.price !== undefined) {
    const price = Number(data.price);
    if (data.price === '' || data.price === null || typeof data.price === 'boolean' || !Number.isFinite(price) || price < 0) {
      return { error: 'El precio debe ser un número mayor o igual a cero' };
    }
    data.price = price;
  }

  if (data.stock !== undefined) {
    const stock = Number(data.stock);
    if (data.stock === '' || data.stock === null || typeof data.stock === 'boolean' || !Number.isFinite(stock) || stock < 0) {
      return { error: 'El stock debe ser un número mayor o igual a cero' };
    }
    data.stock = stock;
  }

  if (data.discountPercentage !== undefined) {
    const discount = Number(data.discountPercentage);
    if (!Number.isFinite(discount) || discount < 0 || discount > 100) {
      return { error: 'El porcentaje de descuento debe estar entre 0 y 100' };
    }
    data.discountPercentage = discount;
  }

  if (data.preparationTime !== undefined) {
    const prep = Number(data.preparationTime);
    if (!Number.isFinite(prep) || prep < 0) {
      return { error: 'El tiempo de preparación debe ser un número mayor o igual a cero' };
    }
    data.preparationTime = prep;
  }

  return { data };
};

// Obtener todos los productos
exports.getProducts = async (req, res) => {
  try {
    const products = await Product.find();
    res.status(200).json(products);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener los productos');
  }
};

// Obtener un producto por ID
exports.getProductById = async (req, res) => {
  try {
    const product = await Product.findById(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Producto no encontrado' });
    }
    res.status(200).json(product);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener el producto');
  }
};

// Crear un nuevo producto
exports.createProduct = async (req, res) => {
  try {
    const { data, error: validationError } = parseProductPayload(req.body);
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const newProduct = new Product(data);
    const savedProduct = await newProduct.save();

    if (savedProduct) {
      const initialStock = savedProduct.stock ?? 0;
      const existingInventory = await Inventory.findOne({ product: savedProduct._id });

      if (existingInventory) {
        existingInventory.initialStock = initialStock;
        existingInventory.currentStock = initialStock;
        await existingInventory.save();
      } else {
        await new Inventory({
          product: savedProduct._id,
          initialStock,
          currentStock: initialStock,
          reorderLevel: 5,
          notes: `Inventario inicial creado automáticamente para el producto ${savedProduct.name}`
        }).save();
      }
    }

    invalidateProductCache();
    res.status(201).json(savedProduct);
  } catch (error) {
    sendServerError(res, error, 'Error al crear el producto');
  }
};

// Actualizar un producto existente
exports.updateProduct = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Identificador inválido' });
    }

    const { data, error: validationError } = parseProductPayload(req.body);
    if (validationError) {
      return res.status(400).json({ message: validationError });
    }

    const updatedProduct = await Product.findByIdAndUpdate(
      req.params.id,
      data,
      { new: true, runValidators: true }
    );

    if (!updatedProduct) {
      return res.status(404).json({ message: 'Producto no encontrado' });
    }

    if (data.stock !== undefined) {
      let inventory = await Inventory.findOne({ product: updatedProduct._id });

      if (inventory) {
        // Sincronizar stock actual conservando la producción pendiente existente.
        const preservedPending = Number(inventory.pendingProduction || 0);
        inventory.currentStock = updatedProduct.stock;
        inventory.pendingProduction = preservedPending;
        await inventory.save();
      } else {
        inventory = new Inventory({
          product: updatedProduct._id,
          initialStock: updatedProduct.stock,
          currentStock: updatedProduct.stock,
          pendingProduction: 0,
          reorderLevel: 5,
          notes: `Inventario creado automáticamente al actualizar el producto ${updatedProduct.name}`
        });
        await inventory.save();
      }
    }

    invalidateProductCache();
    res.status(200).json(updatedProduct);
  } catch (error) {
    sendServerError(res, error, 'Error al actualizar el producto');
  }
};

// Eliminar un producto
exports.deleteProduct = async (req, res) => {
  try {
    if (!mongoose.isValidObjectId(req.params.id)) {
      return res.status(400).json({ message: 'Identificador inválido' });
    }
    const product = await Product.findByIdAndDelete(req.params.id);
    if (!product) {
      return res.status(404).json({ message: 'Producto no encontrado' });
    }

    await Inventory.findOneAndDelete({ product: req.params.id });

    invalidateProductCache();
    res.status(200).json({ message: 'Producto eliminado correctamente' });
  } catch (error) {
    sendServerError(res, error, 'Error al eliminar el producto');
  }
};

// Obtener productos por categoría
exports.getProductsByCategory = async (req, res) => {
  try {
    const products = await Product.find({ category: req.params.category });
    res.status(200).json(products);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener los productos por categoría');
  }
};

// Obtener productos en promoción
exports.getPromotions = async (req, res) => {
  try {
    const promotions = await Product.find({
      $or: [
        { isPromotion: true },
        { seasonalPromotion: true }
      ]
    });

    const now = new Date();
    const active = (promotions || []).filter(product => {
      if (product.isPromotion) return true;
      if (!product.promotionStartDate || !product.promotionEndDate) return false;
      return now >= new Date(product.promotionStartDate) && now <= new Date(product.promotionEndDate);
    });

    res.status(200).json(active);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener las promociones');
  }
};

// Obtener productos destacados
exports.getFeaturedProducts = async (req, res) => {
  try {
    const featuredProducts = await Product.find({ featured: true });
    res.status(200).json(featuredProducts);
  } catch (error) {
    sendServerError(res, error, 'Error al obtener los productos destacados');
  }
};
