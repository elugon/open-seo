import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Eye, LockKeyhole, Plus } from "lucide-react";
import { Button } from "@/client/components/ui/button";
import { useAppForm } from "@/client/components/form/useAppForm";
import { FormDialog } from "@/client/components/FormDialog";
import { SkeletonCard } from "@/client/components/SkeletonPresets";
import {
  addLocalActivity,
  getLocalActivity,
  shareLocalActivity,
} from "@/serverFunctions/local-profile";
import { localActivityCategories } from "@/shared/local-profile";
import { addLocalActivitySchema } from "@/types/schemas/local-profile";

type Office = { projectId: string; trackerId: string };

function activityKey({ projectId, trackerId }: Office) {
  return ["localSeo", projectId, "activity", trackerId];
}

export function useLocalActivity(projectId: string, trackerId: string) {
  return useQuery({
    queryKey: activityKey({ projectId, trackerId }),
    queryFn: () => getLocalActivity({ data: { projectId, trackerId } }),
  });
}

function ActivityDialog({
  office,
  onClose,
}: {
  office: Office;
  onClose: () => void;
}) {
  const client = useQueryClient();
  const save = useMutation({
    meta: { errorToast: false },
    mutationFn: (data: Parameters<typeof addLocalActivity>[0]["data"]) =>
      addLocalActivity({ data }),
    onSuccess: async () => {
      await client.invalidateQueries({ queryKey: activityKey(office) });
      onClose();
    },
  });
  const form = useAppForm({
    defaultValues: {
      ...office,
      occurredOn: new Date().toLocaleDateString("sv-SE", {
        timeZone: "Europe/Madrid",
      }),
      category:
        localActivityCategories[0] as (typeof localActivityCategories)[number],
      description: "",
      shared: false,
    },
    onSubmit: ({ value }) => save.mutate(value),
  });
  return (
    <FormDialog
      title="Registrar actuación"
      closeLabel="Cerrar"
      onClose={onClose}
      actions={
        <>
          <Button variant="outline" disabled={save.isPending} onClick={onClose}>
            Cancelar
          </Button>
          <form.Subscribe
            selector={(state) =>
              !addLocalActivitySchema.safeParse(state.values).success
            }
          >
            {(disabled) => (
              <Button
                form="local-activity"
                type="submit"
                disabled={disabled}
                pending={save.isPending}
              >
                Guardar actuación
              </Button>
            )}
          </form.Subscribe>
        </>
      }
    >
      <form.AppForm>
        <form.Form id="local-activity" className="space-y-4">
          <form.AppField name="occurredOn">
            {(field) => (
              <field.TextField type="date" label="Fecha de la actuación" />
            )}
          </form.AppField>
          <form.AppField name="category">
            {(field) => (
              <field.SelectField
                label="Categoría"
                items={localActivityCategories.map((value) => ({
                  value,
                  label: value,
                }))}
              />
            )}
          </form.AppField>
          <form.AppField name="description">
            {(field) => (
              <field.TextareaField
                label="Descripción"
                placeholder="¿Qué trabajo se realizó?"
                rows={4}
                maxLength={2000}
              />
            )}
          </form.AppField>
          <form.AppField name="shared">
            {(field) => (
              <field.CheckboxField
                label="Compartir con el cliente"
                description="Si no lo marcas, solo lo verá el equipo."
              />
            )}
          </form.AppField>
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              No se pudo guardar la actuación. Vuelve a intentarlo.
            </p>
          )}
        </form.Form>
      </form.AppForm>
    </FormDialog>
  );
}

export function LocalActivity({
  projectId,
  trackerId,
  canEdit,
}: Office & { canEdit: boolean }) {
  const office = { projectId, trackerId };
  const query = useLocalActivity(projectId, trackerId);
  const client = useQueryClient();
  const [adding, setAdding] = useState(false);
  const visibility = useMutation({
    meta: { errorToast: false },
    mutationFn: ({
      activityId,
      shared,
    }: {
      activityId: string;
      shared: boolean;
    }) => shareLocalActivity({ data: { ...office, activityId, shared } }),
    onSuccess: () =>
      client.invalidateQueries({ queryKey: activityKey(office) }),
  });
  return (
    <section className="rounded-xl border bg-card p-4 sm:p-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h3 className="font-semibold">Trabajo realizado</h3>
        {canEdit && (
          <Button size="sm" onClick={() => setAdding(true)}>
            <Plus />
            Registrar actuación
          </Button>
        )}
      </div>
      {adding && canEdit && (
        <ActivityDialog
          key={trackerId}
          office={office}
          onClose={() => setAdding(false)}
        />
      )}
      {query.isPending && <SkeletonCard />}
      {query.isError && (
        <p role="alert">
          No se pudo cargar la actividad.{" "}
          <Button variant="outline" onClick={() => void query.refetch()}>
            Reintentar
          </Button>
        </p>
      )}
      {visibility.isError && (
        <p role="alert" className="text-sm text-destructive">
          No se pudo cambiar la visibilidad de la actuación.
        </p>
      )}
      {query.data?.length === 0 && (
        <p className="mt-4 text-sm text-muted-foreground">
          Todavía no hay actuaciones {canEdit ? "registradas" : "compartidas"}{" "}
          en esta oficina.
        </p>
      )}
      <ol className="mt-4 divide-y">
        {query.data?.map((item) => (
          <li key={item.id} className="flex flex-wrap items-start gap-3 py-4">
            <div className="min-w-0 flex-1 basis-60 space-y-2">
              <div className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground">
                <time dateTime={item.occurredOn}>
                  {new Date(item.occurredOn + "T12:00:00Z").toLocaleDateString(
                    "es-ES",
                    { dateStyle: "long", timeZone: "Europe/Madrid" },
                  )}
                </time>
                <span>·</span>
                <span className="wrap-anywhere">{item.author ?? "Equipo"}</span>
                {canEdit && (
                  <span className="inline-flex items-center gap-1 rounded bg-muted px-2 py-1">
                    {item.shared ? (
                      <>
                        <Eye size={14} />
                        Compartida
                      </>
                    ) : (
                      <>
                        <LockKeyhole size={14} />
                        Interna
                      </>
                    )}
                  </span>
                )}
              </div>
              <h4 className="text-sm font-semibold">{item.category}</h4>
              <p className="text-sm whitespace-pre-wrap wrap-anywhere">
                {item.description}
              </p>
            </div>
            {canEdit && (
              <Button
                variant="outline"
                size="sm"
                disabled={visibility.isPending}
                onClick={() =>
                  visibility.mutate({
                    activityId: item.id,
                    shared: !item.shared,
                  })
                }
              >
                {item.shared ? "Hacer interna" : "Compartir con el cliente"}
              </Button>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
