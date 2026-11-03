import { useState, type FormEvent } from 'react';
import { KeyRound, UserPlus } from 'lucide-react';
import { api, idempotencyKey } from './api.js';
import { Alert, Button, Card, Field, Input, Select, SectionTitle } from './components.js';
import type { ViewProps } from './types.js';

export function LocalAccountPanel({ mode, user, data, lang, text, refresh, notify }: Pick<ViewProps, 'user' | 'data' | 'lang' | 'text' | 'refresh' | 'notify'> & { mode: 'self' | 'management' }) {
  const [displayName, setDisplayName] = useState(user.name || '');
  const [password, setPassword] = useState('');
  const [currentPassword, setCurrentPassword] = useState('');
  const [email, setEmail] = useState('');
  const [role, setRole] = useState<'kids_cashier' | 'cafe_cashier' | 'management'>('kids_cashier');
  const [targetId, setTargetId] = useState('');
  const [resetPassword, setResetPassword] = useState('');
  const [generated, setGenerated] = useState('');
  const [busy, setBusy] = useState(false);
  const ar = lang === 'ar';
  const run = async (event: FormEvent, operation: () => Promise<any>, success: string, clear: () => void) => {
    event.preventDefault(); setBusy(true);
    try {
      const result = await operation(); clear(); notify(success, 'success'); await refresh();
      if (result?.initialPassword) setGenerated(result.initialPassword as string);
    }
    catch (error: any) { notify(error.message || text('error'), 'error'); }
    finally { setBusy(false); }
  };

  if (mode === 'self') return <Card className="form-card">
    <SectionTitle><KeyRound size={17}/>{text('localCredentials')}</SectionTitle>
    <p className="subtle-note">{text('localLoginNotice')}</p>
    <form className="stack" onSubmit={(event) => void run(event, () => api('/api/public/auth/local-credentials', { method: 'POST', body: JSON.stringify({ displayName: displayName.trim() || undefined, ...(password ? { password, currentPassword } : {}) }) }), ar ? 'تم تحديث بيانات الحساب.' : 'Account details updated.', () => { setPassword(''); setCurrentPassword(''); })}>
      <Field label={text('displayName')}><Input autoComplete="name" maxLength={191} value={displayName} onChange={(event) => setDisplayName(event.target.value)} required/></Field>
      <Field label={ar ? 'اسم المستخدم' : 'Username'}><Input value={user.username || user.email || ''} readOnly disabled/></Field>
      <Field label={text('password')}><Input type="password" autoComplete="new-password" minLength={12} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={ar ? 'اتركها فارغة للحفاظ على كلمة المرور الحالية' : 'Leave empty to keep the current password'}/></Field>
      {password && <Field label={text('currentPassword')}><Input type="password" autoComplete="current-password" maxLength={128} value={currentPassword} onChange={(event) => setCurrentPassword(event.target.value)} required/></Field>}
      <Button type="submit" loading={busy}>{text('save')}</Button>
    </form>
  </Card>;

  const users = (data.users || []).filter((candidate: any) => candidate.id !== user.id && (user.isOwner || !candidate.is_owner));
  return <Card className="form-card">
    <SectionTitle><UserPlus size={17}/>{text('createLocalAccount')}</SectionTitle>
    <p className="subtle-note">{ar ? 'أنشئ حساب موظف يعمل من أي جهاز متصل بالإنترنت. إذا تركت كلمة المرور فارغة سيتم توليد كلمة مرور أولية تظهر لك مرة واحدة فقط.' : 'Create an employee login usable from any connected device. If you leave the password empty, a one-time initial password is generated and shown only once.'}</p>
    {!user.isOwner && <Alert kind="info">{ar ? 'يمكن للمدير إضافة حسابات نقاط البيع. إنشاء حساب إداري آخر متاح لمالك النظام فقط.' : 'Managers can create cashier accounts; only the owner can create another management account.'}</Alert>}
    {generated && <Alert kind="success">{ar ? `كلمة المرور الأولية: ${generated} — شاركها مع الموظف بشكل آمن؛ لن تظهر مرة أخرى.` : `Initial password: ${generated} — share it securely with the employee; it will not be shown again.`}</Alert>}
    <form className="invite-form" onSubmit={(event) => void run(event, () => api('/api/public/team/local-users', { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ username: email.trim().toLowerCase(), displayName, role, ...(password ? { password } : {}) }) }), ar ? 'تم إنشاء حساب الموظف.' : 'Employee account created.', () => { setEmail(''); setPassword(''); setDisplayName(''); setRole('kids_cashier'); })}>
      <Field label={text('displayName')}><Input autoComplete="name" maxLength={191} value={displayName} onChange={(event) => setDisplayName(event.target.value)} required/></Field>
      <Field label={ar ? 'اسم المستخدم (للدخول)' : 'Username (for sign-in)'}><Input autoComplete="off" autoCapitalize="none" minLength={3} maxLength={32} pattern="[A-Za-z0-9._\-]+" value={email} onChange={(event) => setEmail(event.target.value)} required/></Field>
      <Field label={text('initialPassword')}><Input type="password" autoComplete="new-password" minLength={12} maxLength={128} value={password} onChange={(event) => setPassword(event.target.value)} placeholder={ar ? 'اتركها فارغة للتوليد التلقائي' : 'Leave empty to generate one'}/></Field>
      <Field label={text('role')}><Select value={role} onChange={(event) => setRole(event.target.value as typeof role)}><option value="kids_cashier">{text('kids_cashier')}</option><option value="cafe_cashier">{text('cafe_cashier')}</option>{user.isOwner && <option value="management">{text('manager')}</option>}</Select></Field>
      <Button type="submit" loading={busy}><UserPlus size={15}/>{text('createLocalAccount')}</Button>
    </form>
    <SectionTitle>{text('resetLocalPassword')}</SectionTitle>
    {users.length === 0 ? <p className="subtle-note">{text('noData')}</p> : <form className="invite-form" onSubmit={(event) => void run(event, () => api(`/api/public/team/users/${targetId}/local-password`, { method: 'POST', headers: { 'Idempotency-Key': idempotencyKey() }, body: JSON.stringify({ password: resetPassword }) }), ar ? 'تم تحديث كلمة مرور الموظف.' : 'Employee password updated.', () => { setResetPassword(''); setTargetId(''); })}>
      <Field label={text('accountName')}><Select value={targetId} onChange={(event) => setTargetId(event.target.value)} required><option value="">{text('selectAccount') || text('choose')}</option>{users.map((candidate: any) => <option key={candidate.id} value={candidate.id}>{candidate.display_name || candidate.username} · @{candidate.username || candidate.email} · {text(candidate.role)}</option>)}</Select></Field>
      {targetId && <>
        <Field label={text('initialPassword')}><Input type="password" autoComplete="new-password" minLength={12} maxLength={128} value={resetPassword} onChange={(event) => setResetPassword(event.target.value)} required/></Field>
        <Button type="submit" loading={busy}>{text('resetLocalPassword')}</Button>
      </>}
    </form>}
  </Card>;
}
