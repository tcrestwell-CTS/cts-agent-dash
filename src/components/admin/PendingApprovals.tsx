import { useState } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { format } from "date-fns";
import { toast } from "sonner";
import { supabase } from "@/integrations/supabase/client";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from "@/components/ui/alert-dialog";

type PendingUser = {
  user_id: string;
  full_name: string | null;
  email: string | null;
  sign_in_method: string;
  signed_up_at: string;
};

type Role = "user" | "office_admin" | "bookkeeper" | "admin";
const ROLE_LABELS: Record<Role, string> = {
  user: "Travel Agent",
  office_admin: "Office Admin",
  bookkeeper: "Bookkeeper",
  admin: "Admin",
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
const rpc = (name: string, args?: Record<string, unknown>) => (supabase.rpc as any)(name, args);

export function PendingApprovals() {
  const qc = useQueryClient();
  const [roles, setRoles] = useState<Record<string, Role>>({});
  const [busy, setBusy] = useState<string | null>(null);
  const [toRemove, setToRemove] = useState<PendingUser | null>(null);

  const { data = [], isLoading, error } = useQuery({
    queryKey: ["pending-users"],
    queryFn: async () => {
      const { data, error } = await rpc("list_pending_users");
      if (error) throw error;
      return (data ?? []) as PendingUser[];
    },
  });

  const refresh = () => qc.invalidateQueries({ queryKey: ["pending-users"] });

  const approve = async (u: PendingUser) => {
    const role = roles[u.user_id] ?? "user";
    setBusy(u.user_id);
    const { error } = await rpc("approve_pending_user", { p_user_id: u.user_id, p_role: role });
    setBusy(null);
    if (error) return toast.error(error.message);
    toast.success(`${u.full_name || u.email} approved as ${ROLE_LABELS[role]}`);
    refresh();
  };

  const remove = async (u: PendingUser) => {
    setBusy(u.user_id);
    const { error } = await rpc("remove_pending_user", { p_user_id: u.user_id });
    setBusy(null);
    setToRemove(null);
    if (error) return toast.error(error.message);
    toast.success(`${u.full_name || u.email} removed`);
    refresh();
  };

  if (error) return null;

  return (
    <div className="bg-card rounded-xl shadow-card border border-border/50 overflow-hidden mb-6">
      <div className="p-4 border-b border-border flex items-center gap-2">
        <h2 className="font-medium text-card-foreground">Pending approval</h2>
        <Badge variant="secondary">{data.length}</Badge>
      </div>
      {isLoading ? (
        <p className="p-4 text-sm text-muted-foreground">Loading…</p>
      ) : data.length === 0 ? (
        <p className="p-4 text-sm text-muted-foreground">No accounts waiting for approval.</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>Name</TableHead>
              <TableHead>Email</TableHead>
              <TableHead>Sign-in method</TableHead>
              <TableHead>Signed up</TableHead>
              <TableHead>Status</TableHead>
              <TableHead className="text-right">Actions</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.map((u) => (
              <TableRow key={u.user_id}>
                <TableCell className="font-medium">{u.full_name || "—"}</TableCell>
                <TableCell className="break-all">{u.email || "—"}</TableCell>
                <TableCell className="capitalize">{u.sign_in_method}</TableCell>
                <TableCell>{format(new Date(u.signed_up_at), "MMM d, yyyy")}</TableCell>
                <TableCell><Badge variant="outline">Pending approval</Badge></TableCell>
                <TableCell>
                  <div className="flex flex-wrap justify-end gap-2">
                    <Select
                      value={roles[u.user_id] ?? "user"}
                      onValueChange={(v) => setRoles((r) => ({ ...r, [u.user_id]: v as Role }))}
                    >
                      <SelectTrigger className="h-8 w-[140px]" aria-label="Role to grant"><SelectValue /></SelectTrigger>
                      <SelectContent>
                        {(Object.keys(ROLE_LABELS) as Role[]).map((r) => (
                          <SelectItem key={r} value={r}>{ROLE_LABELS[r]}</SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <Button size="sm" disabled={busy === u.user_id} onClick={() => approve(u)}>Approve</Button>
                    <Button size="sm" variant="outline" disabled={busy === u.user_id} onClick={() => setToRemove(u)}>Remove</Button>
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
      <AlertDialog open={!!toRemove} onOpenChange={(o) => !o && setToRemove(null)}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>Remove this account?</AlertDialogTitle>
            <AlertDialogDescription>
              {toRemove?.full_name || toRemove?.email} will lose their login. They can sign up again later.
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>Cancel</AlertDialogCancel>
            <AlertDialogAction onClick={() => toRemove && remove(toRemove)}>Remove</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
