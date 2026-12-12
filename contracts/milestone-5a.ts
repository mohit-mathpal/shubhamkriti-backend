// Canonical HTTP wire types. Distribute with scripts/sync-contracts.mjs.
// Decimal values remain strings. PricingService alone calculates selling prices.
export type StaffRole = 'SUPER_ADMIN' | 'ADMIN';
export type ProductStatus = 'DRAFT' | 'ACTIVE' | 'ARCHIVED';
export type MetalFamily = 'GOLD' | 'SILVER';
export interface JewelleryGroup { id: string; name: string; slug: string; description: string | null; status: 'ACTIVE' | 'INACTIVE'; displayOrder: number; metalFamily: MetalFamily | null }
export type PublicJewelleryGroup = Omit<JewelleryGroup, 'status'>;
export interface JewelleryGroupInput { name: string; slug: string; description?: string; status?: 'ACTIVE' | 'INACTIVE'; displayOrder?: number; metalFamily?: MetalFamily | null }
export type MetalCategory = 'GOLD_9K' | 'GOLD_14K' | 'GOLD_18K' | 'GOLD_22K' | 'GOLD_24K' | 'GOLD_MULTI_PURITY' | 'GOLD_UNSPECIFIED' | 'GOLD_PLATED' | 'SILVER' | 'GEMSTONE';
export type FulfilmentType = 'READY_TO_SHIP' | 'MADE_TO_ORDER' | 'BOTH';
export type WeightUnit = 'MILLIGRAM' | 'GRAM' | 'KILOGRAM' | 'TROY_OUNCE' | 'CARAT';
export type MakingChargeMethod = 'FIXED_PER_PIECE' | 'PER_GRAM' | 'PERCENTAGE_OF_METAL_VALUE';
export type PricingMode = 'FIXED' | 'DYNAMIC';
export interface Page<T> { items: T[]; total: number; page: number; limit: number }
export interface ApiError { statusCode: number; message: string | string[]; error?: string; fieldErrors?: Record<string, string> }
export type InventoryStockStatus = 'IN_STOCK' | 'OUT_OF_STOCK' | 'NOT_INITIALIZED' | 'NOT_TRACKED';
export interface InventoryQuery { page?: number; limit?: number; search?: string; status?: ProductStatus; fulfilmentType?: FulfilmentType; isActive?: boolean; stockStatus?: InventoryStockStatus }
export interface InventoryBalance { id: string; variantId: string; quantityOnHand: number; quantityReserved: number; availableQuantity: number }
export type InventoryMovementType = 'STOCK_IN' | 'STOCK_OUT' | 'ADJUSTMENT_IN' | 'ADJUSTMENT_OUT' | 'SALE' | 'RESERVATION' | 'RESERVATION_RELEASE';
export interface InventoryAdjustment { operation: 'ADD' | 'DEDUCT'; quantity: number; reason: string }
export interface InventoryMovement { id: string; inventoryId: string; movementType: InventoryMovementType; balanceType: 'ON_HAND' | 'RESERVED'; quantity: number; quantityBefore: number; quantityAfter: number; referenceType: string | null; referenceId: string | null; reason: string | null; actorStaffId: string | null; createdAt: string }
export interface InventoryOverviewItem {
  product: { id: string; name: string; slug: string; status: ProductStatus; fulfilmentType: FulfilmentType };
  variant: { id: string; sku: string; isActive: boolean };
  inventory: { id: string; variantId: string; quantityOnHand: number; quantityReserved: number; availableQuantity: number } | null;
  stockStatus: InventoryStockStatus;
}
export interface Category { id: string; name: string; slug: string; description: string | null; parentId: string | null; status: 'ACTIVE' | 'INACTIVE' }
export type PublicCategory = Omit<Category, 'status'>;
export interface CategoryInput { name: string; slug: string; description?: string; parentId?: string | null; status?: 'ACTIVE' | 'INACTIVE' }
export interface Media { id: string; mediaUrl: string; altText: string; displayOrder: number; isPrimary: boolean; width?: number | null; height?: number | null; storageProvider?: 'local' | 'cloudinary'; processingStatus?: 'PENDING' | 'READY' | 'FAILED' }
export interface HomepageImage { slot: string; mediaUrl: string | null; altText: string | null }
export interface AdminHomepageImage extends HomepageImage { section: string; label: string; state: 'default' | 'uploaded' | 'removed' }
export interface PricingInput { pricingMode: PricingMode; fixedSellingPrice?: string }
export interface MakingChargeInput { method: MakingChargeMethod; chargeValue: string }
export interface ComponentInput { componentType: 'STONE' | 'LABOUR' | 'OTHER'; name: string; amount: string }
export interface ConfigurePricingInput extends PricingInput { makingChargeRule?: MakingChargeInput; expectedMakingChargeVersion?: string; components?: ComponentInput[] }
export const ringSizeOption = 'Ring size (India)';
export const birthstoneOption = 'Birthstone';
export interface CatalogueStoneInput { stoneType: string; totalStoneWeight: string }
export interface VariantInput { sku: string; netMetalWeight: string; weightUnit: WeightUnit; isDefault?: boolean; isActive?: boolean; pricing: PricingInput; optionValueIds?: string[]; initialQuantity?: number; ringSize?: number | null; catalogueStone?: CatalogueStoneInput | null }
export type VariantUpdate = Partial<Omit<VariantInput, 'pricing' | 'initialQuantity'>>;
export interface ProductInput { categoryId: string; jewelleryGroupIds?: string[]; name: string; slug?: string; description: string; metalCategory: MetalCategory; fulfilmentType: FulfilmentType; status?: 'DRAFT' | 'ACTIVE'; initialVariant: VariantInput; makingChargeRule: MakingChargeInput; ringSizes?: number[] }
export type ProductUpdate = Partial<Omit<ProductInput, 'initialVariant' | 'makingChargeRule' | 'ringSizes'>>;
export interface Option { id: string; name: string; values: { id: string; value: string }[] }
export interface OptionSelection { optionId: string; optionValueId: string }
export interface PricingRecord { id: string; pricingMode: PricingMode; fixedSellingPrice: string | null; currencyCode: string }
export interface AdminVariant { id: string; productId: string; sku: string; netMetalWeight: string; weightUnit: WeightUnit; isDefault: boolean; isActive: boolean; pricing?: PricingRecord | null; optionSelections: OptionSelection[]; inventory?: { quantityOnHand: number; quantityReserved: number } | null; stones?: { stoneType: string; totalStoneWeight: string | null }[] }
export interface AdminProduct { id: string; categoryId: string; jewelleryGroups: JewelleryGroup[]; name: string; slug: string; description: string; metalCategory: MetalCategory; fulfilmentType: FulfilmentType; status: ProductStatus; createdAt: string; updatedAt: string }
export interface AdminProductDetail extends AdminProduct { category: Category; variants: AdminVariant[]; media: Media[]; options: Option[]; makingChargeRule?: MakingChargeInput | null }
export interface PricingConfiguration { productId: string; variantId: string; metalCategory: MetalCategory; netMetalWeight: string; weightUnit: WeightUnit; pricing: PricingRecord | null; makingChargeRule: MakingChargeInput | null; makingChargeVersion: string; makingChargeScope: 'PRODUCT'; stonePricingSource: 'STONE_PRICE_COMPONENTS_ONLY' }
export interface PricingPreview { productId: string; variantId: string; status: 'AVAILABLE' | 'INSPECTION_REQUIRED'; currency: 'INR'; unitPrice: string | null; reason?: string; breakdown: Record<string, unknown> | null }
export interface StaffProfile { id: string; email: string; name: string; status: string; roles: { code: StaffRole; name: string }[]; permissions: string[] }
export interface TokenPair { sessionId: string; accessToken: string; accessTokenExpiresInSeconds: number; refreshToken: string; refreshTokenExpiresAt: string }
export interface StaffRecoveryRequest { email: string }
export interface StaffRecoveryAccepted { accepted: true }
export interface StaffPasswordResetRequest { token: string; newPassword: string }
export interface StaffPasswordResetResult { reset: true }
export interface MetalRateInput { metalCategory: MetalCategory; rateAmount: string; basisWeight: string; basisUnit: WeightUnit; effectiveAt: string; note?: string }
export interface MetalRate extends Omit<MetalRateInput, 'note'> { id: string; currencyCode: string; recordedAt: string; recordedByStaffId: string | null; note: string | null }
export interface CurrentMetalRates { asOf: string; items: { metalCategory: MetalCategory; status: 'AVAILABLE' | 'CURRENT_METAL_RATE_UNAVAILABLE'; rate: MetalRate | null }[] }
export interface PublicPrice { status: 'AVAILABLE' | 'INSPECTION_REQUIRED'; currency: 'INR'; unitPrice: string | null; message?: string }
// Cart/checkout keep unavailable lines without exposing withdrawn catalogue data.
export interface PublicCartPrice extends Omit<PublicPrice, 'status'> { status: PublicPrice['status'] | 'UNAVAILABLE' }
export interface PublicCartItem { itemId: string; variantId: string; quantity: number; product: { name: string; slug: string; metalCategory: MetalCategory; primaryImage: { url: string; altText: string } | null } | null; variant: { sku: string; options: { name: string; value: string }[] } | null; fulfilmentType: FulfilmentType | null; pricing: PublicCartPrice; lineTotal: string | null; availability: { status: 'AVAILABLE' | 'INSUFFICIENT_STOCK' | 'UNAVAILABLE' | 'INSPECTION_REQUIRED'; stockCheckApplied: boolean; availableQuantity: number | null } }
export type CartErrorCode = 'CART_NOT_FOUND' | 'CART_ITEM_NOT_FOUND' | 'CART_ALREADY_CHECKED_OUT' | 'VARIANT_UNAVAILABLE' | 'INVALID_REQUEST' | 'INVALID_QUANTITY' | 'QUANTITY_LIMIT_EXCEEDED' | 'INSUFFICIENT_STOCK' | 'CART_CONFLICT';
export interface CartApiError extends ApiError { code: CartErrorCode }
export interface AddCartItemRequest { variantId: string; quantity: number }
export interface UpdateCartItemRequest { quantity: number }
export interface PublicCart { cartId: string; expiresAt: string; currency: 'INR'; items: PublicCartItem[]; maxItemQuantity: number; subtotal: string | null; pricingComplete: boolean; validForCheckoutHandoff: boolean }
// Backend-to-server contract only. A Storefront adapter must never return guestToken to browser JavaScript.
export interface CreatedGuestCart { guestToken: string; cart: PublicCart }
export type FulfilmentMethod = 'SHOWROOM_PICKUP' | 'HOME_DELIVERY';
export type CheckoutErrorCode = 'CART_NOT_FOUND' | 'CART_ALREADY_CHECKED_OUT' | 'CART_EMPTY' | 'PRODUCT_UNAVAILABLE' | 'VARIANT_UNAVAILABLE' | 'INSUFFICIENT_STOCK' | 'PRICE_REQUIRES_INSPECTION' | 'PRICE_CHANGED' | 'INVALID_PRICE_ACKNOWLEDGEMENT' | 'INVALID_FULFILMENT' | 'INVALID_CONTACT' | 'INVALID_ADDRESS' | 'INVALID_IDEMPOTENCY_KEY' | 'IDEMPOTENCY_CONFLICT' | 'CHECKOUT_CONFLICT';
export interface CheckoutApiError { code: CheckoutErrorCode; message: string }
export interface CheckoutContactRequest { recipientName: string; phone: string; email?: string }
export interface CheckoutAddressRequest { addressLine1: string; addressLine2?: string; landmark?: string; locality: string; city: string; district?: string; state: string; postalCode: string; countryCode: string }
export interface CheckoutPreviewRequest { fulfilmentMethod: FulfilmentMethod; contact: CheckoutContactRequest; deliveryAddress?: CheckoutAddressRequest }
export interface CheckoutConfirmationRequest extends CheckoutPreviewRequest { priceAcknowledgementToken: string }
export interface PublicCheckoutContact { recipientName: string; phone: string; email: string | null }
export interface PublicCheckoutAddress { addressLine1: string; addressLine2: string | null; landmark: string | null; locality: string; city: string; district: string | null; state: string; postalCode: string; countryCode: string }
export interface PublicCheckoutItem extends Omit<PublicCartItem, 'product' | 'availability'> { product: { name: string; slug: string } | null; availability: Omit<PublicCartItem['availability'], 'status'> & { status: 'AVAILABLE' | 'INSUFFICIENT_STOCK' | 'UNAVAILABLE' }; errors: CheckoutApiError[] }
export interface PublicCheckoutPreview { cartId: string; currency: 'INR'; fulfilmentMethod: FulfilmentMethod; contact: PublicCheckoutContact; deliveryAddress: PublicCheckoutAddress | null; items: PublicCheckoutItem[]; subtotal: string | null; total: string | null; pricingComplete: boolean; canConfirm: boolean; errors: CheckoutApiError[]; priceAcknowledgement: { token: string; expiresAt: string } }
export interface PublicPriceChanged { code: 'PRICE_CHANGED'; message: string; latestPricing: PublicCheckoutPreview }
export interface PublicOrderItem { productName: string; imageUrl?: string | null; sku: string; variant: unknown; metalCategory: string; netMetalWeight: string; weightUnit: string; fulfilmentType: string; quantity: number; unitPrice: string; lineTotal: string }
export interface PublicOrderConfirmation { orderId: string; orderStatus: 'AWAITING_PAYMENT' | 'CONFIRMED' | 'CANCELLED' | 'EXPIRED'; paymentStatus: 'UNPAID' | 'PAID'; fulfilmentMethod: FulfilmentMethod; contact: PublicCheckoutContact; deliveryAddress: PublicCheckoutAddress | null; currency: 'INR'; subtotal: string; total: string; expiresAt: string; reservationExpiresAt: string | null; createdAt: string; items: PublicOrderItem[] }
// Read-only order management. All orderId fields are public UUID references.
export type OrderStatus = PublicOrderConfirmation['orderStatus'];
export type PaymentStatus = PublicOrderConfirmation['paymentStatus'];
export type InventoryReservationStatus = 'ACTIVE' | 'RELEASED' | 'CONSUMED' | 'EXPIRED';
export interface OrderQuery { page?: number; limit?: number; orderStatus?: OrderStatus; orderId?: string; createdFrom?: string; createdTo?: string }
export interface OrderReservationSummary { status: 'NOT_REQUIRED' | InventoryReservationStatus | 'MIXED' | 'MISSING'; trackedItemCount: number; activeCount: number; releasedCount: number; consumedCount: number; expiredCount: number; missingCount: number }
export interface OrderReservation { status: InventoryReservationStatus; quantity: number; expiresAt: string; releasedAt: string | null }
export interface AdminOrderItem extends PublicOrderItem { reservation: OrderReservation | null }
export interface AdminOrderDetail extends PublicOrderConfirmation { items: AdminOrderItem[]; reservationSummary: OrderReservationSummary }
export interface OrderListItem { orderId: string; createdAt: string; recipientName: string; currency: 'INR'; total: string; fulfilmentMethod: FulfilmentMethod; orderStatus: OrderStatus; paymentStatus: PaymentStatus; expiresAt: string; reservationExpiresAt: string | null; reservationSummary: OrderReservationSummary }
export interface PublicAvailability { status: 'IN_STOCK' | 'OUT_OF_STOCK' | 'MADE_TO_ORDER'; availableQuantity: number; readyToShip: boolean; madeToOrder: boolean }
export interface PublicVariant { id: string; sku: string; netMetalWeight: string; weightUnit: WeightUnit; isDefault: boolean; optionSelections: OptionSelection[]; price: PublicPrice; availability: PublicAvailability; catalogueStone?: CatalogueStoneInput }
export interface PublicProduct { id: string; name: string; slug: string; description: string; metalCategory: MetalCategory; fulfilmentType: FulfilmentType; category: Pick<Category, 'id' | 'name' | 'slug'>; jewelleryGroups: PublicJewelleryGroup[]; media: Media[]; variants: PublicVariant[]; options: Option[] }
export interface PublicCatalogueCard extends Pick<PublicProduct, 'id' | 'name' | 'slug' | 'metalCategory' | 'category' | 'media'> { jewelleryGroups: Pick<PublicJewelleryGroup, 'id'>[]; variant: Pick<PublicVariant, 'price' | 'availability'> }
export interface PublicCatalogueListing extends Page<PublicCatalogueCard> { categories: PublicCategory[]; groups: PublicJewelleryGroup[] }
export interface ProductQuery { page?: number; limit?: number; search?: string; categoryId?: string; jewelleryGroupId?: string; metalFamily?: MetalFamily; metalCategory?: MetalCategory; fulfilmentType?: FulfilmentType; sort?: 'newest' | 'name_asc' | 'name_desc' }

// Wave 1 identity projections. Account login identity and editable contacts are separate.
export interface CustomerProfile { id: string; firstName: string; lastName: string; email: string | null; phone: string | null; status: 'ACTIVE' | 'INACTIVE' | 'BLOCKED'; emailVerified: boolean; phoneVerified: boolean; createdAt: string }
export interface CustomerSession { accountId: string; loginEmail: string | null; phoneNumber: string | null; status: string; createdAt: string; lastLoginAt: string | null; customer: Pick<CustomerProfile, 'id' | 'firstName' | 'lastName' | 'email' | 'phone' | 'status'> }
export interface SavedCustomerAddress { id: string; label: string | null; recipientName: string; recipientPhone: string; addressLine1: string; addressLine2: string | null; landmark: string | null; locality: string; city: string; district: string | null; state: string; postalCode: string; countryCode: string; isDefault: boolean }
export interface CustomerDirectoryItem extends Pick<CustomerProfile, 'id' | 'firstName' | 'lastName' | 'email' | 'phone' | 'status' | 'createdAt'> { hasAccount: boolean; accountStatus: string | null; orderCount: number }
export interface CustomerDetail extends CustomerProfile { hasAccount: boolean; accountStatus: string | null; orderCount: number }
export interface CustomerOrderSummary { orderId: string; createdAt: string; orderStatus: OrderStatus; paymentStatus: PaymentStatus; currency: string; total: string; itemCount: number }
export interface CustomerOrderDetail extends PublicOrderConfirmation { items: Array<PublicOrderConfirmation['items'][number] & { imageUrl: string | null }> }

// Wave 2. All new monetary values are integer paise; no partial-payment inputs.
export interface CheckoutIntent { attemptId: string; keyId: string; providerOrderId: string; amountPaise: number; currency: 'INR'; }
export interface PaymentAttemptView {
  id: string; attemptNumber: number; amountPaise: number; status: string; method: string | null;
  failureDescription: string | null; createdAt: string; verifiedAt: string | null; capturedAt: string | null;
  providerPaymentId?: string | null; providerOrderId?: string | null; providerStatus?: string | null;
  providerAmountPaise?: number | null; providerCurrency?: string | null;
}
export interface PaymentRefundView {
  id: string; paymentId: string; amountPaise: number; status: string; providerRefundId: string | null;
  createdAt: string; verifiedAt: string | null; reason?: string; initiatedBy?: string | null;
  providerStatus?: string | null; failureDescription?: string | null;
}
export interface PaymentSummary {
  orderId: string; commercialStatus: string; paymentStatus: 'UNPAID' | 'PAID'; amountPaise: number; currency: 'INR';
  capturedPaise: number; refundedPaise: number; reservedRefundPaise: number; refundablePaise: number;
  refundStatus: string; canPay: boolean; attempts: PaymentAttemptView[]; refunds: PaymentRefundView[];
  exceptions?: { id: string; code: string; status: string; resolutionReason: string | null }[];
}
export interface PaymentListItem { id: string; orderId: string; amountPaise: number; status: string; providerPaymentId: string | null; providerOrderId: string | null; createdAt: string; refundStatus: string; }
export interface PaymentExceptionView { id: string; orderId: string; providerOrderId: string | null; code: string; status: string; resolutionReason: string | null; createdAt: string; }
