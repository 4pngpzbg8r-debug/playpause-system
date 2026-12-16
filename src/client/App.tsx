import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { LovableMark } from '@lovable.dev/cloud-auth-js/react';
import { supabase } from '@/integrations/supabase/client';
import { lovable } from '@/integrations/lovable';
import { Bell, Coffee, LayoutDashboard, LogOut, Moon, Settings, ShieldCheck, Sun, Users, WalletCards, Baby, Boxes, BadgePercent, UserRound, RefreshCw, Link2, ClipboardList, ScrollText, Mail, KeyRound, UserPlus, Eye, EyeOff, Smartphone, LockKeyhole, ArrowRight } from 'lucide-react';
import { signInWithUsername, setupOwnerAccount, signOutEverywhere, usesLovableOAuthBroker, requestPasswordReset } from './authBridge.js';
import { api, ApiError, formatMoney, idempotencyKey } from './api.js';
import { t as translate, type Language } from './i18n.js';
import type { AppData, Notice, NoticeType, NetworkState, Role, User } from './types.js';
import { Alert, Button, Input } from './components.js';
import { DashboardView, AuditView, KidsView, CafeView, MenuView, PricingView, MembershipsView, ShiftsView, InventoryView, ReportsView, TeamView, MessagesView, SettingsView, MessengerWidget } from './views.js';

const emptyData: AppData = { tickets: [], menu: { categories: [], items: [] }, orders: [], memberships: { enabled: false, plans: [], memberships: [] }, customers: [], shifts: [], inventory: [], users: [], invites: [], messages: [], imports: [], audit: [] };
type Page = 'dashboard' | 'kids' | 'cafe' | 'menu' | 'pricing' | 'memberships' | 'shifts' | 'inventory' | 'reports' | 'audit' | 'team' | 'messages' | 'settings';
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
  const [forgotSent, setForgotSent] = useState(false);
  const [showPassword, setShowPassword] = useState(false);
  const [ownerName, setOwnerName] = useState('');
  const [loginEmail, setLoginEmail] = useState('');
  const [localPassword, setLocalPassword] = useState('');
  const [signupEmail, setSignupEmail] = useState('');
  const [signupPassword, setSignupPassword] = useState('');
  const [lang, setLang] = useState<Language>(() => safeStored('PLAYPAUSE_LANGUAGE') === 'en' ? 'en' : 'ar');
  const [theme, setTheme] = useState<'claymorphism'|'newtheme'>(() => safeStored('PLAYPAUSE_THEME') === 'newtheme' ? 'newtheme' : 'claymorphism');
  const [dark, setDark] = useState(() => {
    const stored = safeStored('PLAYPAUSE_DARK');
    if (stored !== null) return stored === 'true';
    try { return typeof window !== 'undefined' && window.matchMedia('(prefers-color-scheme: dark)').matches; } catch { return false; }
  });
  const [darkChosen, setDarkChosen] = useState(() => safeStored('PLAYPAUSE_DARK') !== null);
  const [page, setPage] = useState<Page>('dashboard');
  const [data, setData] = useState<AppData>(emptyData);
  const [notices, setNotices] = useState<Notice[]>([]);
  const [network, setNetwork] = useState<NetworkState>('connecting');
  const [onlineUserIds, setOnlineUserIds] = useState<string[]>([]);
  const [lastSynced, setLastSynced] = useState<number | null>(null);
  const [, setClock] = useState(0);
  useEffect(() => { const t = window.setInterval(() => setClock((x) => x + 1), 15_000); return () => window.clearInterval(t); }, []);
  const [busy, setBusy] = useState(false);
  const [authError, setAuthError] = useState<string | null>(null);
  const channelRef = useRef<any>(null);
  const reloadTimer = useRef<number | null>(null);
  const seenEvents = useRef(new Set<string>());
  const text = useCallback((key: string) => translate(lang, key), [lang]);
  const setDarkPreference = useCallback((value: boolean) => {
    setDark(value);
    setDarkChosen(true);
  }, []);

  const notify = useCallback((message: string, type: NoticeType = 'info') => {
    const id = idempotencyKey();
    setNotices((previous) => [...previous.slice(-3), { id, message, type }]);
    window.setTimeout(() => setNotices((previous) => previous.filter((x) => x.id !== id)), 5500);
  }, []);

  const loadIdentity = useCallback(async () => {
    try {
      const result = await api<any>('/api/public/me');
      if (result?.user) { setMe(result.user as User); setAuth('ready'); setPage(roleHome[result.user.role as Role]); }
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
      else if (key === 'inventory') next.inventory = value.items || [];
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
    document.documentElement.dataset.theme = theme; document.documentElement.classList.toggle('dark', dark);
    try {
      localStorage.setItem('PLAYPAUSE_LANGUAGE', lang);
      localStorage.setItem('PLAYPAUSE_THEME', theme);
      if (darkChosen) localStorage.setItem('PLAYPAUSE_DARK', String(dark));
      else localStorage.removeItem('PLAYPAUSE_DARK');
    } catch { /* storage may be unavailable */ }
  }, [lang, theme, dark, darkChosen]);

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
    const channel = supabase
      .channel(`playpause-ops-${me.id}`)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'kids_tickets' }, () => void handleBusinessEvent('ticket'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'ticket_overtime_charges' }, () => void handleBusinessEvent('overtime'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cafe_orders' }, () => void handleBusinessEvent('order'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cafe_order_items' }, () => void handleBusinessEvent('order'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cafe_tables' }, () => void handleBusinessEvent('table'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'shifts' }, () => void handleBusinessEvent('shift'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'cash_movements' }, () => void handleBusinessEvent('cash'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'team_messages' }, (payload: any) => void handleBusinessEvent('message', payload))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'menu_items' }, () => void handleBusinessEvent('menu'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'menu_categories' }, () => void handleBusinessEvent('menu'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'inventory_movements' }, () => void handleBusinessEvent('inventory'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'memberships' }, () => void handleBusinessEvent('membership'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'customers' }, () => void handleBusinessEvent('customer'))
      .on('postgres_changes', { event: '*', schema: 'public', table: 'app_users' }, () => void handleBusinessEvent('team'))
      .on('presence', { event: 'sync' }, () => {
        const presence = channel.presenceState();
        const ids = Object.values(presence).flatMap((entries: any[]) => entries.map((entry) => String(entry.user_id || ''))).filter(Boolean);
        setOnlineUserIds([...new Set(ids)]);
      })
      .subscribe((status: string) => {
        if (status === 'SUBSCRIBED') {
          channelRef.current = channel;
          setNetwork('online');
          void channel.track({ user_id: me.id, name: me.name, role: me.role });
        }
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
      } else {
        notify(lang === 'ar' ? 'تحديث محفوظ: ' + kind : `Saved update: ${kind}`, 'info');
      }
      if (reloadTimer.current === null) reloadTimer.current = window.setTimeout(() => { reloadTimer.current = null; void refresh(); }, 220);
    }

    return () => { void supabase.removeChannel(channel); channelRef.current = null; if (reloadTimer.current !== null) window.clearTimeout(reloadTimer.current); };
  }, [auth, me, lang, notify, refresh]);

  useEffect(() => { if (auth === 'ready') void refresh(); }, [auth, refresh]);

  useEffect(() => {
    if (auth !== 'ready' || !me || !['management', 'kids_cashier'].includes(me.role)) return;
    let stopped = false; let running = false;
    const sweep = async () => {
      if (stopped || running) return; running = true;
      try { const result = await api<{ eventCount: number }>('/api/public/kids/overtime/sweep', { method: 'POST', body: JSON.stringify({}) }); if (!stopped && result.eventCount > 0) await refresh(); }
      catch { /* No charge or notification is claimed when the server is unavailable. */ }
      finally { running = false; }
    };
    const resumeSweep = () => {
      if (!document.hidden && window.navigator.onLine) void sweep();
    };
    void sweep();
    const timer = window.setInterval(() => void sweep(), 60_000);
    document.addEventListener('visibilitychange', resumeSweep);
    window.addEventListener('focus', resumeSweep);
    window.addEventListener('online', resumeSweep);
    window.addEventListener('pageshow', resumeSweep);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener('visibilitychange', resumeSweep);
      window.removeEventListener('focus', resumeSweep);
      window.removeEventListener('online', resumeSweep);
      window.removeEventListener('pageshow', resumeSweep);
    };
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
  const sendPasswordReset = async (event: React.FormEvent) => {
    event.preventDefault();
    setBusy(true);
    setAuthError(null);
    try {
      const { error } = await requestPasswordReset(loginEmail.trim().toLowerCase());
      if (error) throw error;
      setForgotSent(true);
      notify(lang === 'ar' ? 'تم إرسال رابط إعادة تعيين كلمة المرور.' : 'Password reset link sent.', 'success');
    } catch (error: unknown) {
      setAuthError(error instanceof Error ? error.message : text('error'));
    } finally {
      setBusy(false);
    }
  };
  const signInWithGoogle = async () => {
    setBusy(true);
    setAuthError(null);
    try {
      if (usesLovableOAuthBroker(window.location.hostname)) {
        const result = await lovable.auth.signInWithOAuth('google', { redirect_uri: window.location.origin });
        if (result.error) throw result.error;
        if (result.redirected) return;
      } else {
        const { error } = await supabase.auth.signInWithOAuth({ provider: 'google', options: { redirectTo: window.location.origin } });
        if (error) throw error;
        return;
      }
      notify(lang === 'ar' ? 'تم تسجيل الدخول بأمان.' : 'Signed in securely.', 'success');
      await loadIdentity();
    } catch (error: unknown) {
      setAuthError(error instanceof Error ? error.message : text('error'));
    } finally {
      setBusy(false);
    }
  };
  const signInWithLovable = async () => {
    setBusy(true);
    setAuthError(null);
    try {
      const result = await lovable.auth.signInWithOAuth('lovable', { redirect_uri: window.location.origin });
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
  if (auth !== 'ready' || !me) return <main className="auth-page">
    <div className="auth-hero" aria-hidden="true"/>
    <div className="auth-card">
      <div className="auth-brand-logo" aria-label="PLAYPAUSE"><span><b>PLAY</b><b>PAUSE</b></span><img src="/assets/playpause-logo-symbol.png" alt="" /></div>
      {auth === 'setup' ? <>
        <h1>{text('setupManager')}</h1><p className="auth-copy">{text('ownerSetupCopy')}</p>
        <form className="stack" onSubmit={(event) => void signUp(event)}>
          <label className="field"><span className="field-label">{text('fullName')}</span><Input autoComplete="name" value={ownerName} onChange={(e) => setOwnerName(e.target.value)} required maxLength={80}/></label>
          <label className="field"><span className="field-label">{lang === 'ar' ? 'اسم المستخدم' : 'Username'}</span><Input autoComplete="username" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} required minLength={3} maxLength={32} pattern="[A-Za-z0-9._\-]+"/></label>
          <label className="field"><span className="field-label">{text('password')}</span><Input autoComplete="new-password" type="password" value={localPassword} onChange={(e) => setLocalPassword(e.target.value)} required minLength={8} maxLength={128}/></label>
          <Button type="submit" loading={busy}><UserPlus size={16}/>{text('createOwnerAccount')}</Button>
          {signupSent && <Alert kind="info">{text('checkEmail')}</Alert>}
        </form>
      </> : auth === 'unassigned' ? <>
        <h1>{lang === 'ar' ? 'الحساب غير مخصص' : 'Account not assigned'}</h1><p className="auth-copy">{text('noAccount')}</p>
        <Alert kind="warning">{text('noAccount')}</Alert>
        <Button kind="secondary" loading={busy} onClick={() => void logout()}><LogOut size={16}/>{text('logout')}</Button>
      </> : authMode === 'forgot' ? <>
        <h1>{text('forgotPassword')}</h1><p className="auth-copy">{text('forgotCopy')}</p>
        <form className="stack" onSubmit={(event) => void sendPasswordReset(event)}>
          <label className="auth-input"><UserRound size={19}/><Input type="email" autoComplete="email" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} required maxLength={191} placeholder={lang === 'ar' ? 'البريد الإلكتروني' : 'Email'}/></label>
          <Button type="submit" loading={busy}>{lang === 'ar' ? 'إرسال رابط إعادة التعيين' : 'Send reset link'}<ArrowRight size={18}/></Button>
          {forgotSent && <Alert kind="success">{lang === 'ar' ? 'تم إرسال رابط إعادة تعيين كلمة المرور.' : 'Password reset link sent.'}</Alert>}
          {authError && <Alert kind="error">{authError}</Alert>}
          <button type="button" className="text-button auth-back-link" onClick={() => { setAuthMode('signin'); setAuthError(null); setForgotSent(false); }}>{lang === 'ar' ? 'العودة لتسجيل الدخول' : 'Back to sign-in'}</button>
        </form>
      </> : <>
        <h1>{lang === 'ar' ? 'مرحباً بعودتك' : 'Welcome Back'}</h1><p className="auth-copy">{lang === 'ar' ? 'يرجى إدخال بياناتك لتسجيل الدخول' : 'Please enter your details to sign in'}</p>
        <form className="stack" onSubmit={(event) => void signIn(event)}>
          <label className="auth-input"><UserRound size={19}/><Input autoComplete="username" autoCapitalize="none" value={loginEmail} onChange={(e) => setLoginEmail(e.target.value)} required maxLength={191} placeholder={lang === 'ar' ? 'البريد الإلكتروني أو اسم المستخدم' : 'Email or Username'}/></label>
          <label className="auth-input"><LockKeyhole size={19}/><Input autoComplete="current-password" type={showPassword ? 'text' : 'password'} value={localPassword} onChange={(e) => setLocalPassword(e.target.value)} maxLength={128} required placeholder={text('password')}/><button type="button" className="auth-password-toggle" onClick={() => setShowPassword((x) => !x)} aria-label={showPassword ? (lang === 'ar' ? 'إخفاء كلمة المرور' : 'Hide password') : (lang === 'ar' ? 'إظهار كلمة المرور' : 'Show password')}>{showPassword ? <EyeOff size={18}/> : <Eye size={18}/>}</button></label>
          <button type="button" className="auth-forgot" onClick={() => { setAuthMode('forgot'); setAuthError(null); setForgotSent(false); }}>{lang === 'ar' ? 'نسيت كلمة المرور؟' : 'Forgot Password?'}</button>
          <Button type="submit" loading={busy} className="auth-login-button">{text('signIn')}<ArrowRight size={19}/></Button>
        </form>
        <div className="social-auth-options">
          <div className="auth-divider"><span>{lang === 'ar' ? 'أو المتابعة باستخدام' : 'or continue with'}</span></div>
          <div className="auth-provider-row">
            {import.meta.env.VITE_GOOGLE_OAUTH_ENABLED !== 'false' ? <Button kind="secondary" className="social-sign-in" loading={busy} onClick={() => void signInWithGoogle()}><svg aria-hidden="true" width="18" height="18" viewBox="0 0 24 24" xmlns="http://www.w3.org/2000/svg"><path fill="#4285F4" d="M23.49 12.27c0-.79-.07-1.54-.19-2.27H12v4.51h6.47c-.29 1.48-1.14 2.73-2.4 3.58v3h3.86c2.26-2.09 3.56-5.17 3.56-8.82z"/><path fill="#34A853" d="M12 24c3.24 0 5.95-1.08 7.93-2.91l-3.86-3c-1.08.72-2.45 1.16-4.07 1.16-3.13 0-5.78-2.11-6.73-4.96H1.29v3.09C3.26 21.3 7.31 24 12 24z"/><path fill="#FBBC05" d="M5.27 14.29c-.25-.72-.38-1.49-.38-2.29s.14-1.57.38-2.29V6.62H1.29C.47 8.24 0 10.06 0 12s.47 3.76 1.29 5.38l3.98-3.09z"/><path fill="#EA4335" d="M12 4.75c1.77 0 3.35.61 4.6 1.8l3.42-3.42C17.95 1.19 15.24 0 12 0 7.31 0 3.26 2.7 1.29 6.62l3.98 3.09c.95-2.85 3.6-4.96 6.73-4.96z"/></svg><span>Google</span></Button> : <Alert kind="info">{text('googleOAuthUnavailable')}</Alert>}
            <Button kind="secondary" className="social-sign-in" loading={busy} onClick={() => void signInWithLovable()}><LovableMark className="social-provider-mark"/><span>Lovable</span></Button>
            <Button kind="secondary" className="social-sign-in" onClick={() => setAuthError(lang === 'ar' ? 'تسجيل الدخول عبر الهاتف غير مُعدّ في هذا النشر.' : 'Mobile sign-in is not configured in this deployment.')}><Smartphone size={18}/><span>{lang === 'ar' ? 'رقم الهاتف' : 'Mobile No.'}</span></Button>
          </div>
          {authError && <Alert kind="error">{authError}</Alert>}
        </div>
      </>}
      <div className="auth-footer"><button className="text-button" onClick={() => setLang(lang === 'ar' ? 'en' : 'ar')}>{text('language')}</button><span>•</span><span>PLAYPAUSE OS</span></div>
    </div>
    <button type="button" className="auth-theme-toggle" onClick={() => setDarkPreference(!dark)} aria-label={dark ? (lang === 'ar' ? 'تفعيل الوضع الفاتح' : 'Switch to light mode') : (lang === 'ar' ? 'تفعيل الوضع الداكن' : 'Switch to dark mode')}><Sun size={18}/><span className="auth-theme-knob">{dark ? <Moon size={16}/> : <Sun size={16}/>}</span><Moon size={18}/></button>
  </main>;

  const header = pagesForRole.find((x) => x.key === page) || pagesForRole[0];
  const props = { user: me, data, lang, text, network, refresh, notify, onlineUsers: onlineUserIds };
  let content: React.ReactNode;
  switch (page) {
    case 'dashboard': content = <DashboardView {...props} onNavigate={(target) => setPage(target as Page)}/>; break;
    case 'kids': content = <KidsView {...props}/>; break;
    case 'cafe': content = <CafeView {...props}/>; break;
    case 'menu': content = <MenuView {...props}/>; break;
    case 'pricing': content = <PricingView {...props}/>; break;
    case 'memberships': content = <MembershipsView {...props}/>; break;
    case 'shifts': content = <ShiftsView {...props}/>; break;
    case 'inventory': content = <InventoryView {...props}/>; break;
    case 'reports': content = <ReportsView {...props}/>; break;
    case 'audit': content = <AuditView {...props}/>; break;
    case 'team': content = <TeamView {...props}/>; break;
    case 'messages': content = <MessagesView {...props}/>; break;
    default: content = <SettingsView {...props} theme={theme} dark={dark} setTheme={(value) => { setTheme(value); if (value === 'newtheme') setDarkPreference(true); }} setDark={setDarkPreference} setLang={setLang}/>;
  }
  const syncAgo = (() => { if (!lastSynced) return lang === 'ar' ? 'لم تتم المزامنة بعد' : 'not synced yet'; const sec = Math.round((Date.now() - lastSynced) / 1000); const time = new Date(lastSynced).toLocaleTimeString(lang === 'ar' ? 'ar-EG' : 'en-GB', { hour: '2-digit', minute: '2-digit' }); if (sec < 30) return lang === 'ar' ? `آخر تحديث الآن (${time})` : `updated just now (${time})`; const min = Math.round(sec / 60); return lang === 'ar' ? `آخر تحديث منذ ${Math.max(1, min)} د (${time})` : `updated ${Math.max(1, min)} min ago (${time})`; })();
  const networkKind = network === 'online' ? 'success' : network === 'offline' ? 'danger' : network === 'error' ? 'warning' : 'neutral';
  return <div className="app-shell" dir={lang === 'ar' ? 'rtl' : 'ltr'}>
    <header className="sidebar">
      <div className="topbar-main">
        <div className="brand-lockup"><img src="/assets/playpause-mark.png" alt="PLAYPAUSE"/><div><strong>PLAYPAUSE OS</strong><small>{text('welcome')}</small></div></div>
        <div className="onduty-line"><small>{lang === 'ar' ? 'الموظف المسؤول الحالي:' : 'Current staff on duty:'}</small><b>{me.name}</b><span>({me.username || me.email || '—'})</span></div>
        <div className="topbar-controls">
          <span className={`network-pill ${networkKind}`} title={lastSynced ? new Date(lastSynced).toLocaleString(lang === 'ar' ? 'ar-EG' : 'en-GB') : ''}><span className={`sync-dot sync-dot-${network}`}/>{text(statusText[network])}<span className="sync-time">· {syncAgo}</span></span>
          <button className="icon-button" aria-label={lang === 'ar' ? 'تبديل السمة الداكنة' : 'Toggle dark mode'} onClick={() => setDarkPreference(!dark)}>{dark ? <Sun size={17}/> : <Moon size={17}/>}</button>
          <button className="icon-button" aria-label={text('language')} onClick={() => setLang((x) => x === 'ar' ? 'en' : 'ar')}>{lang === 'ar' ? 'EN' : 'ع'}</button>
          <button className="icon-button" aria-label={text('refresh')} title={text('refresh')} onClick={() => void runRefresh()}><RefreshCw size={16}/></button>
          <button className="btn btn-danger exit-button" onClick={() => void logout()}><LogOut size={16}/>{lang === 'ar' ? 'خروج' : 'Exit'}</button>
        </div>
      </div>
      <nav className="main-nav" aria-label={lang === 'ar' ? 'التنقل الرئيسي' : 'Main navigation'}>{pagesForRole.map(({ key, label, icon: Icon }) => <button key={key} className={`nav-item ${page === key ? 'active' : ''}`} onClick={() => setPage(key)} aria-current={page === key ? 'page' : undefined}><Icon size={16}/><span>{text(label)}</span></button>)}</nav>
    </header>
    <main className="main-panel"><div className="workspace-content">{content}</div></main>
    <MessengerWidget {...props}/>
    <div className="notice-stack" aria-live="polite">{notices.map((notice) => <div key={notice.id} className={`notice notice-${notice.type}`}><Bell size={15}/><span>{notice.message}</span><button onClick={() => setNotices((items) => items.filter((x) => x.id !== notice.id))} aria-label={text('close')}>×</button></div>)}</div>
  </div>;
}
