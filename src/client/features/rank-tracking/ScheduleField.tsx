import { useId, useState } from "react";
import { Info } from "lucide-react";
import { Button } from "@/client/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@/client/components/ui/field";
import { Input } from "@/client/components/ui/input";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/client/components/ui/select";
import type { RankTrackingConfig } from "@/types/schemas/rank-tracking";
import {
  aiScheduleLabel,
  THREE_TIMES_MONTHLY,
  type AiScheduleInterval,
} from "@/shared/ai-visibility-schedule";
import {
  WEEKDAYS,
  browserTimeZoneLabel,
  describeSchedule,
  type LocalScheduleTime,
} from "./scheduleTime";

type Schedule = RankTrackingConfig["scheduleInterval"];

const SCHEDULE_ITEMS: { value: Schedule; label: string }[] = [
  { value: "daily", label: "Daily" },
  { value: "weekly", label: "Weekly" },
  { value: "monthly", label: "Monthly (end of month)" },
  { value: "manual", label: "Manual only" },
];
const AI_SCHEDULE_ITEMS = [
  ...SCHEDULE_ITEMS.filter((item) => item.value !== "manual"),
  { value: THREE_TIMES_MONTHLY, label: aiScheduleLabel(THREE_TIMES_MONTHLY) },
];

const WEEKDAY_ITEMS = WEEKDAYS.map((day, index) => ({
  value: index,
  label: day,
}));

type Props = {
  scheduleTime: LocalScheduleTime;
  onScheduleTimeChange: (scheduleTime: LocalScheduleTime) => void;
} & (
  | {
      kind: "ai";
      schedule: AiScheduleInterval;
      onScheduleChange: (schedule: AiScheduleInterval) => void;
    }
  | {
      kind?: "rank";
      schedule: Schedule;
      onScheduleChange: (schedule: Schedule) => void;
    }
);

export function ScheduleField(props: Props) {
  const { schedule, scheduleTime, onScheduleTimeChange } = props;
  const id = useId();
  const items = props.kind === "ai" ? AI_SCHEDULE_ITEMS : SCHEDULE_ITEMS;
  const [showScheduleTime, setShowScheduleTime] = useState(false);

  return (
    <Field>
      <FieldLabel htmlFor={id}>Schedule</FieldLabel>
      <Select
        items={items}
        value={schedule}
        onValueChange={(value) => {
          if (!value) return;
          if (props.kind === "ai") {
            if (value !== "manual") props.onScheduleChange(value);
          } else if (value !== THREE_TIMES_MONTHLY) {
            props.onScheduleChange(value);
          }
        }}
      >
        <SelectTrigger id={id} className="w-full">
          <SelectValue />
        </SelectTrigger>
        <SelectContent>
          {items.map((item) => (
            <SelectItem key={item.value} value={item.value}>
              {item.label}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
      {schedule !== "manual" && (
        <FieldDescription>
          {describeSchedule(schedule, scheduleTime)}
          {!showScheduleTime && (
            <>
              {" "}
              &middot;{" "}
              <Button
                type="button"
                variant="link"
                className="h-auto p-0 text-xs"
                onClick={() => setShowScheduleTime(true)}
              >
                change
              </Button>
            </>
          )}
        </FieldDescription>
      )}
      {schedule !== "manual" && showScheduleTime && (
        <>
          <div className="flex gap-2">
            {schedule === "weekly" && (
              <Select
                items={WEEKDAY_ITEMS}
                value={scheduleTime.weekday}
                onValueChange={(weekday) => {
                  if (weekday !== null) {
                    onScheduleTimeChange({ ...scheduleTime, weekday });
                  }
                }}
              >
                <SelectTrigger aria-label="Day of week">
                  <SelectValue />
                </SelectTrigger>
                <SelectContent>
                  {WEEKDAY_ITEMS.map((item) => (
                    <SelectItem key={item.value} value={item.value}>
                      {item.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
            <Input
              type="time"
              className="w-auto"
              aria-label="Time of day"
              value={`${String(scheduleTime.hour).padStart(2, "0")}:${String(scheduleTime.minute).padStart(2, "0")}`}
              onChange={(e) => {
                const [hour, minute] = e.target.value.split(":").map(Number);
                // Clearing the field yields "", which has no time to keep.
                if (Number.isNaN(hour) || Number.isNaN(minute)) return;
                onScheduleTimeChange({ ...scheduleTime, hour, minute });
              }}
            />
          </div>
          <FieldDescription>
            In your local timezone: {browserTimeZoneLabel()}
          </FieldDescription>
        </>
      )}
      {schedule === "daily" && (
        <p className="flex items-start gap-1.5 text-xs text-warning">
          <Info className="mt-0.5 size-3.5 shrink-0" />
          Daily checks use 7x more credits than weekly
        </p>
      )}
    </Field>
  );
}
