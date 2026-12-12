import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { CalendarClock } from "lucide-react";
import { FormDialog } from "@/client/components/FormDialog";
import { useAppForm } from "@/client/components/form/useAppForm";
import { Button } from "@/client/components/ui/button";
import { getErrorCode } from "@/client/lib/error-messages";
import {
  getLocalSchedule,
  updateLocalSchedule,
} from "@/serverFunctions/local-schedule";
import {
  localScheduleDate,
  localScheduleDay,
  localScheduleInstant,
} from "@/shared/local-schedule";
import { localScheduleSchema } from "@/types/schemas/local-schedule";

type Props = { projectId: string; trackerId: string; costCredits: number };
type Schedule = Awaited<ReturnType<typeof getLocalSchedule>>;

function scheduleError(error: unknown, pausing: boolean) {
  if (pausing) return "No se pudo pausar la programación. Vuelve a intentarlo.";
  switch (getErrorCode(error)) {
    case "CONFLICT":
      return "Hay una medición en curso. Vuelve a intentarlo cuando termine.";
    case "VALIDATION_ERROR":
      return "Comprueba la fecha, las palabras clave y el límite de créditos.";
    default:
      return "No se pudo guardar la programación. Vuelve a intentarlo.";
  }
}

export function LocalSchedule({ projectId, trackerId, costCredits }: Props) {
  const [open, setOpen] = useState(false);
  const query = useQuery({
    queryKey: ["localSeo", projectId, "schedule", trackerId],
    queryFn: () => getLocalSchedule({ data: { projectId, trackerId } }),
    enabled: open,
  });
  const close = () => setOpen(false);
  return (
    <>
      <Button size="sm" variant="outline" onClick={() => setOpen(true)}>
        <CalendarClock />
        Programación
      </Button>
      {open &&
        (query.data === undefined ? (
          <FormDialog
            title="Programación quincenal"
            closeLabel="Cerrar"
            onClose={close}
            actions={
              <Button variant="outline" onClick={close}>
                Cancelar
              </Button>
            }
          >
            {query.isError ? (
              <p role="alert">
                No se pudo consultar la programación.{" "}
                <Button variant="link" onClick={() => void query.refetch()}>
                  Reintentar
                </Button>
              </p>
            ) : (
              <p role="status">Cargando programación…</p>
            )}
          </FormDialog>
        ) : (
          <ScheduleEditor
            key={trackerId}
            projectId={projectId}
            trackerId={trackerId}
            costCredits={costCredits}
            schedule={query.data}
            close={close}
          />
        ))}
    </>
  );
}

function ScheduleEditor({
  projectId,
  trackerId,
  costCredits,
  schedule,
  close,
}: Props & { schedule: Schedule; close: () => void }) {
  const queryClient = useQueryClient();
  const timeZone = schedule?.timeZone ?? "Europe/Madrid";
  const now = new Date().toISOString();
  const active = schedule?.nextCheckAt;
  const save = useMutation({
    meta: { errorToast: false },
    mutationFn: (
      value: Parameters<typeof updateLocalSchedule>[0]["data"]["schedule"],
    ) =>
      updateLocalSchedule({ data: { projectId, trackerId, schedule: value } }),
    onSuccess: async () => {
      await queryClient.invalidateQueries({
        queryKey: ["localSeo", projectId],
      });
      close();
    },
  });
  const form = useAppForm({
    defaultValues: {
      firstDate:
        active && active > now
          ? localScheduleDate(active, timeZone)
          : localScheduleDay(localScheduleDate(now, timeZone), 1),
      localTime: schedule?.localTime ?? "10:00",
      timeZone,
      maxCostCredits: String(schedule?.maxCostCredits ?? costCredits),
    },
    onSubmit: async ({ value }) => {
      const parsed = localScheduleSchema.safeParse({
        projectId,
        trackerId,
        schedule: { ...value, maxCostCredits: Number(value.maxCostCredits) },
      });
      if (parsed.success && parsed.data.schedule)
        await save.mutateAsync(parsed.data.schedule);
    },
  });
  return (
    <FormDialog
      title="Programación quincenal"
      closeLabel="Cerrar"
      onClose={close}
      actions={
        <>
          {active && (
            <Button
              variant="outline"
              disabled={save.isPending}
              onClick={() => save.mutate(null)}
            >
              Pausar
            </Button>
          )}
          <Button variant="ghost" onClick={close}>
            Cancelar
          </Button>
          <Button
            form="local-schedule"
            type="submit"
            disabled={!costCredits}
            pending={save.isPending}
          >
            {active ? "Guardar cambios" : "Activar"}
          </Button>
        </>
      }
    >
      <p className="text-sm text-muted-foreground">
        Cada 14 días a la misma hora local. Las mediciones manuales no cambian
        el calendario.
      </p>
      {schedule?.lastSkipReason && (
        <p role="status" className="text-sm">
          {active ? "Último turno" : "En pausa"} · {schedule.lastSkipReason}
        </p>
      )}
      <form.AppForm>
        <form.Form id="local-schedule" className="space-y-4">
          <div className="grid grid-cols-[minmax(0,3fr)_minmax(0,2fr)] gap-3">
            <form.AppField
              name="firstDate"
              validators={{
                onSubmit: ({ value }) =>
                  !value ? "Elige una fecha." : undefined,
              }}
            >
              {(field) => (
                <field.TextField
                  type="date"
                  label={active ? "Próxima fecha" : "Primera fecha"}
                />
              )}
            </form.AppField>
            <form.AppField
              name="localTime"
              validators={{
                onSubmit: ({ value }) =>
                  !value ? "Elige una hora." : undefined,
              }}
            >
              {(field) => <field.TextField type="time" label="Hora local" />}
            </form.AppField>
          </div>
          <form.AppField
            name="timeZone"
            validators={{
              onSubmit: ({ value }) =>
                !localScheduleSchema.shape.schedule
                  .unwrap()
                  .shape.timeZone.safeParse(value).success
                  ? "Indica una zona horaria válida."
                  : undefined,
            }}
          >
            {(field) => (
              <field.TextField
                label="Zona horaria"
                placeholder="Europe/Madrid"
              />
            )}
          </form.AppField>
          <form.AppField
            name="maxCostCredits"
            validators={{
              onSubmit: ({ value }) =>
                !Number.isInteger(Number(value)) ||
                Number(value) < costCredits ||
                Number(value) > 2147483647
                  ? "Revisa el límite de créditos."
                  : undefined,
            }}
          >
            {(field) => (
              <field.TextField
                type="number"
                label="Máximo de créditos por medición"
                min={costCredits}
                description="Si el coste supera el límite, se pausará el seguimiento."
              />
            )}
          </form.AppField>
          <form.Subscribe selector={(state) => state.values}>
            {(value) => {
              const parsed = localScheduleSchema.safeParse({
                projectId,
                trackerId,
                schedule: {
                  ...value,
                  maxCostCredits: Number(value.maxCostCredits),
                },
              });
              if (!costCredits)
                return (
                  <p>Agrega palabras clave antes de activar la programación.</p>
                );
              if (!parsed.success) return null;
              const { firstDate, localTime, timeZone: zone } = value;
              if (localScheduleInstant(firstDate, localTime, zone) <= now)
                return (
                  <p role="alert" className="text-sm text-destructive">
                    Elige una fecha y hora futuras.
                  </p>
                );
              const dates = [0, 14, 28].map((offset) =>
                new Date(
                  localScheduleDay(firstDate, offset) + "T00:00:00Z",
                ).toLocaleDateString("es-ES", {
                  timeZone: "UTC",
                  day: "numeric",
                  month: "short",
                }),
              );
              return (
                <div className="rounded-lg bg-muted p-3 text-sm">
                  <p>{dates.join(" · ")}</p>
                  <p>
                    {costCredits} créditos por medición ·{" "}
                    {costCredits * dates.length} en las próximas tres.
                  </p>
                </div>
              );
            }}
          </form.Subscribe>
          {save.isError && (
            <p role="alert" className="text-sm text-destructive">
              {scheduleError(save.error, save.variables === null)}
            </p>
          )}
        </form.Form>
      </form.AppForm>
    </FormDialog>
  );
}
