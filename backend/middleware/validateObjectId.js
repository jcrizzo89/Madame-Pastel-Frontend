const mongoose = require('mongoose');

/**
 * Validates that a route parameter is a valid MongoDB ObjectId.
 */
const validateObjectId = (paramName = 'id') => (req, res, next) => {
  if (!mongoose.isValidObjectId(req.params[paramName])) {
    return res.status(400).json({ message: 'Identificador inválido' });
  }
  return next();
};

module.exports = { validateObjectId };
