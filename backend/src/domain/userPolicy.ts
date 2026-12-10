import { AppError } from '../core/errors.js';

/**
 * The single place that decides who may do what to which user account.
 * Routes call these functions; the frontend never re-implements them: it only displays the
 * `capabilities` and `assignableRoles` this module produced on the server.
 *
 * Two layers, both required:
 *   1. the permission key on the actor's role (users.view, users.manage, users.delete), and
 *   2. the role hierarchy below (which roles an actor may create, edit and manage).
 */
export const ROLE_KEYS = ['super_admin', 'it_admin', 'it_manager', 'viewer'] as const;
export type RoleKey = (typeof ROLE_KEYS)[number];

/** Roles each actor role may create, edit, activate, deactivate, reset and assign. Anything else is denied. */
const MANAGEABLE: Readonly<Record<RoleKey, readonly RoleKey[]>> = {
  super_admin: ROLE_KEYS,
  it_admin: ['it_manager', 'viewer'],
  it_manager: [],
  viewer: [],
};

export interface PolicyActor {
  id: string;
  roleKey: string;
  permissions: ReadonlySet<string>;
}
export interface PolicyTarget {
  id: string;
  roleKey: string;
}

export interface UserCapabilities {
  edit: boolean;
  changeRole: boolean;
  changeStatus: boolean;
  resetPassword: boolean;
  delete: boolean;
}

const isRoleKey = (k: string): k is RoleKey => (ROLE_KEYS as readonly string[]).includes(k);

/** Roles the actor may give to a user (also the roles shown in the Create/Edit role selector). */
export function assignableRoles(actor: PolicyActor): RoleKey[] {
  if (!actor.permissions.has('users.manage') || !isRoleKey(actor.roleKey)) return [];
  return [...MANAGEABLE[actor.roleKey]];
}

export const canCreateUsers = (actor: PolicyActor): boolean => assignableRoles(actor).length > 0;

function canManageTarget(actor: PolicyActor, target: PolicyTarget): boolean {
  return assignableRoles(actor).some((r) => r === target.roleKey);
}

/** What the actor may do to this account. Nobody changes their own role, status or password here. */
export function capabilities(actor: PolicyActor, target: PolicyTarget): UserCapabilities {
  const self = actor.id === target.id;
  const manage = canManageTarget(actor, target);
  return {
    edit: manage && (!self || actor.roleKey === 'super_admin'),
    changeRole: manage && !self,
    changeStatus: manage && !self,
    resetPassword: manage && !self,
    delete: manage && !self && actor.permissions.has('users.delete'),
  };
}

export type UserAction = keyof UserCapabilities;

const DENIED: Record<UserAction, string> = {
  edit: 'You are not allowed to edit this user',
  changeRole: 'You are not allowed to change the role of this user',
  changeStatus: 'You are not allowed to activate or deactivate this user',
  resetPassword: 'You are not allowed to reset the password of this user',
  delete: 'You are not allowed to delete this user',
};

/** Throws 403 unless the actor may perform `action` on `target`. */
export function assertCan(actor: PolicyActor, target: PolicyTarget, action: UserAction): void {
  if (capabilities(actor, target)[action]) return;
  if (actor.id === target.id && action !== 'edit') {
    throw new AppError(403, 'SELF_CHANGE_FORBIDDEN', 'You cannot change your own role, status or password here');
  }
  throw new AppError(403, 'USER_NOT_MANAGEABLE', DENIED[action]);
}

/** Throws 403 unless the actor may give `roleKey` to a user (privilege escalation guard). */
export function assertCanAssignRole(actor: PolicyActor, roleKey: string): void {
  if (!assignableRoles(actor).some((r) => r === roleKey)) {
    throw new AppError(403, 'ROLE_NOT_ASSIGNABLE', 'You are not allowed to assign this role', { roleKey });
  }
}

/** Throws 403 unless the actor may create accounts at all. */
export function assertCanCreate(actor: PolicyActor): void {
  if (!canCreateUsers(actor)) throw new AppError(403, 'FORBIDDEN', 'You do not have permission to create users');
}