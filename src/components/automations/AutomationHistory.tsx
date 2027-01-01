import { format } from "date-fns";
import { Loader2 } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { AUTOMATION_HISTORY_PAGE_SIZE, useAutomationSends, type AutomationRuleRow, type AutomationSendRow } from "@/hooks/useEmailAutomations";

const SKIP_REASONS: Record<string, string> = {
  do_not_email: "Skipped: on the do-not-email list",
  template_has_unfilled_fields: "Skipped: template had unfilled fields",
};

function statusLabel(row: AutomationSendRow): { text: string; className: string } {
  if (row.status === "skipped") return { text: SKIP_REASONS[row.skip_reason || ""] || "Skipped", className: "bg-muted text-muted-foreground" };
  if (row.status === "failed") return { text: "Failed", className: "bg-destructive/15 text-destructive" };
  if (row.status === "pending") return { text: "Sending", className: "bg-warning/15 text-warning" };
  return { text: "Sent", className: "bg-success/15 text-success" };
}

const DELIVERY: Record<string, { text: string; className: string }> = {
  delivered: { text: "Delivered", className: "bg-success/15 text-success" },
  opened: { text: "Opened", className: "bg-success/15 text-success" },
  clicked: { text: "Clicked", className: "bg-success/15 text-success" },
  bounced: { text: "Bounced", className: "bg-destructive/15 text-destructive" },
  complained: { text: "Marked as spam", className: "bg-destructive/15 text-destructive" },
};

interface Props {
  rules: AutomationRuleRow[];
  page: number;
  ruleId: string | null;
  onPageChange: (page: number) => void;
  onRuleChange: (ruleId: string | null) => void;
}

export function AutomationHistory({ rules, page, ruleId, onPageChange, onRuleChange }: Props) {
  const { data, isLoading, isError } = useAutomationSends(page, ruleId);
  const total = data?.total ?? 0;
  const pages = Math.max(1, Math.ceil(total / AUTOMATION_HISTORY_PAGE_SIZE));

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center gap-2">
        <Select value={ruleId ?? "all"} onValueChange={(v) => onRuleChange(v === "all" ? null : v)}>
          <SelectTrigger className="w-full sm:w-72" aria-label="Filter by automation"><SelectValue /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">All automations</SelectItem>
            {rules.map((r) => <SelectItem key={r.id} value={r.id}>{r.name}</SelectItem>)}
          </SelectContent>
        </Select>
        <p className="text-sm text-muted-foreground">{total} email{total === 1 ? "" : "s"}</p>
      </div>

      <Card className="overflow-x-auto">
        {isLoading ? (
          <div className="flex justify-center p-12"><Loader2 className="animate-spin" /></div>
        ) : isError ? (
          <div className="p-12 text-center text-sm text-destructive">The history could not be loaded.</div>
        ) : !data?.rows.length ? (
          <div className="p-12 text-center text-sm text-muted-foreground">Nothing has been sent yet.</div>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>When</TableHead>
                <TableHead>Automation</TableHead>
                <TableHead>To</TableHead>
                <TableHead>Subject</TableHead>
                <TableHead>Status</TableHead>
                <TableHead>Delivery</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((row) => {
                const status = statusLabel(row);
                const delivery = row.delivery_status ? DELIVERY[row.delivery_status] : null;
                return (
                  <TableRow key={row.id}>
                    <TableCell className="whitespace-nowrap">{format(new Date(row.sent_at || row.created_at), "MMM d, yyyy h:mm a")}</TableCell>
                    <TableCell>
                      {row.rule?.name || "Deleted automation"}
                      {row.is_test && <Badge variant="outline" className="ml-2">Test</Badge>}
                    </TableCell>
                    <TableCell className="break-all">{row.recipient_email}</TableCell>
                    <TableCell className="min-w-[12rem]">{row.subject}</TableCell>
                    <TableCell>
                      <Badge className={status.className} title={row.error_message || undefined}>{status.text}</Badge>
                    </TableCell>
                    <TableCell>
                      {delivery
                        ? <Badge className={delivery.className}>{delivery.text}</Badge>
                        : <span className="text-sm text-muted-foreground">{row.status === "sent" ? "Not confirmed yet" : "—"}</span>}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </Card>

      {pages > 1 && (
        <div className="flex items-center justify-end gap-2">
          <Button variant="outline" size="sm" disabled={page <= 1} onClick={() => onPageChange(page - 1)}>Previous</Button>
          <span className="text-sm text-muted-foreground">Page {page} of {pages}</span>
          <Button variant="outline" size="sm" disabled={page >= pages} onClick={() => onPageChange(page + 1)}>Next</Button>
        </div>
      )}
    </div>
  );
}
