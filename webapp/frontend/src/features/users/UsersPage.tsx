import { useQuery, useQueryClient } from "@tanstack/react-query";
import { KeyRound, MoreHorizontal, Plus, Trash2, UserX } from "lucide-react";
import { useState } from "react";
import { toast } from "sonner";
import { usePageTitle } from "../../app/Shell";
import { del, get, patch, post } from "../../lib/api";
import { ago } from "../../lib/format";
import { isAdmin, useStore } from "../../lib/store";
import type { Role, User } from "../../lib/types";
import { cx } from "../../lib/util";
import { Button } from "../../ui/Button";
import { confirmAction, Dialog } from "../../ui/Dialog";
import { Input, Label, Menu, MenuItem, MenuSeparator, Select } from "../../ui/Field";
import { Empty, Panel } from "../../ui/Panel";
import { Pill } from "../../ui/Pill";

const ROLE_TEXT: Record<Role, string> = {
  viewer: "Watches everything, changes nothing",
  operator: "Also runs the plant: modes, start and stop, alarms",
  admin: "Also manages devices, users and settings",
};

export default function UsersPage() {
  usePageTitle("Users");
  const me = useStore((s) => s.me);
  const q = useQuery({ queryKey: ["users"], queryFn: () => get<User[]>("/api/users"), enabled: isAdmin(me) });
  const qc = useQueryClient();
  const [adding, setAdding] = useState(false);
  const [pwFor, setPwFor] = useState<User | null>(null);
  const refresh = () => qc.invalidateQueries({ queryKey: ["users"] });
  if (!isAdmin(me)) return <Empty title="Admins only">Ask an admin to change accounts.</Empty>;

  const change = async (u: User, body: Partial<User> & { password?: string }, msg: string) => {
    try {
      await patch(`/api/users/${u.id}`, body);
      toast.success(msg);
      refresh();
    } catch (e: any) {
      toast.error("Couldn't change that", { description: e.message });
    }
  };

  return (
    <div className="flex flex-col gap-5">
      <div className="flex flex-wrap items-end gap-3">
        <div className="min-w-0 flex-1">
          <h1 className="text-[30px] font-semibold leading-tight">Users</h1>
          <p className="text-[15px] text-ink-2">Give friends a viewer account to watch the plant without touching it.</p>
        </div>
        <Button variant="primary" icon={<Plus className="size-4" />} onClick={() => setAdding(true)}>Add user</Button>
      </div>
      <Panel bodyClass="p-0">
        <ul>
          {q.data?.map((u) => (
            <li key={u.id} className={cx("flex flex-wrap items-center gap-x-4 gap-y-2 border-b border-rule px-4 py-3 last:border-0", u.disabled && "opacity-55")}>
              <span className="grid size-9 place-items-center rounded-full bg-accent-soft text-[13px] font-bold text-accent">{(u.display || u.username).slice(0, 2).toUpperCase()}</span>
              <div className="min-w-0 flex-1">
                <div className="text-[15px] font-semibold">{u.display || u.username} {u.id === me?.id && <span className="text-[12.5px] font-normal text-ink-2">(you)</span>}</div>
                <div className="text-[13px] text-ink-2">{u.username}, last login {ago(u.last_login_at ?? null)}</div>
              </div>
              {u.disabled && <Pill tone="off">Disabled</Pill>}
              <Select value={u.role} disabled={u.id === me?.id} className="h-9 w-auto" aria-label={`Role of ${u.username}`}
                onChange={(e) => change(u, { role: e.target.value as Role }, `${u.username} is now ${e.target.value}`)}>
                <option value="viewer">Viewer</option>
                <option value="operator">Operator</option>
                <option value="admin">Admin</option>
              </Select>
              <Menu trigger={<Button size="sm" variant="ghost" aria-label="More" icon={<MoreHorizontal className="size-4" />} />}>
                <MenuItem icon={<KeyRound />} onSelect={() => setPwFor(u)}>Set a new password</MenuItem>
                {u.id !== me?.id && (
                  <MenuItem icon={<UserX />} onSelect={() => change(u, { disabled: !u.disabled }, u.disabled ? `${u.username} can log in again` : `${u.username} is disabled and logged out`)}>
                    {u.disabled ? "Enable" : "Disable and log out"}
                  </MenuItem>
                )}
                {u.id !== me?.id && (
                  <>
                    <MenuSeparator />
                    <MenuItem danger icon={<Trash2 />} onSelect={async () => {
                      if (!(await confirmAction({ title: `Delete ${u.username}?`, body: "Their audit entries stay.", confirm: "Delete user", danger: true }))) return;
                      try {
                        await del(`/api/users/${u.id}`);
                        toast.success(`${u.username} deleted`);
                        refresh();
                      } catch (e: any) {
                        toast.error("Couldn't delete", { description: e.message });
                      }
                    }}>Delete</MenuItem>
                  </>
                )}
              </Menu>
            </li>
          ))}
        </ul>
      </Panel>
      <Panel title="Roles">
        <dl className="grid gap-2 text-[14px] sm:grid-cols-3">
          {(Object.keys(ROLE_TEXT) as Role[]).map((r) => (
            <div key={r} className="rounded-[12px] bg-slab-2 p-3">
              <dt className="font-semibold capitalize">{r}</dt>
              <dd className="text-ink-2">{ROLE_TEXT[r]}</dd>
            </div>
          ))}
        </dl>
        <p className="mt-3 text-[13px] text-ink-3">Every command still passes the PLC's own checks, and a PLC with web control switched off refuses them all.</p>
      </Panel>
      <AddUser open={adding} onOpenChange={setAdding} onDone={refresh} />
      <SetPassword user={pwFor} onClose={() => setPwFor(null)} onSave={(u, pw) => change(u, { password: pw }, `New password set for ${u.username}`)} />
    </div>
  );
}

function AddUser({ open, onOpenChange, onDone }: { open: boolean; onOpenChange: (o: boolean) => void; onDone: () => void }) {
  const [username, setUsername] = useState("");
  const [display, setDisplay] = useState("");
  const [password, setPassword] = useState("");
  const [role, setRole] = useState<Role>("viewer");
  const [busy, setBusy] = useState(false);
  const save = async () => {
    setBusy(true);
    try {
      await post("/api/users", { username: username.trim(), display: display.trim(), password, role });
      toast.success(`${username} added`, { description: "Tell them their password; they can change it under Settings." });
      onDone();
      onOpenChange(false);
      setUsername(""); setDisplay(""); setPassword("");
    } catch (e: any) {
      toast.error("Couldn't add the user", { description: e.message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <Dialog open={open} onOpenChange={onOpenChange} title="Add a user"
      footer={<><Button variant="ghost" onClick={() => onOpenChange(false)}>Cancel</Button><Button variant="primary" busy={busy} onClick={save} disabled={!username.trim() || password.length < 10}>Add user</Button></>}>
      <div className="grid gap-3">
        <div><Label htmlFor="nu-u" hint="letters, digits, . _ -">Username</Label><Input id="nu-u" value={username} onChange={(e) => setUsername(e.target.value)} autoComplete="off" /></div>
        <div><Label htmlFor="nu-d" hint="optional">Display name</Label><Input id="nu-d" value={display} onChange={(e) => setDisplay(e.target.value)} /></div>
        <div><Label htmlFor="nu-p" hint="at least 10 characters">Password</Label><Input id="nu-p" type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="new-password" /></div>
        <div>
          <Label htmlFor="nu-r">Role</Label>
          <Select id="nu-r" value={role} onChange={(e) => setRole(e.target.value as Role)}>
            <option value="viewer">Viewer</option><option value="operator">Operator</option><option value="admin">Admin</option>
          </Select>
          <p className="mt-1 text-[13px] text-ink-2">{ROLE_TEXT[role]}</p>
        </div>
      </div>
    </Dialog>
  );
}

function SetPassword({ user, onClose, onSave }: { user: User | null; onClose: () => void; onSave: (u: User, pw: string) => void }) {
  const [pw, setPw] = useState("");
  return (
    <Dialog open={!!user} onOpenChange={(o) => !o && onClose()} title={`New password for ${user?.username ?? ""}`} description="They're logged out everywhere."
      footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button variant="primary" disabled={pw.length < 10} onClick={() => { if (user) onSave(user, pw); setPw(""); onClose(); }}>Set password</Button></>}>
      <Input type="password" value={pw} onChange={(e) => setPw(e.target.value)} autoComplete="new-password" placeholder="At least 10 characters" />
    </Dialog>
  );
}
