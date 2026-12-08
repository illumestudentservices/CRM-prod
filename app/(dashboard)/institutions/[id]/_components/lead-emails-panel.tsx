"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { Plus, Pencil, Trash2, Loader2, Mail, Info, Power, PowerOff } from "lucide-react";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Label } from "@/components/ui/label";
import {
  Dialog, DialogContent, DialogHeader, DialogTitle,
} from "@/components/ui/dialog";
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from "@/components/ui/select";
import { PIPELINE_STAGES, STAGE_LABELS } from "@/lib/lead-pipeline";
import type { LeadStage } from "@prisma/client";

// ─── Types ───────────────────────────────────────────────────────────────────

type ConsentType = "SERVICE" | "MARKETING";

interface Trigger {
  id: string;
  institutionId: string;
  stage: LeadStage;
  name: string;
  subject: string;
  bodyHtml: string;
  consentType: ConsentType;
  isActive: boolean;
  sentCount: number;
  createdAt: string;
  updatedAt: string;
}

interface FormState {
  stage: LeadStage;
  name: string;
  subject: string;
  bodyHtml: string;
  consentType: ConsentType;
  isActive: boolean;
}

function defaultForm(): FormState {
  return {
    stage: "NEW_LEAD",
    name: "",
    subject: "",
    bodyHtml:
      "<p>Hi {{firstName}},</p>\n<p>Thank you for your interest in {{institution}}. " +
      "Our team has your details and will be in touch shortly with the next steps.</p>\n" +
      "<p>Warm regards,<br/>The Illume team</p>",
    consentType: "SERVICE",
    isActive: true,
  };
}

const CONSENT_LABEL: Record<ConsentType, string> = {
  SERVICE: "Service update",
  MARKETING: "Marketing",
};

// ─── Component ───────────────────────────────────────────────────────────────

export function LeadEmailsPanel({ institutionId, canWrite }: { institutionId: string; canWrite: boolean }) {
  const router = useRouter();
  const [triggers, setTriggers] = React.useState<Trigger[]>([]);
  const [loading, setLoading] = React.useState(true);
  const [error, setError] = React.useState<string | null>(null);

  const [dialogOpen, setDialogOpen] = React.useState(false);
  const [editing, setEditing] = React.useState<Trigger | null>(null);
  const [form, setForm] = React.useState<FormState>(defaultForm());
  const [saving, setSaving] = React.useState(false);
  const [formError, setFormError] = React.useState<string | null>(null);

  const [deletingId, setDeletingId] = React.useState<string | null>(null);
  const [deleting, setDeleting] = React.useState(false);
  const [togglingId, setTogglingId] = React.useState<string | null>(null);

  const fetchTriggers = React.useCallback(async () => {
    setLoading(true);
    setError(null);
    try {
      const res = await fetch(`/api/lead-email-triggers?institution=${institutionId}`);
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b.error ?? "Could not load automated emails");
      }
      const data = await res.json();
      setTriggers(data.data ?? []);
    } catch (err) {
      setError(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setLoading(false);
    }
  }, [institutionId]);

  React.useEffect(() => { fetchTriggers(); }, [fetchTriggers]);

  function update<K extends keyof FormState>(field: K, value: FormState[K]) {
    setForm((p) => ({ ...p, [field]: value }));
  }

  function openAdd() {
    setEditing(null);
    setForm(defaultForm());
    setFormError(null);
    setDialogOpen(true);
  }

  function openEdit(t: Trigger) {
    setEditing(t);
    setForm({
      stage: t.stage,
      name: t.name,
      subject: t.subject,
      bodyHtml: t.bodyHtml,
      consentType: t.consentType,
      isActive: t.isActive,
    });
    setFormError(null);
    setDialogOpen(true);
  }

  async function handleSubmit(e: React.FormEvent) {
    e.preventDefault();
    setFormError(null);
    if (!form.name.trim()) return setFormError("Give this email a name so you can find it later.");
    if (!form.subject.trim()) return setFormError("A subject line is required.");
    if (!form.bodyHtml.trim()) return setFormError("The message body cannot be empty.");

    setSaving(true);
    try {
      const url = editing ? `/api/lead-email-triggers/${editing.id}` : "/api/lead-email-triggers";
      // On edit the stage is fixed (it keys the trigger); only content changes.
      const payload = editing
        ? { name: form.name.trim(), subject: form.subject.trim(), bodyHtml: form.bodyHtml, consentType: form.consentType, isActive: form.isActive }
        : { institutionId, stage: form.stage, name: form.name.trim(), subject: form.subject.trim(), bodyHtml: form.bodyHtml, consentType: form.consentType, isActive: form.isActive };
      const res = await fetch(url, {
        method: editing ? "PATCH" : "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b.error ?? "Could not save");
      }
      setDialogOpen(false);
      await fetchTriggers();
      router.refresh();
    } catch (err) {
      setFormError(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setSaving(false);
    }
  }

  async function handleToggle(t: Trigger) {
    setTogglingId(t.id);
    try {
      const res = await fetch(`/api/lead-email-triggers/${t.id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isActive: !t.isActive }),
      });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b.error ?? "Could not change status");
      }
      await fetchTriggers();
    } catch (err) {
      setError(err instanceof Error ? err.message : "An error occurred");
    } finally {
      setTogglingId(null);
    }
  }

  async function handleDelete() {
    if (!deletingId) return;
    setDeleting(true);
    try {
      const res = await fetch(`/api/lead-email-triggers/${deletingId}`, { method: "DELETE" });
      if (!res.ok) {
        const b = await res.json().catch(() => ({}));
        throw new Error(b.error ?? "Could not delete");
      }
      setDeletingId(null);
      await fetchTriggers();
      router.refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "An error occurred");
      setDeletingId(null);
    } finally {
      setDeleting(false);
    }
  }

  return (
    <div className="space-y-5">
      {/* Intro / explainer */}
      <div className="rounded-md border border-sky-200 bg-sky-50 dark:border-sky-500/30 dark:bg-sky-500/10 p-3 text-xs text-slate-600 dark:text-slate-300 flex gap-2">
        <Info className="h-4 w-4 shrink-0 text-sky-600 dark:text-sky-400 mt-0.5" />
        <div className="space-y-1 leading-relaxed">
          <p>
            Send a student one automatic email when their record reaches a chosen stage for this client.
            It is sent from the student’s assigned counsellor’s own Illume mailbox (replies go to them),
            carries an unsubscribe link, and is <strong>never</strong> sent to a student marked “do not contact”.
          </p>
          <p>
            Pick <strong>Marketing</strong> only for promotional content — it is sent solely to students who agreed
            to marketing email. Use <strong>Service update</strong> for a message about their own application.
          </p>
        </div>
      </div>

      <div className="flex items-center justify-between">
        <span className="text-sm text-slate-500 dark:text-slate-400">
          {triggers.length} automated email{triggers.length !== 1 ? "s" : ""}
        </span>
        {canWrite && (
          <Button size="sm" className="gap-2 bg-[#1E3A5F] hover:bg-[#1E3A5F]/90" onClick={openAdd}>
            <Plus className="h-4 w-4" />
            Add automated email
          </Button>
        )}
      </div>

      {error && (
        <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-md dark:bg-red-500/15 dark:text-red-300">{error}</p>
      )}

      {loading && (
        <div className="flex items-center justify-center py-12">
          <Loader2 className="h-6 w-6 animate-spin text-slate-400 dark:text-slate-500" />
        </div>
      )}

      {!loading && triggers.length === 0 && (
        <div className="text-center py-12 text-slate-400 dark:text-slate-500">
          <Mail className="h-8 w-8 mx-auto mb-2 opacity-40" />
          <p className="text-sm">No automated emails set up for this client yet.</p>
          {canWrite && <p className="text-xs mt-1">Add one to email students automatically when they reach a stage.</p>}
        </div>
      )}

      {!loading && triggers.map((t) => (
        <Card key={t.id} className={t.isActive ? "" : "opacity-70"}>
          <CardContent className="p-4">
            <div className="flex items-start justify-between gap-3">
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-sm font-semibold text-slate-900 dark:text-slate-100">{t.name}</span>
                  <Badge variant="outline" className="text-[10px]">{STAGE_LABELS[t.stage]}</Badge>
                  <Badge
                    variant="outline"
                    className={t.consentType === "MARKETING"
                      ? "text-[10px] bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-500/15 dark:text-amber-300 dark:border-amber-500/30"
                      : "text-[10px] bg-sky-50 text-sky-700 border-sky-200 dark:bg-sky-500/15 dark:text-sky-300 dark:border-sky-500/30"}
                  >
                    {CONSENT_LABEL[t.consentType]}
                  </Badge>
                  {t.isActive
                    ? <Badge variant="outline" className="text-[10px] bg-green-50 text-green-700 border-green-200 dark:bg-green-500/15 dark:text-green-300 dark:border-green-500/30">Active</Badge>
                    : <Badge variant="outline" className="text-[10px] text-slate-500">Paused</Badge>}
                </div>
                <p className="text-xs text-slate-600 dark:text-slate-400 mt-1 truncate"><span className="text-slate-400">Subject:</span> {t.subject}</p>
                <p className="text-[11px] text-slate-400 dark:text-slate-500 mt-1">{t.sentCount} sent to students</p>
              </div>
              {canWrite && (
                <div className="flex items-center gap-1 shrink-0">
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                    onClick={() => handleToggle(t)} disabled={togglingId === t.id}
                    title={t.isActive ? "Pause" : "Activate"}>
                    {togglingId === t.id ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : t.isActive ? <PowerOff className="h-3.5 w-3.5" /> : <Power className="h-3.5 w-3.5" />}
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-slate-400 hover:text-slate-600 dark:text-slate-500 dark:hover:text-slate-300"
                    onClick={() => openEdit(t)} title="Edit">
                    <Pencil className="h-3.5 w-3.5" />
                  </Button>
                  <Button variant="ghost" size="sm" className="h-7 w-7 p-0 text-slate-400 hover:text-red-600 dark:text-slate-500 dark:hover:text-red-400"
                    onClick={() => setDeletingId(t.id)} title="Delete">
                    <Trash2 className="h-3.5 w-3.5" />
                  </Button>
                </div>
              )}
            </div>
          </CardContent>
        </Card>
      ))}

      {/* ── Add / Edit dialog ─────────────────────────────────────────────── */}
      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="max-w-lg max-h-[90vh] overflow-y-auto">
          <DialogHeader>
            <DialogTitle>{editing ? "Edit automated email" : "Add automated email"}</DialogTitle>
          </DialogHeader>
          <form onSubmit={handleSubmit} className="space-y-4 pt-2">
            <div className="space-y-1.5">
              <Label>When the student reaches stage {editing && <span className="text-xs text-slate-400">(fixed once created)</span>}</Label>
              <Select value={form.stage} onValueChange={(v) => update("stage", v as LeadStage)} disabled={!!editing}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  {PIPELINE_STAGES.map((s) => (
                    <SelectItem key={s} value={s}>{STAGE_LABELS[s]}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="le-name">Name <span className="text-red-500">*</span></Label>
              <Input id="le-name" value={form.name} onChange={(e) => update("name", e.target.value)} placeholder="e.g. Keyano – welcome on capture" />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="le-subject">Subject line <span className="text-red-500">*</span></Label>
              <Input id="le-subject" value={form.subject} onChange={(e) => update("subject", e.target.value)} placeholder="Welcome to {{institution}}" />
            </div>

            <div className="space-y-1.5">
              <Label htmlFor="le-body">Message <span className="text-red-500">*</span></Label>
              <Textarea id="le-body" value={form.bodyHtml} onChange={(e) => update("bodyHtml", e.target.value)} rows={8} className="font-mono text-xs" />
              <p className="text-[11px] text-slate-400 dark:text-slate-500 leading-relaxed">
                Basic HTML is allowed. Tokens: <code>{"{{firstName}}"}</code> <code>{"{{lastName}}"}</code>{" "}
                <code>{"{{fullName}}"}</code> <code>{"{{institution}}"}</code> <code>{"{{stage}}"}</code>.
                An Illume header, footer and unsubscribe link are added automatically.
              </p>
            </div>

            <div className="space-y-1.5">
              <Label>Type</Label>
              <Select value={form.consentType} onValueChange={(v) => update("consentType", v as ConsentType)}>
                <SelectTrigger><SelectValue /></SelectTrigger>
                <SelectContent>
                  <SelectItem value="SERVICE">Service update — about their own application</SelectItem>
                  <SelectItem value="MARKETING">Marketing — promotional (opted-in students only)</SelectItem>
                </SelectContent>
              </Select>
            </div>

            <label className="flex items-center gap-2 text-sm text-slate-700 dark:text-slate-300 cursor-pointer">
              <input type="checkbox" checked={form.isActive} onChange={(e) => update("isActive", e.target.checked)} className="h-4 w-4 rounded border-slate-300" />
              Active (send automatically)
            </label>

            {formError && (
              <p className="text-sm text-red-600 bg-red-50 px-3 py-2 rounded-md dark:bg-red-500/15 dark:text-red-300">{formError}</p>
            )}

            <div className="flex justify-end gap-2 pt-2">
              <Button type="button" variant="outline" onClick={() => setDialogOpen(false)}>Cancel</Button>
              <Button type="submit" disabled={saving} className="bg-[#1E3A5F] hover:bg-[#1E3A5F]/90">
                {saving ? "Saving..." : editing ? "Save changes" : "Create"}
              </Button>
            </div>
          </form>
        </DialogContent>
      </Dialog>

      {/* ── Delete confirm ───────────────────────────────────────────────── */}
      <Dialog open={!!deletingId} onOpenChange={(open) => !open && setDeletingId(null)}>
        <DialogContent className="max-w-sm">
          <DialogHeader><DialogTitle>Delete automated email</DialogTitle></DialogHeader>
          <p className="text-sm text-slate-600 dark:text-slate-400">
            This stops the automation and clears its send history. Students already emailed keep their copy. This cannot be undone.
          </p>
          <div className="flex justify-end gap-2 pt-2">
            <Button variant="outline" onClick={() => setDeletingId(null)} disabled={deleting}>Cancel</Button>
            <Button variant="destructive" onClick={handleDelete} disabled={deleting}>
              {deleting ? "Deleting..." : "Delete"}
            </Button>
          </div>
        </DialogContent>
      </Dialog>
    </div>
  );
}
