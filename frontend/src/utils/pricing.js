export const isOnPromotion = (product) =>
  Boolean(product.isPromotion || (product.seasonalPromotion && product.isPromotionActive));

export const computeUnitPrice = (product) => {
  const discount = Number(product.discountPercentage);
  return isOnPromotion(product) && Number.isFinite(discount) && discount > 0
    ? product.price * (1 - discount / 100)
    : product.price;
};
