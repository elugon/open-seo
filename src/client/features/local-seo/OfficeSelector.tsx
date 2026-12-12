import { useState } from "react";
import { useNavigate } from "@tanstack/react-router";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  Archive,
  ArchiveRestore,
  MapPin,
  Settings2,
  Trash2,
} from "lucide-react";
import { toast } from "sonner";
import { ConfirmDialog } from "@/client/components/ConfirmDialog";
import { FormDialog } from "@/client/components/FormDialog";
import { Button } from "@/client/components/ui/button";
import {
  Field,
  FieldLabel,
  FieldDescription,
} from "@/client/components/ui/field";
import { Input } from "@/client/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/client/components/ui/select";
import { Skeleton } from "@/client/components/ui/skeleton";
import { useAppForm } from "@/client/components/form/useAppForm";
import {
  deleteLocalTracker,
  setLocalOffice,
} from "@/serverFunctions/local-seo";
import { MAX_LOCAL_ALIAS_LENGTH } from "@/types/schemas/local-seo";
import { isLocalScanActive } from "@/shared/local-seo";
import { localOfficeOptions, type LocalOffice } from "./localOfficeQueries";

export function OfficeSelector({
  projectId,
  trackerId,
}: {
  projectId: string;
  trackerId: string;
}) {
  const navigate = useNavigate();
  const offices = useQuery(localOfficeOptions(projectId));
  const [managing, setManaging] = useState(false);
  const office = offices.data?.find((row) => row.id === trackerId);
  if (offices.isPending) return <Skeleton className="h-10 w-full max-w-sm" />;
  if (!office) return null;
  const items = offices.data?.map((row) => ({
    value: row.id,
    label: [
      row.alias ?? row.title,
      row.address,
      row.archivedAt ? "Archivada" : "",
    ]
      .filter(Boolean)
      .join(" · "),
  }));
  return (
    <div className="flex flex-wrap items-center gap-2">
      <Select
        items={items}
        value={trackerId}
        onValueChange={(id) => {
          if (!id || id === trackerId) return;
          void navigate({
            to: "/p/$projectId/local-seo/$trackerId",
            params: { projectId, trackerId: id },
            search: {},
          });
        }}
      >
        <SelectTrigger
          aria-label="Oficina"
          className="min-w-0 flex-1 sm:max-w-lg"
        >
          <MapPin className="text-muted-foreground" />
          <SelectValue className="min-w-0 truncate" />
        </SelectTrigger>
        <SelectContent align="start" alignItemWithTrigger={false}>
          {items?.map((item) => (
            <SelectItem
              key={item.value}
              value={item.value}
              className="wrap-anywhere"
            >
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {office.canEdit && (
        <Button
          variant="outline"
          aria-label="Gestionar oficina"
          onClick={() => setManaging(true)}
        >
          <Settings2 />
          <span className="hidden sm:inline">Gestionar oficina</span>
        </Button>
      )}
      {office.canEdit && managing && (
        <OfficeSettings
          office={office}
          projectId={projectId}
          onClose={() => setManaging(false)}
        />
      )}
    </div>
  );
}

function OfficeSettings({
  office,
  projectId,
  onClose,
}: {
  office: LocalOffice;
  projectId: string;
  onClose: () => void;
}) {
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  const [confirm, setConfirm] = useState<"archive" | "delete" | null>(null);
  const identity = { projectId, trackerId: office.id };
  const name = office.alias ?? office.title;
  const archived = Boolean(office.archivedAt);
  const active = office.status !== null && isLocalScanActive(office.status);
  const save = useMutation({
    mutationFn: (change: { alias: string | null } | { archived: boolean }) =>
      setLocalOffice({ data: { ...identity, ...change } }),
    onSuccess: async (_, change) => {
      await queryClient.invalidateQueries({
        queryKey: ["localSeo", projectId],
      });
      toast.success(
        "alias" in change
          ? "Alias guardado"
          : change.archived
            ? "Oficina archivada"
            : "Oficina restaurada",
      );
      onClose();
    },
    onError: () => toast.error("No se pudo actualizar la oficina."),
  });
  const remove = useMutation({
    mutationFn: () => deleteLocalTracker({ data: identity }),
    onSuccess: async ({ deleted }) => {
      if (!deleted) {
        toast.error(
          "Espera a que termine la medición para eliminar la oficina.",
        );
        return;
      }
      await navigate({
        to: "/p/$projectId/local-seo",
        params: { projectId },
        replace: true,
      });
      queryClient.removeQueries({
        queryKey: ["localSeo", projectId, "tracker", office.id],
      });
      await queryClient.invalidateQueries({
        queryKey: ["localSeo", projectId],
      });
      toast.success("Oficina eliminada");
    },
    onError: () => toast.error("No se pudo eliminar la oficina."),
  });
  const form = useAppForm({
    defaultValues: { alias: office.alias ?? "" },
    onSubmit: async ({ value }) =>
      save.mutateAsync({ alias: value.alias.trim() || null }),
  });
  if (confirm === "delete")
    return (
      <ConfirmDialog
        title={`¿Eliminar definitivamente «${name}»?`}
        confirmLabel="Eliminar oficina"
        cancelLabel="Cancelar"
        destructive
        pending={remove.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => remove.mutate()}
      >
        Se eliminarán las palabras clave, las mediciones y la actividad de esta
        oficina. Esta acción no se puede deshacer.
      </ConfirmDialog>
    );
  if (confirm === "archive")
    return (
      <ConfirmDialog
        title={`¿Archivar «${name}»?`}
        confirmLabel="Archivar oficina"
        cancelLabel="Cancelar"
        pending={save.isPending}
        onClose={() => setConfirm(null)}
        onConfirm={() => save.mutate({ archived: true })}
      >
        Se pausarán las próximas mediciones. Podrás consultar el histórico y
        restaurar la oficina más adelante.
      </ConfirmDialog>
    );
  return (
    <FormDialog
      title="Gestionar oficina"
      closeLabel="Cerrar"
      onClose={onClose}
      actions={
        <>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancelar
          </Button>
          <Button type="submit" form="office-settings" pending={save.isPending}>
            Guardar alias
          </Button>
        </>
      }
    >
      <p className="text-muted-foreground">
        {office.title}
        {office.address && ` · ${office.address}`}
      </p>
      <form.AppForm>
        <form.Form id="office-settings">
          <form.Field name="alias">
            {(field) => (
              <Field>
                <FieldLabel htmlFor="office-alias">
                  Alias de la oficina
                </FieldLabel>
                <Input
                  id="office-alias"
                  placeholder={office.title}
                  maxLength={MAX_LOCAL_ALIAS_LENGTH}
                  value={field.state.value}
                  onChange={(event) => field.handleChange(event.target.value)}
                />
                <FieldDescription>
                  Sirve para distinguir oficinas en OpenSEO. El nombre en Google
                  Maps se mantiene.
                </FieldDescription>
              </Field>
            )}
          </form.Field>
        </form.Form>
      </form.AppForm>
      <div className="flex flex-wrap gap-2 border-t pt-4">
        {archived ? (
          <>
            <Button
              variant="outline"
              disabled={save.isPending}
              onClick={() => save.mutate({ archived: false })}
            >
              <ArchiveRestore />
              Restaurar oficina
            </Button>
            <Button
              variant="ghost"
              className="text-destructive"
              disabled={save.isPending}
              onClick={() => setConfirm("delete")}
            >
              <Trash2 />
              Eliminar oficina
            </Button>
          </>
        ) : (
          <Button
            variant="outline"
            disabled={save.isPending || active}
            onClick={() => setConfirm("archive")}
          >
            <Archive />
            Archivar oficina
          </Button>
        )}
        {active && (
          <p className="text-xs text-muted-foreground">
            Espera a que termine la medición para archivar esta oficina.
          </p>
        )}
        {archived && (
          <p className="text-xs text-muted-foreground">
            Al restaurar la oficina, la programación seguirá en pausa.
          </p>
        )}
      </div>
    </FormDialog>
  );
}
