export function canAdminLocalSchedule(context: {
  role: string;
  projectAccessRole?: "viewer" | "collaborator" | "admin";
}) {
  return context.projectAccessRole === undefined
    ? context.role === "owner"
    : context.projectAccessRole === "admin";
}
