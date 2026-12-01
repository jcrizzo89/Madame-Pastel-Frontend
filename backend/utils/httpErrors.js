/**
 * Maps known Mongoose validation/cast errors to 400 and hides internal error details on 500.
 */
const sendServerError = (res, error, message = 'Error interno del servidor') => {
  if (error?.name === 'CastError') {
    return res.status(400).json({ message: 'Identificador inválido' });
  }
  if (error?.name === 'ValidationError') {
    return res.status(400).json({ message: 'Datos inválidos' });
  }
  console.error(message, error);
  return res.status(500).json({ message });
};

module.exports = { sendServerError };
