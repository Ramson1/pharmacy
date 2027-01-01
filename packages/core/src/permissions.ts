import type { Role } from './types.ts';

export type Permission =
  | 'pos.sell'
  | 'pos.discount'
  | 'pos.void'
  | 'pos.refund'
  | 'pos.redeem'
  | 'patients.view'
  | 'patients.create'
  | 'patients.edit'
  | 'patients.delete'
  | 'catalog.view'
  | 'catalog.manage'
  | 'prescriptions.manage'
  | 'dispensing.view'
  | 'dispensing.manage'
  | 'inventory.view'
  | 'inventory.use'
  | 'inventory.manage'
  | 'expenses.manage'
  | 'reports.view'
  | 'staff.manage'
  | 'devices.view'
  | 'settings.manage'
  | 'license.manage'
  | 'backup.manage'
  | 'sync.manage'
  | 'cashback.adjust'
  | 'shift.manage'
  | 'shifts.clock'
  | 'shifts.view'
  | 'shifts.assign'
  | 'chat.use';

const ALL: Permission[] = [
  'pos.sell', 'pos.discount', 'pos.void', 'pos.refund', 'pos.redeem',
  'patients.view', 'patients.create', 'patients.edit', 'patients.delete',
  'catalog.view', 'catalog.manage', 'prescriptions.manage', 'dispensing.view', 'dispensing.manage',
  'inventory.view', 'inventory.use', 'inventory.manage', 'expenses.manage', 'reports.view',
  'staff.manage', 'devices.view', 'settings.manage', 'license.manage',
  'backup.manage', 'sync.manage', 'cashback.adjust', 'shift.manage', 'shifts.clock', 'shifts.view', 'shifts.assign', 'chat.use',
];

/**
 * The administrator and the manager are the same person. Both roles get the same rights:
 * staff, devices, license, settings, prescriptions, drug catalog, inventory, patients, reports, backup and sync.
 * The developer role also gets sync.manage.
 */
const OWNER_PERMS: Permission[] = ALL;

const MATRIX: Record<Role, Permission[]> = {
  dev: ALL,
  admin: OWNER_PERMS,
  manager: OWNER_PERMS,
  cashier: [
    'pos.sell', 'pos.redeem', 'patients.view', 'patients.create',
    'dispensing.view', 'shift.manage', 'shifts.clock', 'shifts.view', 'inventory.view', 'inventory.use', 'chat.use',
  ],
  // Every role sees its own shifts and attendance on the Staff Shifts screen.
  // Assigning and editing shifts still needs shifts.assign (admin, manager, developer).
  storekeeper: ['patients.view', 'dispensing.view', 'shifts.clock', 'shifts.view', 'inventory.view', 'inventory.use', 'chat.use'],
  pharmacist: ['dispensing.view', 'dispensing.manage', 'shifts.clock', 'shifts.view', 'inventory.view', 'inventory.use', 'chat.use'],
};

export function can(role: Role, permission: Permission): boolean {
  return MATRIX[role]?.includes(permission) ?? false;
}

export function permissionsFor(role: Role): Permission[] {
  return MATRIX[role] ?? [];
}

/** Roles a user may be created with. Only admin creates staff. The developer role is never assignable. */
export const ASSIGNABLE_ROLES: Role[] = ['admin', 'manager', 'cashier', 'storekeeper', 'pharmacist'];
