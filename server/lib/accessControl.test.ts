import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALL_WORKSPACE_SECTIONS,
  DEFAULT_NON_ADMIN_MENUS,
  canOwnerAccessWorkflow,
  hasMenuAccess,
  resolveEffectiveMenus,
  sanitizeNonAdminMenus,
} from './accessControl';

test('DEFAULT_NON_ADMIN_MENUS matches exact 6 default menus for non-admin users', () => {
  assert.deepEqual([...DEFAULT_NON_ADMIN_MENUS], [
    'chat',
    'workflows',
    'models',
    'extensions',
    'governance',
    'tokens',
  ]);
});

test('sanitizeNonAdminMenus strips admin-only routes and unknown IDs while deduplicating', () => {
  const sanitized = sanitizeNonAdminMenus([
    'tokens',
    'chat',
    'connections',
    'observability',
    'deployment',
    'chat',
    'malicious_section',
    'knowledge',
  ]);
  assert.deepEqual(sanitized, ['chat', 'tokens', 'knowledge']);
  assert.deepEqual(sanitizeNonAdminMenus([]), []);
});

test('resolveEffectiveMenus grants admins all sections, inherits defaults when custom is null, and respects per-user overrides', () => {
  const adminMenus = resolveEffectiveMenus({
    role: 'admin',
    customAllowedMenus: ['chat'],
    defaultNonAdminMenus: ['chat'],
  });
  assert.deepEqual(adminMenus, [...ALL_WORKSPACE_SECTIONS]);

  const defaultUserMenus = resolveEffectiveMenus({
    role: 'user',
    customAllowedMenus: null,
    defaultNonAdminMenus: null,
  });
  assert.deepEqual(defaultUserMenus, [...DEFAULT_NON_ADMIN_MENUS]);

  const inheritedWorkspaceDefault = resolveEffectiveMenus({
    role: 'user',
    customAllowedMenus: null,
    defaultNonAdminMenus: ['chat', 'models', 'knowledge'],
  });
  assert.deepEqual(inheritedWorkspaceDefault, ['chat', 'models', 'knowledge']);

  const customOverride = resolveEffectiveMenus({
    role: 'user',
    customAllowedMenus: ['chat', 'workflows'],
    defaultNonAdminMenus: ['chat', 'models', 'knowledge'],
  });
  assert.deepEqual(customOverride, ['chat', 'workflows']);

  const allDisabledOverride = resolveEffectiveMenus({
    role: 'user',
    customAllowedMenus: [],
    defaultNonAdminMenus: ['chat', 'workflows'],
  });
  assert.deepEqual(allDisabledOverride, []);
});

test('hasMenuAccess enforces enabled menus for non-admin users and always allows admin', () => {
  assert.equal(hasMenuAccess({ role: 'admin', allowedMenus: [] }, 'workflows'), true);
  assert.equal(
    hasMenuAccess({ role: 'user', allowedMenus: ['chat', 'models'] }, 'chat'),
    true
  );
  assert.equal(
    hasMenuAccess({ role: 'user', allowedMenus: ['chat', 'models'] }, 'workflows'),
    false
  );
  assert.equal(
    hasMenuAccess({ role: 'user', allowedMenus: ['chat', 'models'] }, 'datasources'),
    false
  );
});

test('canOwnerAccessWorkflow strictly isolates automations per user, even for admins and system records', () => {
  assert.equal(canOwnerAccessWorkflow('admin-1', { ownerId: 'admin-1' }), true);
  assert.equal(canOwnerAccessWorkflow('user-a', { ownerId: 'user-a' }), true);

  // Admin cannot see user-a's workflow
  assert.equal(canOwnerAccessWorkflow('admin-1', { ownerId: 'user-a' }), false);
  // user-a cannot see admin's workflow
  assert.equal(canOwnerAccessWorkflow('user-a', { ownerId: 'admin-1' }), false);
  // user-b cannot see user-a's workflow
  assert.equal(canOwnerAccessWorkflow('user-b', { ownerId: 'user-a' }), false);
  // No user can see legacy 'system' ownerId workflows
  assert.equal(canOwnerAccessWorkflow('user-a', { ownerId: 'system' }), false);
  assert.equal(canOwnerAccessWorkflow('', { ownerId: 'user-a' }), false);
  assert.equal(canOwnerAccessWorkflow('user-a', null), false);
});
