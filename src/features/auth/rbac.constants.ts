export const PERMISSIONS = {
  ADMIN_USERS_READ: 'admin.users.read',
  ADMIN_USERS_CREATE: 'admin.users.create',
  ADMIN_USERS_UPDATE: 'admin.users.update',
  ADMIN_USERS_BLOCK: 'admin.users.block',
  ADMIN_ROLES_READ: 'admin.roles.read',
  ADMIN_ROLES_ASSIGN: 'admin.roles.assign',
  CATALOGUE_READ: 'catalogue.read',
  CATALOGUE_CREATE: 'catalogue.create',
  CATALOGUE_UPDATE: 'catalogue.update',
  CATALOGUE_ARCHIVE: 'catalogue.archive',
  CATALOGUE_MEDIA_MANAGE: 'catalogue.media.manage',
  PRICING_READ: 'pricing.read',
  PRICING_UPDATE: 'pricing.update',
  PRICING_METAL_RATES_MANAGE: 'pricing.metal_rates.manage',
  INVENTORY_READ: 'inventory.read',
  INVENTORY_ADJUST: 'inventory.adjust',
  INVENTORY_RESERVATIONS_READ: 'inventory.reservations.read',
  PAYMENTS_READ: 'payments.read',
  PAYMENTS_DETAILS: 'payments.details',
  PAYMENTS_REFUND: 'payments.refund',
  PAYMENTS_REFRESH: 'payments.refresh',
  PAYMENTS_RECONCILIATION_READ: 'payments.reconciliation.read',
  PAYMENTS_RECONCILIATION_RESOLVE: 'payments.reconciliation.resolve',
  ORDERS_READ: 'orders.read',
  ORDERS_UPDATE: 'orders.update',
  ORDERS_CANCEL: 'orders.cancel',
  ORDERS_FULFIL: 'orders.fulfil',
  CUSTOMERS_READ: 'customers.read',
  CUSTOMERS_UPDATE: 'customers.update',
  CUSTOMERS_BLOCK: 'customers.block',
  REPORTS_READ: 'reports.read',
} as const;

export type PermissionCode = (typeof PERMISSIONS)[keyof typeof PERMISSIONS];

export const ROLE_CODES = {
  SUPER_ADMIN: 'SUPER_ADMIN',
  ADMIN: 'ADMIN',
} as const;

export type RoleCode = (typeof ROLE_CODES)[keyof typeof ROLE_CODES];

const all = Object.values(PERMISSIONS);
const accessManagement: readonly string[] = [
  PERMISSIONS.ADMIN_USERS_READ,
  PERMISSIONS.ADMIN_USERS_CREATE,
  PERMISSIONS.ADMIN_USERS_UPDATE,
  PERMISSIONS.ADMIN_USERS_BLOCK,
  PERMISSIONS.ADMIN_ROLES_READ,
  PERMISSIONS.ADMIN_ROLES_ASSIGN,
];

export const ROLE_PERMISSION_MAP: Readonly<
  Record<RoleCode, readonly string[]>
> = {
  SUPER_ADMIN: all,
  ADMIN: all.filter((permission) => !accessManagement.includes(permission)),
};

export const PERMISSION_DESCRIPTIONS: Readonly<Record<PermissionCode, string>> =
  Object.fromEntries(
    all.map((code) => [code, code.replaceAll('.', ' ')]),
  ) as Record<PermissionCode, string>;

export const ROLE_DEFINITIONS: Readonly<
  Record<RoleCode, { name: string; description: string }>
> = {
  SUPER_ADMIN: {
    name: 'Super administrator',
    description: 'Full access, including administrator access management.',
  },
  ADMIN: {
    name: 'Administrator',
    description: 'All operational permissions without access management.',
  },
};

export const isSupportedStaffRole = (code: string): code is RoleCode =>
  code === ROLE_CODES.SUPER_ADMIN || code === ROLE_CODES.ADMIN;
