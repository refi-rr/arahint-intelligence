import type { NonAdminMenuId, PublicUser, WorkspaceSection } from '../types';

export interface ConfigurableMenuMeta {
  id: NonAdminMenuId;
  label: string;
  description: string;
  defaultEnabled: boolean;
}

export const DEFAULT_NON_ADMIN_MENU_IDS: readonly NonAdminMenuId[] = [
  'chat',
  'workflows',
  'models',
  'extensions',
  'governance',
  'tokens',
] as const;

export const CONFIGURABLE_NON_ADMIN_MENU_ITEMS: readonly ConfigurableMenuMeta[] = [
  {
    id: 'chat',
    label: 'Chat',
    description: 'Interactive AI conversations, file & image attachments, and history.',
    defaultEnabled: true,
  },
  {
    id: 'workflows',
    label: 'Automation',
    description: 'Personal visual automation flows (strictly isolated per user).',
    defaultEnabled: true,
  },
  {
    id: 'models',
    label: 'Available Models',
    description: 'Inspect models and profiles assigned to the user.',
    defaultEnabled: true,
  },
  {
    id: 'extensions',
    label: 'Guides & Extensions',
    description: 'Browse workspace guides, skills, and enabled extensions.',
    defaultEnabled: true,
  },
  {
    id: 'governance',
    label: 'My Usage',
    description: 'View personal token usage and quota limits.',
    defaultEnabled: true,
  },
  {
    id: 'tokens',
    label: 'My Access',
    description: 'View admin-issued API keys and assigned model access.',
    defaultEnabled: true,
  },
  {
    id: 'datasources',
    label: 'Connected Data',
    description: 'Query read-only databases and external API connectors.',
    defaultEnabled: false,
  },
  {
    id: 'knowledge',
    label: 'Documents & Files',
    description: 'Browse and upload files to shared knowledge collections.',
    defaultEnabled: false,
  },
  {
    id: 'tools',
    label: 'Custom Actions',
    description: 'View and test configured Python and webhook actions.',
    defaultEnabled: false,
  },
] as const;

const ALL_ADMIN_SECTIONS: WorkspaceSection[] = [
  'chat',
  'workflows',
  'datasources',
  'models',
  'knowledge',
  'tools',
  'extensions',
  'governance',
  'observability',
  'connections',
  'tokens',
  'deployment',
];

export function getEffectiveUserMenus(user: PublicUser | null | undefined): WorkspaceSection[] {
  if (!user) return [];
  if (user.role === 'admin') return ALL_ADMIN_SECTIONS;
  if (Array.isArray(user.allowedMenus)) {
    return user.allowedMenus;
  }
  return [...DEFAULT_NON_ADMIN_MENU_IDS];
}

export function getMenuDisplayLabel(menuId: NonAdminMenuId): string {
  const found = CONFIGURABLE_NON_ADMIN_MENU_ITEMS.find((m) => m.id === menuId);
  return found ? found.label : menuId;
}
