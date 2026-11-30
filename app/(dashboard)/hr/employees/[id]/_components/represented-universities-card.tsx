"use client";

import * as React from "react";
import { useRouter } from "next/navigation";
import { GraduationCap, X, Loader2, Plus } from "lucide-react";
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Combobox } from "@/components/ui/combobox";
import { useToast } from "@/hooks/use-toast";

interface Institution { id: string; name: string }

export function RepresentedUniversitiesCard({
  employeeId,
  canEdit,
  allInstitutions,
  initialIds,
}: {
  employeeId: string;
  canEdit: boolean;
  allInstitutions: Institution[];
  initialIds: string[];
}) {
  const router = useRouter();
  const { toast } = useToast();
  const nameById = React.useMemo(() => new Map(allInstitutions.map((i) => [i.id, i.name])), [allInstitutions]);
  const [selected, setSelected] = React.useState<string[]>(() => initialIds.filter((id) => nameById.has(id)));
  const [saving, setSaving] = React.useState(false);

  const initialSet = React.useMemo(() => new Set(initialIds), [initialIds]);
  const dirty = selected.length !== initialSet.size || selected.some((id) => !initialSet.has(id));

  const addOptions = React.useMemo(
    () => [
      { value: "none", label: "Add a university…" },
      ...allInstitutions.filter((i) => !selected.includes(i.id)).map((i) => ({ value: i.id, label: i.name })),
    ],
    [allInstitutions, selected],
  );

  function add(id: string) {
    if (id === "none" || selected.includes(id)) return;
    setSelected((s) => [...s, id]);
  }
  function remove(id: string) {
    setSelected((s) => s.filter((x) => x !== id));
  }

  async function save() {
    setSaving(true);
    try {
      const res = await fetch(`/api/hr/employees/${employeeId}/represented-institutions`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ institutionIds: selected }),
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(data.error || "Couldn't save");
      toast({ title: "Saved", description: "Represented universities updated." });
      router.refresh();
    } catch (e) {
      toast({ title: "Couldn't save", description: e instanceof Error ? e.message : undefined, variant: "destructive" });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base flex items-center gap-2">
          <GraduationCap className="h-4 w-4 text-slate-500 dark:text-slate-400" />
          Represented universities
        </CardTitle>
        <CardDescription>
          The institutions this rep represents. Scopes their lead import to these universities.
        </CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        {selected.length === 0 ? (
          <p className="text-sm text-muted-foreground">No universities assigned yet.</p>
        ) : (
          <div className="flex flex-wrap gap-2">
            {selected.map((id) => (
              <Badge key={id} variant="secondary" className="gap-1 py-1 pl-2.5 pr-1 text-xs">
                {nameById.get(id) ?? id}
                {canEdit && (
                  <button
                    type="button"
                    onClick={() => remove(id)}
                    className="rounded-full p-0.5 text-slate-400 hover:bg-slate-200 hover:text-slate-700 dark:hover:bg-slate-700"
                    aria-label={`Remove ${nameById.get(id) ?? "university"}`}
                  >
                    <X className="h-3 w-3" />
                  </button>
                )}
              </Badge>
            ))}
          </div>
        )}

        {canEdit && (
          <div className="flex items-center gap-2 pt-1">
            <div className="min-w-0 flex-1">
              <Combobox
                options={addOptions}
                value="none"
                onChange={add}
                placeholder="Add a university…"
                searchPlaceholder="Search universities…"
                emptyText="No match."
              />
            </div>
            <Button size="sm" onClick={save} disabled={saving || !dirty} className="gap-1.5 shrink-0">
              {saving ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
              Save
            </Button>
          </div>
        )}
      </CardContent>
    </Card>
  );
}
