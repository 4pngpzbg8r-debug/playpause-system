import { lazy, Suspense, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { supabase } from '@/integrations/supabase/client';
import { lovable } from '@/integrations/lovable';
import { Bell, Coffee, LayoutDashboard, LogOut, Moon, Settings, ShieldCheck, Sun, Users, Utensils, WalletCards, Baby, Boxes, BadgePercent, UserRound, RefreshCw, Link2, ClipboardList, ScrollText, Mail, KeyRound, UserPlus } from 'lucide-react';
import { signInWithUsername, setupOwnerAccount, signOutEverywhere } from './authBridge.js';
import { api, ApiError, formatMoney, idempotencyKey } from './api.js';
import { t as translate, type Language } from './i18n.js';
import type { AppData, Notice, NoticeType, NetworkState, Role, User } from './types.js';
import { initialDarkMode } from './theme.js';
import { operationalRealtimeBindings } from './realtime.js';
import { listOfflineOperations, removeOfflineOperation, type OfflineOperation } from './offlineOutbox.js';
import { replayOfflineOutbox } from './offlineSync.js';
import { Alert, Button, Input } from './components.js';

const DashboardView = lazy(() => import('./DashboardView.js').then((module) => ({ default: module.DashboardView })));
const AuditView = lazy(() => import('./AuditView.js').then((module) => ({ default: module.AuditView })));
const KidsView = lazy(() => import('./KidsView.js').then((module) => ({ default: module.KidsView })));
const CafeView = lazy(() => import('./CafeView.js').then((module) => ({ default: module.CafeView })));
const MenuView = lazy(() => import('./MenuView.js').then((module) => ({ default: module.MenuView })));
const PricingView = lazy(() => import('./PricingView.js').then((module) => ({ default: module.PricingView })));
const MembershipsView = lazy(() => import('./MembershipsView.js').then((module) => ({ default: module.MembershipsView })));
const ShiftsView = lazy(() => import('./OperationalViews.js').then((module) => ({ default: module.ShiftsView })));
const InventoryView = lazy(() => import('./InventoryView.js').then((module) => ({ default: module.InventoryView })));
const ReportsView = lazy(() => import('./OperationalViews.js').then((module) => ({ default: module.ReportsView })));
const TeamView = lazy(() => import('./OperationalViews.js').then((module) => ({ default: module.TeamView })));
const MessagesView = lazy(() => import('./OperationalViews.js').then((module) => ({ default: module.MessagesView })));
const SettingsView = lazy(() => import('./OperationalViews.js').then((module) => ({ default: module.SettingsView })));
const MessengerWidget = lazy(() => import('./MessengerWidget.js').then((module) => ({ default: module.MessengerWidget })));

const emptyData: AppData = { tickets: [], menu: { categories: [], items: [] }, orders: [], memberships: { enabled: false, plans: [], memberships: [] }, customers: [], shifts: [], inventory: [], inventoryAlerts: [], users: [], invites: [], messages: [], imports: [], audit: [] };
type Page = 'dashboard' | 'kids' | 'cafe' | 'kitchen' | 'menu' | 'pricing' | 'memberships' | 'shifts' | 'inventory' | 'reports' | 'audit' | 'team' | 'messages' | 'settings';
type AuthState = 'loading' | 'signedout' | 'setup' | 'unassigned' | 'ready';

// Browser-storage reads must never run while the module loads: the app route
// is rendered without SSR in some passes, but any prerender pass has no
// window/localStorage and would crash the worker before hydration.
function safeStored(key: string): string | null {
  try { return typeof window === 'undefined' ? null : window.localStorage.getItem(key); } catch { return null; }
}

const pages: Array<{ key: Page; label: string; roles: Role[]; icon: any }> = [
  { key: 'dashboard', label: 'dashboard', roles: ['management'], icon: LayoutDashboard },
  { key: 'kids', label: 'kids', roles: ['management','kids_cashier'], icon: Baby },
  { key: 'cafe', label: 'cafe', roles: ['management','cafe_cashier'], icon: Coffee },
  { key: 'kitchen', label: 'kitchen', roles: ['management','cafe_cashier'], icon: Utensils },
  { key: 'menu', label: 'menu', roles: ['management','cafe_cashier'], icon: ClipboardList },
  { key: 'pricing', label: 'pricing', roles: ['management'], icon: BadgePercent },
  { key: 'memberships', label: 'memberships', roles: ['management','kids_cashier'], icon: Users },
  { key: 'shifts', label: 'shifts', roles: ['management','kids_cashier','cafe_cashier'], icon: WalletCards },
  { key: 'inventory', label: 'inventory', roles: ['management'], icon: Boxes },
  { key: 'reports', label: 'reports', roles: ['management'], icon: LayoutDashboard },
  { key: 'audit', label: 'auditLog', roles: ['management'], icon: ScrollText },
  { key: 'team', label: 'team', roles: ['management'], icon: ShieldCheck },
  { key: 'settings', label: 'settings', roles: ['management'], icon: Settings },
];
const roleHome: Record<Role, Page> = { management: 'dashboard', kids_cashier: 'kids', cafe_cashier: 'cafe' };
const statusText: Record<NetworkState, string> = { connecting: 'connecting', online: 'online', offline: 'offline', error: 'error' };

function playExpirationAlert() {
  try {
    const Context = window.AudioContext;
    if (!Context) return;
    const context = new Context(); const oscillator = context.createOscillator(); const gain = context.createGain();
    oscillator.type = 'sine'; oscillator.frequency.value = 880; gain.gain.setValueAtTime(0.035, context.currentTime);
    oscillator.connect(gain); gain.connect(context.destination); oscillator.start(); oscillator.stop(context.currentTime + 0.18);
    oscillator.onended = () => { void context.close(); };
  } catch { /* Browsers may block audio before a user gesture; the persistent visual notice still appears. */ }
}

export function App() {
  const [auth, setAuth] = useState<AuthState>('loading');
  const [me, setMe] = useState<User | null>(null);
  const [bootstrap, setBootstrap] = useState<any>(null);
  const [authMode, setAuthMode] = useState<'signin' | 'signup' | 'forgot'>('signin');
  const [signupSent, setSignupSent] = useState(false);
  const [ownerName, setOwnerName] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [localPassword, setLocalPassword] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [lang, setLang] = useState<Language>(() => safeStored('PLAYPAUSE_LANGUAGE') === 'en' ? 'en' : 'ar');
  const [dark, setDark] = useState(() => initialDarkMode(safeStored('PLAYPAUSE_DARK'), safeStored('PLAYPAUSE_THEME')));
  const [page, setPage] = useState<Page>('dashboard');
  const [data, setData] = useState<AppData>(emptyData);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [network, setNetwork] = useState<NetworkState>('connecting');
  const [offlineOperations, setOfflineOperations] = useState<OfflineOperation[]>([]);
  const [offlineSyncBusy, setOfflineSyncBusy] = useState(false);
  const [lastSynced, setLastSynced] = useState<number | null>(null);
  const [, setClock] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setClock((x) => x + 1), 15_000); return () => window.clearInterval(t); }, []);
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const channelRef = useRef<any>(null);
  const reloadTimer = useRef<number | null>(null);
  const seenEvents = useRef(new Set<string>());
  const offlineSyncRef = useRef<() => void>(() => {});
  const text = useCallback((key: string) => translate(lang, key), [lang]);

  const notify = useCallback((message: string, type: NoticeType = 'info') => {
    const id = idempotencyKey();
    setNotices((previous) => [...previous.slice(-3), { id, message, type }]);
    window.setTimeout(() => setNotices((previous) => previous.filter((x) => x.id !== id)), 5500);
  }, []);

  const loadIdentity = useCallback(async () => {
    try {
      const result = await api<any>('/api/public/me');
      if (result?.user) {
        const role = result.user.role as Role;
        const preferred = safeStored('PLAYPAUSE_PAGE') as Page | null;
        const preferredAllowed = preferred
          ? pages.find((item) => item.key === preferred)?.roles.includes(role)
          : false;
        setMe(result.user as User);
        setAuth('ready');
        setPage(preferredAllowed && preferred ? preferred : roleHome[role]);
      }
      else if (result?.setupRequired) { setMe(null); setAuth('setup'); }
      else if (result?.accountNotAssigned) { setMe(null); setAuth('unassigned'); }
      else { setMe(null); setAuth('signedout'); }
    } catch (error: any) {
      setMe(null); setAuth('signedout');
    }
  }, []);

  const refresh = useCallback(async () => {
    if (!me) return { complete: true, failed: [] };
    const role = me.role;
    const jobs: Array<[keyof AppData, string]> = [['bootstrap', '/api/public/bootstrap'], ['messages', '/api/public/messages']];
    if (role === 'management' || role === 'kids_cashier') {
      jobs.push(['tickets', '/api/public/kids/tickets?status=all'], ['memberships', '/api/public/memberships'], ['customers', '/api/public/customers']);
    }
    if (role === 'management' || role === 'cafe_cashier') {
      jobs.push(['menu', `/api/public/menu${role === 'management' ? '?includeInactive=true' : ''}`], ['orders', '/api/public/cafe/orders']);
    }
    jobs.push(['shifts', '/api/public/shifts']);
    if (role === 'management') jobs.push(['inventory', '/api/public/inventory'], ['users', '/api/public/team/users'], ['report', '/api/public/reports/daily'], ['imports', '/api/public/menu/imports'], ['audit', '/api/public/audit?limit=100']);
    const results = await Promise.allSettled(jobs.map(([, path]) => api<any>(path)));
    const failed = results.flatMap((result, index) => result.status === 'rejected' ? [jobs[index]![0]] : []);
    const next: Partial<AppData> = {};
    results.forEach((result, index) => {
      if (result.status !== 'fulfilled') return;
      const key = jobs[index]![0]; const value = result.value;
      if (key === 'bootstrap') { next.bootstrap = value; setBootstrap(value); }
      else if (key === 'tickets') next.tickets = value.tickets || [];
      else if (key === 'menu') next.menu = value;
      else if (key === 'orders') next.orders = value.orders || [];
      else if (key === 'memberships') next.memberships = value;
      else if (key === 'customers') next.customers = value.customers || [];
      else if (key === 'shifts') next.shifts = value.shifts || [];
      else if (key === 'inventory') { next.inventory = value.items || []; next.inventoryAlerts = value.alerts || []; }
      else if (key === 'users') next.users = value.users || [];
      else if (key === 'invites') next.invites = value.invites || [];
      else if (key === 'report') next.report = value;
      else if (key === 'imports') next.imports = value.imports || [];
      else if (key === 'audit') next.audit = value.entries || [];
      else if (key === 'messages') next.messages = value.messages || [];
    });
    setData((previous) => ({ ...previous, ...next }));
    if (failed.length) setNetwork('error');
    else setNetwork('online');
    if (results.some((x) => x.status === 'fulfilled')) setLastSynced(Date.now());
    return { complete: failed.length === 0, failed };
  }, [me]);

  useEffect(() => {
    document.documentElement.lang = lang; document.documentElement.dir = lang === 'ar' ? 'rtl' : 'ltr';
    document.documentElement.dataset.theme = 'claymorphism'; document.documentElement.classList.toggle('dark', dark);
    try { localStorage.setItem('PLAYPAUSE_LANGUAGE', lang); localStorage.setItem('PLAYPAUSE_THEME', 'claymorphism'); localStorage.setItem('PLAYPAUSE_DARK', String(dark)); } catch { /* storage may be unavailable */ }
  }, [lang, dark]);

  useEffect(() => {
    if (auth !== 'ready' || !me) return;
    const allowed = pages.some((item) => item.key === page && item.roles.includes(me.role));
    if (!allowed) {
      setPage(roleHome[me.role]);
      return;
    }
    try { localStorage.setItem('PLAYPAUSE_PAGE', page); } catch { /* storage may be unavailable */ }
  }, [auth, me, page]);

  useEffect(() => {
    void loadIdentity();
  }, [loadIdentity]);

  // React to platform-auth identity changes: sign-in (including the email
  // confirmation round-trip), profile updates, and sign-out.
  useEffect(() => {
    const { data } = supabase.auth.onAuthStateChange((event) => {
      if (event === 'SIGNED_IN' || event === 'USER_UPDATED') void loadIdentity();
      else if (event === 'SIGNED_OUT') { setMe(null); setData(emptyData); setAuth('signedout'); }
    });
    return () => data.subscription.unsubscribe();
  }, [loadIdentity]);

  // Realtime synchronization: one subscription channel over every operational
  // table. Any committed change on any device lands here, refreshes local data,
  // and raises the same notices the desktop build produced.
  useEffect(() => {
    if (auth !== 'ready' || !me) return;
    const channel = supabase.channel(`playpause-ops-${me.id}`);
    for (const { table, kind } of operationalRealtimeBindings) {
      channel.on('postgres_changes', { event: '*', schema: 'public', table }, (payload: any) => void handleBusinessEvent(kind, payload));
    }
    channel.subscribe((status: string) => {
      if (status === 'SUBSCRIBED') { channelRef.current = channel; setNetwork('online'); }
      else if (status === 'CHANNEL_ERROR' || status === 'TIMED_OUT') setNetwork('error');
      else if (status === 'CLOSED') setNetwork('offline');
    });

    function handleBusinessEvent(kind: string, payload?: any) {
      const meId = me!.id;
      const eventId = `${kind}:${payload?.new?.id ?? payload?.old?.id ?? ''}:${payload?.eventType || ''}`;
      if (seenEvents.current.has(eventId)) return;
      seenEvents.current.add(eventId);
      if (seenEvents.current.size > 300) seenEvents.current.delete(seenEvents.current.values().next().value!);
      if (kind === 'message') {
        const row = payload?.new;
        if (row && row.sender_id !== meId) {
          const sender = String(row.sender_name || (lang === 'ar' ? 'موظف' : 'staff member'));
          notify(row.recipient_id
            ? (lang === 'ar' ? `رسالة مباشرة جديدة من ${sender}.` : `New direct message from ${sender}.`)
            : (lang === 'ar' ? `رسالة فريق جديدة من ${sender}.` : `New team message from ${sender}.`), 'info');
        }
      } else if (kind === 'overtime') {
        const amount = formatMoney(Number(payload?.new?.amount_minor || 0), payload?.new?.currency || 'EGP', lang);
        notify(lang === 'ar' ? `تم تسجيل رسوم وقت إضافي: ${amount}.` : `Overtime charge recorded: ${amount}.`, 'info');
      } else if (kind === 'ticket' && payload?.eventType === 'UPDATE') {
        const before = String(payload?.old?.status || '');
        const after = String(payload?.new?.status || '');
        if (after === 'overtime' && before !== 'overtime') {
          notify(lang === 'ar' ? 'انتهى الوقت المحجوز؛ مهلة السماح المجانية بدأت.' : 'Booked time ended; the free grace period has started.', 'warning');
          playExpirationAlert();
        }
      } else if (kind === 'identity') {
        void loadIdentity();
      } else {
        notify(lang === 'ar' ? 'تحديث محفوظ: ' + kind : `Saved update: ${kind}`, 'info');
      }
      if (reloadTimer.current === null) reloadTimer.current = window.setTimeout(() => { reloadTimer.current = null; void refresh(); }, 220);
    }

    return () => { void supabase.removeChannel(channel); channelRef.current = null; if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current); };
  }, [auth, me, lang, loadIdentity, notify, refresh]);

  useEffect(() => { if (auth === 'ready') void refresh(); }, [auth, refresh]);

  useEffect(() => {
    if (auth !== 'ready' || !me) {
      setOfflineOperations([]);
      return;
    }

    let stopped = false;
    let running = false;
    const loadQueue = async () => {
      try {
        const operations = await listOfflineOperations(me.id);
        if (!stopped) setOfflineOperations(operations);
      } catch (error) {
        if (!stopped) notify(error instanceof Error ? error.message : 'Could not read the offline queue.', 'warning');
      }
    };
    const syncQueue = async (retryBlocked = false) => {
      if (running) return;
      running = true;
      setOfflineSyncBusy(true);
      try {
        const result = await replayOfflineOutbox(me.id, retryBlocked);
        await loadQueue();
        if (result.synced > 0) {
          await refresh();
          if (!stopped) notify(
            lang === 'ar' ? `تمت مزامنة ${result.synced} عملية محفوظة.` : `Synced ${result.synced} queued operation${result.synced === 1 ? '' : 's'}.`,
            'success',
          );
        }
        if (retryBlocked && result.errors.length > 0 && !stopped) {
          notify(
            lang === 'ar' ? `تعذرت مزامنة عملية محفوظة: ${result.errors[0]}` : `A queued operation needs attention: ${result.errors[0]}`,
            'warning',
          );
        }
      } catch (error) {
        if (!stopped) notify(error instanceof Error ? error.message : 'Could not sync offline operations.', 'warning');
      } finally {
        running = false;
        if (!stopped) setOfflineSyncBusy(false);
      }
    };
    const onOnline = () => { void syncQueue(); };
    const onOutboxChanged = () => { void loadQueue(); };
    offlineSyncRef.current = () => { void syncQueue(true); };
    window.addEventListener('online', onOnline);
    window.addEventListener('playpause:outbox-changed', onOutboxChanged);
    void loadQueue();
    if (navigator.onLine) void syncQueue();
    return () => {
      stopped = true;
      offlineSyncRef.current = () => {};
      window.removeEventListener('online', onOnline);
      window.removeEventListener('playpause:outbox-changed', onOutboxChanged);
    };
  }, [auth, me?.id, refresh, notify, lang]);

  useEffect(() => {
    if (auth !== 'ready' || !me || !['management', 'kids_cashier'].includes(me.role)) return;
    let stopped = false; let running = false;
    const sweep = async () => {
      if (stopped || running) return; running = true;
      try { const result = await api<{ eventCount: number }>('/api/public/kids/overtime/sweep', { method: 'POST', body: JSON.stringify({}) }); if (!stopped && result.eventCount > 0) await refresh(); }
      catch { /* No charge or notification is claimed when the server is unavailable. */ }
      finally { running = false; }
    };
    void sweep(); const timer = window.setInterval(() => void sweep(), 60_000);
    return () => { stopped = true; window.clearInterval(timer); };
  }, [auth, me, refresh]);

  const signIn = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    try {
      await signInWithUsername(loginEmail.trim().toLowerCase(), localPassword);
      setLocalPassword('');
      notify(lang === 'ar' ? 'تم تسجيل الدخول بأمان.' : 'Signed in securely.', 'success');
      await loadIdentity();
    } catch (error: any) { notify(error.message || text('error'), 'error'); }
    finally { setBusy(false); }
  };
  const signInWithGoogle = async () => {
    setBusy(true);
    setAuthError(null);
    try {
      const result = await lovable.auth.signInWithOAuth('google', { redirect_uri: window.location.origin });
      if (result.error) throw result.error;
      if (result.redirected) return;
      notify(lang === 'ar' ? 'تم تسجيل الدخول بأمان.' : 'Signed in securely.', 'success');
      await loadIdentity();
    } catch (error: unknown) {
      setAuthError(error instanceof Error ? error.message : text('error'));
    } finally {
      setBusy(false);
    }
  };
  const signUp = async (event: React.FormEvent) => {
    event.preventDefault(); setBusy(true);
    try {
      await setupOwnerAccount(loginEmail.trim().toLowerCase(), ownerName.trim(), localPassword);
      setLocalPassword('');
      notify(lang === 'ar' ? 'تم إنشاء الحساب.' : 'Account created.', 'success'); await loadIdentity();
    } catch (error: any) { notify(error.message || text('error'), 'error'); }
    finally { setBusy(false); }
  };
  const logout = async () => {
    try { await signOutEverywhere(); } catch { /* local state is cleared regardless */ }
    setMe(null); setData(emptyData); setAuth('signedout'); setAuthMode('signin'); setNetwork('offline'); try { sessionStorage.clear(); } catch { /* storage may be unavailable */ }
  };

  const pagesForRole = useMemo(() => me ? pages.filter((item) => item.roles.includes(me.role)) : [], [me]);
  const runRefresh = async () => {
    try {
      const outcome = await refresh();
      if (!outcome.complete) {
        notify(lang === 'ar' ? 'تعذر تحديث بعض البيانات. تحقق من الاتصال وأعد المحاولة.' : 'Some data could not be refreshed. Check the connection and retry.', 'warning');
        return;
      }
      notify(lang === 'ar' ? 'تم تحديث البيانات من الخادم.' : 'Server data refreshed.', 'success');
    } catch (error: any) { notify(error.message || text('error'), 'error'); }
  };

  if (auth === 'loading') return <div className="splash"><img src="/assets/playpause-mark.png" alt="PLAYPAUSE"/><div className="loading-orbit"/><span>{text('loading')}…</span></div>;
  if (auth !== 'ready' || !me) return <main className="auth-page"><div className="auth-backdrop"/><div className="auth-card">
    <img className="auth-logo" src="/assets/playpause-mark.png" alt="PLAYPAUSE"/><p className="eyebrow">BUSINESS OPERATING SYSTEM</p>
    <h1>{auth === 'setup' ? text('setupManager') : auth === 'unassigned' ? (lang === 'ar' ? 'الحساب غير مخصص' : 'Account not assigned') : authMode === 'signup' ? text('createAccount') : authMode === 'forgot' ? text('forgotPassword') : text('signIn')}</h1>
    <p className="auth-copy">{auth === 'setup' ? text('ownerSetupCopy') : auth === 'unassigned' ? text('noAccount') : authMode === 'signup' ? text('signUpCopy') : authMode === 'forgot' ? text('forgotCopy') : text('signInCopy')}</p>
    {auth === 'setup' ? <form className="stack" onSubmit={(event) => void signUp(event)}>
      <label className="field"><span className="field-label">{text('fullName')}</span><Input autoComplete="name" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} required maxLength={80}/></label>
      <label className="field"><span className="field-label">{lang === 'ar' ? 'اسم المستخدم' : 'Username'}</span><Input autoComplete="username" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} required minLength={3} maxLength={32} pattern="[A-Za-z0-9._\-]+"/></label>
      <label className="field"><span className="field-label">{text('password')}</span><Input autoComplete="new-password" type="password" value={localPassword} onChange={(e) => setLocalPassword(e.target.value)} required minLength={8} maxLength={128}/></label>
      <Button type="submit" loading={busy}><UserPlus size={16}/>{text('createOwnerAccount')}</Button>
      {signupSent && <Alert kind="info">{text('checkEmail')}</Alert>}
    </form> : auth === 'unassigned' ? <>
      <Alert kind="warning">{text('noAccount')}</Alert>
      <Button kind="secondary" loading={busy} onClick={() => void logout()}><LogOut size={16}/>{text('logout')}</Button>
    </> : <form className="stack" onSubmit={(event) => void signIn(event)}>
      <label className="field"><span className="field-label">{lang === 'ar' ? 'اسم المستخدم' : 'Username'}</span><Input autoComplete="username" autoCapitalize="none" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} required maxLength={191}/></label>
      <label className="field"><span className="field-label">{text('password')}</span><Input autoComplete="current-password" type="password" value={localPassword} onChange={(e) => setLocalPassword(e.target.value)} maxLength={128} required/></label>
      <Button type="submit" loading={busy}>{text('signIn')}</Button>
      <small className="subtle-note">{lang === 'ar' ? 'نسيت كلمة المرور؟ اطلب من المدير إعادة تعيينها من صفحة الفريق.' : 'Forgot your password? Ask a manager to reset it from the Team page.'}</small>
    </form>}
    {auth === 'signedout' && <div className="google-auth-option">
      <div className="auth-divider"><span>{lang === 'ar' ? 'أو' : 'or'}</span></div>
      <Button kind="secondary" className="google-sign-in" loading={busy} onClick={() => void signInWithGoogle()}>
        <svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg">
          <path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/>
          <path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/>
          <path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/>
          <path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/>
        </svg>
        {lang === 'ar' ? 'تسجيل الدخول باستخدام Google' : 'Sign in with Google'}
      </Button>
      {authError && <Alert kind="error">{authError}</Alert>}
    </div>}
    <div className="auth-footer"><button className="text-button" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{text('language')}</button><span>•</span><span>PLAYPAUSE</span></div>
    <small className="auth-version">Enhanced Edition • v1.0.0</small>
  </div></main>;

  const header = pagesForRole.find((x) => x.key === page) || pagesForRole[0];
  const props = { user: me, data, lang, text, network, refresh, notify };
  let content: React.ReactNode;
  switch (page) {
    case 'dashboard': content = <DashboardView {...props} onNavigate={(target) => setPage(target as Page)}/>; break;
    case 'kids': content = <KidsView {...props}/>; break;
    case 'cafe': content = <CafeView {...props} mode="cafe"/>; break;
    case 'kitchen': content = <CafeView {...props} mode="kitchen"/>; break;
    case 'menu': content = <MenuView {...props}/>; break;
    case 'pricing': content = <PricingView {...props}/>; break;
    case 'memberships': content = <MembershipsView {...props}/>; break;
    case 'shifts': content = <ShiftsView {...props}/>; break;
    case 'inventory': content = <InventoryView {...props}/>; break;
    case 'reports': content = <ReportsView {...props}/>; break;
    case 'audit': content = <AuditView {...props}/>; break;
    case 'team': content = <TeamView {...props}/>; break;
    case 'messages': content = <MessagesView {...props}/>; break;
    default: content = <SettingsView {...props} dark={dark} setDark={setDark} setLang={setLang}/>;
  }
  const syncAgo = (() => { if (!lastSynced) return lang === 'ar' ? 'لم تتم المزامنة بعد' : 'not synced yet'; const sec = Math.round((Date.now() - lastSynced) / 1000); const time = new Date(lastSynced).toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit' }); if (sec < 30) return lang === 'ar' ? `آخر تحديث الآن (${time})` : `updated just now (${time})`; const min = Math.round(sec / 60); return lang === 'ar' ? `آخر تحديث منذ ${Math.max(1, min)} د (${time})` : `updated ${Math.max(1, min)} min ago (${time})`; })();
  const networkKind = network === 'online' ? 'success' : network === 'offline' ? 'danger' : network === 'error' ? 'warning' : 'neutral';
  const discardOfflineOperation = async (operation: OfflineOperation) => {
    const message = lang === 'ar' ? 'حذف هذه العملية غير المتزامنة نهائياً؟' : 'Permanently discard this unsynced operation?';
    if (!window.confirm(message)) return;
    try { await removeOfflineOperation(operation.id); }
    catch (error) { notify(error instanceof Error ? error.message : 'Could not remove the queued operation.', 'error'); }
  };
  return <div className="app-shell" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
    <header className="sidebar">
      <div className="topbar-main">
        <div className="brand-lockup"><img src="/assets/playpause-mark.png" alt="PLAYPAUSE"/><div><strong>PLAYPAUSE OS</strong><small>{text('welcome')}</small></div></div>
        <div className="onduty-line"><small>{lang === 'ar' ? 'الموظف المسؤول الحالي:' : 'Current staff on duty:'}</small><b>{me.name}</b><span>({me.username || me.email || '—'})</span></div>
        <div className="topbar-controls">
          <span className={`network-pill ${networkKind}`} title={lastSynced ? new Date(lastSynced).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB') : ''}><span className={`sync-dot sync-dot-${network}`}/>{text(statusText[network])}<span className="sync-time">· {syncAgo}</span></span>
          <button className="icon-button" aria-label={lang === 'ar' ? 'تبديل السمة الداكنة' : 'Toggle dark mode'} onClick={() => setDark((x) => !x)}>{dark ? <Sun size={17}/> : <Moon size={17}/>}</button>
          <button className="icon-button" aria-label={text('language')} onClick={() => setLang((x) => x === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'EN' : 'ع'}</button>
          <button className="icon-button" aria-label={text('refresh')} title={text('refresh')} onClick={() => void runRefresh()}><RefreshCw size={16}/></button>
          <button className="btn btn-danger exit-button" onClick={() => void logout()}><LogOut size={16}/>{lang === 'ar' ? 'خروج' : 'Exit'}</button>
        </div>
      </div>
      <nav className="main-nav" aria-label={lang === 'ar' ? 'التنقل الرئيسي' : 'Main navigation'}>{pagesForRole.map(({ key, label, icon: Icon }) => <button key={key} className={`nav-item ${page === key ? 'active' : ''}`} onClick={() => setPage(key)} aria-current={page === key ? 'page' : undefined}><Icon size={16}/><span>{text(label)}</span></button>)}</nav>
    </header>
    <main className="main-panel">
      {offlineOperations.length > 0 && <section className="offline-outbox-banner" aria-live="polite">
        <div className="offline-outbox-heading">
          <div>
            <strong>{lang === 'ar' ? `${offlineOperations.length} عملية غير متزامنة` : `${offlineOperations.length} unsynced operation${offlineOperations.length === 1 ? '' : 's'}`}</strong>
            <small>{lang === 'ar' ? 'هذه العمليات محفوظة على هذا الجهاز ولم يؤكد الخادم حفظها بعد.' : 'Saved on this device only; the server has not confirmed these changes yet.'}</small>
          </div>
          <Button kind="quiet" loading={offlineSyncBusy} disabled={network === 'offline'} onClick={() => offlineSyncRef.current()}>
            {lang === 'ar' ? 'مزامنة الآن' : 'Sync now'}
          </Button>
        </div>
        {offlineOperations.map((operation) => <div className="offline-outbox-item" key={operation.id}>
          <span>{operation.path.split('/').filter(Boolean).slice(-2).join(' / ')}</span>
          <small>{operation.status === 'blocked'
            ? (operation.lastError || (lang === 'ar' ? 'تحتاج إلى مراجعة' : 'Needs attention'))
            : (lang === 'ar' ? 'بانتظار الاتصال' : 'Waiting for connection')}</small>
          {operation.status === 'blocked' && <button className="text-button" onClick={() => void discardOfflineOperation(operation)}>{lang === 'ar' ? 'حذف' : 'Discard'}</button>}
        </div>)}
      </section>}
      <div className="workspace-content">
        <Suspense fallback={<div className="page-loading" role="status"><span className="page-loading-spinner" aria-hidden="true"/>Loading…</div>}>
          {content}
        </Suspense>
      </div>
    </main>
    <Suspense fallback={null}><MessengerWidget {...props}/></Suspense>
    <div className="notice-stack" aria-live="polite">{notices.map((notice) => <div key={notice.id} className={`notice notice-${notice.type}`}><Bell size={15}/><span>{notice.message}</span><button onClick={() => setNotices((items) => items.filter((x) => x.id !== notice.id))} aria-label={text('close')}>×</button></div>)}</div>
  </div>;
}
