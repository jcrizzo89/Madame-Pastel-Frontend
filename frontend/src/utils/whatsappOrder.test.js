import { buildCustomCakeWhatsAppMessage, buildWhatsAppOrderMessage, buildWhatsAppOrderUrl } from './whatsappOrder';

describe('WhatsApp order handoff', () => {
  const order = {
    formData: {
      name: 'Ana Pérez',
      phone: '223 555 1234',
      address: 'Calle 1 123',
      city: 'Mar del Plata',
      zipCode: '7600',
      deliveryDate: '2026-12-10',
      deliveryTime: '15:30',
      paymentMethod: 'transfer',
      notes: 'Tocar timbre B'
    },
    cart: {
      items: [{ name: 'Torta de prueba', quantity: 2, price: 4500 }],
      totalAmount: 9000
    }
  };

  it('includes the order details and clearly marks shipping and total as unconfirmed', () => {
    const message = buildWhatsAppOrderMessage(order);

    expect(message).toContain('Ana Pérez');
    expect(message).toContain('2 × Torta de prueba');
    expect(message).toContain('Transferencia');
    expect(message).toContain('Envío: a confirmar');
    expect(message).toContain('Total final: a confirmar');
    expect(message).toContain('Tocar timbre B');
    expect(message).toContain('15:30 hs (a coordinar según horario del evento)');
  });

  it('formats delivery time with default 9hs notice when time is empty', () => {
    const orderNoTime = {
      ...order,
      formData: { ...order.formData, deliveryTime: '' }
    };
    const message = buildWhatsAppOrderMessage(orderNoTime);
    expect(message).toContain('A coordinar según horario del evento (a partir de las 09:00 hs)');
  });

  it('builds a WhatsApp link with a country-code phone and encoded message', () => {
    const url = buildWhatsAppOrderUrl('+54 9 223 551-2021', 'Pedido: torta & cupcakes');
    const parsedUrl = new URL(url);

    expect(parsedUrl.hostname).toBe('wa.me');
    expect(parsedUrl.pathname).toBe('/5492235512021');
    expect(parsedUrl.searchParams.get('text')).toBe('Pedido: torta & cupcakes');
  });

  it('reads custom cake delivery date, time, payment method and notes from customer without undefined', () => {
    const message = buildCustomCakeWhatsAppMessage({
      size: 'mediana',
      sponge: 'Vainilla',
      fillings: ['Dulce de leche', 'Crema'],
      decoration: 'classic',
      extraSponge: false,
      customer: {
        name: 'Ana Pérez',
        phone: '2235551234',
        address: 'San Martín 2450',
        city: 'Mar del Plata',
        zipCode: '',
        deliveryDate: '2026-12-10',
        deliveryTime: '11:00',
        paymentMethod: 'transfer',
        notes: 'Sin nueces'
      }
    });

    expect(message).not.toContain('undefined');
    expect(message).not.toContain('()');
    expect(message).toContain('Fecha solicitada: 2026-12-10');
    expect(message).toContain('Horario solicitado: 11:00 hs');
    expect(message).toContain('Medio de pago preferido: Transferencia');
    expect(message).toContain('Nota: Sin nueces');
  });
});
