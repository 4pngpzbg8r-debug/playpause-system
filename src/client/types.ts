import type { Language } from './i18n.js';
export type Role = 'management' | 'kids_cashier' | 'cafe_cashier';
export type NetworkState = 'connecting' | 'online' | 'offline' | 'error';
export type NoticeType = 'success' | 'error' | 'info' | 'warning';
export interface User { id: string; email: string | null; username?: string | null; name: string; role: Role; isOwner?: boolean; hasLocalPassword?: boolean; authMethod?: 'local' | 'manus'; createdAt?: string }
export interface Notice { id: string; message: string; type: NoticeType }
export interface AppData {
  bootstrap?: any; tickets: any[]; menu: { categories: any[]; items: any[] }; orders: any[];
  memberships: { enabled: boolean; plans: any[]; memberships: any[] }; customers: any[];
  shifts: any[]; inventory: any[]; users: any[]; invites: any[]; messages: any[];
  report?: any; imports: any[]; audit: any[];
}
export interface RefreshOutcome { complete: boolean; failed: Array<keyof AppData> }
export interface ViewProps {
  user: User; data: AppData; lang: Language; text: (key: string) => string;
  network: NetworkState; refresh: () => Promise<RefreshOutcome>; notify: (message: string, type?: NoticeType) => void;
  onlineUsers?: string[];
}
