import { useCallback, useEffect, useState } from 'react';
import { ALL_PERMISSIONS, PERMISSIONS, ROLE_TEMPLATES, type Permission, type Role, type UserRow } from '../shared/types.ts';
import { api } from './api.ts';
import { TwoStepPolicy } from './TwoStep.tsx';
import { Check, Dialog, Field, useAction, useApp } from './ui.tsx';

interface PeopleData {
  users: UserRow[];
  roles: Role[];
  twoStepFor: 'all' | string[];
}

export function People() {
  const { me, snapshot, notify, refreshSession } = useApp();
  const [data, setData] = useState<PeopleData | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [user, setUser] = useState<UserRow | 'new' | null>(null);
  const [role, setRole] = useState<Role | 'new' | null>(null);
  const load = useCallback(() => {
    api<PeopleData>('GET', '/api/users').then((d) => { setData(d); setError(null); }, (e: Error) => setError(e.message));
  }, []);
  useEffect(load, [load, me.twoStep]);
  const done = (text: string) => { setUser(null); setRole(null); notify(text); load(); refreshSession(); };

  if (!data) return <div className="narrow"><h1>People</h1>{error && <p className="error">{error}</p>}</div>;
  const editsRoles = me.permissions.includes('roles.manage');
  const roleOf = (id: string) => data.roles.find((r) => r.id === id)!;
  const canEdit = (u: UserRow) => editsRoles || roleOf(u.roleId).rank < me.rank;
  const needsRoles = editsRoles && data.roles.length === 1;
  return (
    <div className="narrow">
      <div className="page-head"><h1>People</h1><button type="button" className={needsRoles ? '' : 'primary'} onClick={() => setUser('new')}>Add a person</button></div>
      {needsRoles && (
        <div className="card next-step">
          <div>
            <h2>Next, create your roles</h2>
            <p className="muted">A role decides what someone can do, such as Manager, Shift lead or Staff. Create one, then add people to it.</p>
          </div>
          <button type="button" className="primary" onClick={() => setRole('new')}>Create a role</button>
        </div>
      )}
      {error && <p className="error">{error}</p>}
      <ul className="cards">
        {data.users.map((u) => {
          const r = roleOf(u.roleId);
          const areas = snapshot.areas.filter((a) => u.areaIds.includes(a.id)).map((a) => a.name);
          return (
            <li key={u.id} className={u.active ? 'card' : 'card faded'}>
              <div>
                <h2>{u.name}</h2>
                <p className="muted">{u.active ? r.name : 'Account turned off'}{u.active && r.areaScoped ? `, ${areas.join(' and ') || 'no areas yet'}` : ''}{u.active && u.twoStep ? '. Two-step sign-in on' : ''}</p>
              </div>
              {canEdit(u) && <button type="button" onClick={() => setUser(u)}>Edit</button>}
            </li>
          );
        })}
      </ul>
      {editsRoles && (
        <>
          <div className="page-head"><h1>Roles</h1><button type="button" onClick={() => setRole('new')}>Add a role</button></div>
          <ul className="cards">
            {data.roles.map((r) => (
              <li key={r.id} className="card">
                <div>
                  <h2>{r.name}</h2>
                  <p className="muted">{r.id === 'admin' ? 'Everything' : r.permissions.map((p) => PERMISSIONS[p]).join(', ') || 'Look only'}{r.areaScoped ? '. Only in assigned areas' : ''}</p>
                </div>
                {r.id !== 'admin' && <button type="button" onClick={() => setRole(r)}>Edit</button>}
              </li>
            ))}
          </ul>
        </>
      )}
      {me.roleId === 'admin' && <TwoStepPolicy key={JSON.stringify(data.twoStepFor)} roles={data.roles} requiredFor={data.twoStepFor} onDone={done} />}
      {user && <UserForm user={user === 'new' ? null : user} roles={data.roles} onDone={done} onClose={() => setUser(null)} />}
      {role && <RoleForm role={role === 'new' ? null : role} onDone={done} onClose={() => setRole(null)} />}
    </div>
  );
}

function UserForm({ user, roles, onDone, onClose }: { user: UserRow | null; roles: Role[]; onDone: (t: string) => void; onClose: () => void }) {
  const { me, snapshot } = useApp();
  const admin = me.permissions.includes('roles.manage');
  const assignable = roles.filter((r) => admin || (r.rank < me.rank && r.permissions.every((p) => me.permissions.includes(p))));
  const [form, setForm] = useState({
    name: user?.name ?? '',
    username: user?.username ?? '',
    roleId: user?.roleId ?? '',
    areaIds: user?.areaIds ?? [],
    grants: user?.grants ?? [],
    denies: user?.denies ?? [],
  });
  const [password, setPassword] = useState('');
  const [pin, setPin] = useState('');
  const { busy, note, run } = useAction();
  const role = roles.find((r) => r.id === form.roleId);
  const set = (patch: Partial<typeof form>) => setForm((f) => ({ ...f, ...patch }));
  const self = user?.id === me.id;

  const has = (p: Permission) => !form.denies.includes(p) && (form.grants.includes(p) || Boolean(role?.permissions.includes(p)));
  const toggle = (p: Permission, on: boolean) => {
    const byRole = Boolean(role?.permissions.includes(p));
    set({
      grants: [...form.grants.filter((x) => x !== p), ...(on && !byRole ? [p] : [])],
      denies: [...form.denies.filter((x) => x !== p), ...(!on && byRole ? [p] : [])],
    });
  };
  const save = () => {
    const body = { ...form, ...(password ? { password } : {}), ...(pin ? { pin } : {}) };
    return (user ? api('PATCH', `/api/users/${user.id}`, body) : api('POST', '/api/users', body)).then(() => onDone(`Saved ${form.name}.`));
  };
  return (
    <Dialog title={user ? `Edit ${user.name}` : 'Add a person'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(save); }}>
        <Field label="Name"><input value={form.name} onChange={(e) => set({ name: e.target.value })} required maxLength={40} autoFocus /></Field>
        <Field label="Username"><input value={form.username} onChange={(e) => set({ username: e.target.value })} required autoCapitalize="none" autoComplete="off" /></Field>
        <Field label="Role">
          <select value={form.roleId} disabled={self} required onChange={(e) => set({ roleId: e.target.value, grants: [], denies: [] })}>
            <option value="" disabled>Choose a role</option>
            {assignable.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
        </Field>
        {role?.areaScoped && (
          <fieldset>
            <legend>Areas they can change</legend>
            {snapshot.areas.map((a) => (
              <Check key={a.id} label={a.name} checked={form.areaIds.includes(a.id)} onChange={(on) => set({ areaIds: on ? [...form.areaIds, a.id] : form.areaIds.filter((x) => x !== a.id) })} />
            ))}
          </fieldset>
        )}
        <Field label={user ? 'New temporary password' : 'Temporary password'} hint={user ? 'Leave empty to keep the current one.' : 'At least 10 characters. They choose their own when they first sign in.'}>
          <input type="password" autoComplete="new-password" value={password} minLength={10} onChange={(e) => setPassword(e.target.value)} required={!user} />
        </Field>
        <Field label={user?.hasPin ? 'New PIN' : 'PIN for shared tablets'} hint={user?.hasPin ? 'Leave empty to keep the current one.' : 'Optional, 4 to 8 digits.'}>
          <input type="password" inputMode="numeric" autoComplete="off" value={pin} maxLength={8} onChange={(e) => setPin(e.target.value.replace(/\D/g, ''))} />
        </Field>
        {role && role.id !== 'admin' && (
          <details>
            <summary>Fine-tune this person's permissions{form.grants.length + form.denies.length ? ` (${form.grants.length + form.denies.length} changed)` : ''}</summary>
            <p className="muted">Starts from the {role.name} role. Changes here affect only this person.</p>
            {ALL_PERMISSIONS.filter((p) => admin || me.permissions.includes(p)).map((p) => <Check key={p} label={PERMISSIONS[p]} checked={has(p)} onChange={(on) => toggle(p, on)} />)}
          </details>
        )}
        {user?.twoStep && !self && (me.roleId === 'admin' || user.roleId !== 'admin') && (
          <div>
            <button type="button" disabled={busy} onClick={() => void run(() => api('DELETE', `/api/users/${user.id}/two-step`).then(() => onDone(`${user.name} can sign in without a code and set it up again.`)))}>Reset two-step sign-in</button>
            <p className="muted">For a lost phone. Make sure it's really {user.name} asking.</p>
          </div>
        )}
        {note}
        <footer>
          {user && !self && (
            <button type="button" className="danger" disabled={busy} onClick={() => void run(() => api('PATCH', `/api/users/${user.id}`, { active: !user.active }).then(() => onDone(user.active ? `${user.name} is signed out everywhere and can't sign in.` : `${user.name} can sign in again.`)))}>
              {user.active ? 'Turn off account' : 'Turn on account'}
            </button>
          )}
          <button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  );
}

function RoleForm({ role, onDone, onClose }: { role: Role | null; onDone: (t: string) => void; onClose: () => void }) {
  const [form, setForm] = useState({ name: role?.name ?? '', rank: role?.rank ?? 20, permissions: role?.permissions ?? [], areaScoped: role?.areaScoped ?? false });
  const { busy, note, run } = useAction();
  const save = () => (role ? api('PUT', `/api/roles/${role.id}`, form) : api('POST', '/api/roles', form)).then(() => onDone(`Saved ${form.name}.`));
  return (
    <Dialog title={role ? `Edit ${role.name}` : 'Add a role'} onClose={onClose}>
      <form onSubmit={(e) => { e.preventDefault(); void run(save); }}>
        {!role && (
          <fieldset>
            <legend>Start from</legend>
            <div className="templates">
              {ROLE_TEMPLATES.map(({ id, ...t }) => <button key={id} type="button" aria-pressed={form.name === t.name} onClick={() => setForm(t)}>{t.name}</button>)}
            </div>
            <p className="muted">Or fill in your own below. You can change all of it.</p>
          </fieldset>
        )}
        <Field label="Name"><input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} required maxLength={40} autoFocus /></Field>
        <Field label="Level, 1 to 99" hint="People who can add others can only manage levels below their own. For example, Staff 10, Shift lead 30, Manager 50.">
          <input type="number" min={1} max={99} value={form.rank} onChange={(e) => setForm({ ...form, rank: Number(e.target.value) })} required />
        </Field>
        <fieldset>
          <legend>Can</legend>
          {ALL_PERMISSIONS.map((p) => (
            <Check key={p} label={PERMISSIONS[p]} checked={form.permissions.includes(p)} onChange={(on) => setForm({ ...form, permissions: on ? [...form.permissions, p] : form.permissions.filter((x) => x !== p) })} />
          ))}
        </fieldset>
        <Check label="Only in the areas set for each person" checked={form.areaScoped} onChange={(areaScoped) => setForm({ ...form, areaScoped })} />
        {note}
        <footer>
          {role && <button type="button" className="danger" disabled={busy} onClick={() => void run(() => api('DELETE', `/api/roles/${role.id}`).then(() => onDone(`Deleted ${role.name}.`)))}>Delete</button>}
          <button className="primary" disabled={busy}>Save</button>
        </footer>
      </form>
    </Dialog>
  );
}
