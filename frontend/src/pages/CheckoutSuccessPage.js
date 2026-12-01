import React, { useEffect, useState } from 'react';
import { Link, useLocation, useSearchParams } from 'react-router-dom';
import axios from 'axios';
import { FaCheckCircle, FaClock, FaExclamationCircle, FaShoppingBag, FaWhatsapp } from 'react-icons/fa';
import { API_URL } from '../utils/constants';
import '../styles/CheckoutResult.css';

const STATUS_LABELS = {
  completed: 'Pago aprobado',
  approved: 'Pago aprobado',
  confirmed: 'Pedido confirmado',
  pending: 'Pago pendiente de acreditación',
  in_process: 'Pago en proceso',
  failed: 'Pago rechazado',
  rejected: 'Pago rechazado',
  cancelled: 'Pedido cancelado'
};

const CheckoutSuccessPage = () => {
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const state = location.state || {};
  const queryOrderId = searchParams.get('external_reference') || searchParams.get('order_id') || '';
  const queryStatus = searchParams.get('collection_status') || searchParams.get('status') || '';
  const orderId = queryOrderId || state.orderId || '';
  const [orderInfo, setOrderInfo] = useState(null);

  useEffect(() => {
    window.scrollTo(0, 0);
  }, []);

  useEffect(() => {
    let active = true;
    if (!orderId) return () => { active = false; };

    let orderToken = '';
    try {
      orderToken = sessionStorage.getItem(`orderToken:${orderId}`) || '';
    } catch (_) {
      orderToken = '';
    }

    Promise.resolve(
      axios.get(
        `${API_URL}/payments/status/${orderId}`,
        orderToken ? { headers: { 'X-Order-Token': orderToken } } : undefined
      )
    )
      .then((res) => {
        if (active && res?.data) {
          setOrderInfo(res.data);
        }
      })
      .catch(() => {
        // Si no se puede consultar el estado remoto, se conserva la referencia de la URL.
      });

    return () => {
      active = false;
    };
  }, [orderId]);

  const effectivePaymentStatus = orderInfo?.paymentStatus || queryStatus;
  const effectiveOrderStatus = orderInfo?.status || '';
  const paymentMethod = orderInfo?.paymentMethod || state.paymentMethod;
  const isApproved =
    effectivePaymentStatus === 'completed' ||
    effectivePaymentStatus === 'approved' ||
    effectiveOrderStatus === 'confirmed';
  const isFailed =
    effectivePaymentStatus === 'failed' ||
    effectivePaymentStatus === 'rejected' ||
    effectiveOrderStatus === 'cancelled';

  const heading = isApproved
    ? '¡Pedido Confirmado!'
    : isFailed
    ? 'Pago No Completado'
    : orderId
    ? 'Pago en Proceso'
    : 'Estado del Pedido';

  const statusText =
    STATUS_LABELS[effectivePaymentStatus] ||
    STATUS_LABELS[effectiveOrderStatus] ||
    (orderId ? 'Pendiente de confirmación' : 'No se encontró una referencia de pedido en esta página');

  const formattedOrderNumber = orderId ? `#${String(orderId).slice(-8).toUpperCase()}` : '';

  return (
    <div className="checkout-result-page success">
      <div className="container">
        <div className="result-card">
          <div className="result-icon">
            {isFailed ? <FaExclamationCircle /> : isApproved ? <FaCheckCircle /> : <FaClock />}
          </div>
          <h1>{heading}</h1>

          {orderId ? (
            <>
              <p className="order-number">
                Número de pedido: <strong>{formattedOrderNumber}</strong>
              </p>
              <p className="order-status-detail">
                Estado actual: <strong>{statusText}</strong>
              </p>
            </>
          ) : (
            <p className="order-number">{statusText}</p>
          )}

          <div className="result-message">
            {isFailed ? (
              <p>
                El pago no pudo completarse. Si necesitás ayuda o querés reintentar por otro medio, podés escribirnos por WhatsApp.
              </p>
            ) : (
              <p>
                ¡Gracias por tu compra en Madame Pastel! Registramos tu solicitud y coordinaremos el envío por WhatsApp.
              </p>
            )}

            {paymentMethod === 'transfer' && (
              <div className="payment-instructions">
                <p>
                  <strong>Información sobre tu pago por transferencia:</strong>
                </p>
                <p>
                  Tu pedido queda pendiente hasta que verifiquemos tu transferencia bancaria. Envianos el comprobante por WhatsApp para agilizar la confirmación.
                </p>
                <div className="whatsapp-button">
                  <a
                    href="https://wa.me/5492235512021?text=Hola!%20Acabo%20de%20realizar%20un%20pedido%20y%20quiero%20enviar%20el%20comprobante%20de%20transferencia."
                    target="_blank"
                    rel="noopener noreferrer"
                    className="btn-whatsapp"
                  >
                    <FaWhatsapp /> Enviar Comprobante
                  </a>
                </div>
              </div>
            )}

            <p>
              Si tenés alguna pregunta sobre tu pedido o la entrega por envío, escribinos por WhatsApp:
            </p>
            <p className="contact-info">
              <strong>WhatsApp:</strong> (+54) 9 223 551-2021
            </p>
          </div>

          <div className="result-actions">
            <Link to="/" className="btn-primary">
              Volver al inicio
            </Link>
            <Link to="/productos" className="btn-secondary">
              <FaShoppingBag /> Seguir comprando
            </Link>
          </div>
        </div>
      </div>
    </div>
  );
};

export default CheckoutSuccessPage;
