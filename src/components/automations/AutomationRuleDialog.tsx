import { useEffect, useMemo, useState } from "react";
import { Link } from "react-router-dom";
import { AlertTriangle } from "lucide-react";
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { useSuppliers } from "@/hooks/useSuppliers";
import { useLibraryTemplates } from "@/hooks/useLibraryTemplates";
import { useCreateAutomationRule } from "@/hooks/useEmailAutomations";
import {
  AUTOMATION_TRIGGERS, AUTOMATION_TRIGGER_KEYS, TEMPLATE_FIELDS, findUnsupportedFields, splitTemplateSubject,
  type AutomationTrigger,
} from "@/lib/emailAutomationRules";

const ANY = "any";

export function AutomationRuleDialog({ open, onOpenChange }: { open: boolean; onOpenChange: (open: boolean) => void }) {
  const { suppliers } = useSuppliers();
  const { data: templates = [], isLoading: templatesLoading } = useLibraryTemplates("email");
  const create = useCreateAutomationRule();

  const [name, setName] = useState("");
  const [trigger, setTrigger] = useState<AutomationTrigger>("booking_confirmed");
  const [days, setDays] = useState("7");
  const [supplierId, setSupplierId] = useState(ANY);
  const [templateId, setTemplateId] = useState("");
  const [subject, setSubject] = useState("");

  useEffect(() => {
    if (open) { setName(""); setTrigger("booking_confirmed"); setDays("7"); setSupplierId(ANY); setTemplateId(""); setSubject(""); }
  }, [open]);

  const template = templates.find((t) => t.id === templateId) || null;
  const unsupported = useMemo(
    () => (template ? findUnsupportedFields(`${subject}\n${splitTemplateSubject(template.content || "").body}`) : []),
    [template, subject],
  );
  const usesDays = AUTOMATION_TRIGGERS[trigger].usesDays;
  const dayCount = Number(days);
  const daysValid = !usesDays || (Number.isInteger(dayCount) && dayCount >= 0 && dayCount <= 365);
  const canSave = name.trim() && templateId && subject.trim() && daysValid && !create.isPending;

  const pickTemplate = (id: string) => {
    setTemplateId(id);
    const t = templates.find((x) => x.id === id);
    if (t) {
      setSubject(splitTemplateSubject(t.content || "").subject || t.name);
      if (!name.trim()) setName(t.name);
    }
  };

  const save = () => {
    if (!canSave) return;
    create.mutate({
      name: name.trim(),
      supplier_id: supplierId === ANY ? null : supplierId,
      trigger_type: trigger,
      offset_days: usesDays ? dayCount : 0,
      template_id: templateId,
      subject: subject.trim(),
    }, { onSuccess: () => onOpenChange(false) });
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
        <DialogHeader>
          <DialogTitle>New automation</DialogTitle>
          <DialogDescription>
            It is saved switched off. Nothing is sent until you turn it on.
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label htmlFor="automation-template">Email template</Label>
            <Select value={templateId} onValueChange={pickTemplate}>
              <SelectTrigger id="automation-template">
                <SelectValue placeholder={templatesLoading ? "Loading templates…" : "Choose a template"} />
              </SelectTrigger>
              <SelectContent>
                {templates.map((t) => <SelectItem key={t.id} value={t.id}>{t.name}</SelectItem>)}
              </SelectContent>
            </Select>
            {!templatesLoading && templates.length === 0 && (
              <p className="text-xs text-muted-foreground">
                No email templates yet. Add one in the <Link to="/template-library" className="underline">Template Library</Link>.
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="automation-name">Automation name</Label>
            <Input id="automation-name" value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="e.g. Welcome after booking" />
          </div>

          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <Label htmlFor="automation-trigger">Send when</Label>
              <Select value={trigger} onValueChange={(v) => setTrigger(v as AutomationTrigger)}>
                <SelectTrigger id="automation-trigger"><SelectValue /></SelectTrigger>
                <SelectContent>
                  {AUTOMATION_TRIGGER_KEYS.map((k) => <SelectItem key={k} value={k}>{AUTOMATION_TRIGGERS[k].label}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="automation-supplier">Supplier</Label>
              <Select value={supplierId} onValueChange={setSupplierId}>
                <SelectTrigger id="automation-supplier"><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value={ANY}>Any supplier</SelectItem>
                  {suppliers.map((s) => <SelectItem key={s.id} value={s.id}>{s.name}</SelectItem>)}
                </SelectContent>
              </Select>
            </div>
          </div>

          {usesDays && (
            <div className="space-y-1.5">
              <Label htmlFor="automation-days">Number of {AUTOMATION_TRIGGERS[trigger].daysLabel}</Label>
              <Input id="automation-days" type="number" min={0} max={365} value={days} onChange={(e) => setDays(e.target.value)} className="w-28" />
              {!daysValid && <p className="text-xs text-destructive">Enter a whole number from 0 to 365.</p>}
            </div>
          )}

          <div className="space-y-1.5">
            <Label htmlFor="automation-subject">Subject line</Label>
            <Input id="automation-subject" value={subject} maxLength={200} onChange={(e) => setSubject(e.target.value)} />
          </div>

          {unsupported.length > 0 && (
            <div className="rounded-md border border-warning/40 bg-warning/10 p-3 text-sm">
              <p className="flex items-center gap-2 font-medium"><AlertTriangle className="h-4 w-4 shrink-0" /> This template has fields an automation cannot fill in</p>
              <p className="mt-1 break-words text-muted-foreground">{unsupported.slice(0, 8).join(", ")}{unsupported.length > 8 ? ` and ${unsupported.length - 8} more` : ""}</p>
              <p className="mt-1 text-muted-foreground">You can save it, but it cannot be turned on until the template and subject use only: {TEMPLATE_FIELDS.map((f) => `[${f.brackets[0]}]`).join(", ")}.</p>
            </div>
          )}
        </div>

        <DialogFooter>
          <Button variant="outline" onClick={() => onOpenChange(false)}>Cancel</Button>
          <Button onClick={save} disabled={!canSave}>{create.isPending ? "Saving…" : "Save (off)"}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
